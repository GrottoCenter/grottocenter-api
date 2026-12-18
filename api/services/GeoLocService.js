const {
  MAP_ORGANIZATION_TYPES,
} = require('../../config/constants/organization');

const QUALITY_COLUMNS = [
  'general_latest_date_of_update',
  'general_nb_contributions',
  'location_latest_date_of_update',
  'location_nb_contributions',
  'description_latest_date_of_update',
  'description_nb_contributions',
  'document_latest_date_of_update',
  'document_nb_contributions',
  'rigging_latest_date_of_update',
  'rigging_nb_contributions',
  'history_latest_date_of_update',
  'history_nb_contributions',
  'comment_latest_date_of_update',
  'comment_nb_contributions',
];

const QUALITY_SELECT = QUALITY_COLUMNS.map((c) => `vq.${c}`).join(',\n  ');

const QUALITY_LATERAL_JOIN = `
  LEFT JOIN LATERAL (
    SELECT ${QUALITY_COLUMNS.join(', ')}
    FROM v_data_quality_compute_entrance vq2
    WHERE vq2.id_entrance = e.id
    ORDER BY vq2.id_massif ASC
    LIMIT 1
  ) vq ON true`;

// Average interest rating of an entrance, for the map popup. See #1823.
//
// `aestheticism > 0` drops both 0 and NULL, since a comparison against NULL is
// never true — the same partition CommentService.getStatsFromId works on. `avg`
// over no rows yields NULL, which is exactly the "unrated" contract, so no
// COALESCE is wanted here.
//
// Lateral rather than a GROUP BY subquery joined on id_entrance: a grouped
// subquery cannot have the bounding box pushed into it, so it would hash the
// whole comment table even for the twenty entrances a zoomed-in map asks for.
// This form costs one probe per returned row instead, served by
// idx_t_comment_entrance on t_comment(id_entrance) — created in
// sql/0_tables.sql, recreated by sql/94_01_2026_03_17_query_performance_fixes.sql
// and mirrored into the test database by test/customSQL.js, so it is present in
// every environment. EXPLAIN gives a Nested Loop Left Join whose inner side the
// planner wraps in a Memoize keyed on e.id, so one probe per row is an upper
// bound: entrances repeated across a result set are answered from that cache.
//
// It is an aggregate, so it yields exactly one row per entrance and cannot
// multiply the result set — the invariant GeoLocNameFilter.test.js guards.
const AESTHETICISM_LATERAL_JOIN = `
  LEFT JOIN LATERAL (
    SELECT avg(cm.aestheticism) AS aestheticism
    FROM t_comment cm
    WHERE cm.id_entrance = e.id
      AND cm.aestheticism > 0
      AND cm.is_deleted = false
  ) ca ON true`;

// The row order of this query and of PUBLIC_ENTRANCES_IN_BOUNDS_AND_MASSIF is
// deliberately unspecified.
//
// An `ORDER BY size_coef DESC` used to close both, so that a truncating LIMIT
// would keep the most significant caves. It never truncated: the limit is
// hardcoded at 100 000 (see find-entrances.js) while MAX_BBOX_AREA_KM2 below
// holds a legal box to roughly 16 000 entrances even over the densest karst
// measured. So the clause only reordered the JSON array, and it paid for a sort
// carrying every projected column — ~205 bytes per row, which spilled to an
// on-disk external merge past ~18 000 rows at the server's 4 MB work_mem.
//
// It also ranked the wrong way round: id_cave is nullable, so a cave-less
// entrance has a NULL size_coef, and NULLS FIRST is the default under DESC.
//
// Re-adding an ORDER BY here re-adds that sort node. Sort client-side instead:
// every row carries `quality` (size_coef) for exactly that purpose. See #1821.
const PUBLIC_ENTRANCES_IN_BOUNDS = `
  SELECT e.id as id, ne.name as name, e.city as city,
  e.region as region, e.longitude as longitude, e.latitude as latitude,
  c.size_coef as size_coef, e.id_cave as idCave, nc.name as nameCave, c.depth as depthCave,
  c.length as lengthCave, ca.aestheticism as aestheticism,
  ${QUALITY_SELECT}
  FROM t_entrance as e
  LEFT JOIN t_name as ne ON ne.id_entrance = e.id AND ne.is_main = true AND ne.is_deleted = false
  LEFT JOIN t_name as nc ON nc.id_cave = e.id_cave AND nc.is_main = true AND nc.is_deleted = false
  LEFT JOIN t_cave as c ON c.Id = e.id_cave
  ${QUALITY_LATERAL_JOIN}
  ${AESTHETICISM_LATERAL_JOIN}
  WHERE ST_Within(e.point_geom, ST_MakeEnvelope($1, $2, $3, $4, 4326))
  AND e.is_sensitive = false
  AND e.is_deleted = false
  LIMIT $5;
`;

