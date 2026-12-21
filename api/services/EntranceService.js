// query to get all entrances of interest
const INTEREST_ENTRANCES_QUERY =
  'SELECT id FROM t_entrance WHERE is_of_interest=true';

// query to get a random entrance of interest
const RANDOM_ENTRANCE_QUERY = `${INTEREST_ENTRANCES_QUERY} ORDER BY RANDOM() LIMIT 1`;

const CommonService = require('./CommonService');
const NotificationService = require('./NotificationService');
const CountryResolverService = require('./CountryResolverService');
const EnrichmentQueueService = require('./EnrichmentQueueService');
const RecentChangeService = require('./RecentChangeService');
const CaveService = require('./CaveService');
const CommentService = require('./CommentService');
const DocumentService = require('./DocumentService');
const { isShownAsEntrance } = require('../utils/caveDisplayTarget');
const EntranceFeaturedFileService = require('./EntranceFeaturedFileService');
const MassifService = require('./MassifService');
const NameService = require('./NameService');
const TemporalNameResolver = require('./TemporalNameResolver');
const RiggingService = require('./RiggingService');
const DescriptionService = require('./DescriptionService');
const HistoryService = require('./HistoryService');
const LocationService = require('./LocationService');
const RightService = require('./RightService');
const coerceToInt = require('../utils/coerceToInt');
const parseBool = require('../utils/parseBool');
const parseId = require('../utils/parseId');

/**
 * Map a raw h_name SQL row to a camelCase object.
 * @param {object} row - Raw row from the h_name query.
 * @param {object} [options]
 * @param {boolean} [options.includeAuthorReviewer=false] - Whether to include
 *   author/reviewer nested objects (requires joined columns).
 * @returns {object} Mapped h_name record.
 */
const mapHNameRow = (row, { includeAuthorReviewer = false } = {}) => {
  const mapped = {
    id: row.id,
    name: row.name,
    isMain: row.is_main,
    language: row.id_language ?? null,
    dateInscription: row.date_inscription,
    dateReviewed: row.date_reviewed,
    entrance: row.id_entrance,
    cave: row.id_cave,
  };
  if (includeAuthorReviewer) {
    mapped.author = row.id_author
      ? { id: row.id_author, nickname: row.author_nickname }
      : null;
    mapped.reviewer = row.id_reviewer
      ? { id: row.id_reviewer, nickname: row.reviewer_nickname }
      : null;
  }
  return mapped;
};

// Below this change (about a centimetre) a coordinate is the same point
const POSITION_EPSILON = 1e-7;

// Boolean entrance attributes a client may send. Controllers validate them with
// readBoolParam.firstError before calling getConvertedDataFromClientRequest.
const BOOLEAN_FIELDS = [
  'isSensitive',
  'isSensitiveLocked',
  'hasBat',
  'dangerFlooding',
  'dangerCo2',
  'dangerRockfall',
  'dangerPollution',
  'needCleanGear',
  'needStayOnTrail',
  'hasRules',
  'isTouristic',
];

// Entrance attributes a client may set on POST and PUT /entrances (from the
// request documented in assets/swaggerV1.yaml and what the front end sends).
// Everything else — authorship, dates, deletion and merge state, import
// identifiers, the featured file — is set by the API itself.
const CLIENT_FIELDS = [
  'cave',
  'latitude',
  'longitude',
  'country',
  'region',
  'county',
  'city',
  'contact',
  'modalities',
  'isPublic',
];

// Integer entrance attributes a client may send, rounded on the way in.
const INTEGER_FIELDS = ['altitude', 'precision', 'yearDiscovery'];

// What PUT /entrances/:id/new-entities also reads from its `entrance` object:
// the duplicate merge lets a moderator pick the author of either duplicate,
// and lists the ids of the children it keeps.
const MERGE_FIELDS = [
  'author',
  'names',
  'descriptions',
  'locations',
  'riggings',
  'comments',
];

const pickPresent = (object, fields) =>
  Object.fromEntries(
    fields
      .filter((field) => Object.hasOwn(object, field))
      .map((field) => [field, object[field]])
  );

