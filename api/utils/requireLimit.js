/**
 * Guards the deprecated `/records` and `/identifiers` routes, which only serve a page.
 * `limit` must be a positive integer (`5abc` is not).
 *
 * @param {Object} req - Request
 * @param {Object} res - Response, answered with a 400 when `limit` is not valid
 * @param {string} route - Name of the paginated route to point to (`records`, `identifiers`)
 * @returns {boolean} True when the action can go on; false when the 400 was sent
 */
module.exports = (req, res, route) => {
  const { limit } = req.query;
  if (typeof limit === 'string' && /^\d+$/.test(limit) && Number(limit) > 0) {
    return true;
  }
  res.badRequest({
    message: `The limit parameter is required (a positive integer, at most 1000). Use /api/v1/bibliographic-metadata/${route}-paginated to page through the ${route}.`,
  });
  return false;
};
