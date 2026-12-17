/**
 * tokenAuth
 *
 * @module      :: Policy
 * @description :: JSON Web Token authentication. Check if a full 'Authentication' bearer
 *                  token is present in req.token.
 *                  The token is put in req.token & verified by the parseAuthToken()
 *                  middleware in the http.js file
 * @docs        :: http://sailsjs.org/#!documentation/policies
 *
 */
const isPersonalMarkerRequest = require('../utils/isPersonalMarkerRequest');

module.exports = (req, res, next) => {
  if (req.token && req.token.sub === 'Authentication') {
    return next();
  }
  const message =
    'Bearer token not found: you need to be authenticated to perform this action.';
  if (
    isPersonalMarkerRequest(req) ||
    req.options?.action === 'v1/caver/practice'
  ) {
    return res.unauthorized(
      sails.helpers.formatStructuredError(req, message, 'E_UNAUTHORIZED')
    );
  }
  return res.unauthorized(message);
};
