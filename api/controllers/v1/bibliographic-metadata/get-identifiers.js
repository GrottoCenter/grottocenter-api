const getIdentifiersPaginated = require('./get-identifiers-paginated');

/**
 * Bibliographic Metadata Identifiers Controller
 *
 * Deprecated alias of `identifiers-paginated`. It used to return every identifier of
 * the view in one response, which exhausted the memory of the API: `limit` is now
 * required and the page is capped (see `identifiers-paginated`). Without `limit` it
 * answers 400.
 *
 * @route GET /api/v1/bibliographic-metadata/identifiers
 * @param {number} limit - Required. Maximum number of identifiers to return (1 to 1000)
 * @param {number} [offset=0] - Number of identifiers to skip
 * @param {string} [set] - Optional OAI-PMH set specification to filter records (e.g. 'grottocenter:issue')
 * @param {string} [from] - Optional start date (inclusive, filters on `lastUpdate`) – format: YYYY-MM-DD
 * @param {string} [until] - Optional end date (inclusive, filters on `lastUpdate`) – format: YYYY-MM-DD
 * @param {string} [includeDeleted] - Optional parameter: (default: false) when set to 'true', includes records with metadataStatus = 'deleted'
 * @returns {Object} Same body as `identifiers-paginated`
 */
module.exports = async (req, res) =>
  parseInt(req.query.limit, 10) > 0
    ? getIdentifiersPaginated(req, res)
    : res.badRequest({
        message:
          'The limit parameter is required (a positive integer, at most 1000). Use /api/v1/bibliographic-metadata/identifiers-paginated to page through the identifiers.',
      });
