const should = require('should');
const service = require('../../../api/services/BibliographicMetadataService');

// The bounds are the contract with callers (#2058): see the constants in the service
const build = (query) => service.buildSearchSQL(query);
const rejectedAs = (query) => {
  try {
    build(query);
  } catch (error) {
    return error;
  }
  return null;
};

const nest = (key, depth, leaf) =>
  Array.from({ length: depth }).reduce(
    (inner) => (key === 'not' ? { not: inner } : { [key]: [inner] }),
    leaf
  );

describe('BibliographicMetadataService query bounds', () => {
  describe('depth', () => {
    it('accepts a query nested 10 levels deep', () => {
      should(rejectedAs(nest('not', 9, { title: 'cave' }))).be.null();
    });

    it('rejects a query nested 11 levels deep', () => {
      const error = rejectedAs(nest('not', 10, { title: 'cave' }));
      error.code.should.equal('SEARCH_QUERY_TOO_COMPLEX');
      error.message.should.match(/nested more than 10/);
    });

    it('rejects 5000 nested `not` without overflowing the stack', () => {
      const error = rejectedAs(nest('not', 5000, { title: 'cave' }));
      error.should.not.be.instanceOf(RangeError);
      error.code.should.equal('SEARCH_QUERY_TOO_COMPLEX');
    });

    it('rejects 5000 nested `and` without overflowing the stack', () => {
      rejectedAs(nest('and', 5000, { title: 'cave' })).code.should.equal(
        'SEARCH_QUERY_TOO_COMPLEX'
      );
    });
  });

  describe('search terms', () => {
    const terms = (n) =>
      Array.from({ length: n }, (_, i) => ({ any: `term${i}` }));

    it('accepts 10 terms', () => {
      should(rejectedAs({ or: terms(10) })).be.null();
    });

    it('rejects 11 terms', () => {
      const error = rejectedAs({ or: terms(11) });
      error.code.should.equal('SEARCH_QUERY_TOO_COMPLEX');
      error.message.should.match(/more than 10 search terms/);
    });

    it('counts several fields of one node as several terms', () => {
      const node = {
        any: 'aa',
        title: 'bb',
        author: 'cc',
        publisher: 'dd',
        isbn: '1',
        issn: '2',
        ean: '3',
        date: '1990',
        id: 1,
        bibliographiclevel: 'a',
      };
      should(rejectedAs(node)).be.null();
      rejectedAs({ ...node, and: [{ title: 'ee' }] }).code.should.equal(
        'SEARCH_QUERY_TOO_COMPLEX'
      );
    });

    it('rejects a term of 201 characters and accepts 200', () => {
      should(rejectedAs({ any: 'a'.repeat(200) })).be.null();
      rejectedAs({ any: 'a'.repeat(201) }).message.should.match(
        /longer than 200 characters/
      );
    });

    it('measures a numeric term by its text', () => {
      should(rejectedAs({ id: 123 })).be.null();
    });
  });

  describe('children and nodes', () => {
    const emptyNodes = (n) => Array.from({ length: n }, () => ({ not: {} }));

    it('rejects an `and` with 21 children before looking at them', () => {
      const error = rejectedAs({ and: emptyNodes(21) });
      error.code.should.equal('SEARCH_QUERY_TOO_COMPLEX');
      error.message.should.match(/"and" has more than 20 children/);
    });

    it('rejects an `or` with 21 children', () => {
      rejectedAs({ or: emptyNodes(21) }).message.should.match(/"or"/);
    });

    it('rejects a wide and deep tree that holds no term at all', () => {
      // 20 children over 8 levels is 20^8 nodes if nothing counted them; the
      // children share one object so building the tree stays cheap
      const wide = (depth) =>
        depth === 0 ? {} : { or: new Array(20).fill(wide(depth - 1)) };
      const start = Date.now();
      rejectedAs(wide(8)).message.should.match(/more than 100 nodes/);
      (Date.now() - start).should.be.below(100);
    });
  });

  describe('malformed input stays the business of processQueryNode', () => {
    it('still reports an unsupported field', () => {
      rejectedAs({ publication_year: 1990 }).code.should.equal(
        'UNSUPPORTED_SEARCH_FIELD'
      );
    });

    it('does not choke on null, arrays and scalars as children', () => {
      [null, [], 'x', 3].forEach((child) => {
        rejectedAs({ and: [child] }).code.should.equal(
          'UNSUPPORTED_SEARCH_FIELD'
        );
      });
    });
  });
});
