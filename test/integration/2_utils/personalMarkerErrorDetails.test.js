const should = require('should');
const personalMarkerErrorDetails = require('../../../api/utils/personalMarkerErrorDetails');

describe('personalMarkerErrorDetails', () => {
  const message = 'Failed to save personal marker.';

  it('keeps stack frames and removes a multiline message containing coordinates', () => {
    const error = new Error('lat 12.345678\n    at lon 6.543210');
    const { stack } = personalMarkerErrorDetails(error, message);
    should(stack).match(/^ {4}at /);
    should(stack).not.match(/12\.345678|6\.543210/);
  });

  it('omits a rewritten stack whose header does not match the error', () => {
    const error = new Error('Value 12.345678 is out of range');
    error.stack = `RewrittenError: ${error.message}\n    at save (marker.js:1:1)`;
    error.code = 'E_QUERY_FAILED';
    should(personalMarkerErrorDetails(error, message)).eql({
      message,
      code: 'E_QUERY_FAILED',
    });
  });

  it('rejects invalid codes in both the error and the adapter report', () => {
    const error = {
      code: 'A'.repeat(49),
      raw: { error: { code: 'out of range 12.345678' } },
    };
    should(personalMarkerErrorDetails(error, message)).eql({
      message,
      code: undefined,
    });
  });

  it('keeps diagnostic codes when the failure has no Error stack', () => {
    const error = { code: 'E_QUERY_FAILED', raw: { error: { code: '57014' } } };
    should(personalMarkerErrorDetails(error, message)).eql({
      message,
      code: 'E_QUERY_FAILED',
      cause: { code: '57014' },
    });
  });
});
