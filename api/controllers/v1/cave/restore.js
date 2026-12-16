const ControllerService = require('../../../services/ControllerService');
const NotificationService = require('../../../services/NotificationService');
const CaveService = require('../../../services/CaveService');
const { toCave } = require('../../../services/mapping/converters');
const RightService = require('../../../services/RightService');
const RecentChangeService = require('../../../services/RecentChangeService');
const readCaveId = require('../../../utils/readCaveId');

module.exports = async (req, res) => {
  const hasModeratorRight = RightService.hasGroup(
    req.token.groups,
    RightService.G.MODERATOR
  );
  const hasAdminRight = RightService.hasGroup(
    req.token.groups,
    RightService.G.ADMINISTRATOR
  );
  if (!hasModeratorRight && !hasAdminRight)
    return res.forbidden('You are not authorized to restore a cave.');

  const { value: caveId, error: caveIdError } = readCaveId(
    req,
    sails.helpers.formatStructuredError
  );
  if (caveIdError) return res.badRequest(caveIdError);

  const cave = await CaveService.getPopulatedCave(caveId);
  if (!cave || !cave.isDeleted) {
    return res.notFound({
      message: `Cave of id ${caveId} not found or not deleted.`,
    });
  }

  await TCave.updateOne({ id: caveId }).set({
    isDeleted: false,
    redirectTo: null,
  });
  cave.isDeleted = false;
  cave.redirectTo = null;

  await RecentChangeService.setDeleteRestoreAuthor(
    'restore',
    'cave',
    caveId,
    req.token.id
  );

  await NotificationService.notifySubscribers(
    cave,
    req.token.id,
    NotificationService.NOTIFICATION_TYPES.RESTORE,
    NotificationService.NOTIFICATION_ENTITIES.CAVE
  );

  return ControllerService.treatAndConvert(
    req,
    null,
    cave,
    { controllerMethod: 'CaveController.restore' },
    res,
    toCave
  );
};
