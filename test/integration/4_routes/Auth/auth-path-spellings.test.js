const sinon = require('sinon');
const supertest = require('supertest');
const { AUTH_PATHS } = require('../../../../api/utils/authPaths');

/**
 * The auth limits (1 KB body, stricter rate limits) must hold however the
 * client spells the path: the router ignores case and a trailing slash, so an
 * exact comparison with `req.path` is skipped by `/login/` or `/API/v1/login`.
 * (Dot segments are not tested: the router does not resolve them, and the HTTP
 * client would resolve them before sending anyway.)
 *
 * The rate limiters skip in test and dev: `authRateLimit` is run for real under
 * NODE_ENV=production and checked through its RateLimit-Policy header,
 * `adminAuthRateLimit` for whether it looks the account up. No 429 is asserted.
 */
const SPELLINGS = [
  '/api/v1/login',
  '/api/v1/login/',
  '/API/v1/LOGIN',
  '/api/v1/Login/',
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

  describe('authRateLimit, on a real request', () => {
    // The limiters skip in test and dev, and decide it per request from
    // NODE_ENV. Running them for real, rather than stubbing the limiter module,
    // does not depend on which copy of it Sails loaded (the module is re-required
    // when Sails lifts again) and shows what a client sees: the policy header.
    // Each request below counts against the auth limit of 10, so keep them few.
    const AUTH_POLICY = '10;w=900';
    let nodeEnv;
    before(() => {
      nodeEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
    });
    after(() => {
      process.env.NODE_ENV = nodeEnv;
    });

    const policyOf = async (method, path) => {
      const res = await supertest(sails.hooks.http.app)
        [method](path)
        .set('Content-type', 'application/json')
        .send({ email: 'rate-limit-probe@example.com', password: 'x' });
      return res.headers['ratelimit-policy'];
    };

    it('applies the auth limiter to every spelling of login', async () => {
      // eslint-disable-next-line no-restricted-syntax
      for (const path of SPELLINGS) {
        // eslint-disable-next-line no-await-in-loop
        (await policyOf('post', path)).should.equal(AUTH_POLICY, path);
      }
    });

    it('applies it to another auth path in another spelling', async () => {
      (await policyOf('post', '/api/v1/SIGNUP/')).should.equal(AUTH_POLICY);
    });

    it('leaves other paths on the general limiter', async () => {
      // The visitor limit can be overridden by env, the 10-minute window cannot
      (await policyOf('get', '/api/v1/entrances/')).should.match(/;w=600$/);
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
      // In sequence: the stub's history is shared, so parallel runs could not
      // tell the spellings apart
      // eslint-disable-next-line no-restricted-syntax
      for (const path of SPELLINGS) {
        findOne.resetHistory();
        // eslint-disable-next-line no-await-in-loop
        (await run('POST', path)).should.equal(true, path);
      }
    });

    it('does not look it up for other methods or paths', async () => {
      (await run('GET', '/api/v1/login')).should.equal(false);
      (await run('POST', '/api/v1/signup')).should.equal(false);
    });
  });
});
