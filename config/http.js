/**
 * HTTP Server Settings
 * (sails.config.http)
 *
 * Configuration for the underlying HTTP server in Sails.
 * Only applies to HTTP requests (not WebSockets)
 *
 * For more information on configuration, check out:
 * http://sailsjs.org/#/documentation/reference/sails.config/sails.config.http.html
 */
const { v7: uuidv7, validate: isUuid, version: uuidVersion } = require('uuid');
const multer = require('multer');
const responseTime = require('response-time');
const path = require('path');
const fs = require('fs');
const rateLimiter = require('./rateLimit/rateLimiter');
const { EXPOSED_RESPONSE_HEADERS_VALUE } = require('./constants/cors');
const { version: packageVersion } = require('../package.json');
const TokenService = require('../api/services/TokenService');
const RightService = require('../api/services/RightService');
const logger = require('../api/utils/logger');
const { cancelLeasedQueries } = require('../api/utils/guardPgPool');
const { normalizeClientIp } = require('../api/utils/clientIp');
const sanitize = require('../api/utils/sanitize');
const isPersonalMarkerRequest = require('../api/utils/isPersonalMarkerRequest');
const accessLogEntry = require('../api/utils/accessLogEntry');
const { toScrubSafeJson } = require('../api/utils/redactLogArgs');
const isMultipartClientError = require('../api/utils/isMultipartClientError');
const normalizeRoutePath = require('../api/utils/normalizeRoutePath');
const { isAuthPath, isLoginPath } = require('../api/utils/authPaths');

// Maximum body size for auth endpoints (1 KB).
// Checked against the actual parsed body after the body parser runs,
// so it cannot be bypassed via chunked transfer encoding or a spoofed
// Content-Length header.
const AUTH_BODY_LIMIT = 1024;

// The bibliographic search is public and its cost grows with the size of the
// query tree (#2058). Real queries are a few hundred bytes (the Z39.50 server
// is the only client); the default 1 MB parser limit would let one request
// carry thousands of terms.
const SEARCH_PATH = '/api/v1/bibliographic-metadata/search';
const SEARCH_BODY_LIMIT = 16 * 1024;
// The router ignores case and a trailing slash, so the limit must too
const isSearchPost = (req) =>
  req.method === 'POST' && normalizeRoutePath(req.path) === SEARCH_PATH;
const searchBodyTooLarge = (res) =>
  res
    .status(413)
    .json({ message: 'Request body too large for this endpoint.' });

