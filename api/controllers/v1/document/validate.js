const ControllerService = require('../../../services/ControllerService');
const DocumentService = require('../../../services/DocumentService');
const NotificationService = require('../../../services/NotificationService');
const RightService = require('../../../services/RightService');
const { toDocument } = require('../../../services/mapping/converters');
const readBoolParam = require('../../../utils/readBoolParam');

// Unused by front
// TODO Remove ?
// eslint-disable-next-line consistent-return
module.exports = async (req, res) => {
  const hasRight = RightService.hasGroup(
    req.token.groups,
    RightService.G.MODERATOR
  );
  if (!hasRight) {
    return res.forbidden('You are not authorized to validate a document.');
  }

  const { value: isValidated, error } = readBoolParam(req, 'isValidated', true);
  if (error) return res.badRequest(error);
  const validationComment = req.param('validationComment', null);
  const id = req.param('id');

  if (isValidated === false && !validationComment) {
    return res.badRequest(
      `If the document with id ${id} is refused, a comment must be provided.`
    );
  }

  const updated = await sails.getDatastore().transaction(async (db) => {
    await sails
      .sendNativeQuery('SELECT id FROM t_document WHERE id=$1 FOR UPDATE', [id])
      .usingConnection(db);
    const doc = await TDocument.findOne(id).usingConnection(db);
    if (!doc || doc.isDeleted) return { notFound: true };
    if (doc.modifiedDocJson) return { conflict: true };
    await TDocument.updateOne({ id })
      .set({
        dateValidation: new Date(),
        isValidated,
        validationComment,
        validator: req.token.id,
      })
      .usingConnection(db);
    return {};
  });
  if (updated.notFound) return res.notFound('Document not found.');
  if (updated.conflict)
    return res.conflict('Use /documents/validate to review a modification.');

  const populatedDoc = await DocumentService.getPopulatedDocument(id);

  if (isValidated) {
    await NotificationService.notifySubscribers(
      populatedDoc,
      req.token.id,
      NotificationService.NOTIFICATION_TYPES.VALIDATE,
      NotificationService.NOTIFICATION_ENTITIES.DOCUMENT
    );
  }

  // Notify author for both acceptance and rejection
  await NotificationService.notifyAuthor(
    populatedDoc,
    req.token.id,
    isValidated
      ? NotificationService.NOTIFICATION_TYPES.VALIDATE
      : NotificationService.NOTIFICATION_TYPES.REJECT,
    validationComment
  ).catch((err) =>
    sails.log.error('Document validate notifyAuthor error', err)
  );

  const params = {
    controllerMethod: 'DocumentController.validate',
    notFoundMessage: `Document of id ${id} not found`,
    searchedItem: `Document of id ${id}`,
  };
  return ControllerService.treatAndConvert(
    req,
    null,
    populatedDoc,
    params,
    res,
    toDocument
  );
};
