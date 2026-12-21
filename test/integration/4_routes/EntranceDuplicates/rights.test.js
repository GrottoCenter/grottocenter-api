const supertest = require('supertest');
const should = require('should');
const AuthTokenService = require('../../AuthTokenService');

describe('EntranceDuplicate rights and sensitive content', () => {
  let userToken;
  let moderatorToken;
  let adminModeratorToken;
  let caveId;
  let sensitiveEntranceId;
  let sensitiveDuplicateId;
  let publicDuplicateId;

  const content = (latitude) => ({
    entrance: { latitude, longitude: latitude },
    nameDescLoc: {
      name: { text: 'Imported name', language: 'eng' },
      location: { body: 'Imported location text', language: 'eng' },
    },
  });

  before(async () => {
    userToken = await AuthTokenService.getRawBearerUserToken();
    moderatorToken = await AuthTokenService.getRawBearerModeratorToken();
    // Holds both Administrator and Moderator: duplicates need Moderator, and
    // Administrator alone does not imply it.
    adminModeratorToken = await AuthTokenService.getRawBearerAllGroupsToken();

    caveId = (
      await TCave.create({ author: 1, latitude: '41', longitude: '41' }).fetch()
    ).id;
    sensitiveEntranceId = (
      await TEntrance.create({
        author: 1,
        cave: caveId,
        latitude: '41',
        longitude: '41',
        isSensitive: true,
      }).fetch()
    ).id;
    sensitiveDuplicateId = (
      await TEntranceDuplicate.create({
        author: 1,
        entrance: sensitiveEntranceId,
        content: {
          ...content('41'),
          entrance: { ...content('41').entrance, cave: caveId },
        },
        dateInscription: new Date(),
      }).fetch()
    ).id;
    publicDuplicateId = (
      await TEntranceDuplicate.create({
        author: 1,
        entrance: 1,
        content: content('42'),
        dateInscription: new Date(),
      }).fetch()
    ).id;
  });

  after(async () => {
    await TEntranceDuplicate.destroy({
      id: [sensitiveDuplicateId, publicDuplicateId],
    });
    await TEntrance.destroyOne(sensitiveEntranceId);
    await TCave.destroyOne(caveId);
  });

  const get = (path, token) =>
    supertest(sails.hooks.http.app)
      .get(path)
      .set('Authorization', token)
      .set('Accept', 'application/json');

  const listAll = async (token) =>
    (await get('/api/v1/entrance-duplicates?limit=1000', token).expect(206))
      .body.duplicates;

  describe('GET /entrance-duplicates', () => {
    it('refuses a user who is not a Moderator', async () => {
      await get('/api/v1/entrance-duplicates', userToken).expect(403);
    });

    it('hides the coordinates and location text of a sensitive entrance from a Moderator who is not an Administrator', async () => {
      const list = await listAll(moderatorToken);
      const sensitive = list.find((d) => d.id === sensitiveDuplicateId);
      const visible = list.find((d) => d.id === publicDuplicateId);

      should(sensitive.content.entrance.latitude).be.null();
      should(sensitive.content.entrance.longitude).be.null();
      should(sensitive.content.nameDescLoc).not.have.property('location');
      should(sensitive.content.nameDescLoc.name.text).equal('Imported name');
      should(visible.content.entrance.latitude).equal('42');
      should(visible.content.nameDescLoc.location.body).equal(
        'Imported location text'
      );
    });

    it('shows everything to an Administrator who is a Moderator', async () => {
      const list = await listAll(adminModeratorToken);
      const sensitive = list.find((d) => d.id === sensitiveDuplicateId);

      should(sensitive.content.entrance.latitude).equal('41');
      should(sensitive.content.nameDescLoc.location.body).equal(
        'Imported location text'
      );
    });

    it('sorts by an accepted column and order', async () => {
      const { body } = await get(
        '/api/v1/entrance-duplicates?sortBy=id&orderBy=desc&limit=1000',
        moderatorToken
      ).expect(206);

      const ids = body.duplicates.map((d) => d.id);
      should(ids).eql([...ids].sort((a, b) => b - a));
    });

    it('returns 400 on an unknown sort column', async () => {
      await get(
        '/api/v1/entrance-duplicates?sortBy=content',
        moderatorToken
      ).expect(400);
    });

    it('returns 400 on an unknown order', async () => {
      await get(
        '/api/v1/entrance-duplicates?sortBy=id&orderBy=sideways',
        moderatorToken
      ).expect(400);
    });
  });

  describe('GET /entrance-duplicates/:id', () => {
    it('refuses a user who is not a Moderator', async () => {
      await get(
        `/api/v1/entrance-duplicates/${sensitiveDuplicateId}`,
        userToken
      ).expect(403);
    });

    it('hides the coordinates and location text of a sensitive entrance from a Moderator who is not an Administrator', async () => {
      const { body } = await get(
        `/api/v1/entrance-duplicates/${sensitiveDuplicateId}`,
        moderatorToken
      ).expect(200);

      should(body.entrance.latitude).be.null();
      should(body.content.latitude).be.null();
      should(body.content.longitude).be.null();
      should(body.content.cave.latitude).be.null();
      should(body.content.cave.longitude).be.null();
      should(body.content.locations).eql([]);
      should(JSON.stringify(body)).not.containEql('Imported location text');
    });

    it('shows everything to an Administrator who is a Moderator', async () => {
      const { body } = await get(
        `/api/v1/entrance-duplicates/${sensitiveDuplicateId}`,
        adminModeratorToken
      ).expect(200);

      should(body.content.latitude).equal('41');
      should(body.content.locations[0].body).equal('Imported location text');
    });
  });
});
