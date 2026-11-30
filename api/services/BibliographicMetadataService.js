/**
 * Bibliographic Metadata Service
 *
 * Service layer for managing bibliographic metadata records in compliance with Z39.50 and OAI-PMH (Open Archives Initiative
 * Protocol for Metadata Harvesting) specifications. This service provides comprehensive data access methods
 * for bibliographic metadata operations including record retrieval, filtering, counting, and set management.
 *
 * Key Features:
 * - OAI-PMH compliant record retrieval and filtering
 * - Date range filtering with ISO 8601 support
 * - Set-based record organization and filtering
 * - Metadata status management (registered/deleted)
 *
 * Database Model: VBibliographicMetadata
 */

const escapeLike = require('../utils/escapeLike');

// Enumeration of valid metadata status values for bibliographic records
const METADATA_STATUS = {
  REGISTERED: 'registered',
  DELETED: 'deleted',
};

// Default ceiling on the rows a search returns; override with BIBLIO_SEARCH_MAX_ROWS
const DEFAULT_SEARCH_MAX_ROWS = 10000;

// Page size when the caller gives no `limit`, and the ceiling it cannot exceed
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 1000;

// Shortest term a text search accepts: a single character matches most of the catalogue
const MIN_SEARCH_TERM_LENGTH = 2;

// Search fields matched with `ILIKE '%term%'`
const TEXT_SEARCH_FIELDS = ['title', 'any', 'author', 'publisher'];

// Largest value of a Postgres `integer` column such as `id_document`
const MAX_INT4 = 2147483647;

// Keys of a search node that combine other nodes instead of matching a field
const LOGICAL_KEYS = ['and', 'or', 'not'];

/**
 * Error for a search node the builder cannot turn into a criterion. Dropping it
 * would silently change the meaning of the query, so the caller must report it.
 * @param {string} field - Offending key
 * @returns {Error} Error with `code` UNSUPPORTED_SEARCH_FIELD and `field`
 */
const unsupportedSearchField = (field) =>
  Object.assign(new Error(`Unsupported search field or value: ${field}`), {
    code: 'UNSUPPORTED_SEARCH_FIELD',
    field,
  });

// Bounds of a search query. On the 231k-row production view each `any` leaf
// costs about 1 s when nothing matches (measured 2026-11-29: 1 leaf 1.4 s,
// 5 leaves 5.4 s, 10 leaves 10.6 s, 20 leaves over 20 s), so the number of
// leaves is what bounds the work. 8 leaves (about 8.5 s) is the most that
// still finishes under the 10 s timeout, which stays as the backstop for a
// slow database (cold cache, the 04:20 UTC refresh).
const MAX_QUERY_DEPTH = 10;
const MAX_QUERY_LEAVES = 8;
const MAX_QUERY_CHILDREN = 20;
const MAX_QUERY_NODES = 100;
const MAX_SEARCH_TERM_LENGTH = 200;
const DEFAULT_SEARCH_TIMEOUT_MS = 10000;
const QUERY_CANCELED = '57014';

/**
 * Error for a query that exceeds a bound. The bounds are deterministic: the
 * same query is refused every time, so the caller must change it.
 * @param {string} message - What bound was exceeded
 * @returns {Error} Error with `code` SEARCH_QUERY_TOO_COMPLEX
 */
const searchQueryTooComplex = (message) =>
  Object.assign(new Error(message), { code: 'SEARCH_QUERY_TOO_COMPLEX' });

/**
 * Error for a search that ran past the time limit. Unlike a bound, it depends
 * on the load of the database, so the same query may succeed later.
 * @param {number} timeoutMs - The limit that was exceeded
 * @returns {Error} Error with `code` SEARCH_TIMEOUT
 */
const searchTimeout = (timeoutMs) =>
  Object.assign(
    new Error(
      `Search took longer than ${timeoutMs / 1000} s: narrow the query or try again later`
    ),
    { code: 'SEARCH_TIMEOUT' }
  );

/**
 * Check the bounds of a query tree before any SQL is built. Walks the tree
 * with an explicit stack: a recursive walk would overflow the call stack on a
 * deeply nested body, which is the first thing this guards against. Malformed
 * nodes are left to `processQueryNode`, which reports them precisely.
 * @param {Object} query - Search query tree
 * @param {string[]} leafKeys - Keys of a node that match a field
 * @throws {Error} `SEARCH_QUERY_TOO_COMPLEX` when a bound is exceeded
 */
const assertQueryBounds = (query, leafKeys) => {
  const stack = [{ node: query, depth: 1 }];
  let nodes = 0;
  let leaves = 0;
  while (stack.length > 0) {
    const { node, depth } = stack.pop();
    if (node && typeof node === 'object' && !Array.isArray(node)) {
      nodes += 1;
      if (nodes > MAX_QUERY_NODES) {
        throw searchQueryTooComplex(
          `Query has more than ${MAX_QUERY_NODES} nodes`
        );
      }
      if (depth > MAX_QUERY_DEPTH) {
        throw searchQueryTooComplex(
          `Query is nested more than ${MAX_QUERY_DEPTH} levels deep`
        );
      }
      ['and', 'or'].forEach((key) => {
        if (!Array.isArray(node[key])) return;
        if (node[key].length > MAX_QUERY_CHILDREN) {
          throw searchQueryTooComplex(
            `"${key}" has more than ${MAX_QUERY_CHILDREN} children`
          );
        }
        node[key].forEach((child) =>
          stack.push({ node: child, depth: depth + 1 })
        );
      });
      if ('not' in node) stack.push({ node: node.not, depth: depth + 1 });
      const present = leafKeys.filter((key) => key in node);
      leaves += present.length;
      if (leaves > MAX_QUERY_LEAVES) {
        throw searchQueryTooComplex(
          `Query has more than ${MAX_QUERY_LEAVES} search terms`
        );
      }
      present.forEach((key) => {
        if (String(node[key]).length > MAX_SEARCH_TERM_LENGTH) {
          throw searchQueryTooComplex(
            `Search term for ${key} is longer than ${MAX_SEARCH_TERM_LENGTH} characters`
          );
        }
      });
    }
  }
};

