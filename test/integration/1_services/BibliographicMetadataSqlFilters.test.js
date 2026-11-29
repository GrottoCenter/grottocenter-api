const should = require('should');

describe('BibliographicMetadataService SQL filters', () => {
  let service;
  let originalSendNativeQuery;
  let calls;

  before(() => {
    // Required here, not at the top: Sails re-requires api/ when it lifts
    service = sails.services.bibliographicmetadataservice;
  });

  beforeEach(() => {
    originalSendNativeQuery = sails.sendNativeQuery;
    calls = [];
    sails.sendNativeQuery = async (sql, params) => {
      calls.push({ sql, params });
      return { rows: [{ count: 0 }] };
    };
  });

  afterEach(() => {
    sails.sendNativeQuery = originalSendNativeQuery;
  });

  const paginatedCalls = [
    ['getOAIRecordsPaginated', 'records'],
    ['getOAIIdentifiersPaginated', 'identifiers'],
  ];

  paginatedCalls.forEach(([method]) => {
    it(`${method} bounds "until" at the end of that day when a set is given`, async () => {
      try {
        await service[method]({
          set: 'grottocenter:sound',
          until: '2025-01-05',
        });
      } catch (e) {
        // The stub returns no ids: only the first query matters
      }
      const { sql, params } = calls[0];
      sql.should.match(/last_update <= \$\d/);
      const until = params.find((p) => p instanceof Date);
      should(until.toISOString()).equal('2025-01-05T23:59:59.999Z');
    });

    it(`${method} clamps a negative limit and offset when a set is given`, async () => {
      try {
        await service[method]({
          set: 'grottocenter:sound',
          limit: -5,
          offset: -3,
        });
      } catch (e) {
        // See above
      }
      const { params } = calls[0];
      // Last two parameters: limit + 1 and offset
      params.slice(-2).should.eql([51, 0]);
    });
  });

  it('countRecords counts in SQL and binds the set as a parameter', async () => {
    const count = await service.countRecords({ set: 'grottocenter:sound' });
    count.should.equal(0);
    calls.should.have.length(1);
    calls[0].sql.should.match(/count\(\*\)/);
    calls[0].sql.should.match(/\$\d = ANY\(list_sets\)/);
    calls[0].params.should.containEql('grottocenter:sound');
  });
});
