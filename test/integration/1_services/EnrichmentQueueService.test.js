const should = require('should');
const sinon = require('sinon');
const EnrichmentQueueService = require('../../../api/services/EnrichmentQueueService');

describe('EnrichmentQueueService', () => {
  afterEach(() => {
    sinon.restore();
  });

  describe('enqueue()', () => {
    it('should call boss.send with correct queue name, payload, and singletonKey', async () => {
      const sendStub = sinon.stub().resolves('job-id');
      EnrichmentQueueService.setBoss({ send: sendStub });

      await EnrichmentQueueService.enqueue(42, 'entrance', 'test-trace-id');

      should(sendStub.calledOnce).be.true();
      should(sendStub.firstCall.args[0]).equal('geocoding-enrichment');
      should(sendStub.firstCall.args[1]).deepEqual({
        entityId: 42,
        entityType: 'entrance',
        traceId: 'test-trace-id',
      });
      should(sendStub.firstCall.args[2]).deepEqual({
        singletonKey: 'entrance-42',
      });

      EnrichmentQueueService.setBoss(null);
    });

    it('sends with the given pg-boss instance and priority, and returns the job id', async () => {
      const ownSend = sinon.stub().resolves('own-job');
      EnrichmentQueueService.setBoss({ send: ownSend });
      const sendStub = sinon.stub().resolves('job-id');

      const jobId = await EnrichmentQueueService.enqueue(7, 'point', 'trace', {
        boss: { send: sendStub },
        priority: -1,
      });

      should(jobId).equal('job-id');
      should(ownSend.called).be.false();
      should(sendStub.firstCall.args[2]).deepEqual({
        singletonKey: 'point-7',
        priority: -1,
      });
      EnrichmentQueueService.setBoss(null);
    });

    it('returns null when a job is already queued for the entity', async () => {
      const sendStub = sinon.stub().resolves(null);
      const jobId = await EnrichmentQueueService.enqueue(7, 'point', 'trace', {
        boss: { send: sendStub },
      });
      should(jobId).be.null();
    });

    it('should log warning and return without error when boss is null', async () => {
      EnrichmentQueueService.setBoss(null);
      const warnStub = sinon.stub(sails.log, 'warn');

      await EnrichmentQueueService.enqueue(42, 'entrance');

      should(warnStub.calledOnce).be.true();
      should(warnStub.firstCall.args[0]).match(/queue not initialized/);
    });
  });

  describe('getConnectionString()', () => {
    const OVERRIDE = 'ENRICHMENT_QUEUE_DATABASE_URL';
    let savedDefault;
    let savedOverride;

    beforeEach(() => {
      savedDefault = sails.config.datastores.default;
      savedOverride = process.env[OVERRIDE];
      delete process.env[OVERRIDE];
    });

    afterEach(() => {
      sails.config.datastores.default = savedDefault;
      if (savedOverride === undefined) delete process.env[OVERRIDE];
      else process.env[OVERRIDE] = savedOverride;
    });

    const withDatastore = (config) => {
      sails.config.datastores.default = { ...savedDefault, ...config };
      return EnrichmentQueueService.getConnectionString();
    };

    it('should return the override when it is set', () => {
      process.env[OVERRIDE] = 'postgres://o:o@h:1/d?sslmode=require';
      should(
        withDatastore({ url: 'postgres://u:p@h:5432/d', ssl: true })
      ).equal('postgres://o:o@h:1/d?sslmode=require');
    });

    it('should add sslmode=verify-full to a full URI when the datastore uses ssl', () => {
      should(
        withDatastore({ url: 'postgres://u:p@h:5432/d', ssl: true })
      ).equal('postgres://u:p@h:5432/d?sslmode=verify-full');
    });

    it('should append with & when the URI already has a query string', () => {
      should(
        withDatastore({ url: 'postgres://u:p@h:5432/d?x=1', ssl: true })
      ).equal('postgres://u:p@h:5432/d?x=1&sslmode=verify-full');
    });

    it('should still verify the certificate when the datastore skips verification', () => {
      should(
        withDatastore({
          url: 'postgres://u:p@h:5432/d',
          ssl: { rejectUnauthorized: false },
        })
      ).equal('postgres://u:p@h:5432/d?sslmode=verify-full');
    });

    it('should verify on the bare-hostname path too when the datastore skips verification', () => {
      should(
        withDatastore({
          url: 'h.example.com',
          user: 'u',
          password: 'p',
          port: 5432,
          database: 'd',
          ssl: { rejectUnauthorized: false },
        })
      ).equal('postgres://u:p@h.example.com:5432/d?sslmode=verify-full');
    });

    it('should keep an sslmode already present in the URI', () => {
      should(
        withDatastore({
          url: 'postgres://u:p@h:5432/d?sslmode=disable',
          ssl: true,
        })
      ).equal('postgres://u:p@h:5432/d?sslmode=disable');
    });

    it('should leave a full URI alone when the datastore has no ssl', () => {
      should(
        withDatastore({ url: 'postgres://u:p@h:5432/d', ssl: undefined })
      ).equal('postgres://u:p@h:5432/d');
    });

    it('should build the string from parts, with sslmode, for a bare hostname', () => {
      should(
        withDatastore({
          url: 'h.example.com',
          user: 'u',
          password: 'p@ss',
          port: 5432,
          database: 'd',
          ssl: true,
        })
      ).equal('postgres://u:p%40ss@h.example.com:5432/d?sslmode=verify-full');
    });
  });

  describe('processEntrance()', () => {
    it('should update entrance with region, county, city, iso_3166_2 from Nominatim', async () => {
      const entrance = {
        id: 1,
        latitude: 46.2,
        longitude: 2.2,
        isDeleted: false,
      };
      const address = {
        region: 'Auvergne-Rhône-Alpes',
        county: 'Puy-de-Dôme',
        city: 'Clermont-Ferrand',
        iso_3166_2: 'FR-ARA',
      };

      sinon.stub(TEntrance, 'findOne').resolves(entrance);
      sinon.stub(sails.services.geocodingservice, 'reverse').resolves(address);

      const updateSetStub = sinon
        .stub()
        .returns({ usingConnection: sinon.stub().resolves() });
      sinon.stub(TEntrance, 'update').returns({ set: updateSetStub });

      const sendNativeQueryStub = sinon
        .stub()
        .returns({ usingConnection: sinon.stub().resolves() });
      const fakeDb = {};
      sinon.stub(sails, 'getDatastore').returns({
        transaction: (fn) => fn(fakeDb),
        sendNativeQuery: sendNativeQueryStub,
      });

      await EnrichmentQueueService.processEntrance(1);

      should(sails.services.geocodingservice.reverse.calledOnce).be.true();
      should(sails.services.geocodingservice.reverse.firstCall.args).deepEqual([
        46.2, 2.2,
      ]);
      should(updateSetStub.calledOnce).be.true();
      should(updateSetStub.firstCall.args[0]).deepEqual({
        region: 'Auvergne-Rhône-Alpes',
        county: 'Puy-de-Dôme',
        city: 'Clermont-Ferrand',
        iso_3166_2: 'FR-ARA',
      });
    });

    it('should not update when entrance is deleted (isDeleted: true)', async () => {
      const entrance = {
        id: 1,
        latitude: 46.2,
        longitude: 2.2,
        isDeleted: true,
      };

      sinon.stub(TEntrance, 'findOne').resolves(entrance);
      const reverseStub = sinon.stub(
        sails.services.geocodingservice,
        'reverse'
      );

      await EnrichmentQueueService.processEntrance(1);

      should(reverseStub.called).be.false();
    });

    it('should not update when entrance is missing (findOne returns null)', async () => {
      sinon.stub(TEntrance, 'findOne').resolves(null);
      const reverseStub = sinon.stub(
        sails.services.geocodingservice,
        'reverse'
      );

      await EnrichmentQueueService.processEntrance(1);

      should(reverseStub.called).be.false();
    });

    it('should not update when Nominatim response is null', async () => {
      const entrance = {
        id: 1,
        latitude: 46.2,
        longitude: 2.2,
        isDeleted: false,
      };

      sinon.stub(TEntrance, 'findOne').resolves(entrance);
      sinon.stub(sails.services.geocodingservice, 'reverse').resolves(null);
      const updateStub = sinon.stub(TEntrance, 'update');

      await EnrichmentQueueService.processEntrance(1);

      should(updateStub.called).be.false();
    });
  });

  describe('processOrganization()', () => {
    it('should update org with iso_3166_2 only from Nominatim', async () => {
      const org = {
        id: 10,
        latitude: 48.8,
        longitude: 2.3,
        isDeleted: false,
      };
      const address = {
        region: 'Île-de-France',
        county: 'Paris',
        city: 'Paris',
        iso_3166_2: 'FR-IDF',
      };

      sinon.stub(TGrotto, 'findOne').resolves(org);
      sinon.stub(sails.services.geocodingservice, 'reverse').resolves(address);
      const updateStub = sinon.stub().resolves(org);
      sinon.stub(TGrotto, 'updateOne').returns({ set: updateStub });

      await EnrichmentQueueService.processOrganization(10);

      should(sails.services.geocodingservice.reverse.calledOnce).be.true();
      should(updateStub.calledOnce).be.true();
      should(updateStub.firstCall.args[0]).deepEqual({
        iso_3166_2: 'FR-IDF',
      });
    });

    it('should not call Nominatim when org has null coordinates', async () => {
      const org = {
        id: 10,
        latitude: null,
        longitude: null,
        isDeleted: false,
      };

      sinon.stub(TGrotto, 'findOne').resolves(org);
      const reverseStub = sinon.stub(
        sails.services.geocodingservice,
        'reverse'
      );

      await EnrichmentQueueService.processOrganization(10);

      should(reverseStub.called).be.false();
    });
  });

  describe('processPoint()', () => {
    const address = {
      region: 'Auvergne-Rhône-Alpes',
      county: 'Haute-Savoie',
      city: 'Annecy',
      id_country: 'FR',
      iso_3166_2: 'FR-74',
    };
    let point;

    beforeEach(async () => {
      point = await TPoint.create({
        label: 'Enrichment point',
        author: 1,
        underground: false,
        latitude: '45.9',
        longitude: '6.12',
      }).fetch();
    });

    afterEach(async () => {
      await TPoint.destroy({ id: point.id });
    });

    it('stores the administrative area resolved from the coordinates', async () => {
      const reverseStub = sinon
        .stub(sails.services.geocodingservice, 'reverse')
        .resolves(address);

      await EnrichmentQueueService.processPoint(point.id);

      should(reverseStub.callCount).equal(1);
      should(reverseStub.firstCall.args.slice(0, 2).map(Number)).deepEqual([
        45.9, 6.12,
      ]);
      // Village-level detail, not the city-level default of the entrances
      should(reverseStub.firstCall.args[2]).deepEqual({ zoom: 13 });
      should(await TPoint.findOne({ id: point.id })).match({
        country: 'FR',
        region: 'Auvergne-Rhône-Alpes',
        county: 'Haute-Savoie',
        city: 'Annecy',
        iso_3166_2: 'FR-74',
      });
    });

    it('asks Nominatim for village-level detail and stores the village', async () => {
      // eslint-disable-next-line global-require
      const https = require('https');
      const getStub = sinon
        .stub(https, 'get')
        .callsFake((url, options, callback) => {
          const res = {
            headers: { 'content-type': 'application/json; charset=utf-8' },
            on: (event, handler) => {
              if (event === 'data') {
                handler(
                  Buffer.from(
                    JSON.stringify({
                      address: {
                        village: 'Saint-Martin-en-Vercors',
                        county: 'Drôme',
                        state: 'Auvergne-Rhône-Alpes',
                        'ISO3166-2-lvl4': 'FR-ARA',
                        'ISO3166-2-lvl6': 'FR-26',
                        country_code: 'fr',
                      },
                    })
                  )
                );
              }
              if (event === 'end') handler();
              return res;
            },
          };
          callback(res);
          return { on: () => {} };
        });

      await EnrichmentQueueService.processPoint(point.id);

      should(getStub.callCount).equal(1);
      const url = new URL(getStub.firstCall.args[0]);
      should(url.searchParams.get('zoom')).equal('13');
      should(Number(url.searchParams.get('lat'))).equal(45.9);
      should(Number(url.searchParams.get('lon'))).equal(6.12);
      should(await TPoint.findOne({ id: point.id })).match({
        country: 'FR',
        region: 'Auvergne-Rhône-Alpes',
        county: 'Drôme',
        city: 'Saint-Martin-en-Vercors',
        iso_3166_2: 'FR-26',
      });
    });

    it('stores a country unknown to t_country as null', async () => {
      sinon
        .stub(sails.services.geocodingservice, 'reverse')
        .resolves({ ...address, id_country: 'ZZ' });

      await EnrichmentQueueService.processPoint(point.id);

      should(await TPoint.findOne({ id: point.id })).match({
        country: null,
        city: 'Annecy',
      });
    });

    it('writes nothing when the point moved while it was geocoded', async () => {
      sinon
        .stub(sails.services.geocodingservice, 'reverse')
        .callsFake(async () => {
          await TPoint.updateOne({ id: point.id }).set({ latitude: '44' });
          return address;
        });

      await EnrichmentQueueService.processPoint(point.id);

      should(await TPoint.findOne({ id: point.id })).match({
        country: null,
        city: null,
      });
    });

    it('does not geocode a point without coordinates or deleted', async () => {
      const reverseStub = sinon.stub(
        sails.services.geocodingservice,
        'reverse'
      );
      await TPoint.updateOne({ id: point.id }).set({
        underground: true,
        latitude: null,
        longitude: null,
      });
      await EnrichmentQueueService.processPoint(point.id);
      await TPoint.updateOne({ id: point.id }).set({
        latitude: '45',
        longitude: '6',
        isDeleted: true,
      });
      await EnrichmentQueueService.processPoint(point.id);
      should(reverseStub.called).be.false();
    });

    it('is dispatched by processJob()', async () => {
      const processStub = sinon
        .stub(EnrichmentQueueService, 'processPoint')
        .resolves();
      await EnrichmentQueueService.processJob({
        id: 'job-point',
        data: { entityId: point.id, entityType: 'point' },
      });
      should(processStub.calledOnceWith(point.id)).be.true();
    });
  });

  describe('processJob()', () => {
    it('should rethrow error with statusCode 429', async () => {
      const err = new Error('Too Many Requests');
      err.statusCode = 429;

      sinon.stub(TEntrance, 'findOne').rejects(err);

      let thrown = false;
      try {
        await EnrichmentQueueService.processJob({
          id: 'job-1',
          data: { entityId: 1, entityType: 'entrance' },
        });
      } catch (e) {
        thrown = true;
        should(e.statusCode).equal(429);
      }
      should(thrown).be.true();
    });

    it('should rethrow error with code ECONNREFUSED', async () => {
      const err = new Error('Connection refused');
      err.code = 'ECONNREFUSED';

      sinon.stub(TEntrance, 'findOne').rejects(err);

      let thrown = false;
      try {
        await EnrichmentQueueService.processJob({
          id: 'job-2',
          data: { entityId: 1, entityType: 'entrance' },
        });
      } catch (e) {
        thrown = true;
        should(e.code).equal('ECONNREFUSED');
      }
      should(thrown).be.true();
    });

    it('should swallow other errors and log them', async () => {
      const err = new Error('Some permanent error');

      sinon.stub(TEntrance, 'findOne').rejects(err);
      const errorStub = sinon.stub(sails.log, 'error');

      await EnrichmentQueueService.processJob({
        id: 'job-3',
        data: { entityId: 1, entityType: 'entrance' },
      });

      should(errorStub.called).be.true();
    });
  });
});
