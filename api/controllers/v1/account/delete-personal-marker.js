const { validate: isUuid } = require('uuid');
const personalMarkerErrorDetails = require('../../../utils/personalMarkerErrorDetails');

module.exports = async (req, res) => {
  const { id } = req.params;
  const errorResponse = (message, code) =>
    sails.helpers.formatStructuredError(req, message, code);

  if (!isUuid(id)) {
    return res.badRequest(
      errorResponse('Invalid marker UUID.', 'E_INVALID_PERSONAL_MARKER')
    );
  }
  try {
    const { recorded, unauthorized } = await PersonalMarkerService.remove(
      req.token.id,
      id
    );
    if (unauthorized) {
      return res.unauthorized(
        errorResponse('Account no longer exists.', 'E_UNAUTHORIZED')
      );
    }
    if (!recorded) {
      return res.conflict(
        errorResponse(
          'This account has reached its personal marker record limit. The deletion was not recorded.',
          'E_PERSONAL_MARKER_RECORD_LIMIT'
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
