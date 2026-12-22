const CommonService = require('../../../services/CommonService');
const ControllerService = require('../../../services/ControllerService');
const NotificationService = require('../../../services/NotificationService');
const DocumentService = require('../../../services/DocumentService');
const RightService = require('../../../services/RightService');
const { toDocument } = require('../../../services/mapping/converters');
const FileService = require('../../../services/FileService');
const RecentChangeService = require('../../../services/RecentChangeService');
const isValidId = require('../../../utils/isValidId');
const parseId = require('../../../utils/parseId');
const readBoolParam = require('../../../utils/readBoolParam');
const { DOCUMENT_TYPE_IDS } = require('../../../../config/constants/document');

async function softDelete(document, targetId, authorId, db) {
  if (document.isDeleted) return;

  if (targetId !== undefined) {
    const redirect = TDocument.updateOne(document.id).set({
      redirectTo: targetId,
    });
    if (db) await redirect.usingConnection(db);
    else await redirect.catch(() => {});
  }

  const deletion = TDocument.destroyOne({ id: document.id });
  if (db) await deletion.usingConnection(db);
  else await deletion;

  await RecentChangeService.setDeleteRestoreAuthor(
    'delete',
    'document',
    document.id,
    authorId,
    db
  );
}

async function beginPermanentMerge(
  sourceId,
  targetId,
  authorId,
  removePositions
) {
  return sails.getDatastore().transaction(async (db) => {
    // Keep placements and document edits out until the merge has transferred
    // the files. Both documents are locked before any files are updated.
    await CommonService.query(
      'SELECT id FROM t_document WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE',
      [[sourceId, targetId]],
      db
    );
    const source = await TDocument.findOne(sourceId).usingConnection(db);
    if (!source) return { notFound: true };

    const pendingIds = source.modifiedDocJson?.newFiles?.map((f) => f.id);
    if (
      pendingIds?.length &&
      (await TFile.count({
        document: sourceId,
        id: pendingIds,
        isValidated: false,
      }).usingConnection(db))
    ) {
      return {
        conflict:
          'Cannot merge a document with pending attachments. Review the attachments first.',
      };
    }

    const target = await DocumentService.appendPopulateForFullDocument(
      TDocument.findOne(targetId).usingConnection(db)
    );
    const targetIsDrawing =
      target?.type?.id === DOCUMENT_TYPE_IDS.TOPOGRAPHIC_DRAWING;
    if (removePositions) {
      if (!target) return { notFound: true };
      if (targetIsDrawing) {
        return {
          badRequest:
            'positionStrategy=remove requires a target other than a Topographic Drawing.',
        };
      }
      await CommonService.query(
        `DELETE FROM j_point_file_position AS pos
          USING t_file AS file
          WHERE pos.id_file = file.id AND file.id_document = $1 AND file.is_validated`,
        [sourceId],
        db
      );
    } else if (target && !targetIsDrawing) {
      const { rows } = await CommonService.query(
        `SELECT 1
           FROM t_file AS file
           JOIN j_point_file_position AS pos ON pos.id_file = file.id
          WHERE file.id_document = $1 AND file.is_validated
          LIMIT 1`,
        [sourceId],
        db
      );
      if (rows.length) {
        return {
          conflict:
            'The target is not a Topographic Drawing. To discard the positions on transferred files, retry the permanent merge with positionStrategy=remove.',
        };
      }
    }

    await softDelete(source, target?.id, authorId, db);
    if (target) {
      await TFile.update({ document: sourceId, isValidated: true })
        .set({ document: target.id })
        .usingConnection(db);
    }
    return { target };
  });
}

