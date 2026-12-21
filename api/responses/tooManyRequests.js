/**
 * 429 (Too Many Requests) Response
 *
 * Usage:
 * return res.tooManyRequests(data);
 * return res.tooManyRequests(data, retryAfterSeconds);
 *
 * Sets the `Retry-After` header when `retryAfterSeconds` is given.
 *
 * @param  {Object | string | undefined} data
 * @param  {number} [retryAfterSeconds]
 */

module.exports = function tooManyRequests(data, retryAfterSeconds) {
  const { req } = this;
  const { res } = this;
  const sails = req._sails; // eslint-disable-line no-underscore-dangle
  const logResponse = sails.helpers.logResponse.with;
  const formatResponseData = sails.helpers.formatResponseData.with;

  const httpCode = 429;
  res.status(httpCode);
  if (retryAfterSeconds > 0) {
    res.set('Retry-After', String(Math.ceil(retryAfterSeconds)));
  }
  logResponse.with({ httpCode, data });
  return res.json(formatResponseData.with({ data }));
};
