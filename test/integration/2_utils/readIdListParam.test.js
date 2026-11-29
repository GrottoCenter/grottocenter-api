const should = require('should');
const readIdListParam = require('../../../api/utils/readIdListParam');

describe('readIdListParam - Unit Tests', () => {
  it('reads one id as a number', () => {
    should(readIdListParam('25022', 100)).eql({ ids: [25022], error: null });
  });

  it('reads several ids, trimming spaces', () => {
    should(readIdListParam(' 1 , 2,3 ', 100)).eql({
      ids: [1, 2, 3],
      error: null,
    });
  });

  it('accepts exactly maxIds ids and rejects one more', () => {
    const list = (n) => Array.from({ length: n }, (_, i) => i + 1).join(',');
    should(readIdListParam(list(100), 100).ids).have.length(100);
    const tooMany = readIdListParam(list(101), 100);
    should(tooMany.ids).be.null();
    should(tooMany.error).match(/at most 100/);
  });

  it('accepts the largest Postgres integer and rejects the next one', () => {
    should(readIdListParam('2147483647', 100).ids).eql([2147483647]);
    should(readIdListParam('2147483648', 100).error).match(/Invalid id/);
  });

  [
    '',
    ',',
    '1,',
    ',1',
    '1,,2',
    '0',
    '-1',
    '1.5',
    '1e3',
    '0x10',
    'abc',
    '1 2',
    '١٢٣',
    '99999999999',
  ].forEach((raw) => {
    it(`rejects "${raw}"`, () => {
      const result = readIdListParam(raw, 100);
      should(result.ids).be.null();
      should(result.error).match(/Invalid id/);
    });
  });

  it('names the first invalid id', () => {
    should(readIdListParam('1,2,abc,def', 100).error).containEql('"abc"');
  });
});
