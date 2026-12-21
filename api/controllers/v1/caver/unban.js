const RightService = require('../../../services/RightService');

module.exports = async (req, res) => {
  const hasRight = RightService.hasGroup(
    req.token.groups,
    RightService.G.ADMINISTRATOR
  );
  if (!hasRight) {
    return res.forbidden('You are not authorized to unban a caver.');
  }

  const { caverId } = req.params;

  const caver = await TCaver.findOne({ id: caverId });
  if (!caver) {
    return res.notFound(`Caver with id ${caverId} not found.`);
  }

  // Also clears the admin login failure counters, which lifts any temporary
  // login lockout (see AdminLoginProtectionService).
  await TCaver.updateOne({ id: caverId }).set({
    banned: false,
    loginFailedAttempts: 0,
    totpFailedAttempts: 0,
  });

  return res.ok({ banned: false });
};
