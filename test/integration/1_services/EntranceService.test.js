const should = require('should');
const sinon = require('sinon');
const EntranceService = require('../../../api/services/EntranceService');
const AuthTokenService = require('../AuthTokenService');
const CommonService = require('../../../api/services/CommonService');
const CountryResolverService = require('../../../api/services/CountryResolverService');
const EnrichmentQueueService = require('../../../api/services/EnrichmentQueueService');

describe('EntranceService', () => {
  const userReq = {};
  const adminReq = {};

  before(async () => {
    userReq.token = await AuthTokenService.getUserToken();
    adminReq.token = await AuthTokenService.getAdminToken();
  });

  afterEach(() => {
    sinon.restore();
  });

  describe('getConvertedNameFromClientRequest()', () => {
    it('should extract name data from request', () => {
      const req = {
        token: { id: 1 },
        param: sinon.stub().returns({
          text: 'Test Entrance',
          language: 'en',
        }),
      };
      const result = EntranceService.getConvertedNameFromClientRequest(req);
      should(result.name.author).equal(1);
      should(result.name.text).equal('Test Entrance');
      should(result.name.language).equal('en');
    });
  });

  describe('getConvertedDataFromClientRequest()', () => {
    it('should keep only the client-settable fields of the body', () => {
      const req = {
        body: {
          id: 123,
          name: 'Test',
          latitude: 45.5,
          city: 'A city',
          isDeleted: true,
          redirectTo: 2,
          author: 2,
          reviewer: 2,
          dateInscription: '2001-01-01',
          idDbImport: '1',
          nameDbImport: 'db',
          featuredFile: 3,
        },
        param: sinon.stub(),
      };
      req.param.withArgs('isSensitive').returns(undefined);
      const result = EntranceService.getConvertedDataFromClientRequest(req);
      should(result.latitude).equal(45.5);
      should(result.city).equal('A city');
      [
        'id',
        'name',
        'isDeleted',
        'redirectTo',
        'author',
        'reviewer',
        'dateInscription',
        'idDbImport',
        'nameDbImport',
        'featuredFile',
      ].forEach((field) => should(result).not.have.property(field));
    });

    it('should handle isSensitive as string "true"', () => {
      const req = {
        body: {},
        param: sinon.stub(),
      };
      req.param.withArgs('isSensitive').returns('true');
      const result = EntranceService.getConvertedDataFromClientRequest(req);
      should(result.isSensitive).be.true();
    });

    it('should handle isSensitive as string "false"', () => {
      const req = {
        body: {},
        param: sinon.stub(),
      };
      req.param.withArgs('isSensitive').returns('false');
      const result = EntranceService.getConvertedDataFromClientRequest(req);
      should(result.isSensitive).be.false();
    });

    it('should handle isSensitive as boolean', () => {
      const req = {
        body: {},
        param: sinon.stub(),
      };
      req.param.withArgs('isSensitive').returns(true);
      const result = EntranceService.getConvertedDataFromClientRequest(req);
      should(result.isSensitive).be.true();
    });

    it('should coerce isSensitiveLocked from string "true"', () => {
      const req = {
        body: {},
        param: sinon.stub(),
      };
      req.param.withArgs('isSensitive').returns(undefined);
      req.param.withArgs('isSensitiveLocked').returns('true');
      const result = EntranceService.getConvertedDataFromClientRequest(req);
      should(result.isSensitiveLocked).be.true();
    });

    it('should set default geology', () => {
      const req = {
        body: {},
        param: sinon.stub(),
      };
      req.param.withArgs('isSensitive').returns(undefined);
      const result = EntranceService.getConvertedDataFromClientRequest(req);
      should(result.geology).equal('Q35758');
    });

    it('should keep provided geology', () => {
      const req = {
        body: { geology: 'Q12345' },
        param: sinon.stub(),
      };
      req.param.withArgs('isSensitive').returns(undefined);
      const result = EntranceService.getConvertedDataFromClientRequest(req);
      should(result.geology).equal('Q12345');
    });
  });

  describe('getMergeDataFromClientObject()', () => {
    it('keeps the client and merge fields, rounds integers, parses booleans and ignores the rest', () => {
      const result = EntranceService.getMergeDataFromClientObject({
        latitude: 45.5,
        city: 'A city',
        author: 2,
        names: [4, 5],
        altitude: '12.6',
        precision: null,
        isSensitive: 'true',
        hasBat: '0',
        id: 123,
        isDeleted: true,
        redirectTo: 2,
        reviewer: 2,
        dateInscription: '2001-01-01',
        idDbImport: '1',
        isOfInterest: true,
        featuredFile: 3,
      });
      should(result).eql({
        latitude: 45.5,
        city: 'A city',
        author: 2,
        names: [4, 5],
        altitude: 13,
        precision: null,
        isSensitive: true,
        hasBat: false,
      });
    });

    it('leaves absent fields out, geology included', () => {
      should(EntranceService.getMergeDataFromClientObject({})).eql({});
      should(EntranceService.getMergeDataFromClientObject()).eql({});
    });

    it('keeps geology when sent', () => {
      should(
        EntranceService.getMergeDataFromClientObject({ geology: 'Q1234' })
      ).eql({ geology: 'Q1234' });
    });
  });

  describe('findForeignMergeChildField()', () => {
    let caveId;
    let entranceId;
    let otherEntranceId;
    let ownNameId;
    let otherNameId;

    before(async () => {
      caveId = (await TCave.create({ author: 1 }).fetch()).id;
      const entrance = { author: 1, cave: caveId, latitude: 1, longitude: 1 };
      entranceId = (await TEntrance.create({ ...entrance }).fetch()).id;
      otherEntranceId = (await TEntrance.create({ ...entrance }).fetch()).id;
      const name = { author: 1, language: 'eng', isMain: true };
      ownNameId = (
        await TName.create({
          ...name,
          name: 'Own',
          entrance: entranceId,
        }).fetch()
      ).id;
      otherNameId = (
        await TName.create({
          ...name,
          name: 'Other',
          entrance: otherEntranceId,
        }).fetch()
      ).id;
    });

    after(async () => {
      await TName.destroy({ entrance: [entranceId, otherEntranceId] });
      await TEntrance.destroy({ id: [entranceId, otherEntranceId] });
      await TCave.destroyOne(caveId);
    });

    it('returns null when every listed id belongs to the entrance', async () => {
      should(
        await EntranceService.findForeignMergeChildField(
          { names: [ownNameId, String(ownNameId)], locations: [], city: 'A' },
          entranceId
        )
      ).be.null();
    });

    it('names the list holding an id of another entrance', async () => {
      should(
        await EntranceService.findForeignMergeChildField(
          { names: [ownNameId, otherNameId] },
          entranceId
        )
      ).equal('names');
    });

    it('names a list that is not an array of positive ids', async () => {
      const find = (data) =>
        EntranceService.findForeignMergeChildField(data, entranceId);
      should(await find({ comments: 3 })).equal('comments');
      should(await find({ riggings: [null] })).equal('riggings');
      should(await find({ descriptions: ['1a'] })).equal('descriptions');
      should(await find({ locations: [0] })).equal('locations');
      should(await find({ names: [3000000000] })).equal('names');
      should(await find({ names: ['2147483648'] })).equal('names');
    });
  });

  describe('firstInvalidBooleanField()', () => {
    it('names the first boolean field that is not a boolean', () => {
      should(
        EntranceService.firstInvalidBooleanField({
          isSensitive: true,
          hasBat: 'yes',
        })
      ).equal('hasBat');
    });

    it('returns null when every boolean field is valid or absent', () => {
      should(
        EntranceService.firstInvalidBooleanField({ isSensitive: '1' })
      ).be.null();
      should(EntranceService.firstInvalidBooleanField(undefined)).be.null();
    });
  });

  describe('applySensitivityRules()', () => {
    const user = false;
    const admin = true;
    const sensitive = { isSensitive: true, isSensitiveLocked: false };
    const notSensitive = { isSensitive: false, isSensitiveLocked: false };
    const coordinates = () => ({ latitude: 1.5, longitude: 2.5 });

    it('drops the coordinates of a sensitive entrance for a non-Administrator', async () => {
      const data = { ...coordinates(), city: 'A city' };
      should(
        await EntranceService.applySensitivityRules(data, sensitive, user)
      ).be.null();
      should(data).eql({ city: 'A city' });
    });

    it('drops the coordinates of an entrance the request marks sensitive', async () => {
      const data = { ...coordinates(), isSensitive: true };
      should(
        await EntranceService.applySensitivityRules(data, notSensitive, user)
      ).be.null();
      should(data).eql({ isSensitive: true });
    });

    it('keeps the coordinates of a non-sensitive entrance', async () => {
      const data = coordinates();
      should(
        await EntranceService.applySensitivityRules(data, notSensitive, user)
      ).be.null();
      should(data).eql(coordinates());
    });

    it('ignores the lock sent by a non-Administrator', async () => {
      const data = { isSensitiveLocked: true };
      await EntranceService.applySensitivityRules(data, notSensitive, user);
      should(data).eql({});
    });

    it('refuses to unmark a sensitive entrance for a non-Administrator', async () => {
      should(
        await EntranceService.applySensitivityRules(
          { isSensitive: false },
          sensitive,
          user
        )
      ).match(/unmark/);
    });

    it('refuses to change a locked sensitivity for a non-Administrator', async () => {
      should(
        await EntranceService.applySensitivityRules(
          { isSensitive: true },
          { isSensitive: false, isSensitiveLocked: true },
          user
        )
      ).match(/locked/);
    });

    it('accepts the unchanged sensitivity of a locked entrance', async () => {
      should(
        await EntranceService.applySensitivityRules(
          { isSensitive: true },
          { isSensitive: true, isSensitiveLocked: true },
          user
        )
      ).be.null();
    });

    it('lets an Administrator change everything', async () => {
      const data = {
        ...coordinates(),
        isSensitive: false,
        isSensitiveLocked: false,
      };
      should(
        await EntranceService.applySensitivityRules(
          data,
          { isSensitive: true, isSensitiveLocked: true },
          admin
        )
      ).be.null();
      should(data).eql({
        ...coordinates(),
        isSensitive: false,
        isSensitiveLocked: false,
      });
    });
  });

  describe('isDuplicateContentHidden()', () => {
    const moderator = [{ name: 'Moderator' }];
    const admin = [{ name: 'Administrator' }];

    it('hides the content of a sensitive entrance from a non-Administrator', () => {
      should(
        EntranceService.isDuplicateContentHidden(moderator, true, {})
      ).be.true();
    });

    it('hides content imported as sensitive from a non-Administrator', () => {
      should(
        EntranceService.isDuplicateContentHidden(moderator, false, {
          entrance: { isSensitive: true },
        })
      ).be.true();
    });

    it('shows the content of a non-sensitive entrance', () => {
      should(
        EntranceService.isDuplicateContentHidden(moderator, false, {
          entrance: { isSensitive: false },
        })
      ).be.false();
    });

    it('shows everything to an Administrator', () => {
      should(
        EntranceService.isDuplicateContentHidden(admin, true, {
          entrance: { isSensitive: true },
        })
      ).be.false();
    });
  });

  describe('withoutDuplicateLocationData()', () => {
    it('drops the coordinates and the location, keeps the rest and leaves the argument untouched', () => {
      const content = {
        entrance: { latitude: 1, longitude: 2, altitude: 3 },
        nameDescLoc: { name: { text: 'n' }, location: { body: 'l' } },
      };
      const result = EntranceService.withoutDuplicateLocationData(content);
      should(result).eql({
        entrance: { latitude: null, longitude: null, altitude: 3 },
        nameDescLoc: { name: { text: 'n' } },
      });
      should(content.entrance.latitude).equal(1);
      should(content.nameDescLoc.location.body).equal('l');
    });

    it('accepts content without entrance or nameDescLoc', () => {
      should(EntranceService.withoutDuplicateLocationData({})).eql({});
    });
  });

  describe('findRandom()', () => {
    it('should return null when no entrance found', async () => {
      sinon.stub(CommonService, 'query').resolves({ rows: [] });
      const result = await EntranceService.findRandom();
      should(result).be.null();
    });

    it('should return a random entrance with stats and timeInfo', async () => {
      const result = await EntranceService.findRandom();
      should(result).not.be.null();
      should(result.id).be.a.Number();
      should(result).have.property('stats');
      should(result).have.property('timeInfo');
    });
  });

  describe('getHEntrancesWithName()', () => {
    it('should return an empty array when entrance does not exist', async () => {
      const result = await EntranceService.getHEntrancesWithName(
        99999,
        [],
        userReq.token
      );
      should(result).eql([]);
    });

    it('should hide sensitive data for non-admin users', async () => {
      const hEntrances = await HEntrance.find({ t_id: 6 })
        .populate('author')
        .populate('reviewer')
        .populate('cave');

      const result = await EntranceService.getHEntrancesWithName(
        6,
        hEntrances,
        userReq.token
      );

      if (result.length > 0) {
        should(result[0].latitude).be.null();
        should(result[0].longitude).be.null();
        should(result[0].locations).eql([]);
      }
    });

    it('should show sensitive data for admin users', async () => {
      const hEntrances = await HEntrance.find({ t_id: 6 })
        .populate('author')
        .populate('reviewer')
        .populate('cave');

      const result = await EntranceService.getHEntrancesWithName(
        6,
        hEntrances,
        adminReq.token
      );

      if (result.length > 0) {
        should(result[0].latitude).not.be.null();
        should(result[0].longitude).not.be.null();
      }
    });
  });

  describe('getHEntrancesById()', () => {
    it('should handle network entrances', async () => {
      const result = await EntranceService.getHEntrancesById(
        1,
        true,
        userReq.token
      );
      should(result).be.an.Array();
    });

    it('should handle non-network entrances', async () => {
      const result = await EntranceService.getHEntrancesById(
        1,
        false,
        userReq.token
      );
      should(result).be.an.Array();
    });
  });

  describe('populateJSON()', () => {
    it('should populate entrance with null values', async () => {
      const entrance = { id: 1, author: null, cave: null, geology: null };
      const result = await EntranceService.populateJSON(entrance);
      should(result.author).be.null();
      should(result.cave).be.null();
      should(result.geology).be.null();
    });

    it('should populate entrance with all relations', async () => {
      const entrance = {
        id: 1,
        author: 1,
        cave: 1,
        names: [11],
        descriptions: [1],
        locations: [1],
        documents: [1],
        riggings: [1],
        comments: [1],
      };
      const result = await EntranceService.populateJSON(entrance);
      should(result.author).not.be.null();
      should(result.cave).not.be.null();
      should(result.names).be.an.Array();
      should(result.descriptions).be.an.Array();
      should(result.locations).be.an.Array();
      should(result.documents).be.an.Array();
      should(result.riggings).be.an.Array();
      should(result.comments).be.an.Array();
    });

    it('should handle empty arrays', async () => {
      const entrance = {
        id: 1,
        names: null,
        descriptions: null,
        locations: null,
        documents: null,
        riggings: null,
        comments: null,
      };
      const result = await EntranceService.populateJSON(entrance);
      should(result.names).eql([]);
      should(result.descriptions).eql([]);
      should(result.locations).eql([]);
      should(result.documents).eql([]);
      should(result.riggings).eql([]);
      should(result.comments).eql([]);
    });
  });

  describe('getPopulatedEntrance()', () => {
    it('should return null when entrance not found', async () => {
      const result = await EntranceService.getPopulatedEntrance(99999);
      should(result).be.null();
    });

    it('should return populated entrance with all relations', async () => {
      const result = await EntranceService.getPopulatedEntrance(1);
      should(result).not.be.null();
      should(result.id).equal(1);
      should(result).have.property('author');
      should(result).have.property('names');
      should(result).have.property('descriptions');
      should(result).have.property('locations');
      should(result).have.property('riggings');
      should(result).have.property('histories');
      should(result).have.property('comments');
      should(result).have.property('documents');
    });

    it('should populate cave with exploringOrganizations when cave exists', async () => {
      const result = await EntranceService.getPopulatedEntrance(1);
      if (result && result.cave) {
        should.exist(result.cave.exploringOrganizations);
        should(result.cave.exploringOrganizations).be.an.Array();
      }
    });
  });

  describe('createEntrance()', () => {
    let createdEntranceId;

    afterEach(async () => {
      if (createdEntranceId) {
        await TEntrance.destroy({ id: createdEntranceId });
        await TName.destroy({ entrance: createdEntranceId });
        createdEntranceId = null;
      }
    });

    it('should create entrance with name', async () => {
      sinon.stub(CountryResolverService, 'resolve').returns('FR');
      sinon.stub(EnrichmentQueueService, 'enqueue').resolves();

      const entranceData = {
        author: 1,
        latitude: 45.5,
        longitude: 6.5,
        cave: 1,
      };

      const nameDescLocData = {
        name: {
          author: 1,
          text: 'Test Entrance',
          language: 'eng',
        },
      };

      const result = await EntranceService.createEntrance(
        userReq,
        entranceData,
        nameDescLocData
      );

      createdEntranceId = result.id;
      should(result).not.be.null();
      should(result.id).be.a.Number();
      should(result.country).have.property('id', 'FR');
      should(result.names[0].name).equal('Test Entrance');
    });

    it('should create entrance with description', async () => {
      sinon.stub(CountryResolverService, 'resolve').returns('00');
      sinon.stub(EnrichmentQueueService, 'enqueue').resolves();

      const entranceData = {
        author: 1,
        latitude: 45.5,
        longitude: 6.5,
        cave: 1,
      };

      const nameDescLocData = {
        name: {
          author: 1,
          text: 'Test Entrance 2',
          language: 'eng',
        },
        description: {
          author: 1,
          body: 'Test description',
          language: 'eng',
          title: 'Test Title',
        },
      };

      const result = await EntranceService.createEntrance(
        userReq,
        entranceData,
        nameDescLocData
      );

      createdEntranceId = result.id;
      should(result).not.be.null();
      should(result.descriptions.length).be.greaterThan(0);
      await TDescription.destroy({ entrance: createdEntranceId });
    });

    it('should create entrance with location', async () => {
      sinon.stub(CountryResolverService, 'resolve').returns('00');
      sinon.stub(EnrichmentQueueService, 'enqueue').resolves();

      const entranceData = {
        author: 1,
        latitude: 45.5,
        longitude: 6.5,
        cave: 1,
      };

      const nameDescLocData = {
        name: {
          author: 1,
          text: 'Test Entrance 3',
          language: 'eng',
        },
        location: {
          author: 1,
          body: 'Test location',
          language: 'eng',
        },
      };

      const result = await EntranceService.createEntrance(
        userReq,
        entranceData,
        nameDescLocData
      );

      createdEntranceId = result.id;
      should(result).not.be.null();
      should(result.locations.length).be.greaterThan(0);
      await TLocation.destroy({ entrance: createdEntranceId });
    });

    it('should automatically set isSensitive to true when created within a sensitive massif', async () => {
      sinon.stub(CountryResolverService, 'resolve').returns('00');
      sinon.stub(EnrichmentQueueService, 'enqueue').resolves();

      const entranceData = {
        author: 1,
        latitude: 1.0, // Inside sensitive massif ID 100
        longitude: 1.0,
        cave: 1,
      };

      const nameDescLocData = {
        name: {
          author: 1,
          text: 'Sensitive Massif Test',
          language: 'eng',
        },
      };

      const result = await EntranceService.createEntrance(
        userReq,
        entranceData,
        nameDescLocData
      );

      createdEntranceId = result.id;
      should(result.isSensitive).be.true();
    });

    it('should set isSensitive to false when created within a non-sensitive massif', async () => {
      sinon.stub(CountryResolverService, 'resolve').returns('00');
      sinon.stub(EnrichmentQueueService, 'enqueue').resolves();

      const entranceData = {
        author: 1,
        latitude: 2.0, // Inside non-sensitive massif ID 101
        longitude: 2.0,
        cave: 1,
      };

      const nameDescLocData = {
        name: {
          author: 1,
          text: 'Non-Sensitive Massif Test',
          language: 'eng',
        },
      };

      const result = await EntranceService.createEntrance(
        userReq,
        entranceData,
        nameDescLocData
      );

      createdEntranceId = result.id;
      should(result.isSensitive).be.false();
    });

    it('should keep isSensitive as true if manually provided even if not in a sensitive massif', async () => {
      sinon.stub(CountryResolverService, 'resolve').returns('00');
      sinon.stub(EnrichmentQueueService, 'enqueue').resolves();

      const entranceData = {
        author: 1,
        latitude: 0,
        longitude: 0,
        cave: 1,
        isSensitive: true,
      };

      const nameDescLocData = {
        name: {
          author: 1,
          text: 'Manual Sensitive Test',
          language: 'eng',
        },
      };

      const result = await EntranceService.createEntrance(
        userReq,
        entranceData,
        nameDescLocData
      );

      createdEntranceId = result.id;
      should(result.isSensitive).be.true();
    });
  });
});
