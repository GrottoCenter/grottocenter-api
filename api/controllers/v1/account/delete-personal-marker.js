const { validate: isUuid } = require('uuid');

module.exports = async (req, res) => {
  const { id } = req.params;
  if (!isUuid(id)) {
    return res.badRequest(
      sails.helpers.formatStructuredError(
        req,
        'Invalid marker UUID.',
        'E_INVALID_PERSONAL_MARKER'
      )
    );
  }
  try {
    await PersonalMarkerService.remove(req.token.id, id);
    return res.ok();
  } catch (error) {
    return res.serverError({ code: error.code });
  }
};
