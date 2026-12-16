/**
 * validateId
 *
 * @module      :: Policy
 * @description :: Validates that all integer ID parameters in the route are
 *                 positive integers within PostgreSQL's 32-bit integer range.
 *                 Prevents database adapter errors from out-of-range values.
 * @docs        :: http://sailsjs.org/#!documentation/policies
 *
 */
const parseId = require('../utils/parseId');

module.exports = (req, res, next) => {
  // Validate all route params that look like IDs
  const params = req.params || {};
  const action = req.options && req.options.action ? req.options.action : '';
  const isCountryOrRegionRoute =
    action.startsWith('v1/country/') || action.startsWith('v1/region/');

  const idParams = Object.entries(params).filter(([k]) => {
    if (k === 'countryId' || k === 'regionId') return false;
    if (k === 'id' && isCountryOrRegionRoute) return false;
    return k === 'id' || k.endsWith('Id');
  });

  for (const [, value] of idParams) {
    if (parseId(value) === null) {
      return res.notFound(`Invalid ID: ${value}`);
    }
  }

  // Fallback: also check req.param('id') for query-based IDs
  if (idParams.length === 0) {
    const id = req.param('id');
    if (id !== undefined && !isCountryOrRegionRoute && parseId(id) === null) {
      return res.notFound(`Invalid ID: ${id}`);
    }
  }

  return next();
};
