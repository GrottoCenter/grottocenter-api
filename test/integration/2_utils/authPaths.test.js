const sinon = require('sinon');
const {
  AUTH_PATHS,
  isAccountCredentialCheck,
  isAuthPath,
  isLoginPath,
} = require('../../../api/utils/authPaths');

const spellings = (p) => [
  p,
  `${p}/`,
  `${p}//`,
  p.toUpperCase(),
  p.toLowerCase(),
];

describe('authPaths', () => {
  AUTH_PATHS.forEach((authPath) => {
    it(`isAuthPath matches ${authPath} however it is spelled`, () => {
      spellings(authPath).forEach((spelling) =>
        isAuthPath(spelling).should.equal(true, spelling)
      );
    });
  });

  it('isAuthPath refuses other paths, including near misses', () => {
    [
      '/api/v1/account',
      '/api/v1/login-other',
      '/api/v1/logins',
      '/api/v1/login/extra',
      '/api/v1/bibliographic-metadata/search',
      '/',
      undefined,
    ].forEach((p) => isAuthPath(p).should.equal(false, String(p)));
  });

  it('isLoginPath matches only the login route, however it is spelled', () => {
    spellings('/api/v1/login').forEach((spelling) =>
      isLoginPath(spelling).should.equal(true, spelling)
    );
    AUTH_PATHS.filter((p) => p !== '/api/v1/login').forEach((p) =>
      isLoginPath(p).should.equal(false, p)
    );
  });

  describe('isAccountCredentialCheck', () => {
    const request = (overrides) => ({
      method: 'PATCH',
      path: '/api/v1/account',
      body: { email: 'a@b.cd', currentPassword: 'secret' },
      ...overrides,
    });

    it('matches an account update that carries currentPassword, however the path is spelled', () => {
      spellings('/api/v1/account').forEach((p) =>
        isAccountCredentialCheck(request({ path: p })).should.equal(true, p)
      );
      isAccountCredentialCheck(request({ method: 'patch' })).should.be.true();
      // A malformed value is still a guess the controller has to answer.
      isAccountCredentialCheck(
        request({ body: { currentPassword: ['x'] } })
      ).should.be.true();
      isAccountCredentialCheck(
        request({ body: { currentPassword: '' } })
      ).should.be.true();
    });

    it('refuses account updates without currentPassword', () => {
      [{}, { nickname: 'Caver' }, { currentPassword: undefined }].forEach(
        (body) =>
          isAccountCredentialCheck(request({ body })).should.equal(
            false,
            JSON.stringify(body)
          )
      );
      [undefined, null, 'currentPassword=x'].forEach((body) =>
        isAccountCredentialCheck(request({ body })).should.equal(
          false,
          String(body)
        )
      );
    });

    it('refuses other methods and paths', () => {
      ['GET', 'PUT', 'POST', 'DELETE'].forEach((method) =>
        isAccountCredentialCheck(request({ method })).should.equal(
          false,
          method
        )
      );
      [
        '/api/v1/account/password',
        '/api/v1/account/notifications',
        '/api/v1/accounts',
      ].forEach((p) =>
        isAccountCredentialCheck(request({ path: p })).should.equal(false, p)
      );
    });
  });

  describe('accountCredentialRateLimit middleware', () => {
    let rateLimiter;
    let middleware;

    before(() => {
      // Load both fresh so config/http.js holds the rateLimiter stubbed here:
      // other tests and the Sails lift leave stale copies in the cache.
      ['../../../config/rateLimit/rateLimiter', '../../../config/http'].forEach(
        (m) => delete require.cache[require.resolve(m)]
      );
      // eslint-disable-next-line global-require
      rateLimiter = require('../../../config/rateLimit/rateLimiter');
      // eslint-disable-next-line global-require
      middleware = require('../../../config/http').http.middleware
        .accountCredentialRateLimit;
    });

    afterEach(() => sinon.restore());

    it('hands an account update carrying currentPassword to the auth limiter', () => {
      const limiter = sinon.stub(rateLimiter, 'authRateLimit');
      const req = {
        method: 'PATCH',
        path: '/api/v1/account',
        body: { currentPassword: 'secret' },
      };
      const res = {};
      const next = sinon.spy();

      middleware(req, res, next);

      limiter.calledOnceWithExactly(req, res, next).should.be.true();
      next.called.should.be.false();
    });

    it('lets other account updates through without the auth limiter', () => {
      const limiter = sinon.stub(rateLimiter, 'authRateLimit');
      const next = sinon.spy();

      middleware(
        { method: 'PATCH', path: '/api/v1/account', body: { nickname: 'X' } },
        {},
        next
      );

      limiter.called.should.be.false();
      next.calledOnce.should.be.true();
    });

    it('runs after bodyParser', () => {
      // eslint-disable-next-line global-require
      const { order } = require('../../../config/http').http.middleware;
      order
        .indexOf('accountCredentialRateLimit')
        .should.be.greaterThan(order.indexOf('bodyParser'));
    });
  });
});
