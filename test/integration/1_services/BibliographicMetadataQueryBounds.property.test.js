const fc = require('fast-check');
const service = require('../../../api/services/BibliographicMetadataService');

const outcome = (query) => {
  try {
    service.buildSearchSQL(query);
    return 'ok';
  } catch (error) {
    return error.code;
  }
};

// Terms of two or more characters, so the minimum-length rule never fires first
const term = fc.stringMatching(/^[a-z]{2,20}$/);
const leaf = term.map((any) => ({ any }));

describe('BibliographicMetadataService query bounds (property)', () => {
  it('accepts a flat `or` of 1 to 8 terms and rejects 9 to 60', async () => {
    await fc.assert(
      fc.property(fc.array(leaf, { minLength: 1, maxLength: 60 }), (leaves) => {
        const expected = leaves.length <= 8 ? 'ok' : 'SEARCH_QUERY_TOO_COMPLEX';
        return outcome({ or: leaves }) === expected;
      })
    );
  });

  it('never throws anything but a coded error on a nested tree', async () => {
    const tree = fc.letrec((tie) => ({
      node: fc.oneof(
        { depthSize: 'small' },
        leaf,
        fc.record({ not: tie('node') }),
        fc.record({ and: fc.array(tie('node'), { maxLength: 25 }) }),
        fc.record({ or: fc.array(tie('node'), { maxLength: 25 }) })
      ),
    })).node;
    await fc.assert(
      fc.property(tree, (query) => {
        const result = outcome(query);
        return (
          result === 'ok' ||
          result === 'SEARCH_QUERY_TOO_COMPLEX' ||
          result === 'UNSUPPORTED_SEARCH_FIELD'
        );
      }),
      { numRuns: 200 }
    );
  });

  it('rejects any term longer than 200 characters', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 201, max: 2000 }),
        (length) =>
          outcome({ any: 'a'.repeat(length) }) === 'SEARCH_QUERY_TOO_COMPLEX'
      )
    );
  });
});
