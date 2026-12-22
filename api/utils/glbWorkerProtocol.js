const HOST_FAILURE = 1;
const INVALID_MODEL = 2;
const TEXTURE_SKIPPED = 'GLB_POSTER_TEXTURE_SKIPPED';

// Some dependencies load native code or WASM on first use.
const HOST_ERRORS = new Set([
  'EMFILE',
  'ENFILE',
  'ENOMEM',
  'ERR_ACCESS_DENIED',
  'MODULE_NOT_FOUND',
  'ERR_MODULE_NOT_FOUND',
]);

const workerExitCode = (error) =>
  HOST_ERRORS.has(error.code) ? HOST_FAILURE : INVALID_MODEL;

module.exports = {
  HOST_FAILURE,
  INVALID_MODEL,
  TEXTURE_SKIPPED,
  workerExitCode,
};
