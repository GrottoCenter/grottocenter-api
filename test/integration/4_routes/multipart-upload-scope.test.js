const http = require('http');
const supertest = require('supertest');
const should = require('should');
const AuthTokenService = require('../AuthTokenService');
const {
  MAX_FILE_SIZE_BYTES,
} = require('../../../api/services/observation-import/limits');

// Multipart bodies are parsed only by the routes that accept files, after
// authentication, and within each route's limits (sails.config.multipartUploads).
const BOUNDARY = 'x';
const MULTIPART = `multipart/form-data; boundary=${BOUNDARY}`;
const FILE_PART_HEADER = (field, filename) =>
  `--${BOUNDARY}\r\n` +
  `Content-Disposition: form-data; name="${field}"; filename="${filename}"\r\n` +
  'Content-Type: application/octet-stream\r\n\r\n';
const FIELD_PART = (name, value) =>
  `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
const CLOSING = `--${BOUNDARY}--\r\n`;
const ECHO_ROUTE = 'POST /api/v1/test-multipart-echo';

// Beyond this, the server is waiting for the body it was promised.
const RESPONSE_DEADLINE = 3000;

/**
 * Sends the headers and the first bytes of a multipart body, and resolves with
 * the response the server sends before the rest of the body.
 * @param {number} port
 * @param {object} options
 * @param {string} options.method
 * @param {string} options.path
 * @param {string} [options.token]
 * @param {number} [options.contentLength] declared length; chunked when omitted
 * @param {Function} [options.write] (req) => void, writes the body; by default
 *   only the first part header is sent
 * @returns {Promise<{status: number, body: object}>}
 */
const sendMultipart = (port, { method, path, token, contentLength, write }) =>
  new Promise((resolve, reject) => {
    const headers = { 'Content-Type': MULTIPART, Accept: 'application/json' };
    if (contentLength !== undefined) headers['Content-Length'] = contentLength;
    if (token) headers.Authorization = token;
    const req = http.request({ port, method, path, headers });
    const timer = setTimeout(() => {
      req.destroy();
      reject(new Error('No response while the body was still pending'));
    }, RESPONSE_DEADLINE);
    // The server closes the connection once it has answered.
    req.on('error', () => {});
    req.on('response', (res) => {
      clearTimeout(timer);
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        text += chunk;
      });
      res.on('end', () => {
        req.destroy();
        resolve({ status: res.statusCode, body: text ? JSON.parse(text) : {} });
      });
    });
    if (write) write(req);
    else req.write(FILE_PART_HEADER('files', 'a.bin'));
  });

describe('Multipart upload scope', () => {
  let port;
  let userToken;

  before(async () => {
    userToken = await AuthTokenService.getRawBearerUserToken();
    // The server Sails listens with (see test/bootstrap.test.js)
    ({ port } = sails.hooks.http.server.address());
  });

  describe('outside the upload routes', () => {
    before(() => {
      sails.router.bind(ECHO_ROUTE, (req, res) =>
        res.json({ files: req.files ?? null, body: req.body ?? null })
      );
    });

    after(() => {
      sails.router.unbind({
        path: '/api/v1/test-multipart-echo',
        verb: 'post',
      });
    });

    it('answers an unknown path without reading a large body', async () => {
      const res = await sendMultipart(port, {
        method: 'POST',
        path: '/api/v1/does-not-exist',
        contentLength: 200 * 1024 * 1024,
      });
      should(res.status).equal(404);
    });

    it('does not parse the files or fields of a complete body', async () => {
      const res = await supertest(sails.hooks.http.app)
        .post('/api/v1/test-multipart-echo')
        .field('title', 'hello')
        .attach('files', Buffer.from('content'), 'a.txt');
      should(res.status).equal(200);
      should(res.body.files).be.null();
      should(res.body.body).eql({});
    });
  });

  describe('on an upload route', () => {
    it('answers 401 to an anonymous request without reading its body', async () => {
      const res = await sendMultipart(port, {
        method: 'POST',
        path: '/api/v1/documents',
        contentLength: 200 * 1024 * 1024,
      });
      should(res.status).equal(401);
    });

    it('answers 413 when the declared length is over the route budget', async () => {
      const { maxBytes } =
        sails.config.multipartUploads['v1/account/update-avatar'];
      const res = await sendMultipart(port, {
        method: 'PUT',
        path: '/api/v1/account/avatar',
        token: userToken,
        contentLength: maxBytes + 1,
        write: (req) => req.write(FILE_PART_HEADER('file', 'me.png')),
      });
      should(res.status).equal(413);
      should(res.body.message).equal(
        'Request body too large for this endpoint.'
      );
    });

    describe('with a chunked body', () => {
      const upload = () => sails.config.multipartUploads['v1/document/create'];
      let originalMaxBytes;

      before(() => {
        originalMaxBytes = upload().maxBytes;
      });

      beforeEach(() => {
        upload().maxBytes = 64 * 1024;
      });

      after(() => {
        upload().maxBytes = originalMaxBytes;
      });

      it('answers 413 once the body goes over the route budget', async () => {
        const chunk = Buffer.alloc(16 * 1024);
        const res = await sendMultipart(port, {
          method: 'POST',
          path: '/api/v1/documents',
          token: userToken,
          write: (req) => {
            req.write(FILE_PART_HEADER('files', 'a.bin'));
            for (let i = 0; i < 6; i += 1) req.write(chunk);
          },
        });
        should(res.status).equal(413);
      });

      // Once multer has rejected the unexpected field, the rest of the body
      // must still count towards the budget. The budget is set well above
      // what the parser buffers before it stops reading.
      it('answers 413 once a file in an unexpected field goes over the route budget', async () => {
        upload().maxBytes = 512 * 1024;
        const chunk = Buffer.alloc(16 * 1024);
        const res = await sendMultipart(port, {
          method: 'POST',
          path: '/api/v1/documents',
          token: userToken,
          write: (req) => {
            req.write(FILE_PART_HEADER('wrong', 'a.bin'));
            for (let i = 0; i < 64; i += 1) req.write(chunk);
          },
        });
        should(res.status).equal(413);
        should(res.body.message).equal(
          'Request body too large for this endpoint.'
        );
      });
    });

    it('answers 400 when a file is sent in an unexpected field', async () => {
      const res = await supertest(sails.hooks.http.app)
        .post('/api/v1/documents')
        .set('Authorization', userToken)
        .attach('file', Buffer.from('content'), 'a.txt');
      should(res.status).equal(400);
      should(res.body.message).startWith('Malformed multipart body: ');
    });

    it('answers 400 when a file is over the route file size', async () => {
      const { fileSize } =
        sails.config.multipartUploads['v1/account/update-avatar'];
      const res = await supertest(sails.hooks.http.app)
        .put('/api/v1/account/avatar')
        .set('Authorization', userToken)
        .attach('file', Buffer.alloc(fileSize + 1), 'me.png');
      should(res.status).equal(400);
      should(res.body.message).equal(
        'Malformed multipart body: File too large'
      );
    });

    it('answers 400 when there are more files than the route accepts', async () => {
      const request = supertest(sails.hooks.http.app)
        .put('/api/v1/account/avatar')
        .set('Authorization', userToken);
      request.attach('file', Buffer.from('a'), 'a.png');
      request.attach('file', Buffer.from('b'), 'b.png');
      const res = await request;
      should(res.status).equal(400);
      should(res.body.message).startWith('Malformed multipart body: ');
    });

    it('answers 400 when a document carries more files than allowed', async () => {
      const { maxFiles } = sails.config.multipartUploads['v1/document/create'];
      const request = supertest(sails.hooks.http.app)
        .post('/api/v1/documents')
        .set('Authorization', userToken);
      for (let i = 0; i <= maxFiles; i += 1) {
        request.attach('files', Buffer.from('a'), `${i}.txt`);
      }
      const res = await request;
      should(res.status).equal(400);
      should(res.body.message).equal(
        'Malformed multipart body: Too many files'
      );
    });

    it('answers 400 when there are more fields than the route accepts', async () => {
      const { fields } = sails.config.multipartUploads['v1/observation/import'];
      let body = '';
      for (let i = 0; i <= fields; i += 1) body += FIELD_PART(`f${i}`, 'v');
      body += CLOSING;
      const res = await supertest(sails.hooks.http.app)
        .post('/api/v1/observations/import')
        .set('Authorization', userToken)
        .set('Content-Type', MULTIPART)
        .send(body);
      should(res.status).equal(400);
      should(res.body.message).equal(
        'Malformed multipart body: Too many fields'
      );
    });
  });

  it('accepts avatar files up to the size AvatarService allows', () => {
    const { MAX_AVATAR_BYTES } = global.AvatarService;
    ['v1/account/update-avatar', 'v1/organization/update-avatar'].forEach(
      (action) => {
        should(sails.config.multipartUploads[action].fileSize).equal(
          MAX_AVATAR_BYTES
        );
      }
    );
  });

  it('bounds the observation import body just above the file size it accepts', () => {
    const { fileSize, fieldSize, maxBytes } =
      sails.config.multipartUploads['v1/observation/import'];
    // Room for an accepted file and its profile
    should(maxBytes).be.above(MAX_FILE_SIZE_BYTES + fieldSize);
    should(maxBytes).be.belowOrEqual(MAX_FILE_SIZE_BYTES + 2 * 1024 * 1024);
    // A file cannot reach multer's limit before the body reaches maxBytes
    should(fileSize).be.aboveOrEqual(maxBytes);
  });

  it('configures limits for every action that parses multipart bodies', () => {
    const parsing = Object.entries(sails.config.policies)
      .filter(([, policies]) => [].concat(policies).includes('parseMultipart'))
      .map(([action]) => action)
      .sort();
    should(parsing).eql([
      'v1/account/update-avatar',
      'v1/document/create',
      'v1/document/update',
      'v1/observation/import',
      'v1/organization/update-avatar',
    ]);
    should(Object.keys(sails.config.multipartUploads).sort()).eql(parsing);
    parsing.forEach((action) => {
      const policies = [].concat(sails.config.policies[action]);
      should(policies.indexOf('parseMultipart')).be.greaterThan(
        policies.indexOf('tokenAuth')
      );
      should(policies.indexOf('tokenAuth')).not.equal(-1);
    });
  });
});
