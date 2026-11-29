const sinon = require('sinon');

describe('BibliographicMetadataService SQL filters', () => {
  let service;
  let stub;

  before(() => {
    // Taken here, not at the top of the file: Sails re-requires api/ when it lifts
    service = sails.services.bibliographicmetadataservice;
  });

  beforeEach(() => {
    // No row matches: the count is 0 and a page holds no id
    stub = sinon.stub(sails, 'sendNativeQuery').callsFake(async (sql) => ({
      rows: sql.includes('count(*)') ? [{ count: 0 }] : [],
    }));
  });

  afterEach(() => {
    stub.restore();
  });

  // The query that selects the page, whatever its position among the calls
  const pageCall = () => {
    stub.callCount.should.be.above(0);
    return stub.getCalls().find((c) => c.args[0].includes('LIMIT')).args;
  };

  ['getOAIRecordsPaginated', 'getOAIIdentifiersPaginated'].forEach((method) => {
    it(`${method} bounds "until" at the end of that day when a set is given`, async () => {
      await service[method]({ set: 'grottocenter:sound', until: '2025-01-05' });
      const [sql, params] = pageCall();
      sql.should.match(/last_update <= \$\d::timestamp/);
      // An ISO string, so the bound does not depend on the time zone of the host
      params.should.containEql('2025-01-05T23:59:59.999Z');
    });

    it(`${method} starts "from" at midnight UTC when a set is given`, async () => {
      await service[method]({ set: 'grottocenter:sound', from: '2025-01-05' });
      const [sql, params] = pageCall();
      sql.should.match(/last_update >= \$\d::timestamp/);
      params.should.containEql('2025-01-05T00:00:00.000Z');
    });

    it(`${method} honours the time of a datetime bound, to the whole second`, async () => {
      await service[method]({
        set: 'grottocenter:sound',
        from: '2025-01-05T10:20:30Z',
        until: '2025-01-05T10:20:30Z',
      });
      const { 1: params } = pageCall();
      params.should.containEql('2025-01-05T10:20:30.000Z');
      params.should.containEql('2025-01-05T10:20:30.999Z');
    });

    it(`${method} keeps fractional seconds of an until datetime`, async () => {
      await service[method]({
        set: 'grottocenter:sound',
        until: '2025-01-05T10:20:30.250Z',
      });
      pageCall()[1].should.containEql('2025-01-05T10:20:30.250Z');
    });

    it(`${method} clamps a negative limit and offset when a set is given`, async () => {
      await service[method]({
        set: 'grottocenter:sound',
        limit: -5,
        offset: -3,
      });
      // Last two parameters: limit + 1 and offset
      pageCall()[1].slice(-2).should.eql([51, 0]);
    });
  });

  it('countRecords counts in SQL and binds the set as a parameter', async () => {
    const count = await service.countRecords({ set: 'grottocenter:sound' });
    count.should.equal(0);
    stub.callCount.should.equal(1);
    const [sql, params] = stub.firstCall.args;
    sql.should.match(/count\(\*\)/);
    sql.should.match(/\$\d = ANY\(list_sets\)/);
    params.should.containEql('grottocenter:sound');
  });
});
