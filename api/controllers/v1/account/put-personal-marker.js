const { validate: isUuid } = require('uuid');
const personalMarkerErrorDetails = require('../../../utils/personalMarkerErrorDetails');

const conflictMessages = {
  E_PERSONAL_MARKER_DELETED: 'This personal marker was deleted.',
  E_PERSONAL_MARKER_LIMIT:
    'This account has reached its active personal marker limit.',
  E_PERSONAL_MARKER_RECORD_LIMIT:
    'This account has reached its personal marker record limit.',
  E_PERSONAL_MARKER_UUID_CONFLICT:
    'This personal marker UUID already has different coordinates.',
};

module.exports = async (req, res) => {
  const { id } = req.params;
  const { latitude, longitude } = req.body || {};
  const errorResponse = (message, code) =>
    sails.helpers.formatStructuredError(req, message, code);

  if (!isUuid(id)) {
    return res.badRequest(
      errorResponse('Invalid marker UUID.', 'E_INVALID_PERSONAL_MARKER')
    );
  }
  if (
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  ) {
    return res.badRequest(
      errorResponse('Invalid marker coordinates.', 'E_INVALID_PERSONAL_MARKER')
    );
  }

  try {
    const { marker, created, conflict, unauthorized } =
      await PersonalMarkerService.put(req.token.id, id, {
        latitude,
        longitude,
      });
    if (unauthorized) {
      return res.unauthorized(
        errorResponse('Account no longer exists.', 'E_UNAUTHORIZED')
      );
    }
    if (conflict)
      return res.conflict(errorResponse(conflictMessages[conflict], conflict));
    return res.ok(marker, { statusCode: created ? 201 : 200, logData: false });
  } catch (error) {
    return res.serverError(
      personalMarkerErrorDetails(error, 'Failed to save personal marker.')
    );
  }
};
