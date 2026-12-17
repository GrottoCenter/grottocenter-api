const EntrancePracticeService = require('../../../services/EntrancePracticeService');
const parseId = require('../../../utils/parseId');

module.exports = async (req, res) => {
  const error = (message, code) =>
    sails.helpers.formatStructuredError(req, message, code);

  const entranceId = parseId(req.params.entranceId);
  const caverId = parseId(req.params.caverId);
  if (entranceId === null || caverId === null) {
    return res.badRequest(
      error('Invalid entrance or caver ID.', 'E_INVALID_ID')
    );
  }
  if (req.token.id !== caverId) {
    return res.forbidden(
      error('You can only manage your own practice status.', 'E_FORBIDDEN')
    );
  }

  const { GOAL, EXPLORED, NOT_FOUND } = EntrancePracticeService;
  let status = null;
  if (req.method === 'PUT') {
    status = req.body?.status;
    if (status !== GOAL && status !== EXPLORED) {
      return res.badRequest(
        error('Status must be goal or explored.', 'E_INVALID_STATUS')
      );
    }
    if (status === GOAL && !sails.config.custom.entranceGoalsEnabled) {
      return res.serviceUnavailable(
        error(
          'Entrance goals are temporarily unavailable.',
          'E_GOALS_UNAVAILABLE'
        )
      );
    }
  }

  const { result, entity } = await EntrancePracticeService.mutate({
    entranceId,
    caverId,
    status,
  });
  if (result === NOT_FOUND) {
    const id = entity === 'Entrance' ? entranceId : caverId;
    return res.notFound(
      error(`${entity} with id ${id} not found.`, 'E_NOT_FOUND')
    );
  }
  return res.ok();
};
