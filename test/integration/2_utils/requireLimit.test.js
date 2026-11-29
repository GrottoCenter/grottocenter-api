const should = require('should');
const sinon = require('sinon');
const requireLimit = require('../../../api/utils/requireLimit');

describe('requireLimit - Unit Tests', () => {
  const run = (limit) => {
    const res = { badRequest: sinon.spy() };
    const ok = requireLimit({ query: { limit } }, res, 'records');
    return { ok, res };
  };

  ['1', '50', '1000', '999999'].forEach((limit) => {
    it(`lets "${limit}" through without answering`, () => {
      const { ok, res } = run(limit);
      should(ok).be.true();
      should(res.badRequest.called).be.false();
    });
  });

  [
    undefined,
    '',
    '0',
    '-5',
    '5abc',
    'abc',
    '1.5',
    '1e3',
    ' 5',
    ['5', '6'],
  ].forEach((limit) => {
    it(`answers 400 for ${JSON.stringify(limit)}`, () => {
      const { ok, res } = run(limit);
      should(ok).be.false();
      res.badRequest.calledOnce.should.be.true();
      res.badRequest.firstCall.args[0].message.should.match(
        /records-paginated/
      );
    });
  });
});
