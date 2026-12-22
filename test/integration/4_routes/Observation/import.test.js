/**
 * Integration tests for POST /api/v1/observations/import
 *
 * Tests the controller-level behaviour (input validation, auth, error codes).
 * Sub-service calls are stubbed where needed to avoid real DB/Azure side effects.
 */
const path = require('path');
const { readFile } = require('node:fs/promises');
const should = require('should');
const sinon = require('sinon');
const supertest = require('supertest');
const AuthTokenService = require('../../AuthTokenService');

const FIXTURE_CSV = path.resolve(
  __dirname,
  '../../../fixtures/observation-import/temperature.csv'
);

// A minimal but structurally-valid profile referencing test fixture IDs.
// Used for cases where we want to test controller behaviour, not pipeline logic.
const VALID_PROFILE = JSON.stringify({
  timezone: 'Europe/Paris',
  authorIds: [1],
  licenseId: 1,
  networkId: 1,
  columnMappings: [
    { columnIndex: 0, role: 'timestamp', timestampType: 'datetime' },
    { columnIndex: 1, role: 'measurement', sensorConfigurationId: 1 },
  ],
  dateFormat: 'YYYY-MM-DD HH:mm:ss',
  headerRow: 1,
});

describe('POST /api/v1/observations/import', () => {
  let userToken;
  // ObservationImportService is required inside before() so Sails has wrapped it
  // (sinon.stub works on the live Sails-modified version)
  let ObservationImportService;

  before(async () => {
    // eslint-disable-next-line global-require
    ObservationImportService = require('../../../../api/services/ObservationImportService');
    userToken = await AuthTokenService.getRawBearerUserToken();
  });

  afterEach(() => {
    sinon.restore();
  });

  // -------------------------------------------------------------------------
  // 1. Missing file → 400 IMPORT_MISSING_FILE
  // -------------------------------------------------------------------------
  describe('Missing file', () => {
    it('should return 400 with IMPORT_MISSING_FILE when no file is attached', async () => {
      const res = await supertest(sails.hooks.http.app)
        .post('/api/v1/observations/import')
        .field('profile', VALID_PROFILE)
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(400);

      should(res.body).have.property('code', 'IMPORT_MISSING_FILE');
    });
  });

  // -------------------------------------------------------------------------
  // 2. Missing profile → 400 IMPORT_MISSING_PROFILE
  // -------------------------------------------------------------------------
  describe('Missing profile', () => {
    it('should return 400 with IMPORT_MISSING_PROFILE when no profile field is sent', async () => {
      const res = await supertest(sails.hooks.http.app)
        .post('/api/v1/observations/import')
        .attach('file', FIXTURE_CSV)
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(400);

      should(res.body).have.property('code', 'IMPORT_MISSING_PROFILE');
    });
  });

  // -------------------------------------------------------------------------
  // 3. Malformed profile JSON → 400 IMPORT_MALFORMED_PROFILE
  // -------------------------------------------------------------------------
  describe('Malformed profile JSON', () => {
    it('should return 400 with IMPORT_MALFORMED_PROFILE when profile is not valid JSON', async () => {
      const res = await supertest(sails.hooks.http.app)
        .post('/api/v1/observations/import')
        .attach('file', FIXTURE_CSV)
        .field('profile', 'not valid json {{')
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(400);

      should(res.body).have.property('code', 'IMPORT_MALFORMED_PROFILE');
    });
  });

  // -------------------------------------------------------------------------
  // 4. Unauthenticated request → 401
  // -------------------------------------------------------------------------
  describe('Unauthenticated request', () => {
    it('should return 401 when no Authorization header is provided', async () => {
      // Auth can reject the request before a file stream has opened on Windows.
      // Send the same multipart payload in memory so Supertest receives the 401.
      const csv = await readFile(FIXTURE_CSV);
      await supertest(sails.hooks.http.app)
        .post('/api/v1/observations/import')
        .attach('file', csv, 'temperature.csv')
        .field('profile', VALID_PROFILE)
        .set('Accept', 'application/json')
        .expect(401);
    });
  });

  // -------------------------------------------------------------------------
  // 5. Validation error → 400 IMPORT_VALIDATION_ERROR
  //    Profile is valid JSON but missing required fields (no timezone, licenseId, etc.)
  // -------------------------------------------------------------------------
  describe('Profile validation error', () => {
    it('should return 400 with IMPORT_VALIDATION_ERROR when profile is missing required fields', async () => {
      const invalidProfile = JSON.stringify({
        // missing timezone, authorId, licenseId, columnMappings, location
        documentTitle: 'Test',
      });

      const res = await supertest(sails.hooks.http.app)
        .post('/api/v1/observations/import')
        .attach('file', FIXTURE_CSV)
        .field('profile', invalidProfile)
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(400);

      should(res.body).have.property('code', 'IMPORT_VALIDATION_ERROR');
    });
  });

  // -------------------------------------------------------------------------
  // 6. Successful import → 200 with correct response shape
  //    Stub ObservationImportService.execute to return a mock result
  // -------------------------------------------------------------------------
  describe('Successful import', () => {
    it('should return 200 with correct response shape on success', async () => {
      const mockResult = {
        observationId: 100,
        pointId: 50,
        documentId: 200,
        timeSeriesMap: { 10: 301, 20: 302 },
        measurementCount: 5,
        observationDate: new Date('2024-01-15T07:00:00.000Z'),
      };

      // Stub the service so no real DB / Azure calls happen
      sinon.stub(ObservationImportService, 'execute').resolves(mockResult);

      const res = await supertest(sails.hooks.http.app)
        .post('/api/v1/observations/import')
        .attach('file', FIXTURE_CSV)
        .field('profile', VALID_PROFILE)
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(200);

      should(res.body).have.property('observationId', 100);
      should(res.body).have.property('pointId', 50);
      should(res.body).have.property('documentId', 200);
      should(res.body.timeSeriesMap).be.an.Object();
      should(Object.keys(res.body.timeSeriesMap)).have.length(2);
      should(res.body).have.property('measurementCount', 5);
      should(res.body).have.property('observationDate');
    });
  });
});

