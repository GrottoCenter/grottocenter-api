const multer = require('multer');
const isMultipartClientError = require('./isMultipartClientError');

const TOO_LARGE_MESSAGE = 'Request body too large for this endpoint.';

/**
 * Parses the multipart body of an upload route into memory, within the route's
 * limits: `req.files[field]` holds the files (multer objects with a `buffer`),
 * `req.body` the text fields.
 *
 * - A declared Content-Length over `maxBytes` is answered 413 without reading
 *   the body; a chunked body is answered 413 as soon as it goes over it.
 * - A multer limit or a malformed body is answered 400.
 * - A client that disconnects mid-upload gets no answer.
 *
 * Raw responses: this also runs outside Sails' router, in tests.
 *
 * @param {object} upload one entry of sails.config.multipartUploads
 * @param {object} req
 * @param {object} res
 * @param {Function} next
 */
const parseMultipartUpload = (upload, req, res, next) => {
  const { field, maxFiles, fileSize, fields, fieldSize, maxBytes } = upload;
  let settled = false;
  const settle = (fn) => {
    if (settled) return undefined;
    settled = true;
    return fn();
  };
  // The connection is closed rather than kept alive: keeping it would mean
  // reading the rest of the body.
  const tooLarge = () =>
    settle(() => {
      sails.log.warn('Rejected multipart body: over', maxBytes, 'bytes');
      res.set('Connection', 'close');
      return res.status(413).json({ message: TOO_LARGE_MESSAGE });
    });

  if (Number(req.headers['content-length']) > maxBytes) return tooLarge();

  const parse = multer({
    storage: multer.memoryStorage(),
    limits: {
      files: maxFiles,
      fileSize,
      fields,
      fieldSize,
      parts: maxFiles + fields,
      fieldArrayIndexLimit: fields,
    },
    // defParamCharset: 'utf8' fixes mojibake for non-ASCII filenames.
    // It only affects the legacy `filename=` parameter in Content-Disposition
    // headers (RFC 2047). Modern browsers using RFC 5987 `filename*=UTF-8''…`
    // are already decoded correctly by busboy regardless of this setting.
    defParamCharset: 'utf8',
    // Counts the bytes read, which a chunked body does not declare. The count
    // is kept on the request itself, which stays piped straight into busboy:
    // once multer rejects a body (an unexpected field, for instance) it
    // unpipes busboy and drains the request, and those drained bytes must
    // still count towards maxBytes.
    streamHandler: (request, busboy) => {
      let received = 0;
      request.on('data', (chunk) => {
        received += chunk.length;
        if (received <= maxBytes || settled) return;
        request.unpipe(busboy);
        busboy.destroy(new Error(TOO_LARGE_MESSAGE));
        tooLarge();
      });
      request.pipe(busboy);
    },
  }).fields([{ name: field, maxCount: maxFiles }]);

  return parse(req, res, (err) =>
    settle(() => {
      if (!err) return next();
      // The client disconnected mid-upload (#1808): there is no one left
      // to answer, and responseTimeLogger already logs it as a 499.
      if (req.socket.destroyed) return undefined;
      // A malformed or truncated multipart body is the client's fault. Left
      // to next(err), it reaches Sails' catch-all as a bare 500 (#1809).
      if (!isMultipartClientError(err)) return next(err);
      sails.log.warn('Rejected multipart body:', err.message);
      return res.status(400).json({
        message: `Malformed multipart body: ${err.message}`,
      });
    })
  );
};

module.exports = parseMultipartUpload;
