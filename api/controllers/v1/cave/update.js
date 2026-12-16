const ControllerService = require('../../../services/ControllerService');
const coerceToInt = require('../../../utils/coerceToInt');
const coerceToNumeric = require('../../../utils/coerceToNumeric');
const CaveService = require('../../../services/CaveService');
const NotificationService = require('../../../services/NotificationService');
const { toCave } = require('../../../services/mapping/converters');
const { validateNameLength } = require('../../../utils/nameValidation');
const isValidId = require('../../../utils/isValidId');
const readBoolParam = require('../../../utils/readBoolParam');

module.exports = async (req, res) => {
  const { id } = req.params;
  const caveId = Number(id);
  if (!/^\d+$/.test(id) || !isValidId(caveId)) {
    return res.badRequest(
      sails.helpers.formatStructuredError(
        req,
        `Invalid cave ID: ${id}`,
        'E_BAD_REQUEST',
        { field: 'id', value: id }
      )
    );
  }

  const { value: newIsDiving, error: isDivingError } = readBoolParam(
    req,
    'isDiving'
  );
  if (isDivingError) return res.badRequest(isDivingError);

  const rawCave = await TCave.findOne(caveId);
  if (!rawCave || rawCave.isDeleted) {
    return res.notFound({
      message: `Cave with id ${id} not found.`,
    });
  }

  const newLatitude = req.param('latitude');
  const newLongitude = req.param('longitude');
  const newDepth = req.param('depth');
  const newLength = req.param('length');
  const newTemperature = req.param('temperature');

  const updatedFields = {
    reviewer: req.token.id,
    // dateReviewed will be updated automaticly by the SQL historisation trigger
  };

  if (newLatitude != null)
    updatedFields.latitude = coerceToNumeric(newLatitude);
  if (newLongitude != null)
    updatedFields.longitude = coerceToNumeric(newLongitude);
  if (newDepth != null) updatedFields.depth = coerceToInt(newDepth);
  if (newLength != null) updatedFields.caveLength = coerceToInt(newLength);
  if (newTemperature != null) updatedFields.temperature = newTemperature;
  if (newIsDiving != null) updatedFields.isDiving = newIsDiving;

  // Validate name length
  const nameText = req.body.name?.text;
  const nameError = validateNameLength(nameText);
  if (nameError) {
    return res.badRequest(nameError);
  }

  // Validate language if provided
  const nameLanguage = req.body.name?.language;
  if (nameLanguage !== undefined) {
    if (nameLanguage === null) {
      return res.badRequest('Language cannot be null.');
    }
    const foundLanguage = await TLanguage.findOne({ id: nameLanguage });
    if (!foundLanguage) {
      return res.badRequest('The provided language does not exist.');
    }
  }

  // Handle name manually
  // Currently, use only one name per cave (even if the model can handle multiple names)
  // Done before the TCave update so the last_change_cave DB trigger will fetch the last updated name
  if (req.body.name) {
    const nameUpdate = {};
    if (nameText !== undefined) {
      nameUpdate.name = nameText;
    }
    if (nameLanguage !== undefined) {
      nameUpdate.language = nameLanguage;
    }
    if (Object.keys(nameUpdate).length > 0) {
      const updatedName = await TName.updateOne({
        cave: caveId,
        isMain: true,
      }).set(nameUpdate);
      if (!updatedName) {
        sails.log.warn(`Cave ${caveId} has no main name record to update.`);
      }
    }
  }

  await TCave.updateOne({ id: caveId }).set(updatedFields);

  const populatedCave = await CaveService.getPopulatedCave(caveId);

  await NotificationService.notifySubscribers(
    populatedCave,
    req.token.id,
    NotificationService.NOTIFICATION_TYPES.UPDATE,
    NotificationService.NOTIFICATION_ENTITIES.CAVE
  );

  return ControllerService.treatAndConvert(
    req,
    null,
    populatedCave,
    { controllerMethod: 'CaveController.update' },
    res,
    toCave
  );
};