// `YYYY-MM-DD`, and a datetime that already carries fractional seconds
const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const FRACTIONAL_SECONDS = /\.\d+Z$/;

/**
 * Builds criteria for filtering bibliographic metadata records using OAI-PMH parameters.
 *
 * `from` and `until` are dates (`YYYY-MM-DD`, covering the whole day) or UTC datetimes
 * (`YYYY-MM-DDThh:mm:ssZ`, honoured to the second).
 *
 * @param {Object} parameters - OAI parameters (from, until, set)
 * @param {Object} baseCriteria - Base Waterline criteria (e.g. metadataStatus)
 * @returns {{ where: Object }}
 */
function buildOaiCriteria(parameters = {}, baseCriteria = {}) {
  const where = { ...baseCriteria };
  const range = {};

  // Handle "from"
  if (parameters.from) {
    const fromDate = new Date(parameters.from);
    if (Number.isNaN(fromDate.getTime()))
      throw new Error(`Invalid 'from' date: ${parameters.from}`);
    // A bare date means the whole day; a datetime is honoured as given
    if (BARE_DATE.test(parameters.from)) fromDate.setUTCHours(0, 0, 0, 0);
    range['>='] = fromDate;
  }

  // Handle "until"
  if (parameters.until) {
    const untilDate = new Date(parameters.until);
    if (Number.isNaN(untilDate.getTime()))
      throw new Error(`Invalid 'until' date: ${parameters.until}`);
    if (BARE_DATE.test(parameters.until)) {
      untilDate.setUTCHours(23, 59, 59, 999);
    } else if (!FRACTIONAL_SECONDS.test(parameters.until)) {
      // Second granularity: the bound includes the whole second
      untilDate.setUTCMilliseconds(999);
    }
    range['<='] = untilDate;
  }

  if (Object.keys(range).length > 0) {
    where.lastUpdate = range;
  }

  return { where };
}

/**
 * Builds a parameterized SQL WHERE clause for the OAI-PMH filters on
 * `v_bibliographic_metadata`, including the `set` filter Waterline cannot express
 * (`$n = ANY(list_sets)`). Date bounds come from `buildOaiCriteria`, so they match
 * the Waterline paths.
 *
 * @param {Object} parameters - OAI parameters (from, until, set)
 * @param {Object} baseCriteria - Base criteria (e.g. metadataStatus)
 * @returns {{ whereSQL: string, params: Array, nextIndex: number }} `whereSQL` is
 * empty or starts with `WHERE`; `nextIndex` is the next free `$n` placeholder.
 */
function buildOaiSqlWhere(parameters = {}, baseCriteria = {}) {
  const { where } = buildOaiCriteria(parameters, baseCriteria);
  const conditions = [];
  const params = [];
  const bind = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (where.metadataStatus) {
    conditions.push(`metadata_status = ${bind(where.metadataStatus)}`);
  }
  if (where.lastUpdate && where.lastUpdate['>=']) {
    // ISO string + explicit cast: a bound Date would be sent in the host's time
    // zone, and Postgres drops the offset when it casts to `timestamp`
    conditions.push(
      `last_update >= ${bind(where.lastUpdate['>='].toISOString())}::timestamp`
    );
  }
  if (where.lastUpdate && where.lastUpdate['<=']) {
    conditions.push(
      `last_update <= ${bind(where.lastUpdate['<='].toISOString())}::timestamp`
    );
  }
  if (parameters.set) {
    conditions.push(`${bind(parameters.set)} = ANY(list_sets)`);
  }

  return {
    whereSQL: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
    nextIndex: params.length + 1,
  };
}

/**
 * Counts the rows of `v_bibliographic_metadata` matching the OAI-PMH filters.
 * @param {Object} parameters - OAI parameters (from, until, set)
 * @param {Object} filter - Base criteria (e.g. metadataStatus)
 * @returns {Promise<number>} Number of matching rows
 */
async function countOaiRows(parameters, filter) {
  const { whereSQL, params } = buildOaiSqlWhere(parameters, filter);
  const { rows } = await sails.sendNativeQuery(
    `SELECT count(*)::int AS count FROM v_bibliographic_metadata ${whereSQL}`,
    params
  );
  return rows[0].count;
}

/**
 * Reads `limit` and `offset` from the OAI parameters: a missing or invalid `limit`
 * becomes DEFAULT_PAGE_SIZE and a larger one is capped at MAX_PAGE_SIZE, so one call
 * can never load the whole view.
 * @param {Object} parameters - OAI parameters (limit, offset)
 * @returns {{ limit: number, offset: number }}
 */
function readPagination(parameters = {}) {
  const requested = parseInt(parameters.limit, 10);
  const limit =
    Number.isNaN(requested) || requested <= 0
      ? DEFAULT_PAGE_SIZE
      : Math.min(requested, MAX_PAGE_SIZE);
  const offset = Math.max(0, parseInt(parameters.offset, 10) || 0);
  return { limit, offset };
}

