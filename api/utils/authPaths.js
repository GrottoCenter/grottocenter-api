const normalizeRoutePath = require('./normalizeRoutePath');

// Auth endpoints that receive credentials and need stricter limits.
// Note: PATCH /api/v1/account is not listed: it is mostly a profile update
// (nickname, language, etc.) and must not share the auth budget for those.
// Only its requests that carry `currentPassword` are credential checks (a
// password or email change); `isAccountCredentialCheck` picks them out, after
// the body is parsed.
const AUTH_PATHS = [
  '/api/v1/login',
  '/api/v1/signup',
  '/api/v1/forgotPassword',
  '/api/v1/account/password',
  '/api/v1/mfa/enroll',
  '/api/v1/mfa/verify',
];

// Compared with the normalised request path: the router ignores case and a
// trailing slash, so a check on `req.path` as written is skipped by `/login/`
// or `/API/v1/login`.
const AUTH_ROUTES = AUTH_PATHS.map(normalizeRoutePath);
const LOGIN_ROUTE = normalizeRoutePath('/api/v1/login');
const ACCOUNT_ROUTE = normalizeRoutePath('/api/v1/account');

module.exports = {
  AUTH_PATHS,
  /** @param {string} requestPath - `req.path` @returns {boolean} */
  isAuthPath: (requestPath) =>
    AUTH_ROUTES.includes(normalizeRoutePath(requestPath)),
  /** @param {string} requestPath - `req.path` @returns {boolean} */
  isLoginPath: (requestPath) => normalizeRoutePath(requestPath) === LOGIN_ROUTE,
  /**
   * Whether a request is an account update that checks the current password,
   * which a token holder could otherwise use to guess it. Needs the parsed body.
   * @param {object} req - `method`, `path` and `body`
   * @returns {boolean}
   */
  isAccountCredentialCheck: (req) =>
    String(req.method).toUpperCase() === 'PATCH' &&
    normalizeRoutePath(req.path) === ACCOUNT_ROUTE &&
    req.body !== null &&
    typeof req.body === 'object' &&
    req.body.currentPassword !== undefined,
};
