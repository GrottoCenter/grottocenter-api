const path = require('path');

/**
 * Canonical form of a request path for comparing it with a route: the router
 * ignores case and a trailing slash, and resolves `.` and `..` segments, so
 * `/API/v1/login/`, `/api/v1/./login` and `/api/v1/x/../login` all reach
 * `/api/v1/login`. A check that compares `req.path` as written is skipped by
 * any of those spellings.
 *
 * Only for matching: never use the result to route or to build a URL.
 * @param {string} requestPath - `req.path`
 * @returns {string} Lower-case path, dot segments resolved, no trailing slash
 */
module.exports = (requestPath) =>
  path.posix
    .normalize(String(requestPath || '/'))
    .toLowerCase()
    .replace(/\/+$/, '') || '/';
