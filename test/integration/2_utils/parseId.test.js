const should = require('should');
const parseId = require('../../../api/utils/parseId');

describe('parseId', () => {
  [
    ['007', 7],
    [7, 7],
    ['1', 1],
    ['2147483647', 2147483647],
  ].forEach(([input, expected]) => {
    it(`parses ${JSON.stringify(input)} as ${expected}`, () => {
      should(parseId(input)).equal(expected);
    });
  });

  ['1e2', ' 1 ', '0x10', '', undefined, '2147483648'].forEach((input) => {
    it(`rejects ${JSON.stringify(input)}`, () => {
      should(parseId(input)).be.null();
    });
  });
});