module.exports = async (req, res) => {
  const hasModeratorRight = RightService.hasGroup(
    req.token.groups,
    RightService.G.MODERATOR
  );
  const hasAdminRight = RightService.hasGroup(
    req.token.groups,
    RightService.G.ADMINISTRATOR
  );
  if (!hasModeratorRight && !hasAdminRight) {
    return res.forbidden('You are not authorized to delete a document.');
  }

  // Check if document exists and if it's not already deleted
  // Read before any write: an invalid value must not leave a half-done delete.
  const { value: deletePermanently, error: isPermanentError } = readBoolParam(
    req,
    'isPermanent',
    false
  );
  if (isPermanentError) return res.badRequest(isPermanentError);

  // Permanent (irreversible) deletion is gated to administrators; moderators
  // may only soft-delete (matches device/delete.js, guideline/delete.js).
  if (deletePermanently && !hasAdminRight) {
    return res.forbidden(
      'You are not authorized to permanently delete a document.'
    );
  }

  const documentId = req.param('id');
  const document = await DocumentService.getPopulatedDocument(documentId);
  if (!document) {
    return res.notFound({ message: `Document of id ${documentId} not found.` });
  }

  const targetParam = req.param('entityId');
  const mergeIntoId = parseInt(targetParam, 10);
  const hasTarget = isValidId(mergeIntoId);
  const { positionStrategy } = req.query;
  const removePositions = positionStrategy === 'remove';
  if (
    positionStrategy !== undefined &&
    (!removePositions ||
      !deletePermanently ||
      !parseId(targetParam) ||
      mergeIntoId === document.id)
  ) {
    return res.badRequest(
      'positionStrategy must be remove and requires a permanent merge into another document.'
    );
  }

  // Built before the document is touched: once it is gone, there is nothing
  // left to read it from. Nothing is written until the delete went through
  const pendingNotification =
    await NotificationService.prepareSubscribersNotification(
      document,
      req.token.id,
      deletePermanently
        ? NotificationService.NOTIFICATION_TYPES.PERMANENT_DELETE
        : NotificationService.NOTIFICATION_TYPES.DELETE,
      NotificationService.NOTIFICATION_ENTITIES.DOCUMENT
    );

  let mergeIntoEntity;
  if (deletePermanently && hasTarget) {
    const result = await beginPermanentMerge(
      document.id,
      mergeIntoId,
      req.token.id,
      removePositions
    );
    if (result.notFound) return res.notFound();
    if (result.badRequest) return res.badRequest(result.badRequest);
    if (result.conflict) return res.conflict(result.conflict);
    mergeIntoEntity = result.target;
  } else {
    await softDelete(
      document,
      hasTarget ? mergeIntoId : undefined,
      req.token.id
    );
  }

  if (!document.isDeleted) {
    if (mergeIntoEntity || (hasTarget && !deletePermanently)) {
      document.redirectTo = mergeIntoId;
    }
    document.isDeleted = true;
  }
  const shouldMergeInto = !!mergeIntoEntity;

  if (deletePermanently) {
    await TDocument.update({ redirectTo: documentId }).set({
      dateReviewed: new Date(), // Avoid a uniqueness error
      redirectTo: shouldMergeInto ? mergeIntoId : null,
    });
    await TDocument.update({ parent: documentId })
      .set({
        dateReviewed: new Date(), // Avoid a uniqueness error
        parent: shouldMergeInto ? mergeIntoId : null,
      })
      .meta({ fetch: false });
    await HDocument.update({ parent: documentId }).set({
      parent: shouldMergeInto ? mergeIntoId : null,
    });
    await TDocument.update({ authorizationDocument: documentId }).set({
      dateReviewed: new Date(), // Avoid a uniqueness error
      authorizationDocument: null,
    });

    await TNotification.destroy({ document: documentId });

    // Note: `regions` is intentionally excluded — it uses a separate
    // native query below because its junction table (j_document_region)
    // does not follow the same column naming convention.
    const junctionTableMap = {
      countries: 'j_document_country',
      entrances: 'j_document_entrance',
      isoRegions: 'j_document_iso3166_2',
      languages: 'j_document_language',
      massifs: 'j_document_massif',
      subjects: 'j_document_subject',
      authorsOrganization: 'j_document_grotto_author',
      authors: 'j_document_caver_author',
    };

    // eslint-disable-next-line no-inner-declarations
    async function linkedEntitiesDeleteOrMerge(key) {
      if (!Array.isArray(document[key])) {
        throw new Error(
          `Association "${key}" was not populated on document ${documentId}`
        );
      }
      if (shouldMergeInto) {
        const existingEntities = mergeIntoEntity[key].map((e) => e.id);
        const entitiesToAdd = document[key]
          .map((e) => e.id)
          .filter((e) => !existingEntities.includes(e));
        await TDocument.addToCollection(mergeIntoId, key, entitiesToAdd);
      }
      // Use native query to delete junction rows directly.
      // Waterline's collection setter (set({ [key]: [] })) fails silently
      // on soft-deleted records, leaving FK references that block hard delete.
      await sails.sendNativeQuery(
        `DELETE FROM ${junctionTableMap[key]} WHERE id_document = $1`,
        [documentId]
      );
    }

    // Refused or superseded edits can leave unvalidated files and thumbnails
    // behind. Remove those even on a merge, after moving the accepted files.
    const files = await TFile.find({
      document: documentId,
      ...(shouldMergeInto && { isValidated: false }),
    }).select(['id']);
    await Promise.all(files.map((file) => FileService.document.delete(file)));

    await linkedEntitiesDeleteOrMerge('countries');
    await linkedEntitiesDeleteOrMerge('entrances');
    await linkedEntitiesDeleteOrMerge('isoRegions');
    await linkedEntitiesDeleteOrMerge('languages');
    await linkedEntitiesDeleteOrMerge('massifs');
    await linkedEntitiesDeleteOrMerge('subjects');
    await linkedEntitiesDeleteOrMerge('authorsOrganization');
    await linkedEntitiesDeleteOrMerge('authors');

    await sails.sendNativeQuery(
      'DELETE FROM j_document_region WHERE id_document = $1',
      [documentId]
    );

    await TDocumentDuplicate.destroy({ id: documentId });

    // Documents have no TName but a TDescription instead
    await TDescription.destroy({ document: documentId }); // TDescription first soft delete
    await HDescription.destroy({ document: documentId });
    await TDescription.destroy({ document: documentId });

    await HDocument.destroy({ t_id: documentId });
    await sails.sendNativeQuery(
      'DELETE FROM t_bibliographic_metadata WHERE id_document = $1',
      [documentId]
    );
    await TDocument.destroyOne({ id: documentId }); // Hard delete
  }

  await NotificationService.dispatchSubscribersNotification(
    pendingNotification
  );

  return ControllerService.treatAndConvert(
    req,
    null,
    document,
    { controllerMethod: 'DocumentController.delete' },
    res,
    toDocument
  );
};
