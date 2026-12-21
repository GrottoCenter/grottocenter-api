const should = require('should');
const readStringParam = require('../../../api/utils/readStringParam');

const HEX_64 = /^[0-9a-f]{64}$/;
const VALID = 'a'.repeat(32) + '0123456789abcdef'.repeat(2);

const makeReq = (params) => ({
  param: (key) => params[key],
  // formatStructuredError reads these
  headers: {},
  path: '/test',
  method: 'GET',
});

const read = (params) =>
  readStringParam(makeReq(params), 'token', {
    pattern: HEX_64,
    description: 'a 64-character hexadecimal string',
  });

describe('readStringParam - Unit Tests', () => {
  it('should return a string that matches the pattern', () => {
    should(read({ token: VALID })).deepEqual({ value: VALID });
  });

  it('should treat a missing, null or empty parameter as absent', () => {
    should(read({})).deepEqual({ value: undefined });
    should(read({ token: null })).deepEqual({ value: undefined });
    should(read({ token: '' })).deepEqual({ value: undefined });
  });

  it('should reject a string that does not match the pattern', () => {
    [
      'invalid_code',
      VALID.toUpperCase(),
      VALID.slice(1),
      `${VALID}0`,
      ` ${VALID}`,
      `${VALID}\n`,
    ].forEach((token) => {
      const { error, value } = read({ token });
      should(value).be.undefined();
      should(error).have.properties({
        code: 'E_BAD_REQUEST',
        message: 'token must be a 64-character hexadecimal string.',
        metadata: { field: 'token' },
      });
    });
  });

  it('should reject values that are not strings, even when they contain a matching string', () => {
    [
      { startsWith: VALID.slice(0, 8) },
      { '!=': VALID },
      [VALID],
      42,
      true,
    ].forEach((token) => {
      const { error, value } = read({ token });
      should(value).be.undefined();
      should(error).have.property('code', 'E_BAD_REQUEST');
    });
  });

  it('should accept any string when no pattern is given', () => {
    should(
      readStringParam(makeReq({ name: 'anything goes' }), 'name')
    ).deepEqual({ value: 'anything goes' });
    should(
      readStringParam(makeReq({ name: { a: 1 } }), 'name').error
    ).have.properties({
      code: 'E_BAD_REQUEST',
      message: 'name must be a string.',
    });
  });

  it('should not echo the rejected value in the error', () => {
    const { error } = read({ token: 'not-a-code' });
    should(JSON.stringify(error)).not.containEql('not-a-code');
  });
});