// ---------------------------------------------------------------------------
// End-to-end test (5.13) — full pipeline with EntityBuilder stubbed
// to avoid real DB / Azure calls, but all other stages run for real.
// ---------------------------------------------------------------------------
describe('POST /api/v1/observations/import - E2E pipeline (EntityBuilder stubbed)', () => {
  let userToken;

  before(async () => {
    userToken = await AuthTokenService.getRawBearerUserToken();
  });

  afterEach(() => {
    sinon.restore();
  });

  it('should run ProfileValidator → ReferenceValidator → parser stages and fail at reference validation with unknown IDs', async () => {
    // Profile is structurally valid (passes ProfileValidator) but references
    // entity IDs that do not exist in the test DB (authorId: 99999 etc.).
    // This verifies the pipeline reaches ReferenceValidator with real DB checks.
    const profileWithBadRefs = JSON.stringify({
      timezone: 'Europe/Paris',
      authorIds: [99999],
      licenseId: 99999,
      networkId: 99999,
      columnMappings: [
        { columnIndex: 0, role: 'timestamp', timestampType: 'datetime' },
        { columnIndex: 1, role: 'measurement', sensorConfigurationId: 99999 },
      ],
      dateFormat: 'YYYY-MM-DD HH:mm:ss',
      headerRow: 1,
    });

    const res = await supertest(sails.hooks.http.app)
      .post('/api/v1/observations/import')
      .attach('file', FIXTURE_CSV)
      .field('profile', profileWithBadRefs)
      .set('Authorization', userToken)
      .set('Accept', 'application/json')
      .expect(400);

    should(res.body).have.property('code', 'IMPORT_REFERENCE_ERROR');
  });
});

