const CaveLifecycleService = require('./CaveLifecycleService');
const CommonService = require('./CommonService');
const DocumentService = require('./DocumentService');
const GeoLocService = require('./GeoLocService');
const RightService = require('./RightService');
const isValidId = require('../utils/isValidId');
const parseBool = require('../utils/parseBool');
const escapeLike = require('../utils/escapeLike');

// Document types a point can be positioned on (sql/2_2021_09_26_1_doc_types.sql):
// Topographic Drawing, Topographic Data and Map — plans and sections.
const POSITION_DOCUMENT_TYPE_IDS = [13, 14, 19];

const LABEL_MAX_LENGTH = 200;
const DESCRIPTION_MAX_LENGTH = 10000;

// Positions included in a point's details; the complete collection is served
// by GET /api/v1/points/:id/positions.
const POSITIONS_SUMMARY_SIZE = 20;

const UPDATABLE_FIELDS = [
  'label',
  'description',
  'caveId',
  'underground',
  'latitude',
  'longitude',
];

// The single-position fields of the first version of the contract. Rejected
// rather than ignored, so that a client still sending them finds out.
const LEGACY_POSITION_FIELDS = ['referenceDocumentId', 'x', 'y'];

// Observations included in a point's details.
const OBSERVATIONS_SUMMARY_SIZE = 20;

// The administrative area of a point, cleared when its coordinates change
// until the enrichment queue geocodes the new ones.
const NO_ADMINISTRATIVE_AREA = {
  country: null,
  region: null,
  county: null,
  city: null,
  iso_3166_2: null,
};

// Search parameters of GET /api/v1/points, compared case-insensitively.
const ADMINISTRATIVE_NAME_FILTERS = ['region', 'county', 'city'];
const ADMINISTRATIVE_NAME_MAX_LENGTH = 100;
const QUERY_MAX_LENGTH = 200;
const BOUND_PARAMS = ['sw_lat', 'sw_lng', 'ne_lat', 'ne_lng'];

// The columns of a search row, named as the TPoint attributes that
// toSimplePoint() reads.
const SEARCH_ROW_COLUMNS = `p.id, p.label, p.id_cave AS cave,
  p.is_underground AS underground, p.latitude, p.longitude,
  p.id_country AS country, p.region, p.county, p.city, p.iso_3166_2,
  p.date_inscription AS "dateInscription",
  p.date_reviewed AS "dateReviewed"`;

const isFiniteNumber = (value) =>
  typeof value === 'number' && Number.isFinite(value);

// A stored coordinate (numeric, read as a string, or null) against a number
// or null.
const sameCoordinate = (stored, value) =>
  stored === null || stored === undefined
    ? value === null
    : value !== null && Number(stored) === value;

const toNullableNumber = (value) =>
  value === null || value === undefined ? null : Number(value);

// A point with coordinates whose administrative area was never resolved:
// created before #1961, geocoded while deleted, or not answered by Nominatim.
const hasCoordinates = (point) =>
  point.latitude !== null &&
  point.latitude !== undefined &&
  point.longitude !== null &&
  point.longitude !== undefined;
const lacksAdministrativeArea = (point) =>
  hasCoordinates(point) &&
  Object.keys(NO_ADMINISTRATIVE_AREA).every(
    (key) => point[key] === null || point[key] === undefined
  );

// The jobs of the backfill run after those of user edits (pg-boss priority 0).
const BACKFILL_PRIORITY = -1;

/**
 * Validate the label of a point.
 * @returns {string|null} an error message, or null when valid
 */
const validateLabel = (label) => {
  if (typeof label !== 'string' || !label.trim()) {
    return 'You must provide a non-blank label for the point.';
  }
  if (label.trim().length > LABEL_MAX_LENGTH) {
    return `The point label must not exceed ${LABEL_MAX_LENGTH} characters.`;
  }
  return null;
};

/**
 * Validate the description of a point: null, or a string of at most
 * DESCRIPTION_MAX_LENGTH characters once trimmed.
 * @returns {string|null} an error message, or null when valid
 */
const validateDescription = (description) => {
  if (description === null) return null;
  if (typeof description !== 'string') {
    return 'description must be a string or null.';
  }
  if (description.trim().length > DESCRIPTION_MAX_LENGTH) {
    return `The point description must not exceed ${DESCRIPTION_MAX_LENGTH} characters.`;
  }
  return null;
};

/**
 * Check that a referenced cave still exists, locking it on a transaction.
 * @param {*} caveId
 * @param {Object} [db] - the transaction connection to read the cave on
 * @returns {Promise<string|null>} an error message, or null when valid
 */
const validateCave = async (caveId, db = null) => {
  // On a transaction, the cave is locked until the point is written: a cave
  // emptied, merged or deleted meanwhile cannot be left with a new point
  // after its points were transferred or detached (#1982).
  const exists = db
    ? await CaveLifecycleService.lockCaveForScientificWrite(caveId, db)
    : !!(await TCave.findOne({ id: caveId, isDeleted: false }));
  if (!exists) return `Cave of id ${caveId} not found.`;
  return null;
};

