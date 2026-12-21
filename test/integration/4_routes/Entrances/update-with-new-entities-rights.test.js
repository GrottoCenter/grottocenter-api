const supertest = require('supertest');
const should = require('should');
const AuthTokenService = require('../../AuthTokenService');

describe('Entrance update-with-new-entities rights', () => {
  let userToken;
  let moderatorToken;
  let adminModeratorToken;
  let entranceId;

  before(async () => {
    userToken = await AuthTokenService.getRawBearerUserToken();
    moderatorToken = await AuthTokenService.getRawBearerModeratorToken();
    // Holds both Administrator and Moderator: the endpoint needs Moderator,
    // and Administrator alone does not imply it.
    adminModeratorToken = await AuthTokenService.getRawBearerAllGroupsToken();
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
  });

  afterEach(async () => {
    await TEntrance.destroy({ id: entranceId });
  });

  const put = (entrance, token) =>
    supertest(sails.hooks.http.app)
      .put(`/api/v1/entrances/${entranceId}/new-entities`)
      .send({ entrance })
      .set('Authorization', token)
      .set('Content-type', 'application/json')
      .set('Accept', 'application/json');

  const current = () => TEntrance.findOne(entranceId);

  it('refuses a user who is not a Moderator and writes nothing', async () => {
    await put({ isSensitive: false }, userToken).expect(403);

    should((await current()).isSensitive).be.true();
  });

  it('refuses to unmark a sensitive entrance for a Moderator who is not an Administrator', async () => {
    await put({ isSensitive: false }, moderatorToken).expect(403);

    should((await current()).isSensitive).be.true();
  });

  it('refuses to change a locked sensitivity for a Moderator who is not an Administrator', async () => {
    await TEntrance.updateOne(entranceId).set({
      isSensitive: false,
      isSensitiveLocked: true,
    });

    await put({ isSensitive: true }, moderatorToken).expect(403);

    should((await current()).isSensitive).be.false();
  });

  it('keeps the coordinates and the lock of a sensitive entrance for a Moderator who is not an Administrator', async () => {
    await put(
      { latitude: '12.5', longitude: '13.5', isSensitiveLocked: true },
      moderatorToken
    ).expect(200);

    const entrance = await current();
    should(Number(entrance.latitude)).equal(30);
    should(Number(entrance.longitude)).equal(30);
    should(entrance.isSensitiveLocked).not.be.true();
  });

  it('lets an Administrator who is a Moderator unmark the entrance and move it', async () => {
    await put(
      { isSensitive: false, latitude: '12.5', longitude: '13.5' },
      adminModeratorToken
    ).expect(200);

    const entrance = await current();
    should(entrance.isSensitive).be.false();
    should(Number(entrance.latitude)).equal(12.5);
  });
});
