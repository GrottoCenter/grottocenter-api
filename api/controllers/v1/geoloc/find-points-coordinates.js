const ErrorService = require('../../../services/ErrorService');
const GeoLocService = require('../../../services/GeoLocService');
const PointService = require('../../../services/PointService');

// The points are few and change rarely: a short shared cache keeps the map
// fresh after an edit. The filters are query parameters, so each combination
// is a distinct cache entry.
const CACHE_CONTROL = 'public, max-age=60';

// Compact coordinates of the non-deleted points with coordinates, for
// client-side clustering: [longitude, latitude, underground].
module.exports = async (req, res) => {
  const { southWestBound, northEastBound, errorMessage } =
    GeoLocService.checkAndGetCoordinatesParams(req);
  if (errorMessage !== '') return res.badRequest(errorMessage);

  const underground = PointService.readUndergroundFilter(
    req.param('underground')
  );
  if (underground.error) return res.badRequest(underground.error);

  try {
    const coordinates = await PointService.getPointsCoordinates(
      { southWestBound, northEastBound },
      underground.value
    );
    res.set('Cache-Control', CACHE_CONTROL);
    return res.ok(coordinates);
  } catch (e) {
    return ErrorService.getDefaultErrorHandler(res)(e);
  }
};
