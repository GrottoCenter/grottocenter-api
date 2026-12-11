const { validate: isUuid } = require('uuid');
const personalMarkerErrorDetails = require('../../../utils/personalMarkerErrorDetails');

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
    const recorded = await PersonalMarkerService.remove(req.token.id, id);
    if (!recorded) {
      return res.conflict(
        sails.helpers.formatStructuredError(
          req,
          'This account has reached its personal marker limit. The deletion was not recorded.',
          'E_PERSONAL_MARKER_LIMIT'
        )
      );
    }
    return res.ok();
  } catch (error) {
    return res.serverError(
      personalMarkerErrorDetails(error, 'Failed to delete personal marker.')
    );
  }
};
