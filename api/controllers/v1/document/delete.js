const ControllerService = require('../../../services/ControllerService');
const NotificationService = require('../../../services/NotificationService');
const DocumentService = require('../../../services/DocumentService');
const RightService = require('../../../services/RightService');
const { toDocument } = require('../../../services/mapping/converters');
const FileService = require('../../../services/FileService');
const RecentChangeService = require('../../../services/RecentChangeService');
const readBoolParam = require('../../../utils/readBoolParam');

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

  // A merge moves files but discards the source's pending edit. Reject it
  // before redirecting or soft-deleting the source so it can still be reviewed.
  const mergeIntoId = parseInt(req.param('entityId'), 10);
  const hasTarget = !Number.isNaN(mergeIntoId);
  if (deletePermanently && hasTarget) {
    const pendingIds = document.modifiedDocJson?.newFiles?.map((f) => f.id);
    if (
      pendingIds?.length &&
      (await TFile.count({
        document: documentId,
        id: pendingIds,
        isValidated: false,
      }))
    ) {
      return res.conflict(
        'Cannot merge a document with pending attachments. Review the attachments first.'
      );
    }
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

  if (!document.isDeleted) {
    if (hasTarget) {
      document.redirectTo = mergeIntoId;
      await TDocument.updateOne(documentId)
        .set({ redirectTo: mergeIntoId })
        .catch(() => {});
    }

    await TDocument.destroyOne({ id: documentId }); // Soft delete
    document.isDeleted = true;

    await RecentChangeService.setDeleteRestoreAuthor(
      'delete',
      'document',
      documentId,
      req.token.id
    );
  }

  let shouldMergeInto = hasTarget;
  let mergeIntoEntity;
  if (shouldMergeInto) {
    mergeIntoEntity = await DocumentService.appendPopulateForFullDocument(
      TDocument.findOne(mergeIntoId)
    );
    shouldMergeInto = !!mergeIntoEntity;
  }

  if (deletePermanently) {
    // Done first: j_point_document_position references the document, so the
    // final hard delete would fail on that foreign key once everything else is
    // gone. A merge does not move the positions either: x and y are in this
    // document's reference frame, meaningless on another document.
    await JPointDocumentPosition.destroy({ document: documentId });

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
    if (shouldMergeInto) {
      await TFile.update({ document: documentId, isValidated: true }).set({
        document: mergeIntoId,
      });
    }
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
