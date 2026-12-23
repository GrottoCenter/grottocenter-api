const fc = require('fast-check');
const should = require('should');
const escapeLike = require('../../../api/utils/escapeLike');
const readIdListParam = require('../../../api/utils/readIdListParam');
const isValidId = require('../../../api/utils/isValidId');

describe('escapeLike (property)', () => {
  // Strings leaning on the characters that matter to LIKE
  const termArb = fc.oneof(
    fc.string({ unit: 'binary' }),
    fc
      .array(fc.constantFrom('%', '_', '\\', 'a', 'é', "'", ' ', '\n'), {
        maxLength: 16,
      })
      .map((parts) => parts.join(''))
  );

  // What Postgres does with the default escape character
  const unescape = (value) => value.replace(/\\(.)/gs, '$1');

  it('is undone by removing the escape character', async () => {
    await fc.assert(
      fc.property(termArb, (term) => {
        should(unescape(escapeLike(term))).equal(term);
      })
    );
  });

  it('leaves no bare wildcard: every % and _ follows an escape', async () => {
    await fc.assert(
      fc.property(termArb, (term) => {
        // Drop each escaped pair; whatever remains must hold no wildcard
        const withoutPairs = escapeLike(term).replace(/\\./gs, '');
        should(withoutPairs).not.match(/[%_\\]/);
      })
    );
  });

  it('keeps a term free of special characters as it is', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (term) => {
        fc.pre(!/[\\%_]/.test(term));
        should(escapeLike(term)).equal(term);
      })
    );
  });
});

describe('readIdListParam (property)', () => {
  const idArb = fc.integer({ min: 1, max: 2147483647 });
  const spacesArb = fc.constantFrom('', ' ', '  ', '\t');

  it('returns the ids it was given, as valid numbers, whatever the spacing', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.tuple(spacesArb, idArb, spacesArb), {
          minLength: 1,
          maxLength: 100,
        }),
        (parts) => {
          const raw = parts.map(([a, id, b]) => `${a}${id}${b}`).join(',');
          const { ids, error } = readIdListParam(raw, 100);
          should(error).be.null();
          should(ids).eql(parts.map(([, id]) => id));
          ids.forEach((id) => should(isValidId(id)).be.true());
        }
      )
    );
  });

  it('rejects any list that holds an out-of-range or malformed id', async () => {
    const badArb = fc.oneof(
      fc.integer({ min: 2147483648, max: Number.MAX_SAFE_INTEGER }).map(String),
      fc.integer({ min: -1000, max: 0 }).map(String),
      fc.constantFrom('', 'abc', '1e3', '1.5', '0x1')
    );
    await fc.assert(
      fc.property(
        fc.array(idArb, { maxLength: 10 }),
        badArb,
        fc.array(idArb, { maxLength: 10 }),
        (before, bad, after) => {
          const raw = [...before, bad, ...after].join(',');
          const { ids, error } = readIdListParam(raw, 100);
          should(ids).be.null();
          should(error).match(/Invalid id/);
        }
      )
    );
  });

  it('rejects a list longer than maxIds and accepts one of exactly maxIds', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }),
        fc.array(idArb, { minLength: 31, maxLength: 60 }),
        (maxIds, pool) => {
          const exact = pool.slice(0, maxIds).join(',');
          const over = pool.slice(0, maxIds + 1).join(',');
          should(readIdListParam(exact, maxIds).error).be.null();
          should(readIdListParam(over, maxIds).error).match(/at most/);
        }
      )
    );
  });
});
