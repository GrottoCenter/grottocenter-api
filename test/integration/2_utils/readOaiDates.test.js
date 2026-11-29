const should = require('should');
const readOaiDates = require('../../../api/utils/readOaiDates');

describe('readOaiDates - Unit Tests', () => {
  it('accepts absent or empty parameters', () => {
    should(readOaiDates({})).eql({ error: null });
    should(readOaiDates({ from: '', until: '' })).eql({ error: null });
  });

  [
    '2025-01-05',
    '2025-01-05T10:20:30Z',
    '2025-01-05T10:20:30.123Z',
    '2024-02-29',
  ].forEach((value) => {
    it(`accepts "${value}"`, () => {
      should(readOaiDates({ from: value, until: value })).eql({ error: null });
    });
  });

  [
    '1',
    '2025',
    '2025-01',
    'March 5',
    'garbage',
    '2025-1-5',
    '2025-02-31',
    '2025-13-01',
    '2025-01-05T10:20:30',
    '2025-01-05T10:20:30+02:00',
    '2025-01-05 10:20:30',
    '2025-01-05garbage',
  ].forEach((value) => {
    it(`rejects "${value}" and names the parameter`, () => {
      should(readOaiDates({ from: value }).error).match(/Invalid from date/);
      should(readOaiDates({ until: value }).error).match(/Invalid until date/);
    });
  });

  it('rejects a repeated parameter, which Express parses as an array', () => {
    should(readOaiDates({ from: ['2025-01-05', '2025-01-06'] }).error).match(
      /Invalid from date/
    );
  });

  it('reports from before until when both are invalid', () => {
    should(readOaiDates({ from: 'x', until: 'y' }).error).match(
      /Invalid from date/
    );
  });
});
