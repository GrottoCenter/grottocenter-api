/* eslint-disable no-console */
// Run after the API has registered its worker (no workers started here).
// node scripts/backfill-glb-previews.js --dry-run
// node scripts/backfill-glb-previews.js --ids 14680,14831
// node scripts/backfill-glb-previews.js [--force]
const { parseArgs } = require('node:util');
const sailsApp = require('sails');
const { PgBoss } = require('pg-boss');

const {
  values: { ids: rawIds, 'dry-run': dryRun, force },
} = parseArgs({
  options: {
    ids: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
  },
});
const ids = rawIds?.split(',').map(Number);
if (ids && ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
  console.error('--ids expects comma-separated positive file ids.');
  process.exit(1);
}

// Same datastore handling as scripts/bot-surface-run.js: the Azure variables
const loadConfig = {
  hooks: { views: false, sockets: false, http: false, pubsub: false },
  // Nothing of the application's startup is needed, and it would start every
  // queue worker in this process
  bootstrap: (done) => done(),
  models: { migrate: 'safe' },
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
    default: {
      url: process.env.DATABASE_URL,
      ssl:
        new URL(process.env.DATABASE_URL).searchParams.get('sslmode') !==
        'disable',
    },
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
    const stats = await sails.services.glbprocessingqueueservice.backfill({
      boss,
      ids,
      dryRun,
      force,
    });
    console.log(dryRun ? 'GLB dry run' : 'GLB backfill', stats);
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
