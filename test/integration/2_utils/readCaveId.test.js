const should = require('should');
const sinon = require('sinon');
const readCaveId = require('../../../api/utils/readCaveId');

describe('readCaveId', () => {
  it('returns the parsed ID without building an error', () => {
    const formatError = sinon.stub();

    should(
      readCaveId({ params: { id: '007' }, body: { id: 8 } }, formatError)
    ).deepEqual({ value: 7 });
    should(formatError.called).be.false();
  });

  it('returns the formatted error with the rejected path value', () => {
    const req = { params: { id: '1e2' } };
    const error = { code: 'E_BAD_REQUEST' };
    const formatError = sinon.stub().returns(error);

    should(readCaveId(req, formatError)).deepEqual({ error });
    should(
      formatError.calledOnceWithExactly(
        req,
        'Invalid cave ID: 1e2',
        'E_BAD_REQUEST',
        { field: 'id', value: '1e2' }
      )
    ).be.true();
  });
});