describe('POST /api/v1/observations/import - size limits', () => {
  let userToken;

  before(async () => {
    userToken = await AuthTokenService.getRawBearerUserToken();
  });

  afterEach(() => {
    sinon.restore();
  });

  const post = (content, filename = 'data.csv') =>
    supertest(sails.hooks.http.app)
      .post('/api/v1/observations/import')
      .attach('file', content, filename)
      .field('profile', VALID_PROFILE)
      .set('Authorization', userToken)
      .set('Accept', 'application/json');

  it('rejects a file over 20 MB with IMPORT_FILE_TOO_LARGE before running the import', async () => {
    // eslint-disable-next-line global-require
    const service = require('../../../../api/services/ObservationImportService');
    const execute = sinon.spy(service, 'execute');
    const content = Buffer.alloc(20 * 1024 * 1024 + 1, ' ');

    const res = await post(content).expect(400);

    should(res.body).have.property('code', 'IMPORT_FILE_TOO_LARGE');
    should(res.body.message).match(/20 MB/);
    should(execute.callCount).equal(0);
  }).timeout(30000);

  // The multipart limits of the route must leave the size check to the
  // controller for any body the route accepts.
  it('rejects a file just under the route body limit with IMPORT_FILE_TOO_LARGE', async () => {
    const { maxBytes } = sails.config.multipartUploads['v1/observation/import'];
    const content = Buffer.alloc(maxBytes - 64 * 1024, ' ');

    const res = await post(content).expect(400);

    should(res.body).have.property('code', 'IMPORT_FILE_TOO_LARGE');
  }).timeout(30000);

  it('rejects more than 200,000 data rows with IMPORT_LIMIT_EXCEEDED', async () => {
    const lines = Array.from(
      { length: 200001 },
      (_, i) => `2024-01-15 08:00:${String(i % 60).padStart(2, '0')},12.5`
    );
    const content = Buffer.from(
      `DateTime,Temperature_C\n${lines.join('\n')}\n`
    );

    const res = await post(content).expect(400);

    should(res.body).have.property('code', 'IMPORT_LIMIT_EXCEEDED');
    should(res.body.message).match(/200000 data rows/);
    should(res.body.metadata.details).deepEqual([
      { field: 'file', message: res.body.message },
    ]);
  }).timeout(30000);

  it('rejects a line of more than 100 columns with IMPORT_LIMIT_EXCEEDED', async () => {
    const header = Array.from({ length: 101 }, (_, i) => `c${i}`).join(',');
    const content = Buffer.from(`${header}\n2024-01-15 08:00:00,12.5\n`);

    const res = await post(content).expect(400);

    should(res.body).have.property('code', 'IMPORT_LIMIT_EXCEEDED');
    should(res.body.message).match(/100 columns/);
  });
});