async function getOAIRecordsPaginatedWithoutSet(
  parameters = {},
  filter = { metadataStatus: METADATA_STATUS.REGISTERED }
) {
  try {
    const { limit, offset } = readPagination(parameters);

    const { where } = buildOaiCriteria(parameters, filter);

    // No set filter - use Waterline with pagination directly
    const [rows, total] = await Promise.all([
      sails.models.vbibliographicmetadata.find({
        where,
        limit: limit + 1, // Fetch one extra record to determine if there are more pages (hasNext)
        skip: offset,
        sort: 'id ASC', // Ensure consistent ordering
      }),
      countOaiRows(parameters, filter),
    ]);

    const hasNext = rows.length > limit;
    const records = hasNext ? rows.slice(0, limit) : rows;

    return {
      records,
      total,
      limit,
      offset,
      hasNext,
    };
  } catch (error) {
    sails.log.error('Error in getOAIRecordsPaginatedWithoutSet:', error);
    throw error;
  }
}

async function getOAIRecordsPaginatedWithSet(
  parameters = {},
  filter = { metadataStatus: METADATA_STATUS.REGISTERED }
) {
  try {
    const { limit, offset } = readPagination(parameters);
    const { whereSQL, params, nextIndex } = buildOaiSqlWhere(
      parameters,
      filter
    );

    // The set filter needs `= ANY(list_sets)`, which Waterline cannot express:
    // page the ids in SQL, then load those rows
    const [{ rows: ids }, total] = await Promise.all([
      sails.sendNativeQuery(
        `SELECT id_document AS id
         FROM v_bibliographic_metadata
         ${whereSQL}
         ORDER BY id_document ASC
         LIMIT $${nextIndex} OFFSET $${nextIndex + 1}`,
        [...params, limit + 1, offset] // One extra row tells whether there is a next page
      ),
      countOaiRows(parameters, filter),
    ]);

    const hasNext = ids.length > limit;
    const idList = hasNext ? ids.slice(0, limit) : ids;

    const records = await sails.models.vbibliographicmetadata.find({
      where: { id: idList.map((r) => r.id) },
      sort: 'id ASC',
    });

    return {
      records,
      total,
      limit,
      offset,
      hasNext,
    };
  } catch (error) {
    sails.log.error('Error in getOAIRecordsPaginatedWithSet:', error);
    throw error;
  }
}

async function getOAIIdentifiersPaginatedWithoutSet(
  parameters = {},
  filter = { metadataStatus: METADATA_STATUS.REGISTERED }
) {
  try {
    const { limit, offset } = readPagination(parameters);

    const { where } = buildOaiCriteria(parameters, filter);

    const [rows, total] = await Promise.all([
      sails.models.vbibliographicmetadata.find({
        where,
        select: ['oaiIdentifier', 'lastUpdate', 'listSets'],
        limit: limit + 1, // Fetch one extra identifier to determine if there are more pages (hasNext)
        skip: offset,
        sort: 'id ASC',
      }),
      countOaiRows(parameters, filter),
    ]);

    const hasNext = rows.length > limit;
    const identifiers = hasNext ? rows.slice(0, limit) : rows;

    return {
      identifiers,
      total,
      limit,
      offset,
      hasNext,
    };
  } catch (error) {
    sails.log.error('Error in getOAIIdentifiersPaginatedWithoutSet:', error);
    throw error;
  }
}

async function getOAIIdentifiersPaginatedWithSet(
  parameters = {},
  filter = { metadataStatus: METADATA_STATUS.REGISTERED }
) {
  try {
    const { limit, offset } = readPagination(parameters);
    const { whereSQL, params, nextIndex } = buildOaiSqlWhere(
      parameters,
      filter
    );

    const [{ rows }, total] = await Promise.all([
      sails.sendNativeQuery(
        `SELECT oai_identifier AS "oaiIdentifier", last_update AS "lastUpdate", list_sets AS "listSets"
         FROM v_bibliographic_metadata
         ${whereSQL}
         ORDER BY id_document ASC
         LIMIT $${nextIndex} OFFSET $${nextIndex + 1}`,
        [...params, limit + 1, offset] // One extra row tells whether there is a next page
      ),
      countOaiRows(parameters, filter),
    ]);

    const hasNext = rows.length > limit;
    const identifiers = hasNext ? rows.slice(0, limit) : rows;

    return {
      identifiers,
      total,
      limit,
      offset,
      hasNext,
    };
  } catch (error) {
    sails.log.error('Error in getOAIIdentifiersPaginatedWithSet:', error);
    throw error;
  }
}