// Unordered, for the reasons given above PUBLIC_ENTRANCES_IN_BOUNDS.
const PUBLIC_ENTRANCES_IN_BOUNDS_AND_MASSIF = `
  SELECT e.id as id, ne.name as name, e.city as city,
  e.region as region, e.longitude as longitude, e.latitude as latitude,
  c.size_coef as size_coef, e.id_cave as idCave, nc.name as nameCave, c.depth as depthCave,
  c.length as lengthCave, ca.aestheticism as aestheticism,
  ${QUALITY_SELECT}
  FROM t_entrance as e
  LEFT JOIN t_name as ne ON ne.id_entrance = e.id AND ne.is_main = true AND ne.is_deleted = false
  LEFT JOIN t_name as nc ON nc.id_cave = e.id_cave AND nc.is_main = true AND nc.is_deleted = false
  LEFT JOIN t_cave as c ON c.Id = e.id_cave
  ${QUALITY_LATERAL_JOIN}
  ${AESTHETICISM_LATERAL_JOIN}
  JOIN t_massif AS m ON m.id = $6
  WHERE ST_Within(e.point_geom, ST_MakeEnvelope($1, $2, $3, $4, 4326))
  AND ST_Contains(m.geog_polygon::geometry, e.point_geom)
  AND e.is_sensitive = false
  AND e.is_deleted = false
  LIMIT $5;
`;
const PUBLIC_ENTRANCES_COORDINATES_IN_BOUNDS = `
  SELECT e.longitude as longitude, e.latitude as latitude
  FROM t_entrance as e
  WHERE ST_Within(e.point_geom, ST_MakeEnvelope($1, $2, $3, $4, 4326))
  AND e.is_sensitive = false
  AND e.is_deleted = false
  LIMIT $5;
`;

// The bounding-box fallback of GET /geoloc/entrancesCoordinates, used only
// while the coordinates snapshot cannot load. It reuses the high-zoom
// fragments verbatim rather than the grouped subqueries of
// ALL_PUBLIC_ENTRANCE_CRITERIA, so the two outputs share one implementation of
// each criterion. No LIMIT: a truncated fallback would hide entrances the
// snapshot shows. See #1863.
const PUBLIC_ENTRANCES_CRITERIA_IN_BOUNDS = `
  SELECT e.longitude AS longitude, e.latitude AS latitude,
  c.depth AS depth, c.length AS length, ca.aestheticism AS aestheticism,
  ${QUALITY_SELECT}
  FROM t_entrance AS e
  LEFT JOIN t_cave AS c ON c.id = e.id_cave
  ${QUALITY_LATERAL_JOIN}
  ${AESTHETICISM_LATERAL_JOIN}
  WHERE ST_Within(e.point_geom, ST_MakeEnvelope($1, $2, $3, $4, 4326))
  AND e.is_sensitive = false
  AND e.is_deleted = false;
`;

const PUBLIC_ENTRANCES_COORDINATES_IN_BOUNDS_AND_MASSIF = `
  SELECT e.longitude AS longitude, e.latitude AS latitude
  FROM t_entrance AS e
  JOIN t_massif AS m ON m.id = $6
  WHERE ST_Within(e.point_geom, ST_MakeEnvelope($1, $2, $3, $4, 4326))
  AND ST_Contains(m.geog_polygon::geometry, e.point_geom)
  AND e.is_sensitive = false
  AND e.is_deleted = false
  LIMIT $5;
`;

