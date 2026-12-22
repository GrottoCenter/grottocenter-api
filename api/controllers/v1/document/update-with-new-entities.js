const CaverService = require('../../../services/CaverService');
const CommonService = require('../../../services/CommonService');
const DocumentService = require('../../../services/DocumentService');
const NotificationService = require('../../../services/NotificationService');
const RecentChangeService = require('../../../services/RecentChangeService');
const RightService = require('../../../services/RightService');
const {
  DOCUMENT_M2M_COLLECTIONS,
  DOCUMENT_TYPE_IDS,
} = require('../../../../config/constants/document');

// The seven m2m associations on TDocument that must be handled via replaceCollection.
// Waterline silently ignores collection fields passed to .update()/.set().
// Defined in config/constants/document.js — single source of truth.

module.exports = async (req, res) => {
  // This endpoint merges a document duplicate into a document, which is a
  // Moderator task (PERMISSION_SYSTEM.md, "Manage document duplicates").
  if (!RightService.hasGroup(req.token.groups, RightService.G.MODERATOR)) {
    return res.forbidden(
      'You are not authorized to merge a document duplicate.'
    );
  }

  // Check if document exists
  const documentId = req.param('id');
  const missingDocument = {
    message: `Document of id ${documentId} not found.`,
  };
  const currentDocument = await TDocument.findOne(documentId);
  if (!currentDocument || currentDocument.isDeleted) {
    return res.notFound(missingDocument);
  }

  const { document, newAuthors, newDescriptions } = req.body;

  // Split m2m fields out of the scalar payload — Waterline ignores them in .set().
  const scalarData = { ...document, id: documentId };
  const collectionData = {};
  for (const field of DOCUMENT_M2M_COLLECTIONS) {
    collectionData[field] = scalarData[field];
    delete scalarData[field];
  }

  // The point a document references is only changed through the point
  // endpoints, which check the permissions and the conflict rule (#1733).
  delete scalarData.point;

  const isArrNotEmpty = (value) => Array.isArray(value) && value.length > 0;

  // A new author is a credit: one without any name would be a blank person
  // linked to the document.
  if (
    isArrNotEmpty(newAuthors) &&
    !newAuthors.every(CaverService.hasNonUserCaverName)
  ) {
    return res.badRequest(
      'Each new author must have a name, a surname or a nickname.'
    );
  }

  if (isArrNotEmpty(newDescriptions)) {
    const missingLanguage = newDescriptions.some((desc) => !desc.language);
    if (missingLanguage) {
      return res.badRequest(
        'Each new description must include a language field.'
      );
    }
  }

  // Same identifier PDF page offset rules as the multipart update (#1936):
  // an omitted offset is left untouched, unless the identifier changes.
  const identifierOffset = DocumentService.resolveIdentifierPdfPageOffset(
    scalarData.identifierPdfPageOffset,
    scalarData,
    currentDocument
  );
  if (identifierOffset.error) return res.badRequest(identifierOffset.error);
  if (identifierOffset.value === undefined)
    delete scalarData.identifierPdfPageOffset;
  else scalarData.identifierPdfPageOffset = identifierOffset.value;

  // Reject cyclic parent assignments before touching any data.
  // scalarData.parent may be a raw ID or an object with an id property.
  const rawParent = scalarData.parent;
  const resolvedParent =
    rawParent != null && typeof rawParent === 'object'
      ? rawParent.id
      : rawParent;

  // Apply the same type-vs-parent policy as getConvertedDataFromClient:
  // if the type does not allow a parent, clear it now so the ORM write
  // does not preserve a stale id_parent from a previous type state.
  const effectiveTypeId = scalarData.type ?? currentDocument.type;
  scalarData.parent = DocumentService.clearParentIfTypeDisallows(
    effectiveTypeId,
    resolvedParent
  );

  const proposedParentId = scalarData.parent;
  if (proposedParentId != null) {
    const parentError = await DocumentService.validateParentAssignment(
      documentId,
      proposedParentId
    );
    if (parentError) return res.badRequest(parentError);
  }

  // Reject unknown collection members before the transaction opens. Here the ids
  // come straight from the client, so an id that does not resolve is a bad
  // request — without this check replaceCollection fails on the foreign key and
  // the client gets a 500. Only the client-supplied lists are checked: cavers
  // created from `newAuthors` below exist by construction and are merged into
  // the resolved lists afterwards.
  const { missing: missingMembers, resolved } =
    await DocumentService.resolveM2MMembers(collectionData);
  if (missingMembers.length > 0) {
    return res.badRequest(
      `These linked entities do not exist: ${DocumentService.formatMissingM2MMembers(
        missingMembers
      )}.`
    );
  }
  Object.assign(collectionData, resolved);

  // Wrap the scalar update, entity creation, and all replaceCollection calls in
  // a single transaction so the document is never left in a partially-updated state.
  const applyUpdate = async (db) => {
    // The type can change while request data is being resolved. Keep position
    // writes out until the type check and document update have both finished.
    const {
      rows: [lockedDocument],
    } = await CommonService.query(
      `SELECT id_type AS type, is_validated AS "isValidated"
       FROM t_document WHERE id = $1 AND NOT is_deleted FOR NO KEY UPDATE`,
      [documentId],
      db
    );
    if (!lockedDocument) return null;

    // Create new cavers inside the transaction so they roll back if the update fails.
    if (isArrNotEmpty(newAuthors)) {
      // New authors are credit-only records: only their names are read from
      // the request, never account fields.
      const authorParams = newAuthors.map((author) => ({
        ...CaverService.buildNonUserCaver(author),
        documents: [documentId],
      }));
      const createdAuthors = await TCaver.createEach(authorParams)
        .fetch()
        .usingConnection(db);
      const createdAuthorsIds = createdAuthors.map((author) => author.id);

      // When the client sends an explicit authors list, merge new ids into it so
      // replaceCollection sets the final desired state.
      // When authors is absent (undefined), leave collectionData.authors as undefined
      // so replaceM2MCollections skips the field entirely. The junction-table rows
      // for the newly created cavers are already written by createEach above
      // (via `documents: [documentId]` in authorParams), so no extra addToCollection
      // call is needed — and making one would cause a PK violation on the
      // j_document_caver_author composite key.
      if (collectionData.authors !== undefined) {
        collectionData.authors = [].concat(
          collectionData.authors,
          createdAuthorsIds
        );
      }
    }

    const updatedDocument = await TDocument.updateOne(documentId)
      .set(scalarData)
      .usingConnection(db);

    if (
      updatedDocument.type !== DOCUMENT_TYPE_IDS.TOPOGRAPHIC_DRAWING &&
      lockedDocument.type === DOCUMENT_TYPE_IDS.TOPOGRAPHIC_DRAWING
    ) {
      const files = await TFile.find({ document: documentId }).usingConnection(
        db
      );
      if (
        files.length &&
        (await JPointFilePosition.count({
          file: files.map((f) => f.id),
        }).usingConnection(db))
      ) {
        throw Object.assign(
          new Error(
            'Remove drawing positions before changing the document type.'
          ),
          { code: 'E_DRAWING_REVIEW' }
        );
      }
    }
    // Create new descriptions after updating the document, while it is locked.
    // Descriptions are linked to the document via the `document` FK on each row —
    // no further action needed. Passing ids into scalarData.descriptions would be
    // a silent no-op: descriptions is a Waterline collection and .set() ignores it.
    if (isArrNotEmpty(newDescriptions)) {
      const descParams = newDescriptions.map((desc) => ({
        ...desc,
        document: documentId,
      }));
      await TDescription.createEach(descParams).fetch().usingConnection(db);
    }

    // Replace m2m collections for every field that was explicitly provided by the
    // client (including an empty array, which means "clear all").
    // Fields absent from the request (undefined) are left untouched.
    await DocumentService.replaceM2MCollections(documentId, collectionData, db);

    // The edit is applied without going through validation, so the
    // change_document() trigger does not log it: record it for the editor.
    // A pending document validated by this edit is already logged by the
    // trigger as its creation, so only edits of validated documents count.
    if (lockedDocument.isValidated) {
      await RecentChangeService.logDocumentUpdate(documentId, req.token.id, db);
    }
    return updatedDocument;
  };

  let updatedDocument;
  try {
    updatedDocument = await sails.getDatastore().transaction(applyUpdate);
  } catch (err) {
    // The existence check above closes the common case, but a target row can be
    // deleted in the window between it and the inserts here. The transaction
    // rolled back, so nothing was written and this is still a bad request
    // rather than a server fault. Only foreign-key violations are absorbed —
    // see DocumentService.isForeignKeyViolation.
    if (err.code === 'E_DRAWING_REVIEW') return res.badRequest(err.message);
    if (!DocumentService.isForeignKeyViolation(err)) throw err;
    return res.badRequest(
      'One of the linked entities was deleted while this update was being saved. Please retry.'
    );
  }
  if (!updatedDocument) return res.notFound(missingDocument);

  await NotificationService.notifySubscribers(
    updatedDocument,
    req.token.id,
    NotificationService.NOTIFICATION_TYPES.UPDATE,
    NotificationService.NOTIFICATION_ENTITIES.DOCUMENT
  );

  await DocumentService.setValidationStatuses([updatedDocument]);
  return res.ok(updatedDocument);
};
