const supertest = require('supertest');
const should = require('should');
const AuthTokenService = require('../../AuthTokenService');

describe('Entrance update with new entities: client fields and sensitive entrances', () => {
  // The merge is Moderator only: a moderator who is not an Administrator,
  // and one who is both.
  let moderatorToken;
  let adminModeratorToken;
  let caveId;
  let entranceId;

  before(async () => {
    moderatorToken = await AuthTokenService.getRawBearerModeratorToken();
    adminModeratorToken = await AuthTokenService.getRawBearerAllGroupsToken();
  });

  const createEntrance = async (attributes) => {
    entranceId = (
      await TEntrance.create({
        author: 1,
        cave: caveId,
        latitude: '30',
        longitude: '30',
        idDbImport: '4242',
        ...attributes,
      }).fetch()
    ).id;
  };

  beforeEach(async () => {
    caveId = (await TCave.create({ author: 1 }).fetch()).id;
  });

  afterEach(async () => {
    await TName.destroy({ entrance: entranceId });
    await TLocation.destroy({ entrance: entranceId });
    await TRigging.destroy({ entrance: entranceId });
    await TEntrance.destroyOne(entranceId);
    await TCave.destroyOne(caveId);
  });

  const put = (
    entrance,
    token,
    newNames = [],
    newLocations = [],
    newRiggings = []
  ) =>
    supertest(sails.hooks.http.app)
      .put(`/api/v1/entrances/${entranceId}/new-entities`)
      .set('Authorization', token)
      .set('Content-type', 'application/json')
      .set('Accept', 'application/json')
      .send({ entrance, newNames, newLocations, newRiggings });

  const current = () => TEntrance.findOne(entranceId);

  const locationOf = (entrance, title) => ({
    author: 1,
    title,
    body: `${title} body`,
    language: 'eng',
    entrance,
    relevance: 1,
  });

  describe('On a sensitive entrance, for a moderator who is not an Administrator', () => {
    beforeEach(() => createEntrance({ isSensitive: true }));

    it('keeps the coordinates and applies the other fields', async () => {
      await put(
        { latitude: 12.5, longitude: 13.5, altitude: 77 },
        moderatorToken
      ).expect(200);

      const entrance = await current();
      should(Number(entrance.latitude)).equal(30);
      should(Number(entrance.longitude)).equal(30);
      should(entrance.altitude).equal(77);
    });

    it('refuses isSensitive: false with 403 and writes nothing', async () => {
      await put({ isSensitive: false, altitude: 77 }, moderatorToken, [
        { name: 'Not created', language: 'fra', author: 1 },
      ]).expect(403);

      const entrance = await current();
      should(entrance.isSensitive).be.true();
      should(entrance.altitude).be.null();
      should(
        await TName.count({ entrance: entranceId, name: 'Not created' })
      ).equal(0);
    });
  });

  describe('Locations of a sensitive entrance, for a moderator who is not an Administrator', () => {
    let locationId;

    beforeEach(async () => {
      await createEntrance({ isSensitive: true });
      locationId = (
        await TLocation.create(locationOf(entranceId, 'Kept')).fetch()
      ).id;
    });

    it('keeps the existing locations when the list is empty and links the new ones', async () => {
      await put(
        { locations: [] },
        moderatorToken,
        [],
        [{ title: 'New', body: 'New body', language: 'eng', author: 1 }]
      ).expect(200);

      const titles = (await TLocation.find({ entrance: entranceId }))
        .map((location) => location.title)
        .sort();
      should(titles).deepEqual(['Kept', 'New']);
      should((await TLocation.findOne(locationId)).entrance).equal(entranceId);
    });
  });

  describe('Kept children of another entrance', () => {
    let otherEntranceId;
    let otherLocationId;

    beforeEach(async () => {
      otherEntranceId = (
        await TEntrance.create({
          author: 1,
          cave: caveId,
          latitude: '31',
          longitude: '31',
          isSensitive: true,
        }).fetch()
      ).id;
      otherLocationId = (
        await TLocation.create(locationOf(otherEntranceId, 'Other')).fetch()
      ).id;
      await createEntrance({ isSensitive: false });
    });

    afterEach(async () => {
      await TLocation.destroy({ entrance: otherEntranceId });
      await TEntrance.destroyOne(otherEntranceId);
    });

    it('refuses a location id of another entrance with 400 and leaves it there', async () => {
      await put({ locations: [otherLocationId] }, moderatorToken).expect(400);

      should((await TLocation.findOne(otherLocationId)).entrance).equal(
        otherEntranceId
      );
      should(await TLocation.count({ entrance: entranceId })).equal(0);
    });

    it('refuses a list that is not an array of ids with 400', async () => {
      await put({ locations: otherLocationId }, adminModeratorToken).expect(
        400
      );
      await put({ names: [null] }, adminModeratorToken).expect(400);
    });

    it('refuses an id above the integer range with 400', async () => {
      await put({ names: [3000000000] }, adminModeratorToken).expect(400);
      await put({ locations: ['2147483648'] }, adminModeratorToken).expect(400);
    });

    it('keeps the listed locations of the entrance itself', async () => {
      const ownLocationId = (
        await TLocation.create(locationOf(entranceId, 'Own')).fetch()
      ).id;

      await put({ locations: [ownLocationId] }, moderatorToken).expect(200);

      should((await TLocation.findOne(ownLocationId)).entrance).equal(
        entranceId
      );
    });

    // t_location.id_entrance is NOT NULL in the real schema, so a location
    // left out of the list cannot be detached: it is soft-deleted and stays
    // on the entrance.
    it('soft-deletes the locations left out of the list and keeps them on the entrance', async () => {
      const moderator = await TCaver.findOne({
        mail: 'moderator1@moderator1.com',
      });
      const create = async (title, attributes = {}) =>
        (
          await TLocation.create({
            ...locationOf(entranceId, title),
            ...attributes,
          }).fetch()
        ).id;
      const keptId = await create('Kept');
      const droppedId = await create('Dropped');
      const alreadyDeletedId = await create('Already deleted', {
        isDeleted: true,
        reviewer: 2,
      });

      await put(
        { locations: [String(keptId)] },
        moderatorToken,
        [],
        [{ title: 'New', body: 'New body', language: 'eng', author: 1 }]
      ).expect(200);

      const locations = await TLocation.find({ entrance: entranceId });
      const state = Object.fromEntries(
        locations.map((location) => [location.title, location.isDeleted])
      );
      should(state).eql({
        Kept: false,
        Dropped: true,
        'Already deleted': true,
        New: false,
      });
      should((await TLocation.findOne(droppedId)).reviewer).equal(moderator.id);
      should((await TLocation.findOne(alreadyDeletedId)).reviewer).equal(2);
    });

    it('soft-deletes every location of the entrance for an empty list', async () => {
      const locationId = (
        await TLocation.create(locationOf(entranceId, 'Dropped')).fetch()
      ).id;

      await put({ locations: [] }, moderatorToken).expect(200);

      const location = await TLocation.findOne(locationId);
      should(location.entrance).equal(entranceId);
      should(location.isDeleted).be.true();
    });
  });

  describe('On an entrance whose sensitivity is locked, for a moderator who is not an Administrator', () => {
    beforeEach(() =>
      createEntrance({ isSensitive: false, isSensitiveLocked: true })
    );

    it('refuses a sensitivity change with 403', async () => {
      await put({ isSensitive: true }, moderatorToken).expect(403);

      should((await current()).isSensitive).be.false();
    });

    it('ignores isSensitiveLocked', async () => {
      await put({ isSensitiveLocked: false }, moderatorToken).expect(200);

      should((await current()).isSensitiveLocked).be.true();
    });
  });

  describe('For an Administrator', () => {
    beforeEach(() =>
      createEntrance({ isSensitive: true, isSensitiveLocked: true })
    );

    it('moves and unmarks a sensitive entrance', async () => {
      await put(
        { latitude: 12.5, longitude: 13.5, isSensitive: false },
        adminModeratorToken
      ).expect(200);

      const entrance = await current();
      should(Number(entrance.latitude)).equal(12.5);
      should(Number(entrance.longitude)).equal(13.5);
      should(entrance.isSensitive).be.false();
    });
  });

  describe('Fields a client cannot set', () => {
    beforeEach(() => createEntrance({ isSensitive: false }));

    it('ignores deletion, merge state, import identifiers and isOfInterest', async () => {
      await put(
        {
          isDeleted: true,
          redirectTo: 1,
          idDbImport: '9999',
          isOfInterest: true,
          dateInscription: '2001-01-01T00:00:00.000Z',
        },
        adminModeratorToken
      ).expect(200);

      const entrance = await current();
      should(entrance.isDeleted).be.false();
      should(entrance.redirectTo).be.null();
      should(entrance.idDbImport).equal('4242');
      should(entrance.isOfInterest).be.false();
    });

    it('answers 400 for a boolean field that is not a boolean', async () => {
      await put({ isSensitive: 'yes' }, moderatorToken).expect(400);
      await put({ hasBat: 'yes' }, moderatorToken).expect(400);
    });

    it('sets the caller as reviewer', async () => {
      const moderator = await TCaver.findOne({
        mail: 'moderator1@moderator1.com',
      });
      await put({ reviewer: 2, altitude: 5 }, moderatorToken).expect(200);

      should((await current()).reviewer).equal(moderator.id);
    });

    it('writes geology when sent and leaves it untouched otherwise', async () => {
      await put({ geology: 'Q1234' }, moderatorToken).expect(200);
      await put({ altitude: 5 }, moderatorToken).expect(200);

      should((await current()).geology).equal('Q1234');
    });

    it('creates the riggings given in newRiggings', async () => {
      await put(
        { riggings: [] },
        moderatorToken,
        [],
        [],
        [
          {
            title: 'Merged rigging',
            obstacles: 'P10',
            language: 'eng',
            author: 1,
            relevance: 1,
          },
        ]
      ).expect(200);

      const riggings = await TRigging.find({ entrance: entranceId });
      should(riggings.map((rigging) => rigging.title)).eql(['Merged rigging']);
    });

    it('applies the author picked by the duplicate merge', async () => {
      await put({ author: 2 }, moderatorToken).expect(200);

      should((await current()).author).equal(2);
    });
  });
});
