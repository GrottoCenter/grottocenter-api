/* eslint-disable no-console */
const sailsApp = require('sails');
const { PgBoss } = require('pg-boss');

// Azure datastore variables take precedence over DATABASE_URL, as in bot-surface-run.js.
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

module.exports = (service, label, options) => {
  const { dryRun } = options;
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
        boss.on('error', (e) =>
          console.error('pg-boss error:', e.message || e)
        );
        await boss.start();
      }
      const stats = await sails.services[service].backfill({
        boss,
        ...options,
      });
      console.log(label, dryRun ? 'dry run' : 'backfill', stats);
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
};
