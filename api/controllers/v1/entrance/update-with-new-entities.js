const ControllerService = require('../../../services/ControllerService');
const EntranceService = require('../../../services/EntranceService');
const EntranceFeaturedFileService = require('../../../services/EntranceFeaturedFileService');
const NameService = require('../../../services/NameService');
const NotificationService = require('../../../services/NotificationService');
const parseId = require('../../../utils/parseId');
const RightService = require('../../../services/RightService');
const { toEntranceDuplicate } = require('../../../services/mapping/converters');
const readBoolParam = require('../../../utils/readBoolParam');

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

  // Waterline coerces "false" or 0 to false when it writes a boolean, so every
  // boolean is validated and parsed before the sensitivity rules compare them,
  // as on PUT /entrances/:id.
  const entranceFields = entrance instanceof Object ? entrance : {};
  const invalidBoolean =
    EntranceService.firstInvalidBooleanField(entranceFields);
  if (invalidBoolean) {
    return res.badRequest(
      readBoolParam.formatInvalidBoolError(
        req,
        invalidBoolean,
        entranceFields[invalidBoolean]
      )
    );
  }

  // Only the attributes a client may set (as on PUT /entrances/:id, plus the
  // merge fields), checked against the sensitivity rules of PUT /entrances/:id
  // (massif inheritance included) before any write.
  const cleanedData = {
    ...EntranceService.getMergeDataFromClientObject(entranceFields),
    id: entranceId,
    reviewer: req.token.id,
  };
  const isAdmin = RightService.hasGroup(
    req.token.groups,
    RightService.G.ADMINISTRATOR
  );
  const sensitivityError = await EntranceService.applySensitivityRules(
    cleanedData,
    dbEntrance,
    isAdmin
  );
  if (sensitivityError) return res.forbidden(sensitivityError);

  // The locations of a sensitive entrance are hidden from non-Administrators
  // (LocationService.isHiddenFrom), so the merge screen cannot list the ones
  // to keep: they stay as they are.
  if (!isAdmin && dbEntrance.isSensitive === true) {
    delete cleanedData.locations;
  }

  // The kept children must already belong to this entrance: Waterline would
  // relink any other record to it.
  const foreignField = await EntranceService.findForeignMergeChildField(
    cleanedData,
    entranceId
  );
  if (foreignField) {
    return res.badRequest(
      `entrance.${foreignField} must list ids of records of entrance ${entranceId}.`
    );
  }

  // t_location.id_entrance is NOT NULL, so Waterline cannot detach the
  // locations left out of the list: they are soft-deleted in the transaction
  // below instead, and `locations` is never written through the entrance.
  let keptLocationIds = null;
  if (Object.hasOwn(cleanedData, 'locations')) {
    keptLocationIds = cleanedData.locations.map(parseId);
    delete cleanedData.locations;
  }

  // featuredFile (#1701) goes through the same checks as on
  // PUT /entrances/:id, before any write: a refused selection never replaces
  // the current one.
  if (Object.hasOwn(entranceFields, 'featuredFile')) {
    const resolved = await EntranceFeaturedFileService.resolveRequestValue(
      dbEntrance.id,
      entranceFields.featuredFile
    );
    if (resolved.notFound) return res.notFound({ message: resolved.notFound });
    if (resolved.badRequest) return res.badRequest(resolved.badRequest);
    cleanedData.featuredFile = resolved.value;
  }

  const isArrNotEmpty = (value) => Array.isArray(value) && value.length > 0;

  // A list that is written replaces the entrance's children, so it must hold
  // the created records too. A list left out keeps the children as they are,
  // and the created records are already linked by their `entrance`.
  const keepCreated = (field, createdIds) => {
    if (Object.hasOwn(cleanedData, field)) {
      cleanedData[field] = [...cleanedData[field], ...createdIds];
    }
  };

  if (isArrNotEmpty(newNames)) {
    const nameParams = newNames.map((name) => ({
      ...name,
      entrance: entranceId,
    }));
    const createdNames = await TName.createEach(nameParams).fetch();
    const createdNamesIds = createdNames.map((name) => name.id);
    keepCreated('names', createdNamesIds);
  }

  if (isArrNotEmpty(newDescriptions)) {
    const descParams = newDescriptions.map((desc) => ({
      ...desc,
      entrance: entranceId,
    }));
    const createdDescriptions =
      await TDescription.createEach(descParams).fetch();
    const createdDescriptionsIds = createdDescriptions.map((desc) => desc.id);
    keepCreated('descriptions', createdDescriptionsIds);
  }

  if (isArrNotEmpty(newLocations)) {
    const locParams = newLocations.map((loc) => ({
      ...loc,
      entrance: entranceId,
    }));
    const createdLoc = await TLocation.createEach(locParams).fetch();
    const createdLocIds = createdLoc.map((loc) => loc.id);
    if (keptLocationIds) keptLocationIds.push(...createdLocIds);
  }

  if (isArrNotEmpty(newRiggings)) {
    const riggingParams = newRiggings.map((rig) => ({
      ...rig,
      entrance: entranceId,
    }));
    const createdRiggings = await TRigging.createEach(riggingParams).fetch();
    const createdRiggingsIds = createdRiggings.map((rig) => rig.id);
    keepCreated('riggings', createdRiggingsIds);
  }

  if (isArrNotEmpty(newComments)) {
    const commentParams = newComments.map((comment) => ({
      ...comment,
      entrance: entranceId,
    }));
    const createdComments = await TComment.createEach(commentParams).fetch();
    const createdCommentIds = createdComments.map((comment) => comment.id);
    keepCreated('comments', createdCommentIds);
  }

  const updatedEntrance = await sails.getDatastore().transaction(async (db) => {
    if (keptLocationIds) {
      const criteria = { entrance: entranceId, isDeleted: false };
      if (keptLocationIds.length > 0) criteria.id = { nin: keptLocationIds };
      await TLocation.update(criteria)
        .set({ isDeleted: true, reviewer: req.token.id })
        .usingConnection(db);
    }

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
