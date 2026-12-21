const supertest = require('supertest');
const should = require('should');
const AuthTokenService = require('../AuthTokenService');

// A malformed multipart body on an upload route used to fall through to Sails'
// catch-all as a bare 500 (#1809). Only the upload routes parse multipart
// bodies, once the caller is authenticated; other paths leave them unread.
const MULTIPART = 'multipart/form-data; boundary=x';

// Opening boundary with no part and no closing boundary.
const TRUNCATED = '--x\r\n';

// A part whose headers never end.
const UNFINISHED_PART =
  '--x\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\n';

const expectBadRequest = (res) => {
  should(res.status).equal(400);
  should(res.body.message).startWith('Malformed multipart body: ');
};

describe('Malformed multipart body', () => {
  let userToken;

  before(async () => {
    userToken = await AuthTokenService.getRawBearerUserToken();
  });

  const postDocument = (body, token = userToken) => {
    const request = supertest(sails.hooks.http.app)
      .post('/api/v1/documents')
      .set('Content-Type', MULTIPART);
    if (token) request.set('Authorization', token);
    return request.send(body);
  };

  it('answers 400 on an upload endpoint', async () => {
    const res = await postDocument(TRUNCATED);
    expectBadRequest(res);
    should(res.body.message).equal(
      'Malformed multipart body: Unexpected end of form'
    );
  });

  it('answers 400 to a part whose headers never end', async () => {
    expectBadRequest(await postDocument(UNFINISHED_PART));
  });

  it('answers 401 on an upload endpoint without a token', async () => {
    const res = await postDocument(UNFINISHED_PART, null);
    should(res.status).equal(401);
  });

  it('leaves the body unread on an unknown path', async () => {
    const res = await supertest(sails.hooks.http.app)
      .get('/wp-admin/admin-ajax.php')
      .set('Content-Type', MULTIPART)
      .send(TRUNCATED);
    should(res.status).equal(404);
  });
});