// Every public entrance with the columns the map filter criteria are computed
// from, for CoordinatesSnapshotService. See #1863.
//
// Grouped subqueries rather than the laterals above: this query reads every
// public entrance (135,989 in production on 2026-10-08), so the planner can
// hash each subquery once instead of probing it per row. The comment above
// AESTHETICISM_LATERAL_JOIN explains why the lateral wins for a small box;
// this is the opposite case.
//
// The quality subquery keeps the same row the lateral picks: the lowest
// id_massif, NULL last under ASC in both. 1,706 production entrances have more
// than one row in v_data_quality_compute_entrance (at most 3), none of them two
// with a NULL massif, so the choice is deterministic. Both subqueries are keyed
// on id_entrance, so neither multiplies the result: one row per entrance.
//
// On a local copy seeded to production's shape (135,874 public entrances) it
// takes about 550 ms, against about 110 ms for the coordinate pairs it
// replaces.
const ALL_PUBLIC_ENTRANCE_CRITERIA = `
  SELECT e.longitude AS longitude, e.latitude AS latitude,
  c.depth AS depth, c.length AS length, ca.aestheticism AS aestheticism,
  ${QUALITY_SELECT}
  FROM t_entrance AS e
  LEFT JOIN t_cave AS c ON c.id = e.id_cave
  LEFT JOIN (
    SELECT DISTINCT ON (id_entrance) id_entrance, ${QUALITY_COLUMNS.join(', ')}
    FROM v_data_quality_compute_entrance
    ORDER BY id_entrance, id_massif ASC
  ) AS vq ON vq.id_entrance = e.id
  LEFT JOIN (
    SELECT id_entrance, avg(aestheticism) AS aestheticism
    FROM t_comment
    WHERE aestheticism > 0 AND is_deleted = false
    GROUP BY id_entrance
  ) AS ca ON ca.id_entrance = e.id
  WHERE e.is_sensitive = false
  AND e.is_deleted = false;
`;

const NETWORKS_IN_BOUNDS = `
  WITH qualifying_networks AS (
    SELECT c.id AS cave_id
    FROM t_cave AS c
    INNER JOIN t_entrance AS en ON en.id_cave = c.id
    WHERE en.is_deleted = false
      AND c.is_deleted = false
    GROUP BY c.id
    HAVING count(en.id) > 1
      AND bool_or(
        en.is_sensitive = false
        AND ST_Within(en.point_geom, ST_MakeEnvelope($1, $2, $3, $4, 4326))
      )
  )
  SELECT
    c.id AS id,
    COALESCE(nc.name, nc_first_ent.name) AS name,
    avg(en.longitude) OVER (PARTITION BY c.id) AS longitude,
    avg(en.latitude) OVER (PARTITION BY c.id) AS latitude,
    en.id AS entrance_id,
    ne.name AS entrance_name,
    en.longitude AS entrance_longitude,
    en.latitude AS entrance_latitude
  FROM qualifying_networks AS qn
  INNER JOIN t_cave AS c ON c.id = qn.cave_id
  INNER JOIN t_entrance AS en ON en.id_cave = c.id
  LEFT JOIN LATERAL (
    SELECT n.name
    FROM t_name AS n
    WHERE n.id_cave = c.id AND n.is_main = true AND n.is_deleted = false
    ORDER BY n.id ASC
    LIMIT 1
  ) AS nc ON true
  LEFT JOIN t_name AS ne ON ne.id_entrance = en.id AND ne.is_main = true AND ne.is_deleted = false
  LEFT JOIN LATERAL (
    SELECT n2.name
    FROM t_entrance AS e2
    JOIN t_name AS n2 ON n2.id_entrance = e2.id AND n2.is_main = true AND n2.is_deleted = false
    WHERE e2.id_cave = c.id AND e2.is_deleted = false AND e2.is_sensitive = false
    ORDER BY e2.id ASC
    LIMIT 1
  ) AS nc_first_ent ON nc.name IS NULL
  WHERE en.is_sensitive = false
    AND en.is_deleted = false
  ORDER BY c.id, en.id
`;

const PUBLIC_NETWORKS_COORDINATES_IN_BOUNDS = `
  SELECT avg(en.longitude) as longitude, avg(en.latitude) as latitude
  FROM t_cave AS c
  LEFT JOIN t_entrance en ON c.id = en.id_cave
  WHERE ST_Within(en.point_geom, ST_MakeEnvelope($1, $2, $3, $4, 4326))
  AND en.is_sensitive = false
  AND en.is_deleted = false
  AND c.is_deleted = false
  GROUP BY c.id
  HAVING count(en.id_cave) > 1
  LIMIT $5;
`;
const PUBLIC_MASSIFS_COORDINATES_IN_BOUNDS = `
  SELECT
    ST_X(ST_Centroid(m.geog_polygon::geometry)) AS longitude,
    ST_Y(ST_Centroid(m.geog_polygon::geometry)) AS latitude
  FROM t_massif AS m
  WHERE m.is_deleted = false
    AND m.geog_polygon IS NOT NULL
    AND ST_Within(
      ST_Centroid(m.geog_polygon::geometry),
      ST_MakeEnvelope($1, $2, $3, $4, 4326)
    );
`;

