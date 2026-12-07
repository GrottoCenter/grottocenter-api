/* eslint-disable no-console */
/**
 * Backfill of the administrative area of the points (#1961).
 *
 * The columns t_point.id_country, region, county, city and iso_3166_2 start
 * empty (sql/9_51_2026_12_07_point_administrative_area.sql), and the API only
 * requests them when a point is created, moved, updated or restored. This
 * script puts one reverse-geocoding job in the pg-boss enrichment queue for
 * every non-deleted point that has coordinates but no area yet.
 *
 * - Idempotent: a point already resolved is not selected again, and a point
 *   that already has a job waiting does not get a second one (the job is
 *   upserted by singletonKey, see EnrichmentQueueService.enqueue()), even
 *   when the script runs again before the first run's jobs are done. Run it
 *   again to retry the points Nominatim did not answer.
 * - Rate-limited: the script sends nothing to Nominatim. A running API
 *   instance started with the same configuration takes the jobs, one at a
 *   time, after the jobs of user edits (lower priority), as for every other
 *   enrichment.
 *
 * Designed to be run via SSH on the Azure Web App where the environment
 * variables are already set, after the migration and the deployment.
 *
 * Usage:
 *   node scripts/backfill-point-administrative-area.js            # enqueue
 *   node scripts/backfill-point-administrative-area.js --dry-run  # count only
 *   node scripts/backfill-point-administrative-area.js --limit 500
 *
 * Follow the progress with:
 *   SELECT count(*) FROM t_point
 *    WHERE NOT is_deleted AND latitude IS NOT NULL AND id_country IS NULL;
 *
 * Exit code: 0 done, 1 failed or invalid arguments.
 */

const sailsApp = require('sails');
const { PgBoss } = require('pg-boss');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const limitIndex = args.indexOf('--limit');
const limit =
  limitIndex === -1 ? undefined : Number.parseInt(args[limitIndex + 1], 10);
if (limit !== undefined && !(limit > 0)) {
  console.error('--limit must be a positive integer.');
  process.exit(1);
}

// Same datastore handling as scripts/bot-surface-run.js: the Azure variables
const loadConfig = {
  hooks: { views: false, sockets: false, http: false },
  // Nothing of the application's startup is needed, and it would start every
  // queue worker in this process
  bootstrap: (done) => done(),
  log: { level: 'warn' },
};

const dbHost = process.env.sails_datastores__default__url;
const dbUser = process.env.sails_datastores__default__user;
const dbPass = process.env.sails_datastores__default__password;
const dbName = process.env.sails_datastores__default__database;

if (dbHost && dbUser && dbPass && dbName) {
  const dbPort = process.env.sails_datastores__default__port || 5432;
  loadConfig.datastores = {
    default: {
      url: `postgres://${dbUser}:${encodeURIComponent(dbPass)}@${dbHost}:${dbPort}/${dbName}`,
      ssl:
        process.env.sails_datastores__default__ssl__rejectUnauthorized ===
        'false'
          ? { rejectUnauthorized: false }
          : true,
    },
  };
} else if (process.env.DATABASE_URL) {
  loadConfig.datastores = {
    default: { url: process.env.DATABASE_URL, ssl: true },
  };
}

sailsApp.load(loadConfig, async (err) => {
  if (err) {
    console.error('Failed to load Sails:', err);
    process.exit(1);
  }

  let exitCode = 0;
  let boss;
  try {
    if (!dryRun) {
      boss = new PgBoss({
        connectionString:
          sails.services.enrichmentqueueservice.getConnectionString(),
        // As in EnrichmentQueueService: the application role cannot create schemas
        createSchema: false,
        supervise: false,
        schedule: false,
      });
      boss.on('error', (e) => console.error('pg-boss error:', e.message || e));
      await boss.start();
    }
    const { pointIds, enqueued } =
      await sails.services.pointservice.requestMissingAdministrativeAreas({
        boss,
        limit,
        dryRun,
      });
    console.log(
      dryRun
        ? `${pointIds.length} point(s) with coordinates but no administrative area. Nothing enqueued (--dry-run).`
        : `${pointIds.length} point(s) with coordinates but no administrative area; ${enqueued} job(s) enqueued, the others were already queued. A running API instance geocodes them one at a time.`
    );
  } catch (e) {
    console.error(`Failed: ${e.message}`);
    exitCode = 1;
  }

  try {
    if (boss) await boss.stop({ graceful: true, timeout: 10000 });
  } catch (e) {
    console.error('Could not stop pg-boss:', e.message);
  }
  sailsApp.lower(() => process.exit(exitCode));
});
