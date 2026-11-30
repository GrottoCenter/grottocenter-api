const {
  AUTH_PATHS,
  isAuthPath,
  isLoginPath,
} = require('../../../api/utils/authPaths');

const spellings = (p) => [
  p,
  `${p}/`,
  `${p}//`,
  p.toUpperCase(),
  p.toLowerCase(),
  `${p}/.`,
  p.replace('/v1/', '/v1/./'),
  p.replace('/v1/', '/v1/x/../'),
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
});
