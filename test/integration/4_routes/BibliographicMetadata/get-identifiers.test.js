const supertest = require('supertest');
const AuthTokenService = require('../../AuthTokenService');

/**
 * Integration tests for the deprecated /api/v1/bibliographic-metadata/identifiers endpoint:
 * it requires `limit` and then answers like /identifiers-paginated. Filtering and paging are
 * covered by the identifiers-paginated tests.
 */
describe('Bibliographic Metadata Get Identifiers Controller', () => {
  let adminToken;
  const url = '/api/v1/bibliographic-metadata/identifiers';

  before(async () => {
    process.env.TZ = 'UTC';
    adminToken = await AuthTokenService.getRawBearerAdminToken();
  });

  after(() => {
    delete process.env.TZ;
  });

  [
    '',
    '?set=grottocenter:sound',
    '?limit=',
    '?limit=0',
    '?limit=-5',
    '?limit=abc',
    '?limit=5abc',
    '?limit=1e3',
  ].forEach((query) => {
    it(`should answer 400 and point to identifiers-paginated for "${query}"`, async () => {
      const res = await supertest(sails.hooks.http.app)
        .get(`${url}${query}`)
        .set('Authorization', adminToken)
        .expect(400);
      res.body.message.should.match(/limit parameter is required/);
      res.body.message.should.match(/identifiers-paginated/);
    });
  });

  it('should answer like identifiers-paginated when limit is given', async () => {
    const [alias, paginated] = await Promise.all([
      supertest(sails.hooks.http.app)
        .get(`${url}?limit=5&offset=2&set=grottocenter:sound`)
        .set('Authorization', adminToken)
        .expect(200),
      supertest(sails.hooks.http.app)
        .get(`${url}-paginated?limit=5&offset=2&set=grottocenter:sound`)
        .set('Authorization', adminToken)
        .expect(200),
    ]);
    alias.body.identifiers.length.should.be.above(0);
    alias.body.should.eql(paginated.body);
  });

  it('should cap an oversized limit at 1000', async () => {
    const res = await supertest(sails.hooks.http.app)
      .get(`${url}?limit=1000000`)
      .set('Authorization', adminToken)
      .expect(200);
    res.body.pagination.should.have.property('limit', 1000);
  });

  it('should answer 400 for an invalid from or until date', async () => {
    await supertest(sails.hooks.http.app)
      .get(`${url}?limit=5&from=invalid-date`)
      .set('Authorization', adminToken)
      .expect(400);
    await supertest(sails.hooks.http.app)
      .get(`${url}?limit=5&until=not-a-date`)
      .set('Authorization', adminToken)
      .expect(400);
  });
});
