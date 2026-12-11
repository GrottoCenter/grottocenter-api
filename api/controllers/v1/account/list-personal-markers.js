const personalMarkerErrorDetails = require('../../../utils/personalMarkerErrorDetails');

module.exports = async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const markers = await PersonalMarkerService.list(req.token.id);
    return res.ok(markers, { logData: false });
  } catch (error) {
    return res.serverError(
      personalMarkerErrorDetails(error, 'Failed to list personal markers.')
    );
  }
};
