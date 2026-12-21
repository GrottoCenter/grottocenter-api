const ControllerService = require('../../../services/ControllerService');
const EntranceFeaturedFileService = require('../../../services/EntranceFeaturedFileService');
const NameService = require('../../../services/NameService');
const NotificationService = require('../../../services/NotificationService');
const RightService = require('../../../services/RightService');
const { toEntranceDuplicate } = require('../../../services/mapping/converters');

// eslint-disable-next-line consistent-return
module.exports = async (req, res) => {
  // This endpoint merges an entrance duplicate into an entrance, which is a
  // Moderator task (PERMISSION_SYSTEM.md, "Manage duplicates").
  if (!RightService.hasGroup(req.token.groups, RightService.G.MODERATOR)) {
    return res.forbidden(
      'You are not authorized to merge an entrance duplicate.'
    );
  }

  // Check if entrance exists
  const entranceId = req.param('id');
  const dbEntrance = await TEntrance.findOne(entranceId);
  if (!dbEntrance || dbEntrance.isDeleted) {
    return res.notFound({
      message: `Entrance of id ${entranceId} not found.`,
    });
  }

  const {
    entrance,
    newNames,
    newDescriptions,
    newLocations,
    newRiggings,
    newComments,
  } = req.body;

  const cleanedData = {
    ...entrance,
    id: entranceId,
  };

  // Same sensitivity rules as PUT /entrances/:id: only an administrator may
  // unmark an entrance, change a locked sensitivity, change the lock itself,
  // or move a sensitive entrance.
  const isAdmin = RightService.hasGroup(
    req.token.groups,
    RightService.G.ADMINISTRATOR
  );
  if (!isAdmin) {
    delete cleanedData.isSensitiveLocked;
    const wantsSensitiveChange =
      cleanedData.isSensitive !== undefined &&
      cleanedData.isSensitive !== dbEntrance.isSensitive;
    if (wantsSensitiveChange && dbEntrance.isSensitiveLocked) {
      return res.forbidden(
        'The sensitivity of this entrance is locked. Only an administrator can change it.'
      );
    }
    if (wantsSensitiveChange && cleanedData.isSensitive === false) {
      return res.forbidden(
        'You are not authorized to unmark an entrance as sensitive.'
      );
    }
    if (dbEntrance.isSensitive) {
      delete cleanedData.latitude;
      delete cleanedData.longitude;
    }
  }

  // featuredFile (#1701) goes through the same checks as on
  // PUT /entrances/:id, before any write: a refused selection never replaces
  // the current one.
  if (entrance && Object.hasOwn(entrance, 'featuredFile')) {
    const resolved = await EntranceFeaturedFileService.resolveRequestValue(
      dbEntrance.id,
      entrance.featuredFile
    );
    if (resolved.notFound) return res.notFound({ message: resolved.notFound });
    if (resolved.badRequest) return res.badRequest(resolved.badRequest);
    cleanedData.featuredFile = resolved.value;
  }

  const isArrNotEmpty = (value) => Array.isArray(value) && value.length > 0;

  if (isArrNotEmpty(newNames)) {
    const nameParams = newNames.map((name) => ({
      ...name,
      entrance: entranceId,
    }));
    const createdNames = await TName.createEach(nameParams).fetch();
    const createdNamesIds = createdNames.map((name) => name.id);
    cleanedData.names = [].concat(cleanedData.names, createdNamesIds);
  }

  if (isArrNotEmpty(newDescriptions)) {
    const descParams = newDescriptions.map((desc) => ({
      ...desc,
      entrance: entranceId,
    }));
    const createdDescriptions =
      await TDescription.createEach(descParams).fetch();
    const createdDescriptionsIds = createdDescriptions.map((desc) => desc.id);
    cleanedData.descriptions = [].concat(
      cleanedData.descriptions,
      createdDescriptionsIds
    );
  }

  if (isArrNotEmpty(newLocations)) {
    const locParams = newLocations.map((loc) => ({
      ...loc,
      entrance: entranceId,
    }));
    const createdLoc = await TLocation.createEach(locParams).fetch();
    const createdLocIds = createdLoc.map((loc) => loc.id);
    cleanedData.locations = [].concat(cleanedData.locations, createdLocIds);
  }

  if (isArrNotEmpty(newRiggings)) {
    const riggingParams = newRiggings.map((rig) => ({
      ...rig,
      entrance: entranceId,
    }));
    const createdRiggings = await TRigging(riggingParams).fetch();
    const createdRiggingsIds = createdRiggings.map((rig) => rig.id);
    cleanedData.riggings = [].concat(cleanedData.riggings, createdRiggingsIds);
  }

  if (isArrNotEmpty(newComments)) {
    const commentParams = newComments.map((comment) => ({
      ...comment,
      entrance: entranceId,
    }));
    const createdComments = await TComment.createEach(commentParams).fetch();
    const createdCommentIds = createdComments.map((comment) => comment.id);
    cleanedData.comments = [].concat(cleanedData.comments, createdCommentIds);
  }

  const updatedEntrance = await sails.getDatastore().transaction(async (db) => {
    const updated = await TEntrance.updateOne({
      id: entranceId,
    })
      .set(cleanedData)
      .usingConnection(db);

    await NameService.setNames([updated], 'entrance');

    await NotificationService.notifySubscribers(
      updated,
      req.token.id,
      NotificationService.NOTIFICATION_TYPES.UPDATE,
      NotificationService.NOTIFICATION_ENTITIES.ENTRANCE
    );
    return updated;
  });

  // After the commit: a client reading the entrance once it has the response
  // must find the update.
  return ControllerService.treatAndConvert(
    req,
    null,
    updatedEntrance,
    { controllerMethod: 'EntranceController.update' },
    res,
    toEntranceDuplicate
  );
};
