const EntrancePracticeService = require('../../../services/EntrancePracticeService');
const parseId = require('../../../utils/parseId');
const RightService = require('../../../services/RightService');

module.exports = async (req, res) => {
  const { entranceId: requestedEntranceId, caverId: requestedCaverId } =
    req.params;
  const entranceId = parseId(requestedEntranceId);
  const caverId = parseId(requestedCaverId);
  if (entranceId === null) {
    return res.notFound(`Entrance with id ${requestedEntranceId} not found.`);
  }
  if (caverId === null) {
    return res.notFound(`Caver with id ${requestedCaverId} not found.`);
  }

  const hasAdminRight = RightService.hasGroup(
    req.token?.groups,
    RightService.G.ADMINISTRATOR
  );
  const hasModeratorRight = RightService.hasGroup(
    req.token?.groups,
    RightService.G.MODERATOR
  );

  if (!hasAdminRight && !hasModeratorRight && req.token.id !== caverId) {
    return res.forbidden('You can only manage your own explored entrances.');
  }

  const { result, entity } = await EntrancePracticeService.mutate({
    entranceId,
    caverId,
    status: EntrancePracticeService.EXPLORED,
    legacy: true,
  });
  if (entity) {
    const id = entity === 'Entrance' ? entranceId : caverId;
    return res.notFound(`${entity} with id ${id} not found.`);
  }
  if (result === EntrancePracticeService.CONFLICT) {
    return res.conflict(
      'Caver is already registered as an explorer of this entrance.'
    );
  }
  return res.ok();
};