describe('POST /api/v1/observations/import - point selection and creation', () => {
  let token;
  let upload;
  let geocode;
  let type;
  const points = [];
  const imports = [];

  before(async () => {
    token = await AuthTokenService.getRawBearerUserToken();
    type = await TObservationType.create({
      code: 'physical_measurements',
      url: 'https://example.org/physical_measurements',
    }).fetch();
  });

  beforeEach(() => {
    upload = sinon
      .stub(sails.services.fileservice.document, 'create')
      .resolves();
    geocode = sinon
      .stub(sails.services.enrichmentqueueservice, 'enqueue')
      .resolves();
  });

  afterEach(async () => {
    sinon.restore();
    for (const result of imports.splice(0)) {
      const series = Object.values(result.timeSeriesMap);
      // eslint-disable-next-line no-await-in-loop
      await Promise.all([
        TMeasurement.destroy({ timeSeries: series }),
        TTimeSeriesQualityLog.destroy({ timeSeries: series }),
        TTimeSeries.destroy({ id: series }),
        TDescription.destroy({ document: result.documentId }),
        JDocumentCaverAuthor.destroy({ document: result.documentId }),
        TDocument.destroy({ id: result.documentId }),
        TObservation.destroy({ id: result.observationId }),
      ]);
    }
    if (points.length) await TPoint.destroy({ id: points.splice(0) });
  });

  after(async () => {
    if (type) await TObservationType.destroyOne({ id: type.id });
  });

  const addPoint = async (data = {}) => {
    const point = await TPoint.create({
      author: 1,
      label: 'Station',
      ...data,
    }).fetch();
    points.push(point.id);
    return point.id;
  };

  const submit = async (location, status = 200) => {
    const profile = {
      ...JSON.parse(VALID_PROFILE),
      networkId: undefined,
      ...location,
    };
    const res = await supertest(sails.hooks.http.app)
      .post('/api/v1/observations/import')
      .attach('file', FIXTURE_CSV)
      .field('profile', JSON.stringify(profile))
      .set('Authorization', token)
      .set('Accept', 'application/json')
      .expect(status);
    if (status === 200) {
      imports.push(res.body);
      if (location.newPoint) points.push(res.body.pointId);
    }
    return res.body;
  };

  const checkDocumentLinks = async ({ documentId, pointId }, cave) => {
    const document = await TDocument.findOne({ id: documentId });
    should(document).match({ point: pointId, cave, isValidated: false });

    await TDocument.updateOne({ id: documentId }).set({
      isValidated: true,
      dateValidation: new Date(),
    });
    const details = await supertest(sails.hooks.http.app)
      .get(`/api/v1/documents/${documentId}`)
      .set('Accept', 'application/json')
      .expect(200);
    should(details.body.point).match({ id: pointId });

    const list = await supertest(sails.hooks.http.app)
      .get(`/api/v1/points/${pointId}/documents`)
      .set('Accept', 'application/json')
      .expect(200);
    should(list.body.documents.map((doc) => doc.id)).containEql(documentId);
  };

  [1, null].forEach((cave) => {
    it(`selects a specific homonym and follows its rename with cave ${cave}`, async () => {
      await addPoint({ cave });
      const pointId = await addPoint({ cave, latitude: '0', longitude: '4' });
      const count = await TPoint.count();
      const first = await submit({ pointId });
      should(first.pointId).equal(pointId);
      await TPoint.updateOne({ id: pointId }).set({ label: 'Renamed' });
      const second = await submit({
        pointId,
        networkId: cave ?? undefined,
        pointLabel: 'Station',
        latitude: 40,
        longitude: 50,
      });
      should(second.pointId).equal(pointId);
      const old = await TObservation.findOne({ id: first.observationId });
      should(old).match({ point: pointId, pointLabel: 'Station', cave });
      const observation = await TObservation.findOne({
        id: second.observationId,
      });
      should(observation).match({
        point: pointId,
        pointLabel: 'Renamed',
        cave,
      });
      should.exist(observation.latitude);
      should(Number(observation.latitude)).equal(0);
      should(Number(observation.longitude)).equal(4);
      await checkDocumentLinks(first, cave);
      should(await TPoint.count()).equal(count);
      should(geocode.called).be.false();
    });
  });

  it('creates a new underground homonym and returns its Markdown on the point', async () => {
    const existing = await addPoint({ cave: 1 });
    const markdown = '**Station A**\n\nAbove the high-water mark.';
    const result = await submit({
      pointLabel: 'Old name',
      latitude: 40,
      longitude: 50,
      newPoint: {
        networkId: 1,
        label: ' Station ',
        underground: true,
        description: `  ${markdown}  `,
      },
    });
    should(result.pointId).not.equal(existing);
    const res = await supertest(sails.hooks.http.app)
      .get(`/api/v1/points/${result.pointId}`)
      .set('Accept', 'application/json')
      .expect(200);
    should(res.body).match({
      label: 'Station',
      association: { type: 'network', id: 1 },
      underground: true,
      description: markdown,
    });
    should(await TObservation.findOne({ id: result.observationId })).match({
      point: result.pointId,
      cave: 1,
      pointLabel: 'Station',
    });
    await checkDocumentLinks(result, 1);
    should(geocode.called).be.false();
  });

  it('geocodes a new surface point at zero only after commit', async () => {
    let visible;
    geocode.callsFake(async (id) => {
      visible = await TPoint.findOne({ id });
    });
    const result = await submit({
      newPoint: {
        label: 'Surface',
        underground: false,
        latitude: 0,
        longitude: 0,
        description: '   ',
      },
    });
    should(visible).match({
      id: result.pointId,
      underground: false,
      cave: null,
      description: null,
    });
    await checkDocumentLinks(result, null);
    should(geocode.calledOnceWithExactly(result.pointId, 'point')).be.true();
  });

  it('rejects legacy caveId even when null or combined with a valid target', async () => {
    for (const [location, field] of [
      [{ caveId: 1 }, 'caveId'],
      [{ pointId: 1, caveId: null }, 'caveId'],
      [{ networkId: 1, caveId: 1 }, 'caveId'],
      [
        { newPoint: { label: 'Station', underground: true, caveId: 1 } },
        'newPoint.caveId',
      ],
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const result = await submit(location, 400);
      should(result.code).equal('IMPORT_VALIDATION_ERROR');
      should(result.metadata.details[0].message).containEql(field);
    }
    should(upload.called).be.false();
  });

  it('resolves an entrance distinct from its cave in all three modes', async () => {
    const direct = await submit({ entranceId: 3 });
    should(direct.pointId).be.null();
    const created = await submit({
      newPoint: { label: 'Station', underground: true, entranceId: 3 },
    });
    should(await TPoint.findOne({ id: created.pointId })).match({ cave: 2 });
    const reused = await submit({ pointId: created.pointId, entranceId: 3 });
    should(reused.pointId).equal(created.pointId);
    for (const result of [direct, created, reused]) {
      // eslint-disable-next-line no-await-in-loop
      const [observation, document] = await Promise.all([
        TObservation.findOne({ id: result.observationId }),
        TDocument.findOne({ id: result.documentId }),
      ]);
      should(observation).match({ cave: 2, point: result.pointId });
      should(document).match({ cave: 2, point: result.pointId });
    }
  });

  it('imports directly on a network', async () => {
    const result = await submit({ networkId: 1 });
    should(result.pointId).be.null();
    should(await TObservation.findOne({ id: result.observationId })).match({
      point: null,
      cave: 1,
    });
    should(await TDocument.findOne({ id: result.documentId })).match({
      point: null,
      cave: 1,
    });
  });

  it('identifies the supplied field when the selected cave is missing', async () => {
    const caveId = 2147483647;
    const pointId = await addPoint({ cave: caveId });
    const inferred = await submit({ pointId }, 400);
    should(inferred.metadata.details[0].message).startWith(
      `pointId: Cave ${caveId} of point ${pointId} `
    );
    const explicit = await submit({ pointId, networkId: caveId }, 400);
    should(explicit.metadata.details[0].message).startWith('networkId:');
    const creation = await submit(
      {
        newPoint: { label: 'Station', underground: true, networkId: caveId },
      },
      400
    );
    should(creation.metadata.details[0].message).startWith(
      'newPoint.networkId:'
    );
  });

  it('refuses missing, deleted and mismatched references without falling back', async () => {
    const deleted = await addPoint({ isDeleted: true });
    const standalone = await addPoint();
    const attached = await addPoint({ cave: 1 });
    const beforeCount = await TPoint.count();
    for (const location of [
      { pointId: deleted },
      { pointId: 2147483647, pointLabel: 'Station' },
      { pointId: standalone, networkId: 1 },
      { pointId: attached, entranceId: 3 },
      { pointId: attached, networkId: 3 },
      { networkId: 2 },
      { entranceId: 1 },
      {
        newPoint: {
          label: 'Station',
          underground: true,
          networkId: 2147483647,
        },
      },
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const result = await submit(location, 400);
      should(result.code).equal('IMPORT_REFERENCE_ERROR');
    }
    should(await TPoint.count()).equal(beforeCount);
    should(upload.called).be.false();
  });

  it('rejects legacy labels, mixed instructions and invalid locations', async () => {
    const newPoint = { label: 'Station', underground: true, networkId: 1 };
    for (const location of [
      { pointLabel: 'Station', networkId: 1 },
      { pointId: null, networkId: 1 },
      { pointId: 1, newPoint },
      { newPoint: { ...newPoint, underground: false } },
      { newPoint: { ...newPoint, networkId: null } },
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const result = await submit(location, 400);
      should(result.code).equal('IMPORT_VALIDATION_ERROR');
    }
    should(upload.called).be.false();
  });

  it('rolls back the point and observation on archive failure without geocoding', async () => {
    upload.onSecondCall().rejects(new Error('archive unavailable'));
    const beforePoints = await TPoint.count();
    const beforeObservations = await TObservation.count();
    await submit(
      {
        newPoint: {
          label: 'Rollback',
          underground: false,
          latitude: 0,
          longitude: 0,
        },
      },
      500
    );
    should(upload.calledTwice).be.true();
    should(await TPoint.count()).equal(beforePoints);
    should(await TObservation.count()).equal(beforeObservations);
    should(geocode.called).be.false();
  });
});
