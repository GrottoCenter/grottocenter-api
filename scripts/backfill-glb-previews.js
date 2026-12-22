/* eslint-disable no-console */
// Run after the API has registered its worker (no workers started here).
// node scripts/backfill-glb-previews.js --dry-run
// node scripts/backfill-glb-previews.js --ids 14680,14831
// node scripts/backfill-glb-previews.js [--force]
const { parseArgs } = require('node:util');
const run = require('./run-thumbnail-backfill');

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

run('glbprocessingqueueservice', 'GLB', { ids, dryRun, force });
