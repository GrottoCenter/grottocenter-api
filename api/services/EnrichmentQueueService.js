/**
 * EnrichmentQueueService.js
 *
 * @description :: Manages the pg-boss backed job queue for asynchronous
 *   Nominatim reverse-geocoding enrichment of entrances, organizations and
 *   points.
 *
 * NOTE: The pg-boss instance is stored on `sails.enrichmentBoss` rather than
 * a module-level variable because Sails' include-all clears the Node require
 * cache after loading services. A `let boss` at module scope would be a
 * different variable for each require() call, causing the "queue not
 * initialized" issue.
 */

const { PgBoss } = require('pg-boss');
const logger = require('../utils/logger');

const QUEUE_NAME = 'geocoding-enrichment';

const TRANSIENT_ERROR_CODES = ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND'];

// Nominatim's level of detail for a point: 13 resolves villages and towns,
// where caves and springs usually are; the default 10 stops at cities
// (https://nominatim.org/release-docs/latest/api/Reverse/#result-restriction).
const POINT_REVERSE_ZOOM = 13;

module.exports = {
  /**
   * Set boss reference (for testing).
   * @param {PgBoss|object|null} instance
   */
  setBoss(instance) {
    sails.enrichmentBoss = instance;
  },

  /**
   * Build the PostgreSQL connection string for pg-boss.
   *
   * Prefers the explicit ENRICHMENT_QUEUE_DATABASE_URL env var.
   * Otherwise builds the string from the Sails datastore config. The `url`
   * field is only used if it looks like a full postgres:// URI; in Azure the
   * env var `sails_datastores__default__url` is often set to a bare hostname
   * (e.g. "myserver.postgres.database.azure.com") which Waterline handles
   * via individual params but pg-boss cannot parse.
   *
   * @returns {string}
   */
  getConnectionString() {
    if (process.env.ENRICHMENT_QUEUE_DATABASE_URL) {
      return process.env.ENRICHMENT_QUEUE_DATABASE_URL;
    }
    const dsConfig = sails.config.datastores.default;

    // Only trust `url` if it's a proper connection URI
    if (dsConfig.url && dsConfig.url.startsWith('postgres')) {
      // The datastore's `ssl` option is not part of the URI, and pg-boss only
      // sees the string: without this it connects in clear text and a server
      // that requires TLS refuses it ("no pg_hba.conf entry ... no encryption").
      // pg-boss always verifies the certificate, on both paths, whatever the
      // datastore's `rejectUnauthorized` says: that is what the API's pg-boss
      // does in production (bare hostname). `verify-full` is what node-pg
      // applies for `ssl: true`; `require` is only an alias for it in
      // pg-connection-string 2.x and warns. A `ca`, `cert` or `key` in the
      // `ssl` object is dropped, since pg-boss only sees the string.
      if (dsConfig.ssl && !/[?&]sslmode=/.test(dsConfig.url)) {
        const separator = dsConfig.url.includes('?') ? '&' : '?';
        return `${dsConfig.url}${separator}sslmode=verify-full`;
      }
      return dsConfig.url;
    }

    // Build from individual params (+ use `url` as host if it's a bare hostname)
    const user = dsConfig.user || 'postgres';
    const password = dsConfig.password || '';
    const host = dsConfig.host || dsConfig.url || 'localhost';
    const port = dsConfig.port || 5432;
    const database = dsConfig.database || 'postgres';
    const ssl = dsConfig.ssl ? '?sslmode=verify-full' : '';
    return `postgres://${user}:${encodeURIComponent(password)}@${host}:${port}/${database}${ssl}`;
  },

  /**
   * Initialize pg-boss and register the worker.
   * Called from bootstrap.js.
   */
  async start() {
    const connectionString = module.exports.getConnectionString();
    sails.enrichmentBoss = new PgBoss({
      connectionString,
      // The database user is not allowed to create schemas. pg-boss issues
      // `CREATE SCHEMA IF NOT EXISTS pgboss` on its install path, and unlike
      // `CREATE TABLE IF NOT EXISTS` that statement checks CREATE on the
      // *database* before it checks whether the schema already exists — so it
      // fails with "permission denied for database" even though the schema is
      // there. The schema is created instead by sql/zz_ownership_and_grants.sql,
      // owned by the application role so that pg-boss can still migrate its own
      // tables.
      createSchema: false,
      retryLimit: 5,
      retryDelay: 30,
      retryBackoff: true,
      expireInHours: 24,
    });

    sails.enrichmentBoss.on('error', (err) => {
      sails.log.error(
        'EnrichmentQueueService pg-boss error:',
        err.message || err
      );
    });

    await sails.enrichmentBoss.start();
    await sails.enrichmentBoss.createQueue(QUEUE_NAME);

    // NOTE: Single-instance constraint — Nominatim rate limit compliance
    // (1 req/s) relies on having a single worker process. The poll interval
    // plus response latency naturally throttles to ~1 req/s. If horizontal
    // scaling is introduced (multiple API instances), an explicit per-job
    // delay or a dedicated worker process must be added.
    await sails.enrichmentBoss.work(
      QUEUE_NAME,
      { newJobCheckInterval: 5000 },
      module.exports.processJob
    );

    sails.log.info('EnrichmentQueueService: started and listening for jobs');
  },

  /**
   * Gracefully stop pg-boss.
   */
  async stop() {
    if (sails.enrichmentBoss) {
      await sails.enrichmentBoss.stop({ graceful: true, timeout: 30000 });
      sails.log.info('EnrichmentQueueService: stopped gracefully');
    }
  },

  /**
   * Enqueue an enrichment job, at most one waiting per entity.
   *
   * The queue has the `standard` policy, under which a `singletonKey` alone
   * does not deduplicate `send()`. `upsert()` does, atomically: when a job of
   * the entity is still waiting (created or retry), it is updated in place
   * (payload and priority) instead of a second one being added. A job that is
   * already running does not count: the entity gets a new waiting job, so
   * coordinates changed during a geocode are geocoded again afterwards.
   *
   * @param {number} entityId - The ID of the entrance, organization or point
   * @param {'entrance'|'organization'|'point'} entityType
   * @param {string} [traceId] - Optional trace ID from the originating request
   * @param {Object} [options]
   * @param {Object} [options.boss] - the pg-boss instance to send with, for a
   *   script that does not start the worker; the API's own by default
   * @param {number} [options.priority] - pg-boss priority, higher first
   *   (0 by default); a backfill sends below the jobs of user edits. It also
   *   applies to the waiting job it updates, so a user edit moves a waiting
   *   backfill job back to the normal priority.
   * @returns {Promise<string|null|undefined>} the job id, null when a job was
   *   already waiting for the entity (and was updated), undefined when there
   *   is no queue
   */
  async enqueue(entityId, entityType, traceId, { boss, priority = 0 } = {}) {
    const queue = boss ?? sails.enrichmentBoss;
    if (!queue) {
      sails.log.warn(
        'EnrichmentQueueService: queue not initialized, skipping enqueue'
      );
      return undefined;
    }
    const { jobs, inserted } = await queue.upsert(
      QUEUE_NAME,
      { entityId, entityType, traceId },
      { singletonKey: `${entityType}-${entityId}`, priority }
    );
    sails.log.info(
      inserted
        ? `Enrichment job enqueued: ${entityType} ${entityId}`
        : `Enrichment job already queued, updated: ${entityType} ${entityId}`
    );
    return inserted ? jobs[0] : null;
  },

  /**
   * Process enrichment jobs (pg-boss v12 passes an array of jobs).
   * @param {object[]} jobs - array of pg-boss job objects
   */
  async processJob(jobs) {
    const jobList = Array.isArray(jobs) ? jobs : [jobs];
    for (const job of jobList) {
      if (!job.data) {
        sails.log.warn(
          `EnrichmentQueueService: job ${job.id} has no data, skipping`
        );
        // eslint-disable-next-line no-continue
        continue;
      }
      const { entityId, entityType, traceId } = job.data;

      const tid = traceId || 'enrichment';
      // eslint-disable-next-line no-await-in-loop
      await logger.run(tid, async () => {
        const startTime = Date.now();
        try {
          if (entityType === 'entrance') {
            await module.exports.processEntrance(entityId);
          } else if (entityType === 'organization') {
            await module.exports.processOrganization(entityId);
          } else if (entityType === 'point') {
            await module.exports.processPoint(entityId);
          } else {
            sails.log.warn(
              `EnrichmentQueueService: unknown entityType "${entityType}" for job ${job.id}`
            );
          }
        } catch (err) {
          if (
            err.statusCode === 429 ||
            TRANSIENT_ERROR_CODES.includes(err.code)
          ) {
            throw err;
          }
          sails.log.error(
            `EnrichmentQueueService: permanent failure for ${entityType} ${entityId} (${Date.now() - startTime}ms):`,
            err
          );
          return;
        }
        sails.log.info(
          `Enrichment job done: ${entityType} ${entityId} ${Date.now() - startTime}ms`
        );
      });
    }
  },

  /**
   * Process an entrance enrichment job.
   * @param {number} entranceId
   */
  async processEntrance(entranceId) {
    sails.log.info(`Enrichment job started: entrance ${entranceId}`);
    const entrance = await TEntrance.findOne({ id: entranceId });
    if (!entrance || entrance.isDeleted) {
      sails.log.info(
        `Enrichment job skipped: entrance ${entranceId} (not found or deleted)`
      );
      return;
    }

    const address = await sails.services.geocodingservice.reverse(
      entrance.latitude,
      entrance.longitude
    );
    if (!address) {
      sails.log.info(
        `Enrichment job completed: entrance ${entranceId} (no address from Nominatim)`
      );
      return;
    }

    // Wrap in a transaction so SET LOCAL scopes the flag to this update only.
    // The histo_update_entrance trigger reads app.is_enrichment and marks the
    // resulting h_entrance row, allowing the API to flag it for the front-end.
    await sails.getDatastore().transaction(async (db) => {
      await sails
        .getDatastore()
        .sendNativeQuery("SET LOCAL app.is_enrichment = 'true';")
        .usingConnection(db);
      await TEntrance.update({ id: entranceId })
        .set({
          region: address.region,
          county: address.county,
          city: address.city,
          iso_3166_2: address.iso_3166_2,
        })
        .usingConnection(db);
    });
    sails.log.info(
      `Enrichment job completed: entrance ${entranceId} (region=${address.region}, iso_3166_2=${address.iso_3166_2})`
    );
  },

  /**
   * Process an organization enrichment job.
   * @param {number} organizationId
   */
  async processOrganization(organizationId) {
    sails.log.info(`Enrichment job started: organization ${organizationId}`);
    const org = await TGrotto.findOne({ id: organizationId });
    if (!org || org.isDeleted) {
      sails.log.info(
        `Enrichment job skipped: organization ${organizationId} (not found or deleted)`
      );
      return;
    }

    if (!org.latitude || !org.longitude) {
      sails.log.info(
        `Enrichment job skipped: organization ${organizationId} (no coordinates)`
      );
      return;
    }

    const address = await sails.services.geocodingservice.reverse(
      org.latitude,
      org.longitude
    );
    if (!address) {
      sails.log.info(
        `Enrichment job completed: organization ${organizationId} (no address from Nominatim)`
      );
      return;
    }

    await TGrotto.updateOne({ id: organizationId }).set({
      iso_3166_2: address.iso_3166_2,
    });
    sails.log.info(
      `Enrichment job completed: organization ${organizationId} (iso_3166_2=${address.iso_3166_2})`
    );
  },

  /**
   * Process a point enrichment job: resolve the administrative area of the
   * point from its own coordinates (#1961).
   *
   * The area is written only if the coordinates are still the ones that were
   * geocoded: a point moved while Nominatim answered keeps the area cleared by
   * its update, and the job its update enqueued resolves the new one.
   * A country code unknown to t_country is stored as null. Nominatim is asked
   * for village-level detail, so that the municipality of a rural point is
   * resolved.
   *
   * @param {number} pointId
   */
  async processPoint(pointId) {
    sails.log.info(`Enrichment job started: point ${pointId}`);
    const point = await TPoint.findOne({ id: pointId });
    if (!point || point.isDeleted) {
      sails.log.info(
        `Enrichment job skipped: point ${pointId} (not found or deleted)`
      );
      return;
    }
    if (point.latitude === null || point.longitude === null) {
      sails.log.info(
        `Enrichment job skipped: point ${pointId} (no coordinates)`
      );
      return;
    }

    const address = await sails.services.geocodingservice.reverse(
      point.latitude,
      point.longitude,
      { zoom: POINT_REVERSE_ZOOM }
    );
    if (!address) {
      sails.log.info(
        `Enrichment job completed: point ${pointId} (no address from Nominatim)`
      );
      return;
    }

    const country =
      address.id_country && (await TCountry.findOne({ id: address.id_country }))
        ? address.id_country
        : null;
    const updated = await TPoint.update({
      id: pointId,
      latitude: point.latitude,
      longitude: point.longitude,
    })
      .set({
        country,
        region: address.region,
        county: address.county,
        city: address.city,
        iso_3166_2: address.iso_3166_2,
      })
      .fetch();
    sails.log.info(
      updated.length === 0
        ? `Enrichment job completed: point ${pointId} (moved meanwhile, not written)`
        : `Enrichment job completed: point ${pointId} (country=${country}, iso_3166_2=${address.iso_3166_2})`
    );
  },
};