module.exports = {
  /**
   * Retrieves a Single Bibliographic Metadata Record by ID
   *
   * Fetches a specific bibliographic metadata record using its unique identifier.
   * This method supports filtering by metadata status to control visibility of
   * deleted or inactive records.
   *
   * @param {string} id - Unique identifier of the bibliographic metadata record
   * @param {boolean} [registeredOnly=true] - Filter to include only active registered records
   * @returns {Promise<Object|null>} Bibliographic metadata record or null if not found
   * @throws {Error} Database query errors
   */
  async getMetadata(id, registeredOnly = true) {
    const criteria = {};

    // Apply status filter if only registered records are requested
    if (registeredOnly) {
      criteria.metadataStatus = METADATA_STATUS.REGISTERED;
    }

    if (Array.isArray(id)) {
      criteria.id = id;
      const records = await sails.models.vbibliographicmetadata.find(criteria);
      return records;
    }

    criteria.id = id;
    const record = await sails.models.vbibliographicmetadata.findOne(criteria);
    return record;
  },

  /**
   * Search bibliographic metadata with complex query structure
   * @param {Object} query - Search query object
   * @returns {Promise<{rows: Object[], total: number}>} `rows` holds id, title, authors,
   * publisher and publicationYear, ordered by id and capped by `getSearchMaxRows()`.
   * `total` is the real number of matching records and can exceed `rows.length`.
   */
  async searchMetadata(query) {
    try {
      return await this.runSearch(query, true);
    } catch (error) {
      // Validation errors quote the caller's input: never mistake them for a
      // missing extension. Fall back to a plain ILIKE only for that.
      if (error.code === 'UNSUPPORTED_SEARCH_FIELD') throw error;
      if (!(error.message && error.message.includes('function unaccent('))) {
        throw error;
      }
      sails.log.warn(
        'unaccent extension not available, falling back to ILIKE search'
      );
      return this.runSearch(query, false);
    }
  },

  /**
   * Run the search built from the whole query tree, with no pre-filter.
   * @param {Object} query - Search query tree
   * @param {boolean} useUnaccent - Match titles ignoring accents
   * @returns {Promise<{rows: Object[], total: number}>}
   */
  async runSearch(query, useUnaccent) {
    const { sql, params, empty } = this.buildSearchSQL(
      query,
      false,
      this.getSearchMaxRows(),
      useUnaccent
    );
    if (empty) return { rows: [], total: 0 };
    const rows = await this.executeSearch(sql, params);
    return {
      rows: rows.map((r) => this.formatSearchResult(r)),
      total: rows.length > 0 ? Number(rows[0].total_count) : 0,
    };
  },

  /**
   * Run a search statement under a time limit.
   * @param {string} sql - Statement built by `buildSearchSQL`
   * @param {Array} params - Its parameters
   * @returns {Promise<Object[]>} Result rows
   * @throws {Error} `SEARCH_TIMEOUT` when the limit is exceeded
   */
  async executeSearch(sql, params) {
    const timeoutMs = this.getSearchTimeoutMs();
    let rows;
    try {
      // SET LOCAL ends with the transaction, so the pooled connection goes
      // back with the role's default (no timeout)
      rows = await sails.getDatastore().transaction(async (db) => {
        await sails
          .sendNativeQuery(`SET LOCAL statement_timeout = ${timeoutMs}`)
          .usingConnection(db);
        const result = await sails
          .sendNativeQuery(sql, params)
          .usingConnection(db);
        return result.rows;
      });
    } catch (error) {
      const raw = (error.raw && error.raw.error) || error.raw || {};
      // 57014 is also what a client disconnect or pg_cancel_backend produces
      // ("due to user request"): only a real timeout is reported as one
      if (
        raw.code === QUERY_CANCELED &&
        /statement timeout/.test(raw.message || '')
      ) {
        throw searchTimeout(timeoutMs);
      }
      throw error;
    }
    return rows;
  },

  /**
   * Time a search may run, from `sails.config.custom.biblioSearchTimeoutMs`.
   * Falls back to the default if unset or not a positive integer.
   * @returns {number} Milliseconds
   */
  getSearchTimeoutMs() {
    const value = Number(sails.config.custom.biblioSearchTimeoutMs);
    return Number.isInteger(value) && value > 0
      ? value
      : DEFAULT_SEARCH_TIMEOUT_MS;
  },

  /**
   * Ceiling on the rows returned by a search, from `sails.config.custom.biblioSearchMaxRows`
   * (env `BIBLIO_SEARCH_MAX_ROWS`). Falls back to the default if unset or not a positive integer.
   * @returns {number}
   */
  getSearchMaxRows() {
    const value = Number(sails.config.custom.biblioSearchMaxRows);
    return Number.isInteger(value) && value > 0
      ? value
      : DEFAULT_SEARCH_MAX_ROWS;
  },

  /**
   * Build SQL query from Z39.50 query format
   * @param {Object} query - Query object
   * @param {boolean} includeDeleted - Include deleted records
   * @param {number} maxRows - Ceiling on the rows returned
   * @param {boolean} useUnaccent - Match titles ignoring accents
   * @returns {Object} SQL query and parameters; `empty` is true when the query
   * holds no usable criterion, in which case nothing must be run
   */
  buildSearchSQL(
    query,
    includeDeleted = false,
    maxRows = this.getSearchMaxRows(),
    useUnaccent = true
  ) {
    const baseWhere = includeDeleted
      ? "metadata_status = 'deleted'"
      : "metadata_status = 'registered'";
    const params = [];

    if (query) assertQueryBounds(query, Object.keys(this.getFieldMappings()));
    const { clause } = query
      ? this.processQueryNode(query, params, 1, useUnaccent)
      : { clause: '' };

    const sql = `
        SELECT id_document, dc_title, dc_publisher, dc_creators, dc_date,
               COUNT(*) OVER() AS total_count
        FROM v_bibliographic_metadata
        WHERE ${baseWhere}${clause ? ` AND ${clause}` : ''}
        ORDER BY id_document
        LIMIT ${Number(maxRows)}`;

    return { sql, params, empty: !clause };
  },

  /**
   * Process query node recursively to build one SQL clause for the whole tree
   * @param {Object} node - Query node (`and`, `or`, `not` or field keys)
   * @param {Array} params - Parameters array
   * @param {number} paramIndex - Current parameter index
   * @param {boolean} useUnaccent - Match titles ignoring accents
   * @returns {Object} SQL clause and next parameter index
   * @throws {Error} `UNSUPPORTED_SEARCH_FIELD` on an unknown key, a non-numeric
   * `date`, or a logical child that yields no criterion
   */
  processQueryNode(node, params = [], paramIndex = 1, useUnaccent = true) {
    const conditions = [];
    let currentParamIndex = paramIndex;

    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      throw unsupportedSearchField('query');
    }

    const fieldMappings = this.getFieldMappings();
    Object.keys(node).forEach((key) => {
      if (!LOGICAL_KEYS.includes(key) && !(key in fieldMappings)) {
        throw unsupportedSearchField(key);
      }
    });

    // A child that yields no clause must not vanish from its parent: that
    // would change the meaning of the query.
    const processChild = (condition, key) => {
      const { clause, nextParamIndex } = this.processQueryNode(
        condition,
        params,
        currentParamIndex,
        useUnaccent
      );
      if (!clause) throw unsupportedSearchField(key);
      currentParamIndex = nextParamIndex;
      return clause;
    };

    // `and` and `or` must hold at least one node: an empty disjunction is
    // false, and ignoring a malformed one would widen the result set.
    const processChildren = (key, joiner) => {
      if (!(key in node)) return;
      const children = node[key];
      if (!Array.isArray(children) || children.length === 0) {
        throw unsupportedSearchField(key);
      }
      const subClauses = children.map((child) => processChild(child, key));
      conditions.push(`(${subClauses.join(joiner)})`);
    };

    processChildren('and', ' AND ');
    processChildren('or', ' OR ');

    if ('not' in node) {
      // COALESCE keeps records whose field is NULL, which do not match
      conditions.push(`NOT COALESCE(${processChild(node.not, 'not')}, false)`);
    }

    // process the search fields
    Object.keys(fieldMappings).forEach((searchField) => {
      if (!(searchField in node)) return;
      const dbField = fieldMappings[searchField];
      const value = node[searchField];
      // null, a boolean, an object or an array would be stringified into a
      // meaningless term
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw unsupportedSearchField(searchField);
      }
      // An empty term matches nothing
      if (value === '') {
        conditions.push('false');
        return;
      }
      // A one-character term matches most of the catalogue
      if (
        TEXT_SEARCH_FIELDS.includes(searchField) &&
        String(value).trim().length < MIN_SEARCH_TERM_LENGTH
      ) {
        // Same code and field as an unsupported field, so callers that map it keep
        // working; only the message says what is wrong
        throw Object.assign(unsupportedSearchField(searchField), {
          message: `Search term for ${searchField} must be at least ${MIN_SEARCH_TERM_LENGTH} characters long`,
        });
      }

      switch (searchField) {
        case 'id': {
          const id = Number(value);
          // Bound to the range of the Postgres integer column, which rejects
          // anything outside it
          if (!Number.isInteger(id) || id < 1 || id > MAX_INT4) {
            throw unsupportedSearchField('id');
          }
          params.push(id);
          conditions.push(`${dbField} = $${currentParamIndex}`);
          currentParamIndex += 1;
          break;
        }
        case 'title': {
          params.push(`%${escapeLike(value)}%`);
          conditions.push(
            useUnaccent
              ? `unaccent(${dbField}) ILIKE unaccent($${currentParamIndex})`
              : `${dbField} ILIKE $${currentParamIndex}`
          );
          currentParamIndex += 1;
          break;
        }
        case 'any': {
          // One parameter shared by every field: the term matches a record
          // when it is found in any of them. Columns come from the mappings
          // so `any` follows them.
          params.push(`%${escapeLike(value)}%`);
          const p = `$${currentParamIndex}`;
          const like = (column) =>
            useUnaccent
              ? `unaccent(${column}) ILIKE unaccent(${p})`
              : `${column} ILIKE ${p}`;
          // dc_identifiers also holds URLs and every file path of the
          // document, which a bare term like `pdf` or `http` would match.
          // Only the identifier values are searched: the isbn:, issn: and
          // doi: entries, as the dedicated fields do. Each entry is matched on
          // its own: on the array cast to text, `%doi:%pdf%` would span entries.
          const identifiers = `EXISTS (
            SELECT 1 FROM unnest(dc_identifiers) AS id(value)
            WHERE id.value ILIKE 'isbn:' || ${p}
              OR id.value ILIKE 'issn:' || ${p}
              OR id.value ILIKE 'doi:' || ${p}
          )`;
          conditions.push(
            `(${[
              like(fieldMappings.title),
              like(fieldMappings.author),
              like(fieldMappings.publisher),
              identifiers,
            ].join(' OR ')})`
          );
          currentParamIndex += 1;
          break;
        }
        case 'author':
        case 'publisher': {
          params.push(`%${escapeLike(value)}%`);
          conditions.push(`${dbField} ILIKE $${currentParamIndex}`);
          currentParamIndex += 1;
          break;
        }
        case 'date': {
          // Only a plain year of 1 to 4 digits: parseInt would silently read
          // '1990-1995' or '2020abc' as a year. Postgres rejects year 0.
          const raw = String(value).trim();
          if (!/^\d{1,4}$/.test(raw)) throw unsupportedSearchField('date');
          const year = Number(raw);
          if (year < 1) throw unsupportedSearchField('date');
          // Pad to four digits: Postgres reads '5-01-01' as May 2001 and
          // rejects '50-01-01'
          const yyyy = String(year).padStart(4, '0');
          params.push(`${yyyy}-01-01`, `${yyyy}-12-31`);
          conditions.push(
            `${dbField} BETWEEN $${currentParamIndex}::date` +
              ` AND $${currentParamIndex + 1}::date`
          );
          currentParamIndex += 2;
          break;
        }
        case 'ean':
        case 'isbn':
        case 'issn': {
          params.push(`%${searchField}:${escapeLike(value)}%`);
          conditions.push(`${dbField} ILIKE $${currentParamIndex}`);
          currentParamIndex += 1;
          break;
        }
        case 'bibliographiclevel': {
          let searchTypes = [];
          switch (value) {
            case 's':
              searchTypes = ['grottocenter:collection'];
              break;
            case 'a':
              searchTypes = ['grottocenter:article'];
              break;
            case 'm':
              searchTypes = [
                'grottocenter:text',
                'grottocenter:book',
                'grottocenter:report',
                'grottocenter:map',
                'grottocenter:topographic_drawing',
                'grottocenter:topographic_data',
                'grottocenter:moving_image',
                'grottocenter:sound',
                'grottocenter:image',
                'grottocenter:interactive_resource',
                'grottocenter:dataset',
                'grottocenter:physical_object',
                'grottocenter:authorization_to_publish',
              ];
              break;
            case 'c':
              searchTypes = ['grottocenter:issue'];
              break;
            default:
              searchTypes = ['grottocenter:other'];
              break;
          }
          params.push(searchTypes);
          conditions.push(`${dbField} && $${currentParamIndex}::text[]`);
          currentParamIndex += 1;
          break;
        }
        default:
          break;
      }
    });

    return {
      clause: conditions.join(' AND '),
      nextParamIndex: currentParamIndex,
    };
  },

  /**
   * Get field mappings between search fields and database fields
   * @returns {Object} Field mappings
   */
  getFieldMappings() {
    return {
      id: 'id_document',
      title: 'dc_title',
      author: 'dc_creators::text',
      date: 'dc_date',
      publisher: 'dc_publisher',
      ean: 'dc_identifiers::text',
      issn: 'dc_identifiers::text',
      isbn: 'dc_identifiers::text',
      bibliographiclevel: 'list_sets::text[]',
      // Whitelist entry only, not a column: `any` matches title, author,
      // publisher and identifiers (Bib-1 use 1016)
      any: 'any',
    };
  },

  /**
   * Format search result for API response
   * @param {Object} record - Database record
   * @returns {Object} Formatted result
   */
  formatSearchResult(record) {
    const result = {
      id: record.id_document,
      title: record.dc_title || null,
      publisher: record.dc_publisher || null,
      authors:
        record.dc_creators && record.dc_creators.length > 0
          ? record.dc_creators
          : null,
      publicationYear: record.dc_date
        ? new Date(record.dc_date).getFullYear()
        : null,
    };

    return result;
  },

  /**
   * Get the title and ID of the parent document
   * @param {string} documentId - The ID of the document to find parents for
   * @returns {Promise<Array>} An array of objects containing the ID and title of each parent document
   */
  getTitleAndIdParents: async (documentId) => {
    const sql = `
      SELECT
        id_document AS id,
        dc_title AS dcTitle
      FROM v_bibliographic_metadata
      WHERE $1 = ANY(children)
        AND metadata_status = 'registered'
    `;
    const { rows: parents } = await sails.sendNativeQuery(sql, [documentId]);

    return parents.map((parent) => ({
      id: parent.id,
      dcTitle: parent.dctitle,
    }));
  },

  /**
   * Retrieves All Distinct OAI-PMH Set Specifications
   *
   * Extracts and returns a sorted list of all unique OAI-PMH set specifications
   * from the bibliographic metadata repository. This method implements the ListSets
   * verb functionality by aggregating set data from all records.
   *
   * @param {boolean} [registeredOnly=true] - When false, includes sets from deleted records; when true, only sets from records with metadataStatus = 'registered' are returned
   * @returns {Promise<string[]>} Sorted array of distinct set specifications
   * @throws {Error} Database query or processing errors
   */
  async getDistinctSets(registeredOnly = true) {
    try {
      // Initialize query criteria object
      const criteria = {};

      // Apply metadata status filter if only registered records are requested
      if (registeredOnly) {
        criteria.metadataStatus = METADATA_STATUS.REGISTERED;
      }

      // Fetch records with only the listSets field to optimize query performance
      const records = await sails.models.vbibliographicmetadata.find({
        where: criteria,
        select: ['listSets'],
      });

      // Use Set data structure to automatically handle uniqueness
      const allSets = new Set();

      // Process each record to extract and normalize set specifications
      records.forEach((record) => {
        // Ensure listSets exists and is an array
        if (record.listSets && Array.isArray(record.listSets)) {
          record.listSets.forEach((set) => {
            // Clean and validate each set specification
            if (set && set.trim()) {
              allSets.add(set.trim());
            }
          });
        }
      });

      // Convert Set to sorted array for consistent output
      return Array.from(allSets).sort();
    } catch (error) {
      sails.log.error('Error in getDistinctSets:', error);
      throw error;
    }
  },

  /**
   * Retrieves Single Record by OAI-PMH Identifier
   *
   * Implements the GetRecord verb of the OAI-PMH protocol by fetching a specific
   * bibliographic metadata record using its unique OAI identifier. Supports
   * flexible filtering based on metadata status and other criteria.
   *
   * @param {string} identifier - Unique OAI-PMH identifier for the target record
   * @param {Object} [filter={metadataStatus: 'registered'}] - Query filter criteria
   * @param {string} [filter.metadataStatus] - Metadata status filter ('registered' or 'deleted')
   * @returns {Promise<Object|null>} Complete bibliographic metadata record or null if not found
   * @throws {Error} Database query errors or invalid identifier format
   */
  async getOAIRecord(
    identifier,
    filter = { metadataStatus: METADATA_STATUS.REGISTERED }
  ) {
    try {
      // Construct Waterline criteria combining identifier and status filter
      const criteria = {
        oaiIdentifier: identifier,
        ...filter,
      };

      // Fetch single record matching criteria
      const result =
        await sails.models.vbibliographicmetadata.findOne(criteria);
      return result || null;
    } catch (error) {
      sails.log.error('Error in getRecord:', error);
      throw error;
    }
  },

  /**
   * Retrieves Single Record by ID
   *
   * Fetches a specific bibliographic metadata record using its numeric ID.
   * This method supports filtering by metadata status and returns the complete record.
   *
   * @param {number|string} id - Numeric ID of the target record
   * @param {Object} [filter={}] - Query filter criteria (by default, includes both registered and deleted)
   * @param {string} [filter.metadataStatus] - Optional metadata status filter ('registered' or 'deleted')
   * @returns {Promise<Object|null>} Complete bibliographic metadata record or null if not found
   * @throws {Error} Database query errors or invalid ID format
   */
  async getRecordById(id, filter = {}) {
    try {
      // Parse and validate ID
      const parsedId = parseInt(id, 10);
      if (Number.isNaN(parsedId) || parsedId <= 0) {
        return null;
      }

      // Construct Waterline criteria combining ID and optional status filter
      const criteria = {
        id: parsedId,
        ...filter,
      };

      // Fetch single record matching criteria
      const result =
        await sails.models.vbibliographicmetadata.findOne(criteria);
      return result || null;
    } catch (error) {
      sails.log.error('Error in getRecordById:', error);
      throw error;
    }
  },

  /**
   * Retrieves Complete Bibliographic Records with OAI-PMH Filtering
   *
   * Implements the ListRecords verb of the OAI-PMH protocol by returning complete
   * bibliographic metadata records that match the specified criteria. Supports
   * date range filtering, set-based filtering, and metadata status filtering.
   *
   * @param {Object} [parameters={}] - OAI-PMH query parameters for filtering
   * @param {string} [parameters.set] - OAI-PMH set specification to filter records
   * @param {string} [parameters.from] - Start date (inclusive, filters on `lastUpdate`) – format: ISO 8601
   * @param {string} [parameters.until] - End date (inclusive, filters on `lastUpdate`) – format: ISO 8601
   * @param {Object} [filter={metadataStatus: 'registered'}] - Additional filter criteria
   * @param {string} [filter.metadataStatus] - Metadata status filter ('registered' or 'deleted')
   * @returns {Promise<Array<Object>>} Array of complete bibliographic metadata records
   * @throws {Error} Database query errors or invalid date format
   */
  async getOAIRecords(
    parameters = {},
    filter = { metadataStatus: METADATA_STATUS.REGISTERED }
  ) {
    try {
      if (parameters.set) {
        // Waterline cannot filter on an array column: select the ids in SQL
        const { whereSQL, params } = buildOaiSqlWhere(parameters, filter);
        const { rows: ids } = await sails.sendNativeQuery(
          `SELECT id_document AS id FROM v_bibliographic_metadata ${whereSQL}`,
          params
        );
        return sails.models.vbibliographicmetadata.find({
          where: { id: ids.map((r) => r.id) },
        });
      }

      const { where } = buildOaiCriteria(parameters, filter);
      const records = await sails.models.vbibliographicmetadata.find(where);

      return records;
    } catch (error) {
      sails.log.error('Error in recordsQuery:', error);
      throw error;
    }
  },

  /**
   * Retrieves OAI-PMH Identifiers with Minimal Metadata
   *
   * Implements the ListIdentifiers verb of the OAI-PMH protocol by returning only
   * essential header information (identifiers, timestamps, sets) without full metadata
   * content. This provides an efficient way to discover available records for harvesting.
   *
   * @param {Object} [parameters={}] - OAI-PMH query parameters for filtering
   * @param {string} [parameters.set] - OAI-PMH set specification to filter records
   * @param {string} [parameters.from] - Start date (inclusive, filters on `lastUpdate`) – format: ISO 8601
   * @param {string} [parameters.until] - End date (inclusive, filters on `lastUpdate`) – format: ISO 8601
   * @param {Object} [filter={metadataStatus: 'registered'}] - Additional filter criteria
   * @param {string} [filter.metadataStatus] - Metadata status filter ('registered' or 'deleted')
   * @returns {Promise<Array<Object>>} Array of identifier objects with minimal metadata
   * @returns {string} return[].oaiIdentifier - Unique OAI-PMH identifier
   * @returns {Date} return[].lastUpdate - Last modification timestamp
   * @returns {string[]} return[].listSets - Array of associated set specifications
   * @throws {Error} Database query errors or invalid date format
   */
  async getOAIIdentifiers(
    parameters = {},
    filter = { metadataStatus: METADATA_STATUS.REGISTERED }
  ) {
    try {
      if (parameters.set) {
        const { whereSQL, params } = buildOaiSqlWhere(parameters, filter);
        const { rows } = await sails.sendNativeQuery(
          `SELECT oai_identifier AS "oaiIdentifier", last_update AS "lastUpdate", list_sets AS "listSets"
           FROM v_bibliographic_metadata ${whereSQL}`,
          params
        );
        return rows;
      }

      // Select only the fields an identifier response needs
      const { where } = buildOaiCriteria(parameters, filter);
      const records = await sails.models.vbibliographicmetadata.find({
        where,
        select: ['oaiIdentifier', 'lastUpdate', 'listSets'],
      });

      return records;
    } catch (error) {
      sails.log.error('Error in identifiersQuery:', error);
      throw error;
    }
  },

  /**
   * Counts Bibliographic Records Matching OAI-PMH Criteria
   *
   * Provides an efficient count of bibliographic metadata records that match the
   * specified OAI-PMH parameters without retrieving the full record data. This is
   * useful for pagination and resource estimation in OAI-PMH implementations.
   *
   * @param {Object} [parameters={}] - OAI-PMH query parameters for filtering
   * @param {string} [parameters.set] - OAI-PMH set specification to filter records
   * @param {string} [parameters.from] - Start date (inclusive, filters on `lastUpdate`) – format: ISO 8601
   * @param {string} [parameters.until] - End date (inclusive, filters on `lastUpdate`) – format: ISO 8601
   * @param {Object} [filter={metadataStatus: 'registered'}] - Additional filter criteria
   * @param {string} [filter.metadataStatus] - Metadata status filter ('registered' or 'deleted')
   * @returns {Promise<number>} Total count of records matching the specified criteria
   * @throws {Error} Database query errors or invalid date format
   */
  async countRecords(
    parameters = {},
    filter = { metadataStatus: METADATA_STATUS.REGISTERED }
  ) {
    try {
      return await countOaiRows(parameters, filter);
    } catch (error) {
      sails.log.error('Error in countPublication:', error);
      throw error;
    }
  },

  /**
   * Retrieves Complete Bibliographic Records with OAI-PMH Filtering and Pagination
   *
   * Version paginée de getOAIRecords qui supporte limit/offset pour améliorer les performances.
   *
   * @param {Object} [parameters={}] - OAI-PMH query parameters for filtering
   * @param {string} [parameters.set] - OAI-PMH set specification to filter records
   * @param {string} [parameters.from] - Start date (inclusive, filters on `lastUpdate`) – format: ISO 8601
   * @param {string} [parameters.until] - End date (inclusive, filters on `lastUpdate`) – format: ISO 8601
   * @param {number} [parameters.limit=50] - Maximum number of records to return
   * @param {number} [parameters.offset=0] - Number of records to skip (for pagination)
   * @param {Object} [filter={metadataStatus: 'registered'}] - Additional filter criteria
   * @returns {Promise<Object>} Object containing records array, total count, and pagination info
   * @returns {Array<Object>} return.records - Array of complete bibliographic metadata records
   * @returns {number} return.total - Total number of records matching the criteria (without pagination)
   * @returns {number} return.limit - Applied limit
   * @returns {number} return.offset - Applied offset
   * @returns {boolean} return.hasNext - Whether there are more records after this page
   */
  async getOAIRecordsPaginated(
    parameters = {},
    filter = { metadataStatus: METADATA_STATUS.REGISTERED }
  ) {
    try {
      // No set filter - use Waterline with pagination directly
      if (!parameters.set) {
        return getOAIRecordsPaginatedWithoutSet(parameters, filter);
      }

      return getOAIRecordsPaginatedWithSet(parameters, filter);
    } catch (error) {
      sails.log.error('Error in getOAIRecordsPaginated:', error);
      throw error;
    }
  },

  /**
   * Retrieves OAI-PMH Identifiers with Minimal Metadata and Pagination
   *
   * Version paginée de getOAIIdentifiers qui supporte limit/offset pour améliorer les performances.
   *
   * @param {Object} [parameters={}] - OAI-PMH query parameters for filtering
   * @param {string} [parameters.set] - OAI-PMH set specification to filter records
   * @param {string} [parameters.from] - Start date (inclusive, filters on `lastUpdate`) – format: ISO 8601
   * @param {string} [parameters.until] - End date (inclusive, filters on `lastUpdate`) – format: ISO 8601
   * @param {number} [parameters.limit=50] - Maximum number of identifiers to return
   * @param {number} [parameters.offset=0] - Number of identifiers to skip (for pagination)
   * @param {Object} [filter={metadataStatus: 'registered'}] - Additional filter criteria
   * @returns {Promise<Object>} Object containing identifiers array, total count, and pagination info
   * @returns {Array<Object>} return.identifiers - Array of identifier objects with minimal metadata
   * @returns {number} return.total - Total number of identifiers matching the criteria (without pagination)
   * @returns {number} return.limit - Applied limit
   * @returns {number} return.offset - Applied offset
   * @returns {boolean} return.hasNext - Whether there are more identifiers after this page
   */
  async getOAIIdentifiersPaginated(
    parameters = {},
    filter = { metadataStatus: METADATA_STATUS.REGISTERED }
  ) {
    try {
      // No set filter - use Waterline with pagination directly
      if (!parameters.set) {
        return getOAIIdentifiersPaginatedWithoutSet(parameters, filter);
      }

      return getOAIIdentifiersPaginatedWithSet(parameters, filter);
    } catch (error) {
      sails.log.error('Error in getOAIIdentifiersPaginated:', error);
      throw error;
    }
  },

  getOAIRecordsPaginatedWithSet,
  getOAIRecordsPaginatedWithoutSet,
  getOAIIdentifiersPaginatedWithSet,
  getOAIIdentifiersPaginatedWithoutSet,
};