module.exports.http = {
  /** **************************************************************************
   *                                                                           *
   * Express middleware to use for every Sails request. To add custom          *
   * middleware to the mix, add a function to the middleware config object and *
   * add its key to the "order" array. The $custom key is reserved for         *
   * backwards-compatibility with Sails v0.9.x apps that use the               *
   * `customMiddleware` config option.                                         *
   *                                                                           *
   *************************************************************************** */

  middleware: {
    // Requests limiter configuration
    generalRateLimit: rateLimiter.generalRateLimit,
    geolocRateLimit: rateLimiter.geolocRateLimit,
    deleteRateLimit: rateLimiter.deleteRateLimit,

    // Stricter rate limiter for auth endpoints only.
    // Wraps the express-rate-limit instance so it only fires on auth paths.
    authRateLimit(req, res, next) {
      if (isAuthPath(req.path)) {
        return rateLimiter.authRateLimit(req, res, next);
      }
      return next();
    },

    /** *************************************************************************
     *                                                                          *
     * The order in which middleware should be run for HTTP requests.           *
     * (This Sails app's routes are handled by the "router" middleware below.)  *
     *                                                                          *
     ************************************************************************** */

    order: [
      'traceId',
      // Right after traceId, before anything that can answer on its own (an
      // OPTIONS preflight, a 401 token rejection, a 429): its listeners then
      // see every response, and `req.token` is read only once it is sent.
      'responseTimeLogger',
      'corsHeaders',
      'securityHeaders',
      'parseAuthToken',
      'generalRateLimit',
      'geolocRateLimit',
      'deleteRateLimit',
      'authRateLimit',
      'requestLogger',
      'fileMiddleware',
      'searchContentLengthLimit',
      'bodyParser',
      'authBodyLimit',
      'searchBodyLimit',
      'adminAuthRateLimit',
      'compress',
      'poweredBy',
      'addPackageVersionHeader',
      'localUploads',
      'router',
      'www',
    ],

    /** **************************************************************************
     *                                                                           *
     * Example custom middleware; logs each request to the console.              *
     *                                                                           *
     *************************************************************************** */

    traceId(req, res, next) {
      // The API always generates its own id, so concurrent requests of a
      // client that reuses one X-Trace-Id stay told apart. A client id is kept
      // in front of it as `<client>.<generated>`. Only a UUID is kept: the
      // value ends up in the logs and in reference_id. The nil and max UUIDs
      // (versions 0 and 15) carry no information; lower-casing keeps one
      // client under one prefix.
      const sent = req.get('X-Trace-Id');
      const generated = uuidv7();
      const traceId =
        isUuid(sent) && ![0, 15].includes(uuidVersion(sent))
          ? `${sent.toLowerCase()}.${generated}`
          : generated;
      req.traceId = traceId;
      res.set('X-Trace-Id', traceId);
      logger.run(traceId, next);
    },

    // Ensure CORS headers are present on every response, including
    // preflight OPTIONS requests that Sails' built-in CORS may not cover.
    corsHeaders(req, res, next) {
      res.set('Access-Control-Allow-Origin', '*');
      res.set(
        'Access-Control-Allow-Headers',
        'content-type, authorization, x-trace-id'
      );
      res.set('Access-Control-Expose-Headers', EXPOSED_RESPONSE_HEADERS_VALUE);
      res.set(
        'Access-Control-Allow-Methods',
        'GET, POST, PUT, PATCH, DELETE, OPTIONS'
      );

      if (req.method === 'OPTIONS') {
        return res.sendStatus(200);
      }
      return next();
    },

    // TODO: when various API versions are used (v1, v2 etc.), this needs to be changed.
    addPackageVersionHeader(req, res, next) {
      res.set('X-Api-Version', packageVersion);
      return next();
    },

    poweredBy(req, res, next) {
      res.removeHeader('x-powered-by');
      return next();
    },

    // Security headers: HSTS, X-Content-Type-Options, X-Frame-Options,
    // X-Robots-Tag
    securityHeaders(req, res, next) {
      // HSTS: instruct browsers to always use HTTPS (1 year, include subdomains)
      res.set(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains'
      );
      // Prevent MIME-type sniffing
      res.set('X-Content-Type-Options', 'nosniff');
      // Prevent clickjacking — API responses should never be framed
      res.set('X-Frame-Options', 'DENY');
      // Hygiene, not a privacy control: only crawlers that comply obey it (#1763)
      res.set('X-Robots-Tag', 'noindex, nofollow');
      return next();
    },

    // Rejects an oversized search before it is buffered and parsed, when the
    // client declares its size.
    searchContentLengthLimit(req, res, next) {
      if (!isSearchPost(req)) return next();
      if (Number(req.headers['content-length']) > SEARCH_BODY_LIMIT) {
        return searchBodyTooLarge(res);
      }
      return next();
    },

    // Same limit on the parsed payload, which a chunked body (no
    // Content-Length) gets past the check above.
    searchBodyLimit(req, res, next) {
      if (!isSearchPost(req)) return next();
      const bodySize = Buffer.byteLength(
        JSON.stringify(req.body) || '',
        'utf8'
      );
      return bodySize > SEARCH_BODY_LIMIT ? searchBodyTooLarge(res) : next();
    },

    // Stricter body size limit for auth endpoints (1 KB max).
    // Runs after the body parser so it checks the actual parsed payload size,
    // not the client-supplied Content-Length header (immune to chunked bypass).
    authBodyLimit(req, res, next) {
      if (!isAuthPath(req.path)) {
        return next();
      }
      const bodySize = Buffer.byteLength(
        JSON.stringify(req.body) || '',
        'utf8'
      );
      if (bodySize > AUTH_BODY_LIMIT) {
        return res.status(413).json({
          message: 'Request body too large for this endpoint.',
        });
      }
      return next();
    },

    // Stricter rate limiter for admin-targeted login attempts.
    // Runs after bodyParser (needs req.body.email) and before router.
    // Only applies to POST /api/v1/login. Looks up the email in the database
    // to determine if the target account belongs to the Administrator group.
    // If admin, applies the stricter adminAuthRateLimit (5 req / 15 min / IP).
    // If not admin or email doesn't exist, skips (lets authRateLimit handle it).
    //
    // Note: the general authRateLimit (10 req / 15 min) runs earlier in the
    // middleware chain, so a flood of requests is already bounded before this
    // DB lookup executes. The DB query here is therefore limited to at most
    // 10 requests per 15 minutes per IP in production.
    //
    // Known trade-off: when the 5-request admin limit is exhausted, the 429
    // response is returned before the login controller's constantDelay()
    // executes, making rate-limited responses measurably faster. This creates
    // a minor timing oracle that could allow an attacker to distinguish admin
    // emails after 5 probes per IP window. This is accepted because:
    // (a) the attacker must already exhaust the auth rate limit to observe it,
    // (b) the information leaked is limited to "this email belongs to an admin",
    // (c) adding an artificial delay here would complicate middleware flow for
    //     marginal security gain given the existing rate-limit protection.
    adminAuthRateLimit(req, res, next) {
      // Only apply to POST /api/v1/login
      if (req.method.toUpperCase() !== 'POST' || !isLoginPath(req.path)) {
        return next();
      }

      const { email } = req.body || {};
      // Leave missing or non-string emails to the login controller.
      if (typeof email !== 'string' || !email) {
        return next();
      }

      // Look up the account to determine if it's an admin.
      // The result is stashed in req.adminCaver so the login controller
      // can reuse it for failure tracking without a redundant DB query.
      return TCaver.findOne({ mail: email.toLowerCase() })
        .populate('groups')
        .then((caver) => {
          if (
            !caver ||
            !RightService.hasGroup(caver.groups, RightService.G.ADMINISTRATOR)
          ) {
            // Not an admin or account doesn't exist — skip admin rate limit
            return next();
          }

          // Stash for downstream use in the login controller
          req.adminCaver = caver;

          // Admin account — apply stricter rate limit
          return rateLimiter.adminAuthRateLimit(req, res, next);
        })
        .catch((err) => {
          // DB lookup failed — skip admin rate limit gracefully
          sails.log.error(
            'adminAuthRateLimit: DB lookup failed, skipping:',
            err.message
          );
          return next();
        });
    },

    // If a bearer token is present & valid, put it in req.token.
    // Reject revoked tokens and tokens missing iat. Marker routes use tokenAuth
    // to return the structured 401.
    parseAuthToken: (req, res, next) => {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return next();
      }

      // These routes let tokenAuth format every authentication failure.
      const structuredUnauthorized =
        isPersonalMarkerRequest(req) ||
        /^\/api\/v1\/entrances\/[^/]+\/cavers\/[^/]+\/practice\/?$/i.test(
          req.path
        );

      const token = authHeader.substring(7, authHeader.length);

      if (!token) {
        return next();
      }

      return TokenService.verify(token, (err, responseToken) => {
        if (err) {
          sails.log.warn('Token verification failed:', err.message);
          return next();
        }

        if (!responseToken.iat) {
          sails.log.warn('Token missing iat claim');
          if (structuredUnauthorized) return next();
          res.status(401);
          return res.json({ message: 'Token missing iat claim.' });
        }

        if (
          sails.services.blacklistservice.isRevoked(
            responseToken.id,
            responseToken.iat
          )
        ) {
          sails.log.info('Token revoked for user', responseToken.id);
          if (structuredUnauthorized) return next();
          res.status(401);
          return res.json({ message: 'Token has been revoked.' });
        }

        // Only full 'Authentication' tokens authenticate a request. The
        // restricted MFA enrollment token carries the admin's groups, so it is
        // kept apart for the mfaEnrollmentAuth policy alone. Any other subject
        // is treated as anonymous.
        if (responseToken.sub === 'MfaEnrollment') {
          req.mfaEnrollmentToken = responseToken;
          return next();
        }
        if (responseToken.sub !== 'Authentication') {
          sails.log.warn(
            'Token with unexpected subject ignored:',
            JSON.stringify({ id: responseToken.id, sub: responseToken.sub })
          );
          return next();
        }

        const groupNames = (responseToken.groups || []).map((g) => g.name);
        sails.log.info(
          'Authenticated user:',
          JSON.stringify({
            id: responseToken.id,
            nickname: responseToken.nickname,
            groups: groupNames,
          })
        );
        req.token = responseToken;
        return next();
      });
    },

    /** *************************************************************************
     *                                                                          *
     * The body parser that will handle incoming multipart HTTP requests.       *
     *                                                                          *
     * https://sailsjs.com/config/http#?customizing-the-body-parser             *
     *                                                                          *
     ************************************************************************** */

    // bodyParser: (function _configureBodyParser(){
    //   var skipper = require('skipper');
    //   var middlewareFn = skipper({ strict: true });
    //   return middlewareFn;
    // })(),

    // eslint-disable-next-line func-names
    fileMiddleware: (function () {
      const inMemoryStorage = multer.memoryStorage();
      // File size is 100 Mo (Mb)
      //
      // defParamCharset: 'utf8' fixes mojibake for non-ASCII filenames.
      // It only affects the legacy `filename=` parameter in Content-Disposition
      // headers (RFC 2047). Modern browsers using RFC 5987 `filename*=UTF-8''…`
      // are already decoded correctly by busboy regardless of this setting.
      const upload = multer({
        storage: inMemoryStorage,
        limits: { fileSize: 100 * 1024 * 1024 },
        defParamCharset: 'utf8',
      });
      const parseFiles = upload.fields([
        { name: 'files' },
        { name: 'file', maxCount: 1 },
      ]);
      // A malformed or truncated multipart body is the client's fault. Left
      // to next(err), it reaches Sails' catch-all as a bare 500 (#1809).
      // res.badRequest is not attached yet: Sails adds it in the router.
      return (req, res, next) =>
        parseFiles(req, res, (err) => {
          if (!err) return next();
          // The client disconnected mid-upload (#1808): there is no one left
          // to answer, and responseTimeLogger already logs it as a 499.
          if (req.socket.destroyed) return undefined;
          if (!isMultipartClientError(err)) return next(err);
          sails.log.warn('Rejected multipart body:', err.message);
          return res.status(400).json({
            message: `Malformed multipart body: ${err.message}`,
          });
        });
    })(),

    // Logs each request to the console.
    //
    // Legacy: the `Access ::` line written by responseTimeLogger supersedes
    // `Client data:`, which conflates Origin with Referer and logs 'unknown' for
    // a missing header (#1788). Both lines are kept until the log consumers
    // read `Access ::`.
    requestLogger(req, res, next) {
      sails.log.info('Req ::', req.method, req.url);
      sails.log.info(
        'Client data:',
        JSON.stringify({
          ip: normalizeClientIp(req.ip),
          rawIp: req.ip || req.headers['x-forwarded-for'],
          userAgent: req.headers['user-agent'],
          origin: req.headers.origin || req.headers.referer || 'unknown',
        })
      );
      return next();
    },

    // Logs each request response to the console (with status and time)
    responseTimeLogger(req, res, next) {
      const { traceId } = req;
      const startedAt = Date.now();

      // One structured line per request, client data and outcome together, so
      // log consumers need no join by trace ID (#1788). Not plain
      // JSON.stringify: the log redaction would corrupt it (see
      // toScrubSafeJson).
      const logAccess = (status) =>
        sails.log.info(
          'Access ::',
          toScrubSafeJson(
            accessLogEntry(req, { status, durationMs: Date.now() - startedAt })
          )
        );

      // The pool guard records here the connections this request leases, so
      // an abort can cancel their queries (#1849). Reads only: a write cut
      // between two statements outside a transaction would be left half done.
      const store = logger.getStore();
      if (store && ['GET', 'HEAD'].includes(req.method)) {
        store.pgLeases = new Set();
      }

      // Aborts handling
      res.on('close', () => {
        // Normal completion also emits 'close', right after 'finish'.
        if (res.writableEnded) return;

        const leases = store && store.pgLeases;
        const logAbort = (cancelled) =>
          logger.run(traceId, () => {
            // 499 is not a real HTTP status, it is the nginx convention for
            // "client closed request". Reusing it here lets these lines be
            // correlated with the proxy's access log.
            sails.log.info(
              'Res :: (client aborted)',
              req.method,
              req.url,
              499,
              `${Date.now() - startedAt}ms`,
              ...(cancelled ? [`(${cancelled} backend(s) cancelled)`] : [])
            );
            logAccess(499);
          });

        if (!leases) {
          logAbort(0);
          return;
        }
        // The cancelled query, or a connection refused from now on, fails
        // with 57014 in the request's own context; what it logs on its way out
        // is no server error.
        store.cancelledOnAbort = true;
        cancelLeasedQueries(
          leases,
          sails.getDatastore().manager.pool,
          sails.log
        ).then(logAbort);
      });

      // 'finish' only fires when the response was fully handed off.
      res.on('finish', () => {
        logger.run(traceId, () => {
          const logLevel = res.statusCode >= 500 ? 'error' : 'info';
          sails.log[logLevel](
            'Res ::',
            req.method,
            req.url,
            res.statusCode,
            res.get('X-Response-Time')
          );
          logAccess(res.statusCode);

          if (res.statusCode >= 500 && !isPersonalMarkerRequest(req)) {
            sails.log.error(
              'Request data:',
              JSON.stringify({
                body: sanitize(req.body),
                params: sanitize(req.params),
                query: sanitize(req.query),
              })
            );
          }
        });
      });
      responseTime()(req, res, next);
    },

    // Serve locally stored uploads in dev mode (when AZURE_KEY is not set).
    // Maps /local-uploads/* to the .local-uploads/ directory at the project root.
    // In production this middleware is a no-op since files are served from Azure.
    localUploads: process.env.AZURE_KEY
      ? (req, res, next) => next()
      : (req, res, next) => {
          const LOCAL_PREFIX = '/local-uploads/';
          if (!req.url.startsWith(LOCAL_PREFIX)) {
            return next();
          }
          const relativePath = req.url.slice(LOCAL_PREFIX.length);
          const filePath = path.resolve(
            __dirname,
            '../.local-uploads',
            relativePath
          );
          // Prevent path traversal (trailing separator avoids matching siblings
          // like '.local-uploads-x')
          const uploadsRoot =
            path.resolve(__dirname, '../.local-uploads') + path.sep;
          if (!filePath.startsWith(uploadsRoot)) {
            return res.sendStatus(403);
          }
          if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
            return res.sendStatus(404);
          }
          res.set('X-Local-Storage', 'true');
          return res.sendFile(filePath);
        },
  },

  /** *************************************************************************
   *                                                                          *
   * The number of seconds to cache flat files on disk being served by        *
   * Express static middleware (by default, these files are in `.tmp/public`) *
   *                                                                          *
   * The HTTP static cache is only active in a 'production' environment,      *
   * since that's the only time Express will cache flat-files.                *
   *                                                                          *
   ************************************************************************** */

  // cache: 31557600000
};
