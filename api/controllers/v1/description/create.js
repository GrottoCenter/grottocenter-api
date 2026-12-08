const ControllerService = require('../../../services/ControllerService');
const NotificationService = require('../../../services/NotificationService');
const DescriptionService = require('../../../services/DescriptionService');
const ParametersValidatorService = require('../../../services/ParametersValidatorService');
const RelevanceService = require('../../../services/RelevanceService');
const { toSimpleDescription } = require('../../../services/mapping/converters');

module.exports = async (req, res) => {
  const mandatoryParams = ParametersValidatorService.checkAllExist(req, res, [
    'title',
    'body',
    'language',
  ]);
  if (!mandatoryParams) return null;
  const [title, body, language] = mandatoryParams;

  // `pointId` is the name the API documentation gives; `point` follows the
  // other entities.
  const linkedEntity = await ParametersValidatorService.checkOneOfEntityExist(
    req,
    res,
    ['cave', 'document', 'entrance', 'massif', 'point', 'pointId']
  );
  if (!linkedEntity) return null;
  if (linkedEntity.type === 'pointId') linkedEntity.type = 'point';

  const relevance = await RelevanceService.computeNextRelevance('description', {
    [linkedEntity.type]: linkedEntity.id,
  });

  const newDescription = await TDescription.create({
    author: req.token.id,
    dateInscription: new Date(),
    body,
    title,
    language,
    [linkedEntity.type]: linkedEntity.id,
    relevance,
  }).fetch();

  const botSurface = await sails.services.bottextscanservice.recheck(
    't_description',
    newDescription.id
  );

  const populatedDescription = await DescriptionService.getDescription(
    newDescription.id
  );

  await NotificationService.notifySubscribers(
    populatedDescription,
    req.token.id,
    NotificationService.NOTIFICATION_TYPES.CREATE,
    NotificationService.NOTIFICATION_ENTITIES.DESCRIPTION
  );

  return ControllerService.treatAndConvert(
    req,
    null,
    populatedDescription,
    { controllerMethod: 'DescriptionController.create' },
    res,
    (source) => ({ ...toSimpleDescription(source), botSurface })
  );
};
