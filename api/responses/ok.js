/**
 * Successful response with optional body and status override.
 *
 * Usage:
 * return res.ok();
 * return res.ok(data);
 *
 * @param  {Object | string | undefined} data
 * @param  {{statusCode?: number, logData?: boolean}} options
 */

module.exports = async function sendOK(data, options = {}) {
  const { req } = this;
  const { res } = this;
  const sails = req._sails; // eslint-disable-line no-underscore-dangle
  const formatResponseData = sails.helpers.formatResponseData.with;
  const logResponse = sails.helpers.logResponse.with;

  const { statusCode: httpCode = data ? 200 : 204, logData = true } = options;
  res.status(httpCode);

  logResponse.with({ httpCode, data: logData ? data : undefined });
  return res.json(formatResponseData.with({ data }));
};
