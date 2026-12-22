const { parseArgs } = require('node:util');
const run = require('./run-thumbnail-backfill');

const { values } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    type: { type: 'string' },
    ids: { type: 'string' },
    'after-id': { type: 'string' },
    limit: { type: 'string' },
    force: { type: 'boolean', default: false },
  },
});
function positive(value) {
  if (
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < 1
  )
    throw new Error('Expected a positive integer');
  return Number(value);
}
const ids = values.ids?.split(',').map(positive);
if (values.type !== undefined && !['pdf', 'video'].includes(values.type))
  throw new Error('--type expects pdf or video');
if (values.force && !ids) throw new Error('--force requires explicit --ids');
run('mediathumbnailqueueservice', 'Media', {
  ids,
  type: values.type,
  dryRun: values['dry-run'],
  force: values.force,
  afterId: values['after-id'] === undefined ? 0 : positive(values['after-id']),
  limit: values.limit === undefined ? Infinity : positive(values.limit),
});
