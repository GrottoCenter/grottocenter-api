const ControllerService = require('../../../services/ControllerService');
const RightService = require('../../../services/RightService');
const { toCaver } = require('../../../services/mapping/converters');
const CaverService = require('../../../services/CaverService');
const CommonService = require('../../../services/CommonService');
const DocumentService = require('../../../services/DocumentService');
const EntrancePracticeService = require('../../../services/EntrancePracticeService');
const AvatarService = require('../../../services/AvatarService');
const parseId = require('../../../utils/parseId');

const DEFAULT_DELETED_CAVER_ID = 8;

module.exports = async (req, res) => {
  const isModerator = RightService.hasGroup(
    req.token.groups,
    RightService.G.MODERATOR
  );
  const isAdministrator = RightService.hasGroup(
    req.token.groups,
    RightService.G.ADMINISTRATOR
  );

  const caverId = req.param('id');
  const caver = await CaverService.getCaver(caverId);
  if (!caver) {
    return res.notFound({ message: `Caver of id ${caverId} not found.` });
  }

  if (parseInt(caverId, 10) === DEFAULT_DELETED_CAVER_ID)
    return res.forbidden('You are not authorized to delete this caver.');
  if (caver.type === 'CAVER' && !isAdministrator)
    return res.forbidden('You are not authorized to delete a caver.');
  if (caver.type === 'AUTHOR' && !isModerator)
    return res.forbidden('You are not authorized to delete an author.');

  const targetParam = req.param('entityId');
  const shouldMergeInto = targetParam !== undefined;
  const mergeIntoId = parseId(targetParam);
  if (shouldMergeInto && mergeIntoId === null) {
    return res.badRequest({
      message: 'The merge target ID must be a positive 32-bit integer.',
    });
  }
  if (shouldMergeInto) {
    if (mergeIntoId === Number(caverId)) {
      return res.badRequest({
        message: 'A caver cannot be merged into itself.',
      });
    }
    const mergeIntoEntity = await TCaver.findOne(mergeIntoId);
    if (!mergeIntoEntity) {
      return res.badRequest({
        message: `Merge target caver of id ${mergeIntoId} not found.`,
      });
    }
  }

  // toCaver renders documents as citations, which getCaver does not populate.
  // Enrich here, before the delete tears down the caver's associations, so the
  // response describes the caver as it was (same step as caver/find.js).
  caver.documents = await DocumentService.getDocumentsForCitation(
    caver.documents.map((d) => d.id)
  );

  // eslint-disable-next-line no-inner-declarations
  async function reassignField(model, field, replacement = null) {
    if (shouldMergeInto) {
      await model.update({ [field]: caverId }).set({ [field]: mergeIntoId });
    } else {
      await model.update({ [field]: caverId }).set({ [field]: replacement });
    }
  }

  // eslint-disable-next-line no-inner-declarations
  async function removeAuthorAndReviewer(model) {
    await Promise.all([
      reassignField(model, 'author', DEFAULT_DELETED_CAVER_ID),
      reassignField(model, 'reviewer'),
    ]);
  }

  // eslint-disable-next-line no-inner-declarations
  async function linkedEntitiesDeleteOrMerge(key, sourceIds = null) {
    if (shouldMergeInto) {
      const ids = sourceIds || (caver[key] || []).map((e) => e.id);
      await CaverService.mergeCollection(mergeIntoId, key, ids);
    }
    await TCaver.replaceCollection(caverId, key, []);
  }

  await Promise.all([
    removeAuthorAndReviewer(TGrotto),
    removeAuthorAndReviewer(TMassif),
    removeAuthorAndReviewer(TCave),
    removeAuthorAndReviewer(TEntrance),
    removeAuthorAndReviewer(TLocation),
    removeAuthorAndReviewer(TRigging),
    removeAuthorAndReviewer(TComment),
    removeAuthorAndReviewer(TDocument),
    reassignField(TDocument, 'validator'),
    removeAuthorAndReviewer(THistory),
    removeAuthorAndReviewer(TName),
    removeAuthorAndReviewer(TDescription),
    removeAuthorAndReviewer(TCrs),
    removeAuthorAndReviewer(TPoint),
    reassignField(TDocumentDuplicate, 'author', DEFAULT_DELETED_CAVER_ID),
    reassignField(TEntranceDuplicate, 'author', DEFAULT_DELETED_CAVER_ID),
  ]);

  await Promise.all([
    removeAuthorAndReviewer(HGrotto),
    removeAuthorAndReviewer(HMassif),
    removeAuthorAndReviewer(HCave),
    removeAuthorAndReviewer(HEntrance),
    removeAuthorAndReviewer(HLocation),
    removeAuthorAndReviewer(HRigging),
    removeAuthorAndReviewer(HComment),
    removeAuthorAndReviewer(HDocument),
    reassignField(HDocument, 'validator'),
    removeAuthorAndReviewer(HHistory),
    removeAuthorAndReviewer(HName),
    removeAuthorAndReviewer(HDescription),
  ]);

  if (shouldMergeInto) {
    await TNotification.update({ notified: caverId }).set({
      notified: mergeIntoId,
    });
    await TNotification.update({ notifier: caverId }).set({
      notifier: mergeIntoId,
    });
  } else {
    await TNotification.destroy({
      or: [{ notified: caverId }, { notifier: caverId }],
    });
  }

  if (shouldMergeInto) {
    await TLastChange.update({ author: caverId }).set({
      author: mergeIntoId,
    });
  } else {
    await TLastChange.destroy({ author: caverId });
  }

  await TTokenBlacklist.destroy({ id_caver: caverId });

  // Documents are populated with a limit in getCaver, so we query
  // without limit to get the full set for merge.
  const allDocumentIds = shouldMergeInto
    ? (await TCaver.findOne(caverId).populate('documents')).documents.map(
        (d) => d.id
      )
    : null;

  // allSettled, not all: on failure, wait for the other collections before
  // answering, so no write is still running when the response goes out.
  const linkResults = await Promise.allSettled([
    linkedEntitiesDeleteOrMerge('groups'),
    linkedEntitiesDeleteOrMerge('subscribedToCountries'),
    linkedEntitiesDeleteOrMerge('subscribedToMassifs'),
    linkedEntitiesDeleteOrMerge('subscribedToRegions'),
    linkedEntitiesDeleteOrMerge('grottos'),
    linkedEntitiesDeleteOrMerge('documents', allDocumentIds),
    // Clean up legacy j_caver_cave_explorer rows (table preserved, no Waterline association)
    CommonService.query(
      'DELETE FROM j_caver_cave_explorer WHERE id_caver = $1',
      [caverId]
    ),
  ]);
  const linkFailures = linkResults
    .filter((r) => r.status === 'rejected')
    .map((r) => r.reason);
  const otherFailure = linkFailures.find((e) => e.code !== 'E_NOT_FOUND');
  if (otherFailure) throw otherFailure;
  if (linkFailures.length > 0) {
    // The merge target was deleted or merged by a concurrent request after the
    // existence check: keep the source caver and the links it still has.
    const { message } = linkFailures[0];
    sails.log.warn(`Caver ${caverId} merge aborted: ${message}`);
    return res.conflict({ message });
  }

  // Its avatar goes with it, also on a merge: the target keeps its own
  try {
    await AvatarService.destroyOwner(
      'caver',
      caverId,
      async (db) => {
        if (shouldMergeInto) {
          const target = await TCaver.findOne(mergeIntoId)
            .select(['id'])
            .usingConnection(db);
          if (!target) {
            const error = new Error(
              `Merge target caver of id ${mergeIntoId} not found.`
            );
            error.code = 'E_PRACTICE_MERGE_TARGET';
            throw error;
          }
        }
        await EntrancePracticeService.removeOrTransferCaver(
          caverId,
          shouldMergeInto ? mergeIntoId : null,
          db
        );
        await TCaver.destroyOne({ id: caverId }).usingConnection(db);
      },
      EntrancePracticeService.lockLifecycle
    );
  } catch (error) {
    if (error.code === 'E_PRACTICE_MERGE_TARGET') {
      return res.conflict({ message: error.message });
    }
    throw error;
  }

  const action = shouldMergeInto ? 'delete+merge' : 'delete';
  const audit = {
    action,
    caverId: parseInt(caverId, 10),
    caverType: caver.type,
    ...(shouldMergeInto && { mergeIntoId }),
    deletedBy: req.token.id,
  };
  sails.log.info(
    `Permanent ${action} caver ${caverId}: ${JSON.stringify(audit)}`
  );

  return ControllerService.treatAndConvert(
    req,
    null,
    caver,
    { controllerMethod: 'CaverController.delete' },
    res,
    toCaver
  );
};
