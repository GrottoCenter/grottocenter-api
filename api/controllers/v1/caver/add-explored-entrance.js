const EntrancePracticeService = require('../../../services/EntrancePracticeService');
const parseId = require('../../../utils/parseId');
const RightService = require('../../../services/RightService');

module.exports = async (req, res) => {
  const caverId = req.param('caverId');
  const entranceId = req.param('entranceId');

  const hasAdminRight = RightService.hasGroup(
    req.token?.groups,
    RightService.G.ADMINISTRATOR
  );
  const hasModeratorRight = RightService.hasGroup(
    req.token?.groups,
    RightService.G.MODERATOR
  );

  if (
    !hasAdminRight &&
    !hasModeratorRight &&
    req.token.id !== parseInt(caverId, 10)
  ) {
    return res.forbidden('You can only manage your own explored entrances.');
  }

  for (const [id, entity] of [
    [entranceId, 'Entrance'],
    [caverId, 'Caver'],
  ]) {
    if (parseId(id) === null)
      return res.notFound(`${entity} with id ${id} not found.`);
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