/**
 * Validate one geographic coordinate as sent by the client: null, or a finite
 * JSON number within [-bound, bound]. 0 is a valid coordinate.
 * @returns {string|null} an error message, or null when valid
 */
const validateCoordinate = (name, value, bound) => {
  if (value === null) return null;
  if (!isFiniteNumber(value)) {
    return `${name} must be a finite number or null.`;
  }
  if (value < -bound || value > bound) {
    return `${name} must be between -${bound} and ${bound}.`;
  }
  return null;
};

/**
 * Validate the location of a point as it will be stored, after the omitted
 * fields of a partial update have been taken from the current point.
 * @returns {string|null} an error message, or null when valid
 */
const validateResultingLocation = ({ underground, latitude, longitude }) => {
  if ((latitude === null) !== (longitude === null)) {
    return 'latitude and longitude must be both set or both null.';
  }
  if (underground === false && latitude === null) {
    return 'A surface point (underground: false) must have a latitude and a longitude.';
  }
  return null;
};

module.exports = {
  POSITION_DOCUMENT_TYPE_IDS,
  LABEL_MAX_LENGTH,
  DESCRIPTION_MAX_LENGTH,
  POSITIONS_SUMMARY_SIZE,

  /**
   * The point fields of a request body, including the legacy position fields
   * so that validatePointInput() can refuse them. Undefined when not sent.
   *
   * @param {Object} req
   * @returns {Object}
   */
  readPointParams: (req) =>
    Object.fromEntries(
      [...UPDATABLE_FIELDS, ...LEGACY_POSITION_FIELDS].map((field) => [
        field,
        req.param(field),
      ])
    ),

  /**
   * Validate the body of a point creation (no `currentPoint`) or of a partial
   * update (PATCH, `currentPoint` set) and build the values to store.
   *
   * On creation, `label` and `underground` are required. On update, every
   * field is optional but at least one must be provided, and the omitted
   * fields keep their current value. Either way the resulting point is
   * validated: a complete pair of coordinates or none, and coordinates for a
   * surface point. Creating or explicitly associating an underground point
   * requires a cave.
   *
   * @param {Object} params - { label, description, caveId, underground,
   *   latitude, longitude } plus any legacy position field the client sent
   * @param {Object} [currentPoint] - the stored point, for a partial update
   * @returns {{error: string}|{data: Object}}
   */
  validatePointFields: (params, currentPoint = null) => {
    const isUpdate = currentPoint !== null;
    const { label, description, caveId, underground, latitude, longitude } =
      params;

    const legacyField = LEGACY_POSITION_FIELDS.find(
      (field) => params[field] !== undefined
    );
    if (legacyField) {
      return {
        error: `${legacyField} is not a point field: positions on SVG documents are managed through PUT and DELETE /api/v1/points/{id}/positions/{documentId}.`,
      };
    }

    if (isUpdate && UPDATABLE_FIELDS.every((f) => params[f] === undefined)) {
      return {
        error: `You must provide at least one updatable field (${UPDATABLE_FIELDS.join(
          ', '
        )}).`,
      };
    }

    const data = {};

    if (!isUpdate || label !== undefined) {
      const labelError = validateLabel(label);
      if (labelError) return { error: labelError };
      data.label = label.trim();
    }

    // Optional on creation too. A blank description is stored as null.
    if (description !== undefined) {
      const descriptionError = validateDescription(description);
      if (descriptionError) return { error: descriptionError };
      data.description =
        description === null || !description.trim() ? null : description.trim();
    }

    if (caveId !== undefined) {
      if (caveId !== null && !isValidId(caveId)) {
        return { error: 'caveId must be a positive integer or null.' };
      }
      data.cave = caveId;
    }

    // An explicit boolean on creation; on update, omitted keeps the current
    // value, and null is refused: a classified point is not unclassified again.
    if (!isUpdate || underground !== undefined) {
      if (typeof underground !== 'boolean') {
        return {
          error: isUpdate
            ? 'underground must be true or false.'
            : 'You must state whether the point is underground: underground must be true or false.',
        };
      }
      data.underground = underground;
    }

    const latitudeError =
      latitude !== undefined && validateCoordinate('latitude', latitude, 90);
    if (latitudeError) return { error: latitudeError };
    const longitudeError =
      longitude !== undefined &&
      validateCoordinate('longitude', longitude, 180);
    if (longitudeError) return { error: longitudeError };

    const resultingLocation = {
      underground:
        underground !== undefined
          ? underground
          : (currentPoint?.underground ?? null),
      latitude:
        latitude !== undefined
          ? latitude
          : toNullableNumber(currentPoint?.latitude),
      longitude:
        longitude !== undefined
          ? longitude
          : toNullableNumber(currentPoint?.longitude),
    };
    const locationError = validateResultingLocation(resultingLocation);
    if (locationError) return { error: locationError };

    // A cave deletion may leave a historical point detached. Allow edits
    // unrelated to its association or classification until it is reassociated.
    const cave = caveId === undefined ? currentPoint?.cave : caveId;
    if (
      resultingLocation.underground === true &&
      !cave &&
      (underground !== undefined || caveId !== undefined)
    ) {
      return { error: 'An underground point must have a cave.' };
    }

    // t_point stores coordinates as numeric, read and written as strings.
    if (latitude !== undefined) {
      data.latitude = latitude === null ? null : String(latitude);
    }
    if (longitude !== undefined) {
      data.longitude = longitude === null ? null : String(longitude);
    }

    return { data };
  },

  validatePointInput: async (params, currentPoint = null, db = null) => {
    const result = module.exports.validatePointFields(params, currentPoint);
    if (result.error || !result.data.cave) return result;
    const error = await validateCave(result.data.cave, db);
    return error ? { error, missingCave: true } : result;
  },

  // Both POST /points and observation imports own their transaction and
  // request administrative enrichment only after it commits.
  createPointInTransaction: async (params, authorId, db, now = new Date()) => {
    const result = await module.exports.validatePointInput(params, null, db);
    if (result.error) return result;
    const point = await TPoint.create({
      ...result.data,
      author: authorId,
      dateInscription: now,
    })
      .usingConnection(db)
      .fetch();
    return { point };
  },

  /**
   * Validate and create a point on one transaction connection: the cave it
   * references stays locked until the point is written (#1982).
   *
   * @param {Object} params - as returned by readPointParams()
   * @param {number} authorId
   * @returns {Promise<{error: string}|{point: Object}>}
   */
  createPoint: async (params, authorId) => {
    const result = await sails
      .getDatastore()
      .transaction(async (db) =>
        module.exports.createPointInTransaction(params, authorId, db)
      );
    // After the commit: the worker must find the point it is asked to geocode.
    if (result.point && result.point.latitude !== null) {
      await module.exports.requestAdministrativeArea(result.point.id);
    }
    return result;
  },

  /**
   * Apply a partial update (PATCH) to a point. The point is locked, validated
   * and written on one transaction connection: concurrent updates of the same
   * point are serialized, and each one validates against the values the
   * previous one stored. Validating against an unlocked read would let two
   * valid updates combine into an invalid point, for instance a surface point
   * without coordinates.
   *
   * Every query of the transaction, validation included, runs on its
   * connection: a lookup on another connection of the pool could wait for
   * one while every connection is held by a transaction waiting for it.
   *
   * @param {number} pointId
   * @param {Object} params - as returned by readPointParams()
   * When the coordinates change, the administrative area is cleared and
   * requested again for the new ones once the update is committed. It is also
   * requested when the point has coordinates but no area yet.
   *
   * @param {number} reviewerId
   * @returns {Promise<{notFound: true}|{error: string}|{ok: true, geocode: boolean}>}
   */
  updatePoint: async (pointId, params, reviewerId) => {
    const result = await module.exports.updatePointInTransaction(
      pointId,
      params,
      reviewerId
    );
    if (result.geocode) {
      await module.exports.requestAdministrativeArea(pointId);
    }
    return result;
  },

  /**
   * The transaction of updatePoint(). When the coordinates change, the
   * administrative area resolved from the former ones is cleared in the same
   * write, and `geocode` tells the caller to request it for the new ones once
   * committed: a list or a filter never shows the area of a former location.
   *
   * @returns {Promise<{notFound: true}|{error: string}|{ok: true, geocode: boolean}>}
   */
  updatePointInTransaction: async (pointId, params, reviewerId) =>
    sails.getDatastore().transaction(async (db) => {
      // The cave before the point, in the lock order of CaveLifecycleService:
      // a lifecycle operation holding this cave and waiting for the point
      // would otherwise wait for this transaction while it waits for the cave.
      // validatePointInput() checks the cave again on this same lock.
      if (isValidId(params.caveId)) {
        await CaveLifecycleService.lockCaveForScientificWrite(
          params.caveId,
          db
        );
      }
      await sails
        .sendNativeQuery('SELECT id FROM t_point WHERE id = $1 FOR UPDATE', [
          pointId,
        ])
        .usingConnection(db);
      // Read after the lock: under READ COMMITTED, this statement sees the
      // values committed by the update that held it.
      const point = await TPoint.findOne({ id: pointId }).usingConnection(db);
      if (!point || point.isDeleted) return { notFound: true };

      const { error, data } = await module.exports.validatePointInput(
        params,
        point,
        db
      );
      if (error) return { error };

      const moved =
        (data.latitude !== undefined &&
          !sameCoordinate(point.latitude, toNullableNumber(data.latitude))) ||
        (data.longitude !== undefined &&
          !sameCoordinate(point.longitude, toNullableNumber(data.longitude)));

      await TPoint.updateOne({ id: pointId })
        .set({
          ...data,
          ...(moved && NO_ADMINISTRATIVE_AREA),
          reviewer: reviewerId,
          dateReviewed: new Date(),
        })
        .usingConnection(db);
      const latitude =
        data.latitude !== undefined ? data.latitude : point.latitude;
      // An update also retries a point whose area was never resolved, such
      // as one created before the area existed.
      return {
        ok: true,
        geocode: latitude !== null && (moved || lacksAdministrativeArea(point)),
      };
    }),

  /**
   * Validate the coordinates of a position and the document it is on.
   *
   * @param {number} documentId
   * @param {Object} params - { x, y }
   * @returns {Promise<{error: string, status: 'badRequest'|'notFound'}|{data: {x: number, y: number}}>}
   */
  validatePositionInput: async (documentId, { x, y }) => {
    if (!isFiniteNumber(x) || !isFiniteNumber(y)) {
      return {
        status: 'badRequest',
        error: 'x and y must be finite numbers.',
      };
    }
    const document = await TDocument.findOne({
      id: documentId,
      isDeleted: false,
    });
    if (!document) {
      return {
        status: 'notFound',
        error: `Document of id ${documentId} not found.`,
      };
    }
    if (!POSITION_DOCUMENT_TYPE_IDS.includes(document.type)) {
      return {
        status: 'badRequest',
        error: `Document of id ${documentId} is not a plan: a point can only be positioned on a topographic drawing, topographic data or a map.`,
      };
    }
    return { data: { x, y } };
  },

  /**
   * Create or replace the position of a point on a document, in one statement:
   * concurrent requests for the same (point, document) cannot create two rows.
   *
   * @returns {Promise<{position: Object, created: boolean}>}
   */
  upsertPosition: async (pointId, documentId, { x, y }) => {
    const result = await sails.sendNativeQuery(
      `INSERT INTO j_point_document_position
         (id_point, id_document, x, y, date_inscription)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (id_point, id_document)
       DO UPDATE SET x = EXCLUDED.x, y = EXCLUDED.y, date_reviewed = now()
       RETURNING id_point, id_document, x, y, date_inscription, date_reviewed,
         (xmax = 0) AS created`,
      [pointId, documentId, x, y]
    );
    const row = result.rows[0];
    return {
      created: row.created,
      position: {
        point: row.id_point,
        document: row.id_document,
        x: row.x,
        y: row.y,
        dateInscription: row.date_inscription,
        dateReviewed: row.date_reviewed,
      },
    };
  },

  /**
   * The positions of a point on non-deleted documents, by document id.
   *
   * @param {number} pointId
   * @param {Object} [page] - { skip, limit }; every position when omitted
   * @returns {Promise<{positions: Object[], total: number}>}
   */
  getPointPositions: async (pointId, { skip = 0, limit } = {}) => {
    const allPositions = await JPointDocumentPosition.find({
      where: { point: pointId },
      select: ['document'],
    });
    const documentIds = allPositions.map((p) => p.document);
    const liveDocumentIds =
      documentIds.length === 0
        ? []
        : (
            await TDocument.find({
              where: { id: documentIds, isDeleted: false },
              select: ['id'],
            })
          ).map((d) => d.id);

    const where = { point: pointId, document: liveDocumentIds };
    let query = JPointDocumentPosition.find(where).sort('document ASC');
    if (skip) query = query.skip(skip);
    if (limit !== undefined) query = query.limit(limit);
    const [positions, total] = await Promise.all([
      liveDocumentIds.length === 0 ? [] : query,
      liveDocumentIds.length === 0 ? 0 : JPointDocumentPosition.count(where),
    ]);
    return {
      positions: await module.exports.withDocumentSummaries(positions),
      total,
    };
  },

  /**
   * Replace the document id of each position with the document, populated
   * with what a client needs to list and open it (type, title, validated
   * files), in one query per relation for the whole page rather than one
   * request per position.
   *
   * @param {Object[]} positions - positions whose `document` is an id
   * @returns {Promise<Object[]>} the same positions, `document` populated
   */
  withDocumentSummaries: async (positions) => {
    if (positions.length === 0) return positions;
    const documents = await TDocument.find({
      where: { id: positions.map((p) => p.document) },
      // What the validationStatus needs (#2005)
      select: ['id', 'isValidated', 'dateValidation', 'modifiedDocJson'],
    })
      .populate('type')
      .populate('descriptions')
      .populate('files', { where: { isValidated: true }, sort: 'id ASC' });
    await DocumentService.setValidationStatuses(documents);
    const documentById = new Map(documents.map((d) => [d.id, d]));
    return positions.map((position) => ({
      ...position,
      document: documentById.get(position.document) ?? position.document,
    }));
  },

  /**
   * Get a point with a bounded summary of its positions and the non-deleted
   * documents attached to it.
   *
   * @param {number} pointId
   * @returns {Promise<Object|null>} the populated point, or null
   */
  getPopulatedPoint: async (pointId) => {
    const point = await TPoint.findOne({ id: pointId })
      .populate('author')
      .populate('reviewer');
    if (!point) return null;

    const liveObservations = { point: pointId, isDeleted: false };
    const [
      { positions, total },
      documents,
      names,
      observations,
      observationCount,
    ] = await Promise.all([
      module.exports.getPointPositions(pointId, {
        limit: POSITIONS_SUMMARY_SIZE,
      }),
      TDocument.find({ point: pointId, isDeleted: false })
        .sort('id ASC')
        .populate('type')
        .populate('descriptions')
        .populate('files', { where: { isValidated: true } }),
      TName.find({ point: pointId, isDeleted: false }).sort('id ASC'),
      TObservation.find({
        where: liveObservations,
        select: [
          'id',
          'observationDate',
          'observationTypeCode',
          'dateInscription',
        ],
      })
        .sort([{ observationDate: 'DESC' }, { id: 'DESC' }])
        .limit(OBSERVATIONS_SUMMARY_SIZE),
      TObservation.count(liveObservations),
    ]);

    point.positions = positions;
    point.positionCount = total;
    point.documents = await DocumentService.setValidationStatuses(documents);
    point.names = names;
    point.observations = observations;
    point.observationCount = observationCount;
    await module.exports.setCountries([point]);
    return point;
  },

  /**
   * The non-deleted points positioned on a document: the markers of its SVG.
   *
   * @param {number} documentId
   * @returns {Promise<Object[]>} { id, label, x, y }, by point id
   */
  getPointsOnDocument: async (documentId) => {
    const positions = await JPointDocumentPosition.find({
      document: documentId,
    });
    if (positions.length === 0) return [];
    const points = await TPoint.find({
      where: { id: positions.map((p) => p.point), isDeleted: false },
      select: ['id', 'label'],
    }).sort('id ASC');
    const positionByPoint = new Map(positions.map((p) => [p.point, p]));
    return points.map((point) => ({
      id: point.id,
      label: point.label,
      x: positionByPoint.get(point.id).x,
      y: positionByPoint.get(point.id).y,
    }));
  },

  // ===========================================================================
  // Lifecycle (#1961)
  // ===========================================================================

  /**
   * Moderators and administrators, each role on its own, can see, delete and
   * restore deleted points; roles are not hierarchical.
   *
   * @param {Object[]} [groups] - req.token?.groups, undefined when anonymous
   * @returns {boolean}
   */
  canManageDeletedPoints: (groups) =>
    RightService.hasGroup(groups, RightService.G.MODERATOR) ||
    RightService.hasGroup(groups, RightService.G.ADMINISTRATOR),

  /**
   * Ask the enrichment queue to resolve the administrative area of a point
   * from its coordinates. Never fails the request that changed the point: the
   * area stays empty until a later request succeeds.
   *
   * @param {number} pointId
   */
  requestAdministrativeArea: async (pointId) => {
    try {
      await sails.services.enrichmentqueueservice.enqueue(pointId, 'point');
    } catch (err) {
      sails.log.error(`Failed to enqueue point ${pointId} enrichment:`, err);
    }
  },

  /**
   * Soft-delete a point. Its positions, documents, descriptions, names and
   * observations keep their link and come back with it on restoration.
   *
   * @returns {Promise<{notFound: true}|{ok: true}>}
   */
  softDeletePoint: async (pointId, reviewerId) => {
    const point = await TPoint.findOne({ id: pointId });
    if (!point) return { notFound: true };
    // t_point has no histo_delete trigger: a destroy would remove the row.
    if (!point.isDeleted) {
      await TPoint.updateOne({ id: pointId }).set({
        isDeleted: true,
        reviewer: reviewerId,
        dateReviewed: new Date(),
      });
    }
    return { ok: true };
  },

  /**
   * Restore a soft-deleted point. When it has coordinates but no
   * administrative area, the area is requested again: the enrichment job of a
   * point created or moved just before its deletion skipped it.
   *
   * @returns {Promise<{notFound: true}|{ok: true}>} notFound when the point
   *   does not exist or is not deleted, as for the other restore endpoints
   */
  restorePoint: async (pointId, reviewerId) => {
    const restored = await TPoint.updateOne({
      id: pointId,
      isDeleted: true,
    }).set({
      isDeleted: false,
      reviewer: reviewerId,
      dateReviewed: new Date(),
    });
    if (!restored) return { notFound: true };
    if (lacksAdministrativeArea(restored)) {
      await module.exports.requestAdministrativeArea(pointId);
    }
    return { ok: true };
  },

  /**
   * Request the administrative area of every non-deleted point that has
   * coordinates but no area yet, such as the points created before the area
   * existed (#1961). Run by scripts/backfill-point-administrative-area.js.
   *
   * Idempotent: a point already resolved is not selected again, and a point
   * that already has a job waiting does not get a second one
   * (EnrichmentQueueService.enqueue() upserts by singletonKey).
   * The jobs go to the same queue as user edits, with a lower priority, and
   * its single worker takes them one at a time, which keeps Nominatim within
   * its usage policy.
   *
   * @param {Object} options
   * @param {Object} [options.boss] - the pg-boss instance to send with
   * @param {number} [options.limit] - at most this many points, by id
   * @param {boolean} [options.dryRun] - select without enqueuing
   * @returns {Promise<{pointIds: number[], enqueued: number}>} the points
   *   selected, and how many jobs were added
   */
  requestMissingAdministrativeAreas: async ({ boss, limit, dryRun } = {}) => {
    const values = [];
    let sql = `SELECT id FROM t_point
      WHERE is_deleted = false
        AND latitude IS NOT NULL AND longitude IS NOT NULL
        AND id_country IS NULL AND region IS NULL AND county IS NULL
        AND city IS NULL AND iso_3166_2 IS NULL
      ORDER BY id ASC`;
    if (limit !== undefined) {
      values.push(limit);
      sql += ' LIMIT $1';
    }
    const { rows } = await CommonService.query(sql, values);
    const pointIds = rows.map((row) => row.id);
    let enqueued = 0;
    if (!dryRun) {
      for (const pointId of pointIds) {
        // Sequential: one INSERT at a time on the queue table.
        // eslint-disable-next-line no-await-in-loop
        const jobId = await sails.services.enrichmentqueueservice.enqueue(
          pointId,
          'point',
          'point-area-backfill',
          { boss, priority: BACKFILL_PRIORITY }
        );
        if (jobId) enqueued += 1;
      }
    }
    return { pointIds, enqueued };
  },

  /**
   * Permanently delete a point, in one transaction.
   *
   * Scientific and historical records are never deleted with it: when an
   * observation (deleted or not), a rigging or a history still references the
   * point, nothing is written and the dependencies are returned, so that they
   * are reassigned or deleted first. Otherwise:
   * - its positions on SVG documents are removed (their coordinates mean
   *   nothing without the point);
   * - the documents attached to it are kept and detached (id_point = NULL);
   * - its descriptions and names, with the notifications about them, are
   *   removed; their h_ history rows are kept, as for a cave.
   *
   * @param {number} pointId
   * @returns {Promise<{notFound: true}|{conflict: Object}|{ok: true, detachedDocuments: number[]}>}
   */
  permanentlyDeletePoint: async (pointId) =>
    sails.getDatastore().transaction(async (db) => {
      const locked = await CommonService.query(
        'SELECT id FROM t_point WHERE id = $1 FOR UPDATE',
        [pointId],
        db
      );
      if (locked.rows.length === 0) return { notFound: true };

      const on = (query) => query.usingConnection(db);
      const [observations, riggings, histories] = await Promise.all([
        on(TObservation.find({ where: { point: pointId }, select: ['id'] })),
        on(TRigging.find({ where: { point: pointId }, select: ['id'] })),
        on(THistory.find({ where: { point: pointId }, select: ['id'] })),
      ]);
      const ids = (rows) => rows.map((r) => r.id).sort((a, b) => a - b);
      if (observations.length + riggings.length + histories.length > 0) {
        return {
          conflict: {
            observations: ids(observations),
            riggings: ids(riggings),
            histories: ids(histories),
          },
        };
      }

      const [descriptions, documents] = await Promise.all([
        on(TDescription.find({ where: { point: pointId }, select: ['id'] })),
        on(TDocument.find({ where: { point: pointId }, select: ['id'] })),
      ]);
      const descriptionIds = ids(descriptions);

      await on(JPointDocumentPosition.destroy({ point: pointId }));
      if (documents.length > 0) {
        await on(TDocument.update({ point: pointId }).set({ point: null }));
      }
      if (descriptionIds.length > 0) {
        await on(TNotification.destroy({ description: descriptionIds }));
        await on(TDescription.destroy({ point: pointId })); // Soft delete
        await on(TDescription.destroy({ point: pointId })); // Hard delete
      }
      await on(TName.destroy({ point: pointId })); // Soft delete
      await on(TName.destroy({ point: pointId })); // Hard delete
      await on(TPoint.destroyOne({ id: pointId }));

      sails.log.info(
        `Permanent delete of point ${pointId}: ${JSON.stringify({
          descriptions: descriptionIds,
          detachedDocuments: ids(documents),
        })}`
      );
      return { ok: true, detachedDocuments: ids(documents) };
    }),

  // ===========================================================================
  // Search (#1961)
  // ===========================================================================

  /**
   * Read the classification filter of the point search and map endpoints:
   * `true`/`1` underground, `false`/`0` at the surface, `null` the legacy
   * points not classified yet. Omitted (undefined) means no filter.
   *
   * @param {*} raw - req.param('underground')
   * @returns {{value: boolean|null|undefined}|{error: string}}
   */
  readUndergroundFilter: (raw) => {
    if (raw === undefined) return { value: undefined };
    if (raw === 'null') return { value: null };
    const value = parseBool(raw);
    if (value === undefined || value === parseBool.INVALID) {
      return {
        error:
          "underground must be 'true', 'false', '1', '0' or 'null' (not classified yet).",
      };
    }
    return { value };
  },

  /**
   * Read and validate the filters of GET /api/v1/points. Every filter is
   * optional and they all combine (AND).
   *
   * - `query`: part of the label, case- and accent-insensitive;
   * - `underground`: `true`/`1`, `false`/`0`, or `null` for the legacy
   *   points not classified yet; omitted means no classification filter;
   * - `sw_lat`, `sw_lng`, `ne_lat`, `ne_lng`: all four or none, the points
   *   whose coordinates are inside the box;
   * - `country` (ISO 3166-1 alpha-2), `region`, `county`, `city`: the
   *   administrative area resolved from the point's own coordinates, names
   *   compared case-insensitively;
   * - `caveId`: the cave the point is associated with.
   *
   * @param {Object} req
   * @returns {{error: string}|{filters: Object}}
   */
  readSearchParams: (req) => {
    const filters = {};
    const raw = (name) => req.param(name);
    const stringParam = (name, maxLength) => {
      const value = raw(name);
      if (value === undefined) return { value: undefined };
      if (typeof value !== 'string' || !value.trim()) {
        return { error: `${name} must be a non-blank string.` };
      }
      if (value.trim().length > maxLength) {
        return {
          error: `${name} must not exceed ${maxLength} characters.`,
        };
      }
      return { value: value.trim() };
    };

    const query = stringParam('query', QUERY_MAX_LENGTH);
    if (query.error) return { error: query.error };
    filters.query = query.value;

    const underground = module.exports.readUndergroundFilter(
      raw('underground')
    );
    if (underground.error) return { error: underground.error };
    filters.underground = underground.value;

    if (BOUND_PARAMS.some((name) => raw(name) !== undefined)) {
      const { southWestBound, northEastBound, errorMessage } =
        GeoLocService.checkAndGetCoordinatesParams(req);
      if (errorMessage !== '') return { error: errorMessage };
      if (southWestBound.lat > northEastBound.lat) {
        return { error: 'sw_lat must not be greater than ne_lat.' };
      }
      if (southWestBound.lng > northEastBound.lng) {
        return { error: 'sw_lng must not be greater than ne_lng.' };
      }
      filters.bounds = { southWestBound, northEastBound };
    }

    const country = raw('country');
    if (country !== undefined) {
      if (typeof country !== 'string' || !/^[A-Za-z]{2}$/.test(country)) {
        return {
          error: 'country must be an ISO 3166-1 alpha-2 code, such as FR.',
        };
      }
      filters.country = country.toUpperCase();
    }

    for (const name of ADMINISTRATIVE_NAME_FILTERS) {
      const value = stringParam(name, ADMINISTRATIVE_NAME_MAX_LENGTH);
      if (value.error) return { error: value.error };
      filters[name] = value.value;
    }

    const caveId = raw('caveId');
    if (caveId !== undefined) {
      const num = Number(caveId);
      if (typeof caveId !== 'string' || !Number.isInteger(num) || num < 1) {
        return { error: 'caveId must be a positive integer.' };
      }
      filters.caveId = num;
    }

    return { filters };
  },

  /**
   * The non-deleted points matching every filter, by id: the filters apply
   * before the pagination, and `total` counts the whole filtered collection.
   *
   * @param {Object} filters - as returned by readSearchParams()
   * @param {Object} page - { skip, limit }
   * @returns {Promise<{points: Object[], total: number}>}
   */
  searchPoints: async (filters, { skip, limit }) => {
    const conditions = ['p.is_deleted = false'];
    const values = [];
    const bind = (value) => {
      values.push(value);
      return `$${values.length}`;
    };

    if (filters.query !== undefined) {
      conditions.push(
        `unaccent(p.label) ILIKE unaccent('%' || ${bind(
          escapeLike(filters.query)
        )} || '%')`
      );
    }
    if (filters.underground === null) {
      conditions.push('p.is_underground IS NULL');
    } else if (filters.underground !== undefined) {
      conditions.push(`p.is_underground = ${bind(filters.underground)}`);
    }
    if (filters.bounds) {
      const { southWestBound: sw, northEastBound: ne } = filters.bounds;
      conditions.push(
        `ST_Within(p.point_geom, ST_MakeEnvelope(${bind(sw.lng)}, ${bind(
          sw.lat
        )}, ${bind(ne.lng)}, ${bind(ne.lat)}, 4326))`
      );
    }
    if (filters.country !== undefined) {
      conditions.push(`p.id_country = ${bind(filters.country)}`);
    }
    for (const name of ADMINISTRATIVE_NAME_FILTERS) {
      if (filters[name] !== undefined) {
        conditions.push(`lower(p.${name}) = lower(${bind(filters[name])})`);
      }
    }
    if (filters.caveId !== undefined) {
      conditions.push(`p.id_cave = ${bind(filters.caveId)}`);
    }

    const where = conditions.join(' AND ');
    const filterValues = [...values];
    // The rows come from the statement that filters them: a second read by id
    // could return a point deleted or changed in between, with values that no
    // longer match the filters.
    const pageSql = `SELECT ${SEARCH_ROW_COLUMNS} FROM t_point AS p
      WHERE ${where}
      ORDER BY p.id ASC
      LIMIT ${bind(limit)} OFFSET ${bind(skip)}`;
    const [countResult, pageResult] = await Promise.all([
      CommonService.query(
        `SELECT count(*) AS total FROM t_point AS p WHERE ${where}`,
        filterValues
      ),
      CommonService.query(pageSql, values),
    ]);
    const total = Number(countResult.rows[0].total);
    return {
      points: await module.exports.setCountries(pageResult.rows),
      total,
    };
  },

  /**
   * Replace the country code of each point with the country, for its display
   * name, in one query for the whole list.
   *
   * @param {Object[]} points - points whose `country` is a code or null
   * @returns {Promise<Object[]>} the same points
   */
  setCountries: async (points) => {
    const codes = [
      ...new Set(
        points.map((p) => p.country).filter((code) => typeof code === 'string')
      ),
    ];
    if (codes.length === 0) return points;
    const countries = await TCountry.find({
      where: { id: codes },
      select: ['id', 'nativeName'],
    });
    const countryById = new Map(countries.map((c) => [c.id, c]));
    for (const point of points) {
      if (typeof point.country === 'string') {
        // eslint-disable-next-line no-param-reassign
        point.country = countryById.get(point.country) ?? {
          id: point.country,
        };
      }
    }
    return points;
  },

  // ===========================================================================
  // Related resources (#1961)
  // ===========================================================================

  /**
   * The non-deleted documents attached to a point, by id. They are distinct
   * from the documents the point is drawn on (getPointPositions()).
   *
   * @param {number} pointId
   * @param {Object} page - { skip, limit }
   * @returns {Promise<{documents: Object[], total: number}>}
   */
  getPointDocuments: async (pointId, { skip, limit }) => {
    const where = { point: pointId, isDeleted: false };
    const [documents, total] = await Promise.all([
      TDocument.find(where)
        .sort('id ASC')
        .skip(skip)
        .limit(limit)
        .populate('type')
        .populate('descriptions')
        .populate('files', { where: { isValidated: true } }),
      TDocument.count(where),
    ]);
    return {
      documents: await DocumentService.setValidationStatuses(documents),
      total,
    };
  },

  // ===========================================================================
  // Map (#1961)
  // ===========================================================================

  /**
   * The SQL condition shared by both map endpoints: non-deleted points with
   * complete coordinates inside the box, and the classification filter.
   * Points positioned on SVG documents only have no geometry and never match.
   */
  mapConditions: ({ southWestBound: sw, northEastBound: ne }, underground) => {
    const values = [sw.lng, sw.lat, ne.lng, ne.lat];
    let sql = `p.is_deleted = false
      AND p.point_geom IS NOT NULL
      AND ST_Within(p.point_geom, ST_MakeEnvelope($1, $2, $3, $4, 4326))`;
    if (underground === null) {
      sql += ' AND p.is_underground IS NULL';
    } else if (underground !== undefined) {
      values.push(underground);
      sql += ` AND p.is_underground = $${values.length}`;
    }
    return { sql, values };
  },

  /**
   * Compact coordinates for client-side clustering, by point id.
   *
   * @returns {Promise<Array<[number, number, boolean|null]>>}
   *   [longitude, latitude, underground]
   */
  getPointsCoordinates: async (bounds, underground) => {
    const { sql, values } = module.exports.mapConditions(bounds, underground);
    const result = await CommonService.query(
      `SELECT p.longitude, p.latitude, p.is_underground
       FROM t_point AS p WHERE ${sql} ORDER BY p.id ASC`,
      values
    );
    return result.rows.map((row) => [
      Number(row.longitude),
      Number(row.latitude),
      row.is_underground,
    ]);
  },

  /**
   * Lightweight markers of the points of a viewport, by point id. Each
   * marker carries the stored locality of the point (city, region, country
   * code), as the entrance markers do, so that its popup shows it at once.
   *
   * @returns {Promise<Object[]>}
   *   { id, label, latitude, longitude, underground, city, region, country }
   */
  getPointsMarkers: async (bounds, underground) => {
    const { sql, values } = module.exports.mapConditions(bounds, underground);
    const result = await CommonService.query(
      `SELECT p.id, p.label, p.latitude, p.longitude, p.is_underground,
         p.city, p.region, p.id_country
       FROM t_point AS p WHERE ${sql} ORDER BY p.id ASC`,
      values
    );
    return result.rows.map((row) => ({
      id: row.id,
      label: row.label,
      latitude: Number(row.latitude),
      longitude: Number(row.longitude),
      underground: row.is_underground,
      city: row.city,
      region: row.region,
      country: row.id_country,
    }));
  },
};
