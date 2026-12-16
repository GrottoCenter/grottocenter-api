const ControllerService = require('../../../services/ControllerService');
const RegionSearchService = require('../../../services/RegionSearchService');

module.exports = async (req, res) => {
  const query = req.param('query') ?? '';
  if (typeof query !== 'string') {
    return res.badRequest('Search query must be a string');
  }

  const requestedLimit = parseInt(req.param('limit', 10), 10);
  const limit = Number.isNaN(requestedLimit)
    ? 10
    : Math.min(Math.max(requestedLimit, 1), 100);
  // Keep the bound PostgreSQL OFFSET within JavaScript's safe integer range.
  const offset = Math.min(
    Math.max(parseInt(req.param('offset', 0), 10) || 0, 0),
    Number.MAX_SAFE_INTEGER
  );
  const params = {
    controllerMethod: 'TRegionController.findByName',
    searchedItem: `Country or region matching ${query}`,
  };

  try {
    const result = await RegionSearchService.search(query, { limit, offset });
    return ControllerService.treat(req, null, result, params, res);
  } catch (error) {
    return res.serverError(error);
  }
};