const MASSIFS_IN_BOUNDS = `
  SELECT
    m.id AS id,
    n.name AS name,
    ST_AsGeoJSON(m.geog_polygon) AS "geogPolygon",
    (
      SELECT COUNT(e.id)::integer
      FROM t_entrance AS e
      WHERE e.is_deleted = false
        AND e.point_geom && m.geog_polygon::geometry
        AND ST_Contains(m.geog_polygon::geometry, e.point_geom)
    ) AS "entranceCount",
    (
      SELECT COUNT(*)::integer FROM (
        SELECT c.id
        FROM t_entrance AS e
        JOIN t_cave AS c ON c.id = e.id_cave
        WHERE e.is_deleted = false
          AND c.is_deleted = false
          AND e.point_geom && m.geog_polygon::geometry
          AND ST_Contains(m.geog_polygon::geometry, e.point_geom)
        GROUP BY c.id
        HAVING COUNT(e.id) > 1
      ) AS networks
    ) AS "networkCount"
  FROM t_massif AS m
  LEFT JOIN t_name AS n ON n.id_massif = m.id AND n.is_main = true
  WHERE m.is_deleted = false
    AND m.geog_polygon IS NOT NULL
    AND ST_Intersects(
      m.geog_polygon::geometry,
      ST_MakeEnvelope($1, $2, $3, $4, 4326)
    );
`;

const CommonService = require('./CommonService');
const NameService = require('./NameService');
const {
  getCaveSize,
  roundAestheticism,
  getEntranceDataQuality,
  getDateCutoffs,
} = require('../utils/entranceMapCriteria');
const computeBoundingBoxAreaKm2 = require('../utils/computeBoundingBoxAreaKm2');

// Largest bounding box accepted by GET /api/v1/geoloc/entrances. That endpoint
// returns full entrance records, so a wide box makes Node serialise six figures
// of rows synchronously and every other request queues behind it.
//
// The value matches MassifService.MAX_AREA_KM2 today, but the two are
// independent: that one limits a polygon a user draws in the massif editor,
// this one limits how much ground a read query may cover. Sharing a constant
// would let a change to the editor silently loosen this protection.
const MAX_BBOX_AREA_KM2 = 35000;
const BBOX_AREA_EXCEEDED = 'BBOX_AREA_EXCEEDED';

/**
 * Group flat entrance rows into network objects with an entrances array.
 * Each row has: id, name, longitude, latitude (network-level centroid),
 * entrance_id, entrance_name, entrance_longitude, entrance_latitude.
 * @param rows
 */
const formatNetworks = (rows) => {
  const networksMap = new Map();

  for (const row of rows) {
    if (!networksMap.has(row.id)) {
      networksMap.set(row.id, {
        id: row.id,
        name: row.name,
        longitude: Number(row.longitude),
        latitude: Number(row.latitude),
        entrances: [],
      });
    }
    networksMap.get(row.id).entrances.push({
      id: row.entrance_id,
      name: row.entrance_name || null,
      latitude: Number(row.entrance_latitude),
      longitude: Number(row.entrance_longitude),
    });
  }

  return Array.from(networksMap.values());
};

/**
 * Format the quality entrances in a lighter version
 * Quality entrance stand for an entrance that won't be clustered
 * @param entrances
 */
const formatEntrances = (entrances) => {
  const cutoffs = getDateCutoffs();
  return entrances.map((entrance) => ({
    id: entrance.id,
    name: entrance.name,
    city: entrance.city,
    region: entrance.region,
    caveId: entrance.idcave,
    caveName: entrance.namecave,
    depth: entrance.depthcave,
    length: entrance.lengthcave,
    longitude: parseFloat(entrance.longitude),
    latitude: parseFloat(entrance.latitude),
    quality: entrance.size_coef,
    aestheticism: roundAestheticism(entrance.aestheticism),
    dataQuality: getEntranceDataQuality(entrance, cutoffs),
  }));
};

/**
 * Return a lighter version of the grottos
 * @param grottos
 */
