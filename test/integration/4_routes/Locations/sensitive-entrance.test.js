const supertest = require('supertest');
const should = require('should');
const AuthTokenService = require('../../AuthTokenService');

// Locations of a sensitive entrance are shown to Administrators only (as on
// GET /entrances/:id and GET /locations/:id/snapshots): the location actions
// refuse anyone else.
describe('Locations of a sensitive entrance', () => {
  let userToken;
  let moderatorToken;
  let adminToken;
  let entranceId;
  let locationId;

  before(async () => {
    userToken = await AuthTokenService.getRawBearerUserToken();
    moderatorToken = await AuthTokenService.getRawBearerModeratorToken();
    adminToken = await AuthTokenService.getRawBearerAdminToken();
  });

  beforeEach(async () => {
    entranceId = (
      await TEntrance.create({
        author: 1,
        latitude: '30',
        longitude: '30',
        isSensitive: true,
      }).fetch()
    ).id;
    locationId = (
      await TLocation.create({
        author: 1,
        title: 'Hidden title',
        body: 'Hidden body',
        language: 'eng',
        entrance: entranceId,
        relevance: 1,
      }).fetch()
    ).id;
  });

  afterEach(async () => {
    await TLocation.destroy({ entrance: entranceId });
    await TEntrance.destroyOne(entranceId);
  });

  const current = () => TLocation.findOne(locationId);
  const request = (method, path, token) =>
    supertest(sails.hooks.http.app)
      [method](path)
      .set('Authorization', token)
      .set('Content-type', 'application/json')
      .set('Accept', 'application/json');

  describe('PUT /locations/:id', () => {
    it('refuses an empty update from a user who is not an Administrator, without the location text', async () => {
      const res = await request(
        'put',
        `/api/v1/locations/${locationId}`,
        userToken
      )
        .send({})
        .expect(403);

      should(JSON.stringify(res.body)).not.containEql('Hidden');
    });

    it('refuses a text update from a user who is not an Administrator and writes nothing', async () => {
      await request('put', `/api/v1/locations/${locationId}`, userToken)
        .send({ body: 'New body' })
        .expect(403);

      should((await current()).body).equal('Hidden body');
    });

    it('lets an Administrator update it', async () => {
      const res = await request(
        'put',
        `/api/v1/locations/${locationId}`,
        adminToken
      )
        .send({ body: 'New body' })
        .expect(200);

      should(res.body.body).equal('New body');
    });
  });

  describe('DELETE /locations/:id', () => {
    it('refuses a Moderator who is not an Administrator and keeps the location', async () => {
      const res = await request(
        'delete',
        `/api/v1/locations/${locationId}`,
        moderatorToken
      ).expect(403);

      should(JSON.stringify(res.body)).not.containEql('Hidden');
      should((await current()).isDeleted).be.false();
    });

    it('lets an Administrator delete it', async () => {
      // The test database has no soft-delete trigger on t_location: the
      // response is what tells the delete went through.
      const res = await request(
        'delete',
        `/api/v1/locations/${locationId}`,
        adminToken
      ).expect(200);

      should(res.body.isDeleted).be.true();
    });
  });

  describe('POST /locations/:id/restore', () => {
    beforeEach(async () => {
      await TLocation.updateOne({ id: locationId }).set({ isDeleted: true });
    });

    it('refuses a Moderator who is not an Administrator and keeps it deleted', async () => {
      const res = await request(
        'post',
        `/api/v1/locations/${locationId}/restore`,
        moderatorToken
      ).expect(403);

      should(JSON.stringify(res.body)).not.containEql('Hidden');
      should((await current()).isDeleted).be.true();
    });

    it('lets an Administrator restore it', async () => {
      await request(
        'post',
        `/api/v1/locations/${locationId}/restore`,
        adminToken
      ).expect(200);

      should((await current()).isDeleted).be.false();
    });
  });

  describe('PATCH /locations/:id/move-relevance', () => {
    beforeEach(async () => {
      await TLocation.create({
        author: 1,
        title: 'Other hidden title',
        body: 'Other hidden body',
        language: 'eng',
        entrance: entranceId,
        relevance: 2,
      });
    });

    it('refuses a user who is not an Administrator, without the location text', async () => {
      const res = await request(
        'patch',
        `/api/v1/locations/${locationId}/move-relevance`,
        userToken
      )
        .send({ direction: 1 })
        .expect(403);

      should(JSON.stringify(res.body)).not.containEql('Hidden');
      should((await current()).relevance).equal(1);
    });

    it('lets an Administrator move it', async () => {
      await request(
        'patch',
        `/api/v1/locations/${locationId}/move-relevance`,
        adminToken
      )
        .send({ direction: 1 })
        .expect(200);

      should((await current()).relevance).equal(2);
    });
  });
});
