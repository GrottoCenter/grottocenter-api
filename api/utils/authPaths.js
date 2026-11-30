const normalizeRoutePath = require('./normalizeRoutePath');

// Auth endpoints that receive credentials and need stricter limits.
// Note: PATCH /api/v1/account is intentionally excluded — while it can accept
// a password field, it is primarily a general profile-update endpoint (nickname,
// email, language, etc.) that requires an existing valid token. The dedicated
// password-change route (/api/v1/account/password) is the one exposed to
// unauthenticated reset flows and is covered here.
const AUTH_PATHS = [
  '/api/v1/login',
  '/api/v1/signup',
  '/api/v1/forgotPassword',
  '/api/v1/account/password',
  '/api/v1/mfa/enroll',
  '/api/v1/mfa/verify',
];

// Compared with the normalised request path: the router ignores case and a
// trailing slash and resolves dot segments, so a check on `req.path` as
// written is skipped by `/login/`, `/API/v1/login` or `/api/v1/./login`.
const AUTH_ROUTES = AUTH_PATHS.map(normalizeRoutePath);
const LOGIN_ROUTE = normalizeRoutePath('/api/v1/login');

module.exports = {
  AUTH_PATHS,
  /** @param {string} requestPath - `req.path` @returns {boolean} */
  isAuthPath: (requestPath) =>
    AUTH_ROUTES.includes(normalizeRoutePath(requestPath)),
  /** @param {string} requestPath - `req.path` @returns {boolean} */
  isLoginPath: (requestPath) => normalizeRoutePath(requestPath) === LOGIN_ROUTE,
};