const formatGrottos = (grottos) =>
  grottos.map((grotto) => ({
    id: grotto.id,
    name: grotto.name,
    type: grotto.type ?? null,
    address: grotto.address,
    longitude: parseFloat(grotto.longitude),
    latitude: parseFloat(grotto.latitude),
  }));

/**
 * Parse and validate the optional `massif` query parameter.
 * Returns { massifId, errorResponse } where errorResponse is null if valid.
 * If errorResponse is not null, the caller should return it immediately.
 */
const checkAndGetMassifParam = async (req, res) => {
  const rawMassifId = req.param('massif', null);
  const massifId = rawMassifId ? parseInt(rawMassifId, 10) : null;

  if (rawMassifId && (!Number.isFinite(massifId) || massifId < 1)) {
    return {
      massifId: null,
      errorResponse: res.badRequest(
        'massif parameter must be a positive integer.'
      ),
    };
  }

  if (massifId) {
    const massif = await TMassif.findOne(massifId);
    if (!massif) {
      return {
        massifId: null,
        errorResponse: res.notFound({
          message: `Massif of id ${massifId} not found.`,
        }),
      };
    }
  }

  return { massifId, errorResponse: null };
};

// Decimal or exponent notation, the subset of the double precision input
// syntax that Number() also reads. Number() alone would let '0x10' through, and
// '' or ' ' through as 0, while Postgres rejects the first and Number() hides
// the rest. The digits after the decimal point need the point itself, so no two
// digit runs compete for the same characters and a long rejected value is
// matched in linear time.
const NUMERIC_COORDINATE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/**
 * Convert a raw request parameter to the number to bind as a coordinate.
 *
 * Strings outside NUMERIC_COORDINATE, arrays (a repeated query parameter) and
 * non-finite values ('1e400' overflows in Postgres too) give null, so they
 * answer 400 rather than fail in the query with a 500. Callers bind the
 * returned number, never the raw string: Postgres rejects some strings that
 * Number() reads, such as '1e-400' (underflow) or a value padded with a
 * non-breaking space.
 *
 * @param {*} value - a raw request parameter
 * @returns {number|null}
 */
const parseCoordinate = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!NUMERIC_COORDINATE.test(trimmed)) return null;
  const number = Number(trimmed);
  return Number.isFinite(number) ? number : null;
};

/**
 * Reject a bounding box that covers more ground than MAX_BBOX_AREA_KM2.
 *
 * Mirrors MassifService.validatePolygon: null when acceptable, a
 * { code, message } object to hand straight to res.badRequest otherwise.
 * Synchronous, because the area is arithmetic rather than a PostGIS call.
 *
 * Only GET /api/v1/geoloc/entrances and GET /api/v1/geoloc/points use this.
 * Do not move it into checkAndGetCoordinatesParams: every geoloc controller
 * calls that, and the web app legitimately requests world bounds from several
 * of the others on every map page load.
 *
 * @param {{lat: number|string, lng: number|string}} southWestBound
 * @param {{lat: number|string, lng: number|string}} northEastBound
 * @param {{route: string, coordinatesRoute: string}} [routes] - the route
 *   capped and the coordinates route to suggest, for the log and the message
 * @returns {{code: string, message: string}|null}
 */
const validateBoundingBoxArea = (
  southWestBound,
  northEastBound,
  { route = 'entrances', coordinatesRoute = 'entrancesCoordinates' } = {}
) => {
  const areaKm2 = computeBoundingBoxAreaKm2(southWestBound, northEastBound);

  // Non-numeric coordinates give NaN, and NaN > limit is false, so they fall
  // through untouched. That is deliberate: this guards the response size, it is
  // not input validation, and reporting an area problem for ?sw_lat=abc would
  // be misleading. checkAndGetCoordinatesParams rejects such a value first.
  if (!(areaKm2 > MAX_BBOX_AREA_KM2)) return null;

  sails.log.warn(
    `Bounding box area cap exceeded on /geoloc/${route}: ` +
      `${areaKm2.toFixed(0)} km² > ${MAX_BBOX_AREA_KM2} km² ` +
      `(sw=${southWestBound.lat},${southWestBound.lng} ` +
      `ne=${northEastBound.lat},${northEastBound.lng})`
  );

  return {
    code: BBOX_AREA_EXCEEDED,
    message:
      `The requested bounding box area (${areaKm2.toFixed(0)} km²) exceeds the ` +
      `maximum allowed size of ${MAX_BBOX_AREA_KM2} km². Zoom in, or use ` +
      `GET /api/v1/geoloc/${coordinatesRoute}, which accepts bounding boxes ` +
      `of any size.`,
  };
};

