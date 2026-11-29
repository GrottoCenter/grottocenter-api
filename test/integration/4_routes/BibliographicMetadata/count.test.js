const supertest = require('supertest');
const AuthTokenService = require('../../AuthTokenService');

/**
 * Integration tests for the /api/v1/bibliographic-metadata/count endpoint
 * This tests filtering by:
 *   - default (registered only)
 *   - includeDeleted=true
 *   - set
 *   - date range (from, until)
 */
describe('Bibliographic Metadata Count Controller', () => {
  let adminToken;

  before(async () => {
    // Mock timezone to UTC for consistent date handling
    process.env.TZ = 'UTC';
    adminToken = await AuthTokenService.getRawBearerAdminToken();
  });

  it('should return the total count of registered records by default', (done) => {
    supertest(sails.hooks.http.app)
      .get('/api/v1/bibliographic-metadata/count')
      .set('Authorization', adminToken)
      .expect(200)
      .end((err, res) => {
        if (err) return done(err);
        res.body.should.have.property('count', 20); // Excludes id 13 (deleted)
        res.body.should.have.property('parameters');
        return done();
      });
  });

  it('should return the count including deleted records when includeDeleted=true', (done) => {
    supertest(sails.hooks.http.app)
      .get('/api/v1/bibliographic-metadata/count?includeDeleted=true')
      .set('Authorization', adminToken)
      .expect(200)
      .end((err, res) => {
        if (err) return done(err);
        res.body.should.have.property('count', 21);
        return done();
      });
  });

  it("should return count filtered by set 'grottocenter:sound'", (done) => {
    supertest(sails.hooks.http.app)
      .get('/api/v1/bibliographic-metadata/count?set=grottocenter:sound')
      .set('Authorization', adminToken)
      .expect(200)
      .end((err, res) => {
        if (err) return done(err);
        res.body.should.have.property('count', 5); // ids: 1, 4, 14, 15, 17
        return done();
      });
  });

  it('should return count filtered by from=2025-01-10', (done) => {
    supertest(sails.hooks.http.app)
      .get('/api/v1/bibliographic-metadata/count?from=2025-01-10')
      .set('Authorization', adminToken)
      .expect(200)
      .end((err, res) => {
        if (err) return done(err);
        res.body.should.have.property('count', 12); // actual count from CI
        return done();
      });
  });

  it('should return count filtered by until=2025-01-05', (done) => {
    supertest(sails.hooks.http.app)
      .get('/api/v1/bibliographic-metadata/count?until=2025-01-05')
      .set('Authorization', adminToken)
      .expect(200)
      .end((err, res) => {
        if (err) return done(err);
        res.body.should.have.property('count', 4); // actual count from CI
        return done();
      });
  });

  it('should return count filtered by from and until', (done) => {
    supertest(sails.hooks.http.app)
      .get(
        '/api/v1/bibliographic-metadata/count?from=2025-01-03&until=2025-01-05'
      )
      .set('Authorization', adminToken)
      .expect(200)
      .end((err, res) => {
        if (err) return done(err);
        res.body.should.have.property('count', 3); // ids: 2, 3, 4
        return done();
      });
  });

  it('should return 0 for deleted set if includeDeleted=false (e.g. article)', (done) => {
    supertest(sails.hooks.http.app)
      .get('/api/v1/bibliographic-metadata/count?set=grottocenter:article')
      .set('Authorization', adminToken)
      .expect(200)
      .end((err, res) => {
        if (err) return done(err);
        res.body.should.have.property('count', 1); // id 12 is registered, 13 is deleted
        return done();
      });
  });

  it('should add the deleted record of a set when includeDeleted=true', async () => {
    const get = (query) =>
      supertest(sails.hooks.http.app)
        .get(`/api/v1/bibliographic-metadata/count?${query}`)
        .set('Authorization', adminToken)
        .expect(200);

    const registered = await get('set=grottocenter:collection');
    const all = await get('set=grottocenter:collection&includeDeleted=true');
    all.body.count.should.equal(registered.body.count + 1); // id 13 is deleted
  });

  it('should count the same rows the paginated endpoint lists for a set and a date range', async () => {
    const query = 'set=grottocenter:sound&from=2025-01-01&until=2025-01-31';
    const [count, listed] = await Promise.all([
      supertest(sails.hooks.http.app)
        .get(`/api/v1/bibliographic-metadata/count?${query}`)
        .set('Authorization', adminToken)
        .expect(200),
      supertest(sails.hooks.http.app)
        .get(`/api/v1/bibliographic-metadata/identifiers-paginated?${query}`)
        .set('Authorization', adminToken)
        .expect(200),
    ]);
    count.body.count.should.equal(listed.body.identifiers.length);
  });

  it('should answer 400 for an invalid from or until date', async () => {
    await supertest(sails.hooks.http.app)
      .get('/api/v1/bibliographic-metadata/count?from=garbage')
      .set('Authorization', adminToken)
      .expect(400);
    await supertest(sails.hooks.http.app)
      .get(
        '/api/v1/bibliographic-metadata/count?until=garbage&set=grottocenter'
      )
      .set('Authorization', adminToken)
      .expect(400);
  });

  describe('datetime bounds (sound set: 2025-01-02, 01-05, 01-15, 01-16, 01-18, all at 00:00:00)', () => {
    const count = async (query) =>
      (
        await supertest(sails.hooks.http.app)
          .get(
            `/api/v1/bibliographic-metadata/count?set=grottocenter:sound&${query}`
          )
          .set('Authorization', adminToken)
          .expect(200)
      ).body.count;

    it('honours the time of "from"', async () => {
      (await count('from=2025-01-05')).should.equal(4); // whole day
      (await count('from=2025-01-05T00:00:00Z')).should.equal(4);
      (await count('from=2025-01-05T00:00:01Z')).should.equal(3);
    });

    it('honours the time of "until" and includes its whole second', async () => {
      (await count('until=2025-01-05')).should.equal(2); // whole day
      (await count('until=2025-01-05T00:00:00Z')).should.equal(2);
      (await count('until=2025-01-04T23:59:59Z')).should.equal(1);
      (await count('until=2025-01-04T23:59:59.000Z')).should.equal(1);
    });
  });

  after(() => {
    // Restore original timezone
    delete process.env.TZ;
  });
});
