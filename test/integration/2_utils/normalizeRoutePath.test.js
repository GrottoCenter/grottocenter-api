const should = require('should');
const normalizeRoutePath = require('../../../api/utils/normalizeRoutePath');

describe('normalizeRoutePath', () => {
  it('leaves a canonical path alone', () => {
    normalizeRoutePath('/api/v1/login').should.equal('/api/v1/login');
  });

  [
    ['a trailing slash', '/api/v1/login/'],
    ['several trailing slashes', '/api/v1/login///'],
    ['upper case', '/API/V1/LOGIN'],
    ['a trailing dot segment', '/api/v1/login/.'],
    ['a dot segment', '/api/v1/./login'],
    ['a parent segment', '/api/v1/x/../login'],
  ].forEach(([what, spelling]) => {
    it(`maps ${what} onto the canonical path`, () => {
      normalizeRoutePath(spelling).should.equal('/api/v1/login');
    });
  });

  it('lower-cases mixed-case route names', () => {
    normalizeRoutePath('/api/v1/forgotPassword/').should.equal(
      '/api/v1/forgotpassword'
    );
  });

  it('cannot climb above the root', () => {
    normalizeRoutePath('/api/v1/../../..').should.equal('/');
  });

  it('returns the root for an empty or missing path', () => {
    [undefined, null, '', '/', '//'].forEach((value) =>
      normalizeRoutePath(value).should.equal('/')
    );
  });

  it('keeps a query-free path distinct from a different route', () => {
    normalizeRoutePath('/api/v1/login-other').should.not.equal('/api/v1/login');
    should(normalizeRoutePath('/api/v1/logins')).not.equal('/api/v1/login');
  });
});
