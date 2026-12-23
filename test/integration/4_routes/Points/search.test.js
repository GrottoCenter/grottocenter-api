const should = require('should');
const supertest = require('supertest');
// eslint-disable-next-line import/no-extraneous-dependencies
const { Client } = require('pg');
const { PgBoss } = require('pg-boss');
const { DEFAULT_TEST_URL } = require('../../../test-config');
const AuthTokenService = require('../../AuthTokenService');

const json = (req) =>
  req.set('Content-type', 'application/json').set('Accept', 'application/json');

// #1961: search filters, administrative area and search-result fields of
// GET /api/v1/points. Every test searches a label unique to this run, so that
// the points other test files leave behind never reach its results.
describe('Point search', () => {
  const tag = `srch${Date.now()}`;
  const createdPointIds = [];
  let annecy;
  let geneva;
  let cave;
  let legacy;
  let deleted;

  const createPoint = async (data) => {
    const point = await TPoint.create({
      author: 1,
      dateInscription: new Date('2026-01-02T03:04:05Z'),
      ...data,
    }).fetch();
    createdPointIds.push(point.id);
    return point;
  };

  const search = (params = '') =>
    json(
      supertest(sails.hooks.http.app).get(
        `/api/v1/points?query=${tag}${params}`
      )
    );

  const ids = (res) => res.body.points.map((p) => p.id);

  before(async () => {
    annecy = await createPoint({
      label: `${tag} Résurgence Annecy`,
      underground: false,
      latitude: '45.9',
      longitude: '6.12',
      country: 'FR',
      region: 'Auvergne-Rhône-Alpes',
      county: 'Haute-Savoie',
      city: 'Annecy',
      iso_3166_2: 'FR-74',
    });
    geneva = await createPoint({
      label: `${tag} Source Genève`,
      underground: true,
      cave: 2,
      latitude: '46.2',
      longitude: '6.15',
      country: 'ES',
      region: 'Genève',
      county: null,
      city: 'Genève',
    });
    cave = await createPoint({
      label: `${tag} Galerie sans coordonnées`,
      underground: true,
      cave: 2,
    });
    legacy = await createPoint({
      label: `${tag} Legacy`,
      underground: null,
      latitude: '45.95',
      longitude: '6.13',
    });
    deleted = await createPoint({
      label: `${tag} Deleted`,
      underground: false,
      latitude: '45.9',
      longitude: '6.12',
      country: 'FR',
      isDeleted: true,
    });
  });

  after(async () => {
    await TPoint.destroy({ id: createdPointIds });
  });

  it('searches the label, case- and accent-insensitively', async () => {
    const res = await search('%20resurgence').expect(200);
    should(ids(res)).deepEqual([annecy.id]);
    const res2 = await json(
      supertest(sails.hooks.http.app).get(
        `/api/v1/points?query=${tag.toUpperCase()}%20R%C3%89SURGENCE`
      )
    ).expect(200);
    should(ids(res2)).deepEqual([annecy.id]);
  });

  it('treats LIKE wildcards in the query literally', async () => {
    const res = await json(
      supertest(sails.hooks.http.app).get(`/api/v1/points?query=${tag}%25`)
    ).expect(200);
    should(res.body.total).equal(0);
  });

  it('lists every non-deleted match without filter, with the search-result fields', async () => {
    const res = await search().expect(200);
    should(ids(res)).deepEqual([annecy.id, geneva.id, cave.id, legacy.id]);
    should(ids(res)).not.containEql(deleted.id);
    should(res.body.total).equal(4);
    const row = res.body.points[0];
    should(row).match({
      id: annecy.id,
      label: `${tag} Résurgence Annecy`,
      underground: false,
      country: 'FR',
      countryName: 'France',
      region: 'Auvergne-Rhône-Alpes',
      county: 'Haute-Savoie',
      city: 'Annecy',
      iso3166: 'FR-74',
      dateReviewed: null,
      documentCount: 0,
    });
    should(new Date(row.dateInscription).toISOString()).equal(
      '2026-01-02T03:04:05.000Z'
    );
    // A point without coordinates has no administrative area.
    should(res.body.points[2]).match({
      id: cave.id,
      latitude: null,
      country: null,
      countryName: null,
      region: null,
      county: null,
      city: null,
      iso3166: null,
    });
  });

  describe('underground', () => {
    [
      ['true', () => [geneva.id, cave.id]],
      ['1', () => [geneva.id, cave.id]],
      ['false', () => [annecy.id]],
      ['0', () => [annecy.id]],
      ['null', () => [legacy.id]],
    ].forEach(([value, expected]) => {
      it(`filters underground=${value}`, async () => {
        const res = await search(`&underground=${value}`).expect(200);
        should(ids(res)).deepEqual(expected());
        should(res.body.total).equal(expected().length);
      });
    });

    it('returns 400 for an invalid value', async () => {
      await search('&underground=yes').expect(400);
    });
  });

  describe('geographic bounds', () => {
    it('keeps the points inside the box, never those without coordinates', async () => {
      const res = await search(
        '&sw_lat=45.8&sw_lng=6&ne_lat=46&ne_lng=6.2'
      ).expect(200);
      should(ids(res)).deepEqual([annecy.id, legacy.id]);
    });

    it('returns 400 for an incomplete box', async () => {
      await search('&sw_lat=45.8&sw_lng=6').expect(400);
    });

    it('returns 400 for an inverted box', async () => {
      await search('&sw_lat=46&sw_lng=6&ne_lat=45&ne_lng=7').expect(400);
    });

    it('returns 400 for a non-numeric bound', async () => {
      await search('&sw_lat=abc&sw_lng=6&ne_lat=46&ne_lng=7').expect(400);
    });
  });

  describe('administrative filters', () => {
    it('filters by country, case-insensitively', async () => {
      const res = await search('&country=fr').expect(200);
      should(ids(res)).deepEqual([annecy.id]);
    });

    it('filters by region, county and city, case-insensitively', async () => {
      const [region, county, city] = await Promise.all([
        search('&region=auvergne-rh%C3%B4ne-alpes').expect(200),
        search('&county=HAUTE-SAVOIE').expect(200),
        search('&city=gen%C3%A8ve').expect(200),
      ]);
      should(ids(region)).deepEqual([annecy.id]);
      should(ids(county)).deepEqual([annecy.id]);
      should(ids(city)).deepEqual([geneva.id]);
    });

    it('answers an empty page for an inconsistent selection', async () => {
      const res = await search('&country=ES&county=Haute-Savoie').expect(200);
      should(res.body).match({ points: [], total: 0 });
    });

    it('never matches a point whose level is unknown', async () => {
      const res = await search('&county=Gen%C3%A8ve').expect(200);
      should(res.body.total).equal(0);
    });

    it('returns 400 for a country that is not an alpha-2 code', async () => {
      await search('&country=FRA').expect(400);
    });

    it('returns 400 for a blank region', async () => {
      await search('&region=%20').expect(400);
    });

    it('returns 400 for a repeated parameter', async () => {
      await search('&city=a&city=b').expect(400);
    });
  });

  it('combines every filter, before the pagination', async () => {
    const res = await search(
      '&underground=false&country=FR&region=Auvergne-Rh%C3%B4ne-Alpes&county=Haute-Savoie&city=Annecy&sw_lat=45&sw_lng=6&ne_lat=46&ne_lng=7'
    ).expect(200);
    should(ids(res)).deepEqual([annecy.id]);
    should(res.body.total).equal(1);
  });

  it('counts the filtered collection across pages', async () => {
    const pages = await Promise.all(
      [1, 2, 3].map((page) =>
        search(`&underground=true&page=${page}&size=1`).expect(200)
      )
    );
    pages.forEach((res) => should(res.body.total).equal(2));
    should(pages.map(ids)).deepEqual([[geneva.id], [cave.id], []]);
  });

  it('counts attached documents for each result of a paginated cave search', async () => {
    const document = { author: 1, type: 13, license: 1 };
    const documents = await TDocument.createEach([
      { ...document, point: geneva.id },
      { ...document, point: geneva.id },
      { ...document, point: geneva.id, isDeleted: true },
      document,
    ]).fetch();
    const drawingId = documents[3].id;

    try {
      await JPointDocumentPosition.create({
        document: drawingId,
        point: cave.id,
        x: 10,
        y: 20,
        dateInscription: new Date(),
      });

      const [both, second, attached] = await Promise.all([
        search('&caveId=2&page=1&size=2').expect(200),
        search('&caveId=2&page=2&size=1').expect(200),
        json(
          supertest(sails.hooks.http.app).get(
            `/api/v1/points/${geneva.id}/documents?size=1`
          )
        ).expect(200),
      ]);

      should(attached.body.total).equal(2);
      should(both.body).match({ page: 1, size: 2, total: 2 });
      should(ids(both)).deepEqual([geneva.id, cave.id]);
      should(both.body.points.map((point) => point.documentCount)).deepEqual([
        attached.body.total,
        0,
      ]);
      should(second.body).match({ page: 2, size: 1, total: 2 });
      should(ids(second)).deepEqual([cave.id]);
      should(second.body.points[0].documentCount).equal(0);
    } finally {
      await JPointDocumentPosition.destroy({ document: drawingId });
      await TDocument.destroy({ id: documents.map((item) => item.id) });
    }
  });

  it('exposes the same administrative fields in the details', async () => {
    const res = await json(
      supertest(sails.hooks.http.app).get(`/api/v1/points/${annecy.id}`)
    ).expect(200);
    should(res.body).match({
      country: 'FR',
      countryName: 'France',
      region: 'Auvergne-Rhône-Alpes',
      county: 'Haute-Savoie',
      city: 'Annecy',
      iso3166: 'FR-74',
    });
  });

  describe('when the coordinates change', () => {
    let token;
    let enqueueStub;

    before(async () => {
      token = await AuthTokenService.getRawBearerUserToken();
    });

    beforeEach(() => {
      // eslint-disable-next-line global-require
      const sinon = require('sinon');
      enqueueStub = sinon
        .stub(sails.services.enrichmentqueueservice, 'enqueue')
        .resolves();
    });

    afterEach(() => enqueueStub.restore());

    const patch = (id, body) =>
      json(
        supertest(sails.hooks.http.app)
          .patch(`/api/v1/points/${id}`)
          .set('Authorization', token)
          .send(body)
      ).expect(200);

    it('clears the administrative area and requests it for the new coordinates', async () => {
      const point = await createPoint({
        label: `${tag}-moved`,
        underground: false,
        latitude: '45.9',
        longitude: '6.12',
        country: 'FR',
        region: 'R',
        county: 'C',
        city: 'V',
        iso_3166_2: 'FR-74',
      });
      const res = await patch(point.id, { latitude: 44 });
      should(res.body).match({
        latitude: 44,
        country: null,
        region: null,
        county: null,
        city: null,
        iso3166: null,
      });
      should(enqueueStub.callCount).equal(1);
      should(enqueueStub.firstCall.args).deepEqual([point.id, 'point']);
    });

    it('clears the administrative area without a request when the coordinates are removed', async () => {
      const point = await createPoint({
        label: `${tag}-cleared`,
        underground: true,
        latitude: '45.9',
        longitude: '6.12',
        country: 'FR',
        city: 'V',
      });
      const res = await patch(point.id, { latitude: null, longitude: null });
      should(res.body).match({ country: null, city: null });
      should(enqueueStub.callCount).equal(0);
    });

    it('keeps the administrative area when the coordinates are sent unchanged', async () => {
      const point = await createPoint({
        label: `${tag}-same`,
        underground: false,
        latitude: '45.9',
        longitude: '6.12',
        country: 'FR',
        city: 'V',
      });
      const res = await patch(point.id, {
        label: `${tag}-same2`,
        latitude: 45.9,
        longitude: 6.12,
      });
      should(res.body).match({ country: 'FR', city: 'V' });
      should(enqueueStub.callCount).equal(0);
    });

    it('requests the area of a point that has coordinates but none, on any update', async () => {
      // Such as a point created before the administrative area existed
      const point = await createPoint({
        label: `${tag}-unresolved`,
        underground: false,
        latitude: '45.9',
        longitude: '6.12',
      });
      await patch(point.id, { label: `${tag}-unresolved2` });
      should(enqueueStub.callCount).equal(1);
      should(enqueueStub.firstCall.args).deepEqual([point.id, 'point']);
    });

    it('requests the administrative area of a point created with coordinates', async () => {
      const res = await json(
        supertest(sails.hooks.http.app)
          .post('/api/v1/points')
          .set('Authorization', token)
          .send({
            label: `${tag}-created`,
            underground: false,
            latitude: 45,
            longitude: 6,
          })
      ).expect(200);
      createdPointIds.push(res.body.id);
      should(res.body.country).be.null();
      should(enqueueStub.callCount).equal(1);
      should(enqueueStub.firstCall.args).deepEqual([res.body.id, 'point']);
    });
  });
  describe('backfill of the administrative area', () => {
    // eslint-disable-next-line global-require
    const sinon = require('sinon');
    let PointService;
    let EnrichmentQueueService;
    let boss;

    const PG_BOSS_SCHEMA = 'pgboss_point_backfill_test';
    const QUEUE = 'geocoding-enrichment';
    const testUrl = process.env.POSTGRE_TEST_URL || DEFAULT_TEST_URL;
    // The jobs waiting in the queue, as the worker would take them
    const waitingJobs = async () =>
      (await boss.findJobs(QUEUE)).filter((job) =>
        ['created', 'retry'].includes(job.state)
      );

    before(async function startPgBoss() {
      this.timeout(60000);
      // eslint-disable-next-line global-require
      PointService = require('../../../../api/services/PointService');
      EnrichmentQueueService = sails.services.enrichmentqueueservice;
      // A real pg-boss, in a schema of its own, with the queue created as
      // EnrichmentQueueService.start() creates it (standard policy)
      boss = new PgBoss({
        connectionString: testUrl,
        schema: PG_BOSS_SCHEMA,
        supervise: false,
        schedule: false,
      });
      boss.on('error', () => {});
      await boss.start();
      await boss.createQueue(QUEUE);
    });

    afterEach(async () => {
      sinon.restore();
      await boss.deleteAllJobs(QUEUE);
    });

    after(async function stopPgBoss() {
      this.timeout(60000);
      await boss.stop({ graceful: false, timeout: 5000 });
      const client = new Client({ connectionString: testUrl });
      await client.connect();
      try {
        await client.query(`DROP SCHEMA IF EXISTS ${PG_BOSS_SCHEMA} CASCADE`);
      } finally {
        await client.end();
      }
    });

    it('makes a point created before the area existed searchable, without moving it', async () => {
      const preMigration = await createPoint({
        label: `${tag} Pre-migration spring`,
        underground: false,
        latitude: '45.07',
        longitude: '5.55',
      });
      const resolved = await createPoint({
        label: `${tag} Resolved`,
        underground: false,
        latitude: '45.07',
        longitude: '5.55',
        country: 'FR',
      });
      const deletedPoint = await createPoint({
        label: `${tag} Deleted unresolved`,
        underground: false,
        latitude: '45.07',
        longitude: '5.55',
        isDeleted: true,
      });
      const svgOnly = await createPoint({
        label: `${tag} SVG only`,
        underground: true,
      });
      const unresolved = await search('&city=Villard-de-Lans').expect(200);
      should(ids(unresolved)).not.containEql(preMigration.id);

      const first = await PointService.requestMissingAdministrativeAreas({
        boss,
      });
      should(first.pointIds).containEql(preMigration.id);
      [resolved.id, deletedPoint.id, svgOnly.id].forEach((id) =>
        should(first.pointIds).not.containEql(id)
      );
      should(first.enqueued).equal(first.pointIds.length);
      const queued = await waitingJobs();
      should(queued.length).equal(first.pointIds.length);
      const job = queued.find((j) => j.data.entityId === preMigration.id);
      should(job.data.entityType).equal('point');
      // After the jobs of user edits
      should(job.priority).equal(-1);

      // Idempotent while the jobs are queued: a second run queues nothing
      // more, and reports it.
      const again = await PointService.requestMissingAdministrativeAreas({
        boss,
      });
      should(again.pointIds).deepEqual(first.pointIds);
      should(again.enqueued).equal(0);
      const stillQueued = await waitingJobs();
      should(stillQueued.map((j) => j.id).sort()).deepEqual(
        queued.map((j) => j.id).sort()
      );

      const reverse = sinon
        .stub(sails.services.geocodingservice, 'reverse')
        .resolves({
          id_country: 'FR',
          region: 'Auvergne-Rhône-Alpes',
          county: 'Isère',
          city: 'Villard-de-Lans',
          iso_3166_2: 'FR-38',
        });
      await EnrichmentQueueService.processJob({ id: job.id, data: job.data });
      should(reverse.callCount).equal(1);

      const res = await search('&country=FR&city=villard-de-lans').expect(200);
      should(ids(res)).deepEqual([preMigration.id]);
      should(res.body.points[0]).match({
        latitude: 45.07,
        longitude: 5.55,
        county: 'Isère',
        iso3166: 'FR-38',
      });

      // Once resolved, a later run does not select it again.
      const later = await PointService.requestMissingAdministrativeAreas({
        boss,
      });
      should(later.pointIds).not.containEql(preMigration.id);
    });

    it('selects without enqueuing in a dry run, and honours the limit', async () => {
      await createPoint({
        label: `${tag} Dry run`,
        underground: false,
        latitude: '45',
        longitude: '6',
      });
      const all = await PointService.requestMissingAdministrativeAreas({
        boss,
        dryRun: true,
      });
      should(all.pointIds.length).be.greaterThan(0);
      should(all.enqueued).equal(0);
      should(await waitingJobs()).be.empty();

      const limited = await PointService.requestMissingAdministrativeAreas({
        boss,
        limit: 1,
      });
      should(limited.pointIds).deepEqual([all.pointIds[0]]);
      should(limited.enqueued).equal(1);
      should((await waitingJobs()).map((j) => j.data.entityId)).deepEqual([
        all.pointIds[0],
      ]);
    });
  });

  describe('a point changed between its selection and the response', () => {
    // eslint-disable-next-line global-require
    const sinon = require('sinon');
    let PointService;

    before(() => {
      // eslint-disable-next-line global-require
      PointService = require('../../../../api/services/PointService');
    });

    afterEach(() => sinon.restore());

    it('returns the values the filtering query selected, never read again afterwards', async () => {
      const point = await createPoint({
        label: `${tag} Race`,
        underground: false,
        latitude: '45.9',
        longitude: '6.12',
        country: 'FR',
        city: 'Annecy',
      });
      // A moderator deletes and edits the point as soon as the page is
      // selected: a second read by id would return its new values.
      const sendNativeQuery = sails.sendNativeQuery.bind(sails);
      const stub = sinon
        .stub(sails, 'sendNativeQuery')
        .callsFake((sql, values) => {
          const query = sendNativeQuery(sql, values);
          if (!/ORDER BY p\.id ASC/.test(sql)) return query;
          return query.then(async (result) => {
            await TPoint.updateOne({ id: point.id }).set({
              isDeleted: true,
              label: `${tag} Renamed after deletion`,
              city: 'Elsewhere',
            });
            return result;
          });
        });

      const { points } = await PointService.searchPoints(
        { query: `${tag} Race`, city: 'Annecy' },
        { skip: 0, limit: 10 }
      );
      should(stub.called).be.true();
      should(points).have.length(1);
      should(points[0]).match({
        id: point.id,
        label: `${tag} Race`,
        city: 'Annecy',
      });

      sinon.restore();
      const res = await search('%20Race').expect(200);
      should(res.body.total).equal(0);
    });
  });
});
