const should = require('should');
const supertest = require('supertest');

const json = (req) =>
  req.set('Content-type', 'application/json').set('Accept', 'application/json');

// #1961: GET /api/v1/geoloc/pointsCoordinates and GET /api/v1/geoloc/points.
// The points are placed in an empty corner of the world (Southern Ocean), so
// that the points other test files leave behind never fall in the boxes.
describe('Point map', () => {
  const box = 'sw_lat=-60.5&sw_lng=-140.5&ne_lat=-59.5&ne_lng=-139.5';
  const createdPointIds = [];
  let surface;
  let underground;
  let legacy;

  const createPoint = async (data) => {
    const point = await TPoint.create({ author: 1, ...data }).fetch();
    createdPointIds.push(point.id);
    return point;
  };

  before(async () => {
    surface = await createPoint({
      label: 'Map surface',
      underground: false,
      latitude: '-60',
      longitude: '-140',
    });
    underground = await createPoint({
      label: 'Map underground',
      underground: true,
      latitude: '-60.1',
      longitude: '-140.1',
    });
    legacy = await createPoint({
      label: 'Map legacy',
      underground: null,
      latitude: '-60.2',
      longitude: '-140.2',
    });
    await Promise.all([
      createPoint({
        label: 'Map deleted',
        underground: false,
        latitude: '-60',
        longitude: '-140',
        isDeleted: true,
      }),
      // Positioned on SVG documents only: no geographic coordinates.
      createPoint({ label: 'Map SVG only', underground: true }),
      createPoint({
        label: 'Map outside',
        underground: false,
        latitude: '-61',
        longitude: '-140',
      }),
    ]);
  });

  after(async () => {
    await TPoint.destroy({ id: createdPointIds });
  });

  describe('GET /api/v1/geoloc/pointsCoordinates', () => {
    const get = (params) =>
      json(
        supertest(sails.hooks.http.app).get(
          `/api/v1/geoloc/pointsCoordinates?${params}`
        )
      );

    it('returns [longitude, latitude, underground] of the eligible points, cacheable', async () => {
      const res = await get(box).expect(200);
      should(res.body).deepEqual([
        [-140, -60, false],
        [-140.1, -60.1, true],
        [-140.2, -60.2, null],
      ]);
      should(res.headers['cache-control']).equal('public, max-age=60');
    });

    it('matches the response schema documented in Swagger', async () => {
      // eslint-disable-next-line global-require
      const fs = require('fs');
      // eslint-disable-next-line global-require
      const path = require('path');
      // eslint-disable-next-line global-require
      const yaml = require('js-yaml');
      // eslint-disable-next-line global-require
      const Ajv = require('ajv');
      const spec = yaml.load(
        fs.readFileSync(
          path.join(__dirname, '../../../../assets/swaggerV1.yaml'),
          'utf8'
        )
      );
      const { schema } =
        spec.paths['/geoloc/pointsCoordinates'].get.responses['200'].content[
          'application/json'
        ];
      const { example, ...tupleSchema } = schema;
      const validate = new Ajv({ strict: false }).compile(tupleSchema);

      const res = await get(box).expect(200);
      // true, false and null classifications, as in the documented example
      should(res.body.map((tuple) => tuple[2])).deepEqual([false, true, null]);
      should(validate(res.body)).be.true(JSON.stringify(validate.errors));
      should(validate(example)).be.true(JSON.stringify(validate.errors));
      // OpenAPI 3.0 has no positional item schema: each element is a number
      // or a nullable boolean, and anything else is refused.
      should(validate([[6.12, 45.9, 'false']])).be.false();
      should(validate([[6.12, 45.9]])).be.false();
    });

    [
      ['true', [[-140.1, -60.1, true]]],
      ['false', [[-140, -60, false]]],
      ['null', [[-140.2, -60.2, null]]],
    ].forEach(([value, expected]) => {
      it(`filters underground=${value}`, async () => {
        const res = await get(`${box}&underground=${value}`).expect(200);
        should(res.body).deepEqual(expected);
      });
    });

    it('returns 400 for missing bounds', async () => {
      await get('sw_lat=-60').expect(400);
    });

    it('returns 400 for an invalid underground', async () => {
      await get(`${box}&underground=maybe`).expect(400);
    });
  });

  describe('GET /api/v1/geoloc/points', () => {
    const get = (params) =>
      json(
        supertest(sails.hooks.http.app).get(`/api/v1/geoloc/points?${params}`)
      );

    it('returns the markers of the eligible points, without the point resources', async () => {
      const res = await get(box).expect(200);
      should(res.body.points).deepEqual([
        {
          id: surface.id,
          label: 'Map surface',
          latitude: -60,
          longitude: -140,
          underground: false,
        },
        {
          id: underground.id,
          label: 'Map underground',
          latitude: -60.1,
          longitude: -140.1,
          underground: true,
        },
        {
          id: legacy.id,
          label: 'Map legacy',
          latitude: -60.2,
          longitude: -140.2,
          underground: null,
        },
      ]);
      should(res.headers['cache-control']).equal('public, max-age=60');
    });

    it('applies the same classification filter as the coordinates', async () => {
      const res = await get(`${box}&underground=1`).expect(200);
      should(res.body.points.map((p) => p.id)).deepEqual([underground.id]);
    });

    it('refuses a viewport over the area cap rather than truncating it', async () => {
      const res = await get(
        'sw_lat=-80&sw_lng=-180&ne_lat=80&ne_lng=180'
      ).expect(400);
      should(res.body.code).equal('BBOX_AREA_EXCEEDED');
      should(res.body.message).containEql('/geoloc/pointsCoordinates');
    });

    it('returns 400 for a non-numeric bound', async () => {
      await get('sw_lat=x&sw_lng=0&ne_lat=1&ne_lng=1').expect(400);
    });
  });
});
