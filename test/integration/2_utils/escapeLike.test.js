const should = require('should');
const escapeLike = require('../../../api/utils/escapeLike');

describe('escapeLike - Unit Tests', () => {
  it('escapes %, _ and the backslash itself', () => {
    should(escapeLike('a\\%_b')).equal('a\\\\\\%\\_b');
    should(escapeLike('%')).equal('\\%');
    should(escapeLike('_')).equal('\\_');
    should(escapeLike('\\')).equal('\\\\');
  });

  it('leaves other characters, accents and quotes untouched', () => {
    should(escapeLike("Théâtre d'été 1990")).equal("Théâtre d'été 1990");
    should(escapeLike('')).equal('');
  });

  it('escapes each occurrence once, without double escaping', () => {
    should(escapeLike('%%')).equal('\\%\\%');
    should(escapeLike('\\\\')).equal('\\\\\\\\');
  });

  it('turns a number into a string', () => {
    should(escapeLike(1990)).equal('1990');
  });
});
