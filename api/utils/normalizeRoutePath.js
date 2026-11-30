/**
 * Canonical form of a request path for comparing it with a route: the router
 * ignores case and a trailing slash, so `/API/v1/login/` reaches the same
 * controller as `/api/v1/login`. A check that compares `req.path` as written
 * is skipped by any of those spellings.
 *
 * Dot segments are left alone on purpose: the router does not resolve them
 * (`/api/v1/./login` is a 404), and the proxy in front of the app already does.
 *
 * Only for matching: never use the result to route or to build a URL.
 * @param {string} requestPath - `req.path`
 * @returns {string} Lower-case path with no trailing slash
 */
module.exports = (requestPath) =>
  String(requestPath || '/')
    .toLowerCase()
    .replace(/\/+$/, '') || '/';
