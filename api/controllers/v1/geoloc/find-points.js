const ErrorService = require('../../../services/ErrorService');
const GeoLocService = require('../../../services/GeoLocService');
const PointService = require('../../../services/PointService');

const CACHE_CONTROL = 'public, max-age=60';

// The markers of the non-deleted points of a viewport, as a JSON array like
// the other map layers (the front tile cache iterates it). The viewport area
// is capped as for GET /geoloc/entrances, so that the response is complete
// rather than truncated: a larger one is refused.
module.exports = async (req, res) => {
  const { southWestBound, northEastBound, errorMessage } =
    GeoLocService.checkAndGetCoordinatesParams(req);
  if (errorMessage !== '') return res.badRequest(errorMessage);

  const bboxError = GeoLocService.validateBoundingBoxArea(
    southWestBound,
    northEastBound,
    { route: 'points', coordinatesRoute: 'pointsCoordinates' }
  );
  if (bboxError) return res.badRequest(bboxError);

  const underground = PointService.readUndergroundFilter(
    req.param('underground')
  );
  if (underground.error) return res.badRequest(underground.error);

  try {
    const markers = await PointService.getPointsMarkers(
      { southWestBound, northEastBound },
      underground.value
    );
    res.set('Cache-Control', CACHE_CONTROL);
    return res.ok(markers);
  } catch (e) {
    return ErrorService.getDefaultErrorHandler(res)(e);
  }
};