// ====================================

module.exports = {
  MAX_BBOX_AREA_KM2,
  BBOX_AREA_EXCEEDED,
  formatNetworks,
  checkAndGetMassifParam,
  validateBoundingBoxArea,
  checkAndGetCoordinatesParams: (req) => {
    let errorMessage = '';
    const errors = [];
    const neededParams = [
      { key: 'sw_lat', name: 'South west latitude', value: null },
      { key: 'sw_lng', name: 'South west longitude', value: null },
      { key: 'ne_lat', name: 'North east latitude', value: null },
      { key: 'ne_lng', name: 'North east longitude', value: null },
    ];

    const result = neededParams.map((param) => ({
      ...param,
      value: req.param(param.key, null),
    }));

    // Check null values
    const missingParams = result.filter((p) => p.value === null);
    if (missingParams.length > 0) {
      errorMessage = 'You must provide the following parameter(s): ';
      for (const missingParam of missingParams) {
        errors.push(`${missingParam.name} value on key ${missingParam.key}`);
      }
    } else {
      // Check valid values
      for (const param of result) {
        const number = parseCoordinate(param.value);
        if (number === null) {
          errors.push(
            `${param.name} value must be a number (value found: ${param.value})`
          );
          // eslint-disable-next-line no-continue
          continue;
        }
        // Bind the parsed number, not the raw string Postgres may reject.
        param.value = number;
        if (
          param.key.endsWith('lat') &&
          (param.value < -90 || param.value > 90)
        ) {
          errors.push(
            `${param.name} value must be between -90 & 90 (value found: ${param.value})`
          );
        }
        if (
          param.key.endsWith('lng') &&
          (param.value < -180 || param.value > 180)
        ) {
          errors.push(
            `${param.name} value must be between -180 & 180 (value found: ${param.value})`
          );
        }
      }
    }

    if (errors.length > 0) errorMessage += `${errors.join(', ')}.`;

    return {
      errorMessage,
      southWestBound: {
        lat: result.find((p) => p.key === 'sw_lat').value,
        lng: result.find((p) => p.key === 'sw_lng').value,
      },
      northEastBound: {
        lat: result.find((p) => p.key === 'ne_lat').value,
        lng: result.find((p) => p.key === 'ne_lng').value,
      },
    };
  },

  countEntrances: async (southWestBound, northEastBound) => {
    const result = await CommonService.query(
      `SELECT count(*) as count FROM t_entrance AS e
       WHERE ST_Within(e.point_geom, ST_MakeEnvelope($1, $2, $3, $4, 4326))
       AND e.is_sensitive = false
       AND e.is_deleted = false`,
      [
        southWestBound.lng,
        southWestBound.lat,
        northEastBound.lng,
        northEastBound.lat,
      ]
    );
    return parseInt(result.rows[0].count, 10);
  },

  getEntrancesCoordinates: async (
    southWestBound,
    northEastBound,
    limitEntrances,
    massifId = null
  ) => {
    const query = massifId
      ? PUBLIC_ENTRANCES_COORDINATES_IN_BOUNDS_AND_MASSIF
      : PUBLIC_ENTRANCES_COORDINATES_IN_BOUNDS;
    const params = [
      southWestBound.lng,
      southWestBound.lat,
      northEastBound.lng,
      northEastBound.lat,
      limitEntrances,
    ];
    if (massifId) {
      params.push(massifId);
    }
    const results = await CommonService.query(query, params);
    if (!results || results.rows.length <= 0) {
      return [];
    }
    const coordinates = results.rows;

    return coordinates.map((coord) => [
      Number(coord.longitude),
      Number(coord.latitude),
    ]);
  },

  /**
   * @returns {Promise<Array<Array<number|null>>>} the public entrances inside
   *   the box as [longitude, latitude, size, dataQuality, aestheticism], the
   *   tuples CoordinatesSnapshotService serves
   */
  getEnrichedEntrancesCoordinates: async (southWestBound, northEastBound) => {
    const results = await CommonService.query(
      PUBLIC_ENTRANCES_CRITERIA_IN_BOUNDS,
      [
        southWestBound.lng,
        southWestBound.lat,
        northEastBound.lng,
        northEastBound.lat,
      ]
    );
    const cutoffs = getDateCutoffs();
    return results.rows.map((row) => [
      Number(row.longitude),
      Number(row.latitude),
      getCaveSize(row.depth, row.length),
      getEntranceDataQuality(row, cutoffs),
      roundAestheticism(row.aestheticism),
    ]);
  },

  /**
   * @returns {Promise<Object[]>} one raw row per public entrance: longitude,
   *   latitude, depth, length, aestheticism and the quality columns
   */
  getAllPublicEntranceCriteriaRows: async () => {
    const results = await CommonService.query(ALL_PUBLIC_ENTRANCE_CRITERIA);
    return results.rows;
  },

  getNetworksCoordinates: async (
    southWestBound,
    northEastBound,
    limitNetworks
  ) => {
    const results = await CommonService.query(
      PUBLIC_NETWORKS_COORDINATES_IN_BOUNDS,
      [
        southWestBound.lng,
        southWestBound.lat,
        northEastBound.lng,
        northEastBound.lat,
        limitNetworks,
      ]
    );
    if (!results || results.rows.length <= 0) {
      return [];
    }
    const coordinates = results.rows;
    return coordinates.map((coord) => [
      Number(coord.longitude),
      Number(coord.latitude),
    ]);
  },

  /**
   * @param southWestBound
   * @param northEastBound
   * @param limitEntrances Max number of entrances that will be showed at a certain level of zoom
   * @returns {Promise<any>}
   */
  getEntrancesMap: async (
    southWestBound,
    northEastBound,
    limitEntrances,
    massifId = null
  ) => {
    const query = massifId
      ? PUBLIC_ENTRANCES_IN_BOUNDS_AND_MASSIF
      : PUBLIC_ENTRANCES_IN_BOUNDS;
    const params = [
      southWestBound.lng,
      southWestBound.lat,
      northEastBound.lng,
      northEastBound.lat,
      limitEntrances,
    ];
    if (massifId) {
      params.push(massifId);
    }
    const results = await CommonService.query(query, params);
    if (!results || results.rows.length <= 0) {
      return [];
    }
    return formatEntrances(results.rows);
  },

  getGrottosMap: async (southWestBound, northEastBound) => {
    const parameters = {
      isDeleted: false,
      latitude: {
        '>': southWestBound.lat,
        '<': northEastBound.lat,
      },
      longitude: {
        '>': southWestBound.lng,
        '<': northEastBound.lng,
      },
      // Publishers, libraries and the like have no place on a caving map.
      // Organizations whose type is not set yet stay on it until classified.
      or: [{ type: { in: [...MAP_ORGANIZATION_TYPES] } }, { type: null }],
    };
    const grottos = await TGrotto.find(parameters);
    await NameService.setNames(grottos, 'grotto');
    return formatGrottos(grottos);
  },

  getNetworksMap: async (southWestBound, northEastBound) => {
    const results = await CommonService.query(NETWORKS_IN_BOUNDS, [
      southWestBound.lng,
      southWestBound.lat,
      northEastBound.lng,
      northEastBound.lat,
    ]);
    if (!results || results.rows.length <= 0) {
      return [];
    }
    return formatNetworks(results.rows);
  },
  getMassifsCoordinates: async (southWestBound, northEastBound) => {
    const results = await CommonService.query(
      PUBLIC_MASSIFS_COORDINATES_IN_BOUNDS,
      [
        southWestBound.lng,
        southWestBound.lat,
        northEastBound.lng,
        northEastBound.lat,
      ]
    );
    if (!results || results.rows.length <= 0) {
      return [];
    }
    return results.rows.map((coord) => [
      Number(coord.longitude),
      Number(coord.latitude),
    ]);
  },

  getMassifsMap: async (southWestBound, northEastBound) => {
    const results = await CommonService.query(MASSIFS_IN_BOUNDS, [
      southWestBound.lng,
      southWestBound.lat,
      northEastBound.lng,
      northEastBound.lat,
    ]);
    if (!results || results.rows.length <= 0) {
      return [];
    }
    return results.rows.map((row) => ({
      id: row.id,
      name: row.name,
      geogPolygon: JSON.parse(row.geogPolygon),
      entranceCount: row.entranceCount,
      networkCount: row.networkCount,
    }));
  },
};
