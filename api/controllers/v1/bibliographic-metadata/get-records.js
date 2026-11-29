const getRecordsPaginated = require('./get-records-paginated');

/**
 * Bibliographic Metadata Records Controller
 *
 * Deprecated alias of `records-paginated`. It used to return every record of the view
 * in one response, which exhausted the memory of the API: `limit` is now required and
 * the page is capped (see `records-paginated`). Without `limit` it answers 400.
 *
 * @route GET /api/v1/bibliographic-metadata/records
 * @param {number} limit - Required. Maximum number of records to return (1 to 1000)
 * @param {number} [offset=0] - Number of records to skip
 * @param {string} [set] - Optional OAI-PMH set specification to filter records (e.g. 'grottocenter:issue')
 * @param {string} [from] - Optional start date (inclusive, filters on `lastUpdate`) – format: YYYY-MM-DD
 * @param {string} [until] - Optional end date (inclusive, filters on `lastUpdate`) – format: YYYY-MM-DD
 * @param {string} [includeDeleted] - Optional parameter: (default: false) when set to 'true', includes records with metadataStatus = 'deleted'
 * @returns {Object} Same body as `records-paginated`
 */
module.exports = async (req, res) => {
  if (!(parseInt(req.query.limit, 10) > 0)) {
    return res.badRequest({
      message:
        'The limit parameter is required (a positive integer, at most 1000). Use /api/v1/bibliographic-metadata/records-paginated to page through the records.',
    });
  }

  return getRecordsPaginated(req, res);
};
