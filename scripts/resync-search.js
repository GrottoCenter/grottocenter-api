/* eslint-disable no-console */
/**
 * Manual Typesense search index resync script.
 *
 * Lifts the Sails app, runs the search sync (and makeDbExport with --export),
 * then exits. Designed to be run via SSH on the Azure Web App where env vars are
 * already set.
 *
 * By default, rebuilds every collection into a new one and switches the alias
 * (makeDbSync): needed after a schema change. It then reconciles in place,
 * which catches the writes made during the rebuild. With --reconcile, only
 * reconciles: the monthly job, run on demand.
 *
 * Usage:
 *   node scripts/resync-search.js               # Rebuild + reconcile
 *   node scripts/resync-search.js --reconcile   # Reconcile only
 *   node scripts/resync-search.js --export      # Also write the file export
 *   node scripts/resync-search.js --only entrances,caves
 *     # Rebuild + reconcile these collections only (combines with --reconcile;
 *     # repeatable: --only entrances --only caves)
 *
 * Any other argument stops the script before it starts. A collection whose
 * rebuild fails makes it exit 1, after the reconciliation and the export.
 */

const sailsApp = require('sails');
const { makeDbSync } = require('../api/dbSync/dbSync');
const { makeDbExport } = require('../api/dbSync/dbExport');
const { reconcile, COLLECTIONS } = require('../api/dbSync/reconcile');
const { parseResyncArgs } = require('../api/dbSync/resyncArgs');

// Checked before Sails lifts: a typo, in an option or a collection name, must
// not start a full rebuild
let args;
try {
  args = parseResyncArgs(process.argv.slice(2), COLLECTIONS);
} catch (e) {
  console.error(`[resync] ${e.message}`);
  process.exit(1);
}
const { reconcileOnly, withExport, collections } = args;

const loadConfig = { hooks: { views: false, sockets: false, http: false } };

// Build the datastore config from individual env vars set on Azure App Service.
// Sails' double-underscore env var overrides do not reliably override the
// hardcoded url in config/datastores.js, so we construct it explicitly.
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
  // Fallback: allow a full connection string via DATABASE_URL.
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
  try {
    sails.log.info(
      `[resync] Starting manual resync (reconcile only: ${reconcileOnly}, file export: ${withExport}, collections: ${
        collections?.join(', ') ?? 'all'
      })`
    );
    // A failed rebuild still reconciles the live collections (the other
    // rebuilt ones need it for the writes made meanwhile), then fails the run
    let rebuildError;
    if (!reconcileOnly) {
      await makeDbSync({ collections }).catch((e) => {
        // Logged now: a failing reconciliation would hide it
        sails.log.error('[resync] Rebuild failed, reconciling anyway:', e);
        rebuildError = e;
      });
    }
    await reconcile({ collections });
    // The export reads the database, not the index: a failed rebuild does not
    // make it wrong
    if (withExport) await makeDbExport();
    if (rebuildError) throw rebuildError;
  } catch (e) {
    sails.log.error('[resync] Failed:', e);
    exitCode = 1;
  }

  // The App Service Application Insights agent sends console output in
  // batches, every 15 s by default: exiting at once drops the last lines (the
  // final collections and the summary), which the operations workbook reads.
  // Keep the wait above that interval. No agent, nothing to wait for
  const flushWaitMs = process.env.APPLICATIONINSIGHTS_CONNECTION_STRING
    ? 20 * 1000
    : 0;
  sailsApp.lower(() => {
    if (flushWaitMs > 0) {
      sails.log.info(
        `[resync] Waiting ${flushWaitMs / 1000} s for the log agent to flush`
      );
    }
    setTimeout(() => process.exit(exitCode), flushWaitMs);
  });
});
