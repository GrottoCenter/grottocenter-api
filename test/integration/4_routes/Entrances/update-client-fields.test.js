const supertest = require('supertest');
const should = require('should');
const sinon = require('sinon');
const AuthTokenService = require('../../AuthTokenService');

describe('Entrance update: client-updatable fields', () => {
  let userToken;
  let adminToken;
  let caveId;
  let entranceId;
  let enqueueStub;

  before(async () => {
    userToken = await AuthTokenService.getRawBearerUserToken();
    adminToken = await AuthTokenService.getRawBearerAdminToken();
    // Required here, not at the top of the file: Sails re-requires api/ when
    // it lifts, and the controller calls the re-required copy.
    // eslint-disable-next-line global-require
    const EnrichmentQueueService = require('../../../../api/services/EnrichmentQueueService');
    enqueueStub = sinon.stub(EnrichmentQueueService, 'enqueue').resolves();
  });

  after(() => {
    enqueueStub.restore();
  });

  beforeEach(async () => {
    caveId = (await TCave.create({ author: 1 }).fetch()).id;
    entranceId = (
      await TEntrance.create({
        author: 1,
        cave: caveId,
        latitude: '30',
        longitude: '30',
        isSensitive: true,
        idDbImport: '4242',
        nameDbImport: 'Some database',
      }).fetch()
    ).id;
    await TName.create({
      entrance: entranceId,
      name: 'Client fields entrance',
      isMain: true,
      author: 1,
      language: 'eng',
    });
  });

  afterEach(async () => {
    await TName.destroy({ entrance: entranceId });
    await TEntrance.destroyOne(entranceId);
    await TCave.destroyOne(caveId);
  });

  const put = (body, token) =>
    supertest(sails.hooks.http.app)
      .put(`/api/v1/entrances/${entranceId}`)
      .set('Authorization', token)
      .set('Content-type', 'application/json')
      .set('Accept', 'application/json')
      .send(body);

  const current = () => TEntrance.findOne(entranceId);

  describe('Coordinates of a sensitive entrance', () => {
    it('keeps them when a user who is not an Administrator sends coordinates without isSensitive', async () => {
      await put({ latitude: 12.5, longitude: 13.5 }, userToken).expect(200);

      const entrance = await current();
      should(Number(entrance.latitude)).equal(30);
      should(Number(entrance.longitude)).equal(30);
      should(entrance.isSensitive).be.true();
    });

    it('keeps them when a user who is not an Administrator sends coordinates with isSensitive: true', async () => {
      await put(
        { isSensitive: true, latitude: 12.5, longitude: 13.5 },
        userToken
      ).expect(200);

      const entrance = await current();
      should(Number(entrance.latitude)).equal(30);
      should(Number(entrance.longitude)).equal(30);
    });

    it('lets an Administrator change them', async () => {
      await put({ latitude: 12.5, longitude: 13.5 }, adminToken).expect(200);

      const entrance = await current();
      should(Number(entrance.latitude)).equal(12.5);
      should(Number(entrance.longitude)).equal(13.5);
    });
  });

  describe('Fields a client cannot set', () => {
    it('ignores deletion, merge, authorship, dates and import identifiers', async () => {
      const before = await current();

      await put(
        {
          isSensitive: true,
          isDeleted: true,
          redirectTo: 1,
          author: 2,
          reviewer: 2,
          dateInscription: '2001-01-01T00:00:00.000Z',
          dateReviewed: '2001-01-01T00:00:00.000Z',
          idDbImport: '9999',
          nameDbImport: 'Another database',
          isOfInterest: true,
          hasContributions: true,
        },
        adminToken
      ).expect(200);

      const entrance = await current();
      should(entrance.isDeleted).be.false();
      should(entrance.redirectTo).be.null();
      should(entrance.author).equal(1);
      should(entrance.dateInscription).eql(before.dateInscription);
      should(entrance.idDbImport).equal('4242');
      should(entrance.nameDbImport).equal('Some database');
      should(entrance.isOfInterest).be.false();
    });

    it('records the caller as reviewer whatever the body says', async () => {
      const res = await put({ reviewer: 2 }, userToken).expect(200);

      should(res.body.reviewer.id).equal(3);
    });

    it('still applies the documented fields', async () => {
      const res = await put(
        {
          altitude: 1234,
          yearDiscovery: 1990,
          city: 'A city',
          contact: 'A contact',
          hasBat: true,
        },
        userToken
      ).expect(200);

      should(res.body.altitude).equal(1234);
      should(res.body.discoveryYear).equal(1990);
      should(res.body.city).equal('A city');
      should(res.body.hasBat).be.true();
      should((await current()).contact).equal('A contact');
    });
  });
});
