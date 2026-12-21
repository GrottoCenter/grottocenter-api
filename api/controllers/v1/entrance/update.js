const ControllerService = require('../../../services/ControllerService');
const EntranceService = require('../../../services/EntranceService');
const CountryResolverService = require('../../../services/CountryResolverService');
const EnrichmentQueueService = require('../../../services/EnrichmentQueueService');
const EntranceFeaturedFileService = require('../../../services/EntranceFeaturedFileService');
const NotificationService = require('../../../services/NotificationService');
const RightService = require('../../../services/RightService');
const { toEntrance } = require('../../../services/mapping/converters');
const { validateNameLength } = require('../../../utils/nameValidation');
const readBoolParam = require('../../../utils/readBoolParam');

// Returns the updated entrance, populated as GET returns it.
const respondWithEntrance = async (req, res, entranceId) => {
  const populatedEntrance =
    await EntranceService.getPopulatedEntrance(entranceId);

  await NotificationService.notifySubscribers(
    populatedEntrance,
    req.token.id,
    NotificationService.NOTIFICATION_TYPES.UPDATE,
    NotificationService.NOTIFICATION_ENTITIES.ENTRANCE
  );

  return ControllerService.treatAndConvert(
    req,
    null,
    populatedEntrance,
    { controllerMethod: 'EntranceController.update' },
    res,
    toEntrance
  );
};

module.exports = async (req, res) => {
  const boolError = readBoolParam.firstError(
    req,
    EntranceService.BOOLEAN_FIELDS
  );
  if (boolError) return res.badRequest(boolError);

  const entranceId = req.param('id');
  const currentEntrance = await TEntrance.findOne(entranceId);
  if (!currentEntrance || currentEntrance.isDeleted) {
    return res.notFound({
      message: `Entrance of id ${entranceId} not found.`,
    });
  }

  // featuredFile (#1701): omitted keeps the selection, null clears it, a file
  // id selects that file once it is found eligible. Checked before any write,
  // so a refused selection leaves the entrance unchanged.
  const { id: ignoredId, ...requestFields } = req.body ?? {};
  const hasFeaturedFile = Object.hasOwn(requestFields, 'featuredFile');
  let featuredFileId;
  if (hasFeaturedFile) {
    const resolved = await EntranceFeaturedFileService.resolveRequestValue(
      currentEntrance.id,
      requestFields.featuredFile
    );
    if (resolved.notFound) return res.notFound({ message: resolved.notFound });
    if (resolved.badRequest) return res.badRequest(resolved.badRequest);
    featuredFileId = resolved.value;

    // A request carrying only featuredFile changes nothing else: neither the
    // name nor the defaults the full update applies (geology).
    if (Object.keys(requestFields).length === 1) {
      await TEntrance.updateOne({ id: currentEntrance.id }).set({
        featuredFile: featuredFileId,
        reviewer: req.token.id,
      });
      return respondWithEntrance(req, res, currentEntrance.id);
    }
  }

  // Validate name length
  const nameText = req.param('name')?.text;
  const nameError = validateNameLength(nameText);
  if (nameError) {
    return res.badRequest(nameError);
  }

  const cleanedData = {
    reviewer: req.token.id,
    // dateReviewed will be updated automatically by the SQL historisation trigger
    ...EntranceService.getConvertedDataFromClientRequest(req),
  };
  if (hasFeaturedFile) cleanedData.featuredFile = featuredFileId;

  const isAdmin = RightService.hasGroup(
    req.token.groups,
    RightService.G.ADMINISTRATOR
  );
  const sensitivityError = await EntranceService.applySensitivityRules(
    cleanedData,
    currentEntrance,
    isAdmin
  );
  if (sensitivityError) return res.forbidden(sensitivityError);

  // Update reverse geocoding if the position has changed
  const isValidCoordinate = cleanedData.latitude && cleanedData.longitude;
  let coordinatesChanged = false;
  if (
    isValidCoordinate &&
    (Math.abs(currentEntrance.latitude - cleanedData.latitude) > 0.001 ||
      Math.abs(currentEntrance.longitude - cleanedData.longitude) > 0.001)
  ) {
    cleanedData.country = CountryResolverService.resolve(
      cleanedData.latitude,
      cleanedData.longitude
    );
    // Clear stale enrichment fields — they'll be repopulated by the async job
    cleanedData.region = null;
    cleanedData.county = null;
    cleanedData.city = null;
    cleanedData.iso_3166_2 = null;
    coordinatesChanged = true;
  }

  // Handle name manually
  // Currently, use only one name per entrance (even if the model can handle multiple names)
  // Done before the TCave update so the last_change_cave DB trigger will fetch the last updated name
  await TName.updateOne({
    entrance: entranceId,
    isMain: true,
  }).set({
    name: nameText,
    language: req.param('name')?.language,
    reviewer: req.token.id,
  });

  await TEntrance.updateOne({ id: entranceId }).set(cleanedData);

  if (coordinatesChanged && cleanedData.country !== '00') {
    EnrichmentQueueService.enqueue(entranceId, 'entrance', req.traceId).catch(
      (err) => {
        sails.log.error('Failed to enqueue entrance enrichment:', err);
      }
    );
  }

  return respondWithEntrance(req, res, entranceId);
};
