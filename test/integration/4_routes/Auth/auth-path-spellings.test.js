const sinon = require('sinon');
const supertest = require('supertest');
const { AUTH_PATHS } = require('../../../../api/utils/authPaths');

/**
 * The auth limits (1 KB body, stricter rate limits) must hold however the
 * client spells the path: the router ignores case and a trailing slash and
 * resolves dot segments, so an exact comparison with `req.path` is skipped by
 * `/login/`, `/API/v1/login` or `/api/v1/./login`.
 *
 * The rate limiters themselves skip in test and dev, so their middleware is
 * checked for whether it reaches them, not for the 429.
 */
const SPELLINGS = [
  '/api/v1/login',
  '/api/v1/login/',
  '/API/v1/LOGIN',
  '/api/v1/./login',
  '/api/v1/x/../login',
];
const BIG = 'x'.repeat(3000);

describe('Auth limits and the spelling of the path', () => {
  let middleware;
  before(() => {
    ({ middleware } = sails.config.http);
  });

  it('answers 413 to an oversized login whatever the spelling (route)', async () => {
    await Promise.all(
      SPELLINGS.map((path) =>
        supertest(sails.hooks.http.app)
          .post(path)
          .set('Content-type', 'application/json')
          .send({ email: 'a@b.c', password: BIG })
          .expect(413)
      )
    );
  });

  it('authBodyLimit refuses every spelling of every auth path', () => {
    AUTH_PATHS.forEach((authPath) => {
      [authPath, `${authPath}/`, authPath.toUpperCase()].forEach((path) => {
        const next = sinon.spy();
        const status = sinon.stub().returns({ json: () => {} });
        middleware.authBodyLimit(
          { path, body: { password: BIG } },
          { status },
          next
        );
        next.called.should.equal(false, path);
        status.calledOnceWith(413).should.equal(true, path);
      });
    });
  });

  it('authBodyLimit lets a non-auth path through', () => {
    const next = sinon.spy();
    middleware.authBodyLimit(
      { path: '/api/v1/entrances', body: { a: BIG } },
      {},
      next
    );
    next.called.should.equal(true);
  });

  describe('adminAuthRateLimit', () => {
    let findOne;
    beforeEach(() => {
      findOne = sinon.stub(TCaver, 'findOne').returns({
        populate: () => Promise.resolve(null),
      });
    });
    afterEach(() => findOne.restore());

    const run = async (method, path) => {
      const req = { method, path, body: { email: 'admin@example.com' } };
      await new Promise((resolve) => {
        middleware.adminAuthRateLimit(req, {}, resolve);
      });
      return findOne.called;
    };

    it('looks the account up for every spelling of POST login', async () => {
      await Promise.all(
        SPELLINGS.map(async (path) => {
          findOne.resetHistory();
          (await run('POST', path)).should.equal(true, path);
        })
      );
    });

    it('does not look it up for other methods or paths', async () => {
      (await run('GET', '/api/v1/login')).should.equal(false);
      (await run('POST', '/api/v1/signup')).should.equal(false);
    });
  });
});
