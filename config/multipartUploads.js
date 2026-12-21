/**
 * Multipart uploads
 * (sails.config.multipartUploads)
 *
 * Limits of the actions that accept files, keyed by action. Only these
 * actions parse a multipart body: the `parseMultipart` policy, listed after
 * `tokenAuth` for each of them in config/policies.js, reads it into memory
 * once the caller is authenticated. Any other route leaves a multipart body
 * unread (see `bodyParser` in config/http.js).
 *
 * - `field`: the form field carrying the files; any other file field is a 400
 * - `maxFiles`: files per request
 * - `fileSize`: bytes per file
 * - `fields`: text fields per request (also the highest array index allowed
 *   in a field name, such as `newFilesMetadata[12][fileName]`)
 * - `fieldSize`: bytes per text field
 * - `maxBytes`: bytes for the whole body. A declared Content-Length over it
 *   is answered 413 before anything is read, and so is a chunked body once it
 *   goes over it.
 */
const {
  MAX_FILE_SIZE_BYTES,
} = require('../api/services/observation-import/limits');

const MB = 1024 * 1024;

// AvatarService.MAX_AVATAR_BYTES, checked by the avatar route tests
const AVATAR_FILE_SIZE = 5 * MB;
const avatar = {
  field: 'file',
  maxFiles: 1,
  fileSize: AVATAR_FILE_SIZE,
  fields: 10,
  fieldSize: 64 * 1024,
  maxBytes: AVATAR_FILE_SIZE + MB,
};

// Up to 90 files have been added to a document at once. Since 2021, files
// of 100 MB or less sent within one minute have totalled over 300 MB only 3
// times; a larger upload can be split into two saves.
const document = {
  field: 'files',
  maxFiles: 100,
  fileSize: 100 * MB,
  fields: 5000,
  fieldSize: MB,
  maxBytes: 300 * MB,
};

// The data file and its JSON `profile`. The import controller answers a file
// over MAX_FILE_SIZE_BYTES with IMPORT_FILE_TOO_LARGE; the body may carry
// 2 MB more for the profile and the multipart framing. The file limit equals
// the body limit: a file cannot reach it before the body goes over maxBytes,
// so a file too large for the controller check gets the 413, not multer's 400.
const OBSERVATION_BODY_SIZE = MAX_FILE_SIZE_BYTES + 2 * MB;
const observationImport = {
  field: 'file',
  maxFiles: 1,
  fileSize: OBSERVATION_BODY_SIZE,
  fields: 10,
  fieldSize: MB,
  maxBytes: OBSERVATION_BODY_SIZE,
};

module.exports.multipartUploads = {
  'v1/account/update-avatar': avatar,
  'v1/organization/update-avatar': { ...avatar },
  'v1/document/create': document,
  'v1/document/update': { ...document },
  'v1/observation/import': observationImport,
};