module.exports = {
  BOOLEAN_FIELDS,
  CLIENT_FIELDS,
  INTEGER_FIELDS,
  MERGE_FIELDS,

  getConvertedNameFromClientRequest: (req) => {
    const result = {
      name: {
        author: req.token.id,
        text: req.param('name').text,
        language: req.param('name').language,
      },
    };
    return result;
  },

  // The client-settable attributes of the request body; any other key is
  // ignored.
  getConvertedDataFromClientRequest: (req) => {
    const body = req.body ?? {};
    return {
      ...pickPresent(body, CLIENT_FIELDS),
      altitude: coerceToInt(body.altitude),
      precision: coerceToInt(body.precision),
      yearDiscovery: coerceToInt(body.yearDiscovery),
      geology: body.geology ?? 'Q35758',
      // Absent or null leaves the column untouched (undefined is dropped by
      // Waterline); every one of these columns is NOT NULL.
      ...Object.fromEntries(
        BOOLEAN_FIELDS.map((field) => [field, parseBool(req.param(field))])
      ),
    };
  },

  /**
   * The first boolean field of `body` that is not a valid boolean, or null.
   * For bodies that req.param() does not read (a nested object).
   *
   * @param {object} body
   * @returns {string | null}
   */
  firstInvalidBooleanField: (body) =>
    BOOLEAN_FIELDS.find(
      (field) => parseBool(body?.[field]) === parseBool.INVALID
    ) ?? null,

  /**
   * The entrance attributes PUT /entrances/:id/new-entities writes from its
   * `entrance` object: the client fields of POST and PUT /entrances, plus
   * MERGE_FIELDS. `geology` is written when the object has it; unlike on PUT
   * /entrances/:id, an absent geology is left untouched (no default). Any
   * other key is ignored. Check the booleans with firstInvalidBooleanField
   * first, and the kept child ids with findForeignMergeChildField.
   *
   * @param {object} body the `entrance` object of the request
   * @returns {object}
   */
  getMergeDataFromClientObject: (body = {}) => {
    const data = {
      ...pickPresent(body, CLIENT_FIELDS),
      ...pickPresent(body, MERGE_FIELDS),
    };
    if (Object.hasOwn(body, 'geology')) data.geology = body.geology;
    INTEGER_FIELDS.filter((field) => Object.hasOwn(body, field)).forEach(
      (field) => {
        data[field] = coerceToInt(body[field]);
      }
    );
    BOOLEAN_FIELDS.forEach((field) => {
      const value = parseBool(body[field]);
      if (value !== undefined) data[field] = value;
    });
    return data;
  },

  /**
   * The first child list of `data` (names, descriptions, locations, riggings,
   * comments) that is not an array of ids of records already linked to the
   * entrance, or null. PUT /entrances/:id/new-entities writes these lists as
   * the entrance's children, and Waterline relinks every listed record to it,
   * whatever entrance it belonged to: the duplicate merge only keeps the
   * children of the entrance itself.
   *
   * @param {object} data the output of getMergeDataFromClientObject
   * @param {number|string} entranceId
   * @returns {Promise<string | null>}
   */
  findForeignMergeChildField: async (data, entranceId) => {
    const models = {
      names: TName,
      descriptions: TDescription,
      locations: TLocation,
      riggings: TRigging,
      comments: TComment,
    };
    const results = await Promise.all(
      Object.entries(models)
        .filter(([field]) => Object.hasOwn(data, field))
        .map(async ([field, model]) => {
          const ids = data[field];
          if (!Array.isArray(ids)) return field;
          const parsedIds = ids.map(parseId);
          if (parsedIds.includes(null)) return field;
          const uniqueIds = [...new Set(parsedIds)];
          if (uniqueIds.length === 0) return null;
          const count = await model.count({
            id: uniqueIds,
            entrance: entranceId,
          });
          return count === uniqueIds.length ? null : field;
        })
    );
    return results.find((field) => field !== null) ?? null;
  },

  findRandom: async () => {
    const result = await CommonService.query(RANDOM_ENTRANCE_QUERY, []);
    const entranceId = result.rows[0]?.id;
    if (!entranceId) return null;

    const [entrance, stats, timeInfo] = await Promise.all([
      TEntrance.findOne(entranceId).populate('names'),
      CommentService.getStatsFromId(entranceId),
      CommentService.getTimeInfos(entranceId),
    ]);

    entrance.stats = stats;
    entrance.timeInfo = timeInfo;
    return entrance;
  },

  // If the entrance do not belong to a network the associated cave is populated
  getHEntrancesById: async (entranceId, isNetwork, token) => {
    let entrancesH;
    if (isNetwork) {
      entrancesH = await HEntrance.find({ t_id: entranceId })
        .populate('reviewer')
        .populate('author');
      return module.exports.getHEntrancesWithName(
        entranceId,
        entrancesH,
        token
      );
    }
    entrancesH = await HEntrance.find({ t_id: entranceId })
      .populate('reviewer')
      .populate('author')
      .populate('cave');
    return module.exports.getHEntrancesWithName(entranceId, entrancesH, token);
  },

  getHEntrancesWithName: async (entranceId, HEntrances, token) => {
    const tEntranceRecords = await TEntrance.find({
      where: { id: entranceId },
      select: ['isSensitive', 'cave'],
    });
    // Check if the entrance exist
    if (tEntranceRecords.length === 0) {
      return [];
    }
    const isEntranceSensitive = tEntranceRecords[0]
      ? tEntranceRecords[0].isSensitive
      : true;
    const currentCaveId = tEntranceRecords[0]?.cave ?? null;
    const hasRight = isEntranceSensitive
      ? RightService.hasGroup(token?.groups, RightService.G.ADMINISTRATOR)
      : true; // No need to call hasRight if it's not a sensitive entrance

    // Fetch all HName records for the entrance (temporal resolution)
    // Use raw SQL because h_name has a composite PK (id, date_reviewed) but
    // the Waterline model declares primaryKey: 'id'. When the same t_name row
    // is updated multiple times, h_name contains multiple rows with the same id
    // but different date_reviewed. Waterline deduplicates by id, losing records.
    const numericEntranceId =
      typeof entranceId === 'string' ? parseInt(entranceId, 10) : entranceId;
    if (Number.isNaN(numericEntranceId)) return [];
    const entranceHNamesRaw = await CommonService.query(
      `SELECT h.id, h.name, h.is_main, h.date_inscription, h.date_reviewed,
              h.id_entrance, h.id_cave, h.id_language, h.id_author, h.id_reviewer,
              a.nickname AS author_nickname, r.nickname AS reviewer_nickname
       FROM h_name h
       LEFT JOIN t_caver a ON a.id = h.id_author
       LEFT JOIN t_caver r ON r.id = h.id_reviewer
       WHERE h.id_entrance = $1 AND h.is_main = true
       ORDER BY h.date_reviewed`,
      [numericEntranceId]
    );
    const entranceHNames = (entranceHNamesRaw.rows || []).map((row) =>
      mapHNameRow(row, { includeAuthorReviewer: true })
    );

    // Fetch the current main name as fallback for temporal resolution
    const mainEntranceName = await TName.findOne({
      entrance: entranceId,
      isMain: true,
    });
    const currentEntranceName = mainEntranceName ? mainEntranceName.name : null;

    // Collect unique cave IDs from HEntrance records + current association
    const caveIds = [
      ...new Set(
        [
          currentCaveId,
          ...HEntrances.filter((e) => e.cave).map((e) => e.cave?.id ?? e.cave),
        ].filter(Boolean)
      ),
    ];

    // Batch-fetch cave h_name records and current cave names
    const caveHNameMap = new Map();
    const currentCaveNameMap = new Map();
    if (caveIds.length > 0) {
      // Use raw SQL for the same composite PK deduplication reason as above.
      // Author/reviewer not needed here — cave h_name records are only used
      // for resolveNameAtDate which only reads `name` and `dateReviewed`.
      const placeholders = caveIds.map((_, i) => `$${i + 1}`).join(', ');
      const caveHNamesRaw = await CommonService.query(
        `SELECT id, name, is_main, date_inscription, date_reviewed, id_cave
         FROM h_name
         WHERE id_cave IN (${placeholders}) AND is_main = true
         ORDER BY date_reviewed`,
        caveIds
      );
      for (const row of caveHNamesRaw.rows || []) {
        const caveId = row.id_cave;
        if (!caveHNameMap.has(caveId)) caveHNameMap.set(caveId, []);
        caveHNameMap.get(caveId).push(mapHNameRow(row));
      }
      const currentCaveNames = await TName.find({
        cave: caveIds,
        isMain: true,
      });
      for (const record of currentCaveNames) {
        const caveId = record.cave?.id ?? record.cave;
        if (!currentCaveNameMap.has(caveId))
          currentCaveNameMap.set(caveId, record.name);
      }
    }

    /* eslint-disable no-param-reassign */
    // NOTE on mixed semantic (intentional):
    // `name`, `caveName`, and `language` are resolved temporally (state at that point in time)
    // using h_name records, while `latitude`, `longitude`, booleans, etc. come from the
    // h_entrance OLD row ("state before the change"). This is a deliberate trade-off:
    // temporal resolution is applied only to fields where the raw OLD values are unavailable
    // (names/language are stored in a separate table) or where displaying the historical
    // "active" value is significantly more useful to the UI than displaying raw OLD data.
    HEntrances.forEach((entrance) => {
      if (!hasRight) {
        entrance.locations = [];
        entrance.longitude = null;
        entrance.latitude = null;
      }
      // entrance.id is the snapshot's date_reviewed timestamp (Waterline PK)
      entrance.name = TemporalNameResolver.resolveNameAtDate(
        entrance.id,
        entranceHNames,
        currentEntranceName
      );
      // Resolve the language from the h_name record that was active at this
      // snapshot's date_reviewed, falling back to the current main name language.
      entrance.language = TemporalNameResolver.resolveLanguageAtDate(
        entrance.id,
        entranceHNames,
        mainEntranceName?.language ?? null
      );
      // Do not assign current TName records — snapshots should not expose
      // the current state. The names array is left empty for consistency with
      // the "state before the change" semantic used by all other h_ snapshots.
      entrance.names = [];
    });
    /* eslint-enable no-param-reassign */

    TemporalNameResolver.resolveCaveNamesForSnapshots(
      HEntrances,
      caveHNameMap,
      currentCaveNameMap
    );

    const resolveCaveNameFn = (snapshotDate) => {
      // Uses current cave association; historical cave-at-rename-time isn't tracked
      if (!currentCaveId) return null;
      return TemporalNameResolver.resolveNameAtDate(
        snapshotDate,
        caveHNameMap.get(currentCaveId) || [],
        currentCaveNameMap.get(currentCaveId) || null
      );
    };

    const nameChangeSnapshots = TemporalNameResolver.buildNameChangeSnapshots(
      entranceId,
      TemporalNameResolver.filterToActualNameChanges(
        entranceHNames,
        currentEntranceName
      ),
      resolveCaveNameFn
    );

    return TemporalNameResolver.mergeAndSort(HEntrances, nameChangeSnapshots);
  },

  /**
   * Whether an entrance moved to (latitude, longitude) must become sensitive
   * because it now lies in a sensitive massif. The one rule shared by
   * createEntrance and the entrance update: a locked entrance is exempt (an
   * admin froze its sensitivity), and an entrance that is already sensitive
   * needs nothing. A missing position never matches.
   *
   * @param {{ isSensitive: boolean, isSensitiveLocked: boolean }} entrance
   *   the sensitivity the entrance will have once the update is applied
   * @param {number} latitude
   * @param {number} longitude
   * @returns {Promise<boolean>}
   */
  shouldInheritMassifSensitivity: async (entrance, latitude, longitude) => {
    if (entrance.isSensitive || entrance.isSensitiveLocked) return false;
    return MassifService.isPointInSensitiveMassif(latitude, longitude);
  },

  /**
   * The sensitivity rules of an entrance update, shared by PUT /entrances/:id
   * and the duplicate merge (PUT /entrances/:id/new-entities) so they cannot
   * diverge:
   * - only an administrator may unmark an entrance, change a locked
   *   sensitivity or the lock itself (`isSensitiveLocked` is dropped
   *   otherwise), or move an entrance that is or becomes sensitive
   *   (`latitude` and `longitude` are dropped otherwise);
   * - an entrance moved into a sensitive massif becomes sensitive, unless it
   *   is locked.
   *
   * `isSensitive` and `isSensitiveLocked` must already be parsed booleans
   * (see parseBool): a raw `"false"` would slip past the comparisons.
   *
   * @param {Object} cleanedData the values about to be written; modified in
   *   place
   * @param {Object} currentEntrance the stored entrance
   * @param {boolean} isAdmin whether the requester is an administrator
   * @returns {Promise<string|null>} the reason for a 403, or null when the
   *   update may proceed
   */
  applySensitivityRules: async (cleanedData, currentEntrance, isAdmin) => {
    /* eslint-disable no-param-reassign */
    if (!isAdmin) {
      delete cleanedData.isSensitiveLocked;
      const wantsSensitiveChange =
        cleanedData.isSensitive !== undefined &&
        cleanedData.isSensitive !== currentEntrance.isSensitive;
      if (wantsSensitiveChange && currentEntrance.isSensitiveLocked) {
        return 'The sensitivity of this entrance is locked. Only an administrator can change it.';
      }
      if (wantsSensitiveChange && cleanedData.isSensitive === false) {
        return 'You are not authorized to unmark an entrance as sensitive.';
      }
      // Tested on the stored value too: omitting isSensitive must not let a
      // non-administrator move an entrance that is already sensitive.
      if (cleanedData.isSensitive || currentEntrance.isSensitive) {
        delete cleanedData.latitude;
        delete cleanedData.longitude;
      }
    }

    // A moved entrance inherits the sensitivity of the massif it now lies in,
    // as a new entrance does, whatever the request says about isSensitive:
    // only the lock exempts it. Tested on any move, however small, since a
    // polygon edge can lie anywhere, and on the position the entrance has once
    // the update is applied: a request may send a single coordinate.
    const latitude = cleanedData.latitude ?? currentEntrance.latitude;
    const longitude = cleanedData.longitude ?? currentEntrance.longitude;
    const moved =
      Math.abs(currentEntrance.latitude - latitude) > POSITION_EPSILON ||
      Math.abs(currentEntrance.longitude - longitude) > POSITION_EPSILON;
    if (
      moved &&
      (await module.exports.shouldInheritMassifSensitivity(
        {
          isSensitive: cleanedData.isSensitive ?? currentEntrance.isSensitive,
          isSensitiveLocked:
            cleanedData.isSensitiveLocked ?? currentEntrance.isSensitiveLocked,
        },
        latitude,
        longitude
      ))
    ) {
      cleanedData.isSensitive = true;
      sails.log.info(
        `Entrance ${currentEntrance.id} moved into a sensitive massif: marked sensitive.`
      );
    }
    /* eslint-enable no-param-reassign */
    return null;
  },

  createEntrance: async (req, entranceData, nameDescLocData) => {
    // Synchronous country resolution (offline, no network dependency)
    // eslint-disable-next-line no-param-reassign
    entranceData.country = CountryResolverService.resolve(
      entranceData.latitude,
      entranceData.longitude
    );

    /* eslint-disable no-param-reassign */
    entranceData.geology = entranceData.geology ?? 'Q35758';
    entranceData.isSensitive = entranceData.isSensitive ?? false;
    entranceData.isSensitiveLocked = entranceData.isSensitiveLocked ?? false;
    entranceData.dateInscription = entranceData.dateInscription ?? new Date();
    /* eslint-enable no-param-reassign */

    let autoMarkedSensitive = false;
    // Automatically inherit sensitivity from the massif, unless the entrance's
    // sensitivity is locked (an admin explicitly froze it, so it's exempt from
    // the massif's sensitivity — mirrors the mark-sensitive cascade skip).
    if (
      await module.exports.shouldInheritMassifSensitivity(
        entranceData,
        entranceData.latitude,
        entranceData.longitude
      )
    ) {
      autoMarkedSensitive = true;
      entranceData.isSensitive = true; // eslint-disable-line no-param-reassign
    }

    const newEntranceId = await sails.getDatastore().transaction(async (db) => {
      const newEntrance = await TEntrance.create(entranceData)
        .fetch()
        .usingConnection(db);

      // Name
      if (nameDescLocData?.name?.text) {
        await TName.create({
          author: nameDescLocData.name.author,
          dateInscription: nameDescLocData.name?.dateInscription ?? new Date(),
          dateReviewed: nameDescLocData.name?.dateReviewed ?? undefined,
          entrance: newEntrance.id,
          isMain: true,
          language: nameDescLocData.name.language,
          name: nameDescLocData.name.text,
        })
          .fetch()
          .usingConnection(db);
      }
      // Description (if provided durring csv import)
      if (nameDescLocData?.description?.body) {
        await TDescription.create({
          author: nameDescLocData.description.author,
          body: nameDescLocData.description.body,
          dateInscription:
            nameDescLocData.description?.dateInscription ?? new Date(),
          dateReviewed: nameDescLocData.description?.dateReviewed ?? undefined,
          entrance: newEntrance.id,
          language: nameDescLocData.description.language,
          title: nameDescLocData.description.title,
        }).usingConnection(db);
      }

      // Location (if provided durring csv import)
      if (nameDescLocData?.location?.body) {
        await TLocation.create({
          author: nameDescLocData.location.author,
          body: nameDescLocData.location.body,
          dateInscription:
            nameDescLocData.location?.dateInscription ?? new Date(),
          dateReviewed: nameDescLocData.location?.dateReviewed ?? undefined,
          entrance: newEntrance.id,
          language: nameDescLocData.location.language,
        }).usingConnection(db);
      }

      return newEntrance.id;
    });

    if (autoMarkedSensitive) {
      sails.log.info(
        `Entrance with ID ${newEntranceId} auto-marked sensitive at creation because its coordinates lie within a sensitive massif.`
      );
    }

    await RecentChangeService.setNameCreate(
      'entrance',
      newEntranceId,
      req.token.id,
      nameDescLocData.name.text
    );

    // Enqueue async enrichment (region, county, city, iso_3166_2)
    if (entranceData.country !== '00') {
      EnrichmentQueueService.enqueue(
        newEntranceId,
        'entrance',
        req.traceId
      ).catch((err) => {
        sails.log.error('Failed to enqueue entrance enrichment:', err);
      });
    }

    const newEntrancePopulated =
      await module.exports.getPopulatedEntrance(newEntranceId);

    await NotificationService.notifySubscribers(
      newEntrancePopulated,
      req.token.id,
      NotificationService.NOTIFICATION_TYPES.CREATE,
      NotificationService.NOTIFICATION_ENTITIES.ENTRANCE
    );

    return newEntrancePopulated;
  },

  /**
   * Whether the imported content of an entrance duplicate must lose its
   * coordinates and location text for the caller: as on GET /entrances/:id,
   * only an Administrator sees those of a sensitive entrance. The duplicate
   * counts as sensitive when the entrance it duplicates is, or when its
   * imported data says so.
   *
   * @param {Array} groups req.token?.groups
   * @param {boolean} isEntranceSensitive sensitivity of the duplicated entrance
   * @param {object} content stored content ({ entrance, nameDescLoc })
   * @returns {boolean}
   */
  isDuplicateContentHidden: (groups, isEntranceSensitive, content) =>
    !RightService.hasGroup(groups, RightService.G.ADMINISTRATOR) &&
    (isEntranceSensitive === true || content?.entrance?.isSensitive === true),

  /**
   * The stored content of an entrance duplicate without its coordinates and
   * location text.
   *
   * @param {object} content stored content ({ entrance, nameDescLoc })
   * @returns {object} a copy; the argument is left untouched
   */
  withoutDuplicateLocationData: (content) => {
    const result = { ...content };
    if (content?.entrance instanceof Object) {
      result.entrance = {
        ...content.entrance,
        latitude: null,
        longitude: null,
      };
    }
    if (content?.nameDescLoc instanceof Object) {
      const { location, ...nameDescLoc } = content.nameDescLoc;
      result.nameDescLoc = nameDescLoc;
    }
    return result;
  },

  /**
   * Entrance duplicates (entrance as an id or a record) as the caller may see
   * them: see isDuplicateContentHidden. One query for the whole list.
   *
   * @param {Array} duplicates TEntranceDuplicate records
   * @param {Array} groups req.token?.groups
   * @returns {Promise<Array>} copies of the hidden ones, the others as is
   */
  hideSensitiveDuplicateContent: async (duplicates, groups) => {
    if (RightService.hasGroup(groups, RightService.G.ADMINISTRATOR)) {
      return duplicates;
    }
    const entranceIdOf = (d) => d.entrance?.id ?? d.entrance;
    const entranceIds = [
      ...new Set(duplicates.map(entranceIdOf).filter((id) => id != null)),
    ];
    const sensitiveEntrances = entranceIds.length
      ? await TEntrance.find({
          where: { id: entranceIds, isSensitive: true },
          select: ['id'],
        })
      : [];
    const sensitiveIds = new Set(sensitiveEntrances.map((e) => e.id));

    return duplicates.map((d) =>
      module.exports.isDuplicateContentHidden(
        groups,
        sensitiveIds.has(entranceIdOf(d)),
        d.content
      )
        ? {
            ...d,
            content: module.exports.withoutDuplicateLocationData(d.content),
          }
        : d
    );
  },

  /**
   * Populate any entrance-like object.
   * Avoid using when possible.
   * Mainly used for json column that cannot be populated using waterline query language.
   * @param {*} entrance
   * @returns populated entrance
   */
  populateJSON: async (entrance) => {
    const {
      author,
      cave,
      names,
      descriptions,
      geology,
      locations,
      documents,
      riggings,
      comments,
      ...cleanedData
    } = entrance;

    const populatedEntrance = { ...cleanedData };

    // Join one to many
    populatedEntrance.author = author ? await TCaver.findOne(author) : null;
    populatedEntrance.cave = cave ? await TCave.findOne(cave) : null;
    populatedEntrance.geology = geology
      ? await TGeology.findOne(geology)
      : null;

    // Join many to many — batch find instead of per-item findOne
    populatedEntrance.names = names?.length
      ? await TName.find({ id: names })
      : [];

    populatedEntrance.descriptions = descriptions?.length
      ? await TDescription.find({ id: descriptions })
      : [];

    populatedEntrance.locations = locations?.length
      ? await TLocation.find({ id: locations })
      : [];

    populatedEntrance.documents = documents?.length
      ? await TDocument.find({ id: documents })
      : [];

    populatedEntrance.riggings = riggings?.length
      ? await TRigging.find({ id: riggings })
      : [];

    populatedEntrance.comments = comments?.length
      ? await TComment.find({ id: comments })
      : [];

    return populatedEntrance;
  },

  async getPopulatedEntrance(entranceId, subEntitiesWhere = {}) {
    const entrance = await TEntrance.findOne(entranceId)
      .populate('author')
      .populate('reviewer')
      .populate('cave')
      .populate('documents')
      .populate('country')
      .populate('names');

    if (!entrance) return null;

    if (entrance.cave) {
      [
        entrance.cave.massifs,
        entrance.cave.entrances,
        entrance.cave.exploringOrganizations,
      ] = await Promise.all([
        CaveService.getMassifs(entrance.cave.id),
        TEntrance.find({ cave: entrance.cave.id }),
        CaveService.getExploringOrganizations(entrance.cave.id),
      ]);
      await Promise.all([
        NameService.setNames(entrance.cave.massifs, 'massif'),
        NameService.setNames([entrance.cave], 'cave'),
      ]);
    }

    [
      entrance.descriptions,
      entrance.locations,
      entrance.riggings,
      entrance.histories,
      entrance.comments,
      entrance.documents,
      entrance.featuredFile,
    ] = await Promise.all([
      DescriptionService.getEntranceDescriptions(entrance.id, subEntitiesWhere),
      LocationService.getEntranceLocations(entrance.id, subEntitiesWhere),
      RiggingService.getEntranceRiggings(entrance.id, subEntitiesWhere),
      HistoryService.getEntranceHistories(entrance.id, subEntitiesWhere),
      CommentService.getEntranceComments(entrance.id, subEntitiesWhere),
      DocumentService.getDocumentsForCitation(
        entrance.documents.map((d) => d.id)
      ),
      EntranceFeaturedFileService.getDisplayableFile(
        entrance.id,
        entrance.featuredFile
      ),
    ]);

    entrance.caveDocuments =
      await module.exports.getCaveDocumentsShownOnEntrance(entrance);

    return entrance;
  },

  /**
   * The documents attached to the entrance's cave that its page must show
   * (#1735): a single-entrance cave is displayed as that entrance's page, so
   * the cave's own documents surface there. A network keeps them on its cave
   * page, and so returns none. Documents already linked to the entrance are
   * left out, as they are listed in its own documents.
   * @param {Object} entrance with its cave populated, carrying its entrances
   * @returns {Promise<TDocument[]>} documents ready for toCitationDocument
   */
  async getCaveDocumentsShownOnEntrance(entrance) {
    const { cave } = entrance;
    if (!cave || typeof cave !== 'object') return [];
    const liveEntrances = (cave.entrances ?? []).filter((e) => !e.isDeleted);
    if (!isShownAsEntrance(liveEntrances.length)) return [];

    const entranceDocumentIds = new Set(
      (entrance.documents ?? []).map((d) => d.id)
    );
    const caveDocuments = await TDocument.find({
      where: { cave: cave.id, isDeleted: false },
      select: ['id'],
    });
    return DocumentService.getDocumentsForCitation(
      caveDocuments
        .map((d) => d.id)
        .filter((id) => !entranceDocumentIds.has(id))
    );
  },
};
