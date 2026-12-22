const { parseArgs } = require('node:util');

const USAGE =
  'Usage: node scripts/resync-search.js [--reconcile] [--export] [--only <collection>[,<collection>…]]';

/**
 * Reads the arguments of scripts/resync-search.js, strictly: an unknown or
 * misspelled option, a stray argument (`--only entrances, caves` passes
 * `caves` on its own) or an unknown collection throws, so a typo never turns
 * into a full rebuild.
 *
 * `--only` takes comma-separated collection names and may be repeated
 * (`--only entrances --only caves`).
 *
 * @param {string[]} argv the script's arguments (process.argv.slice(2))
 * @param {string[]} validNames the search collection names
 * @returns {{ reconcileOnly: boolean, withExport: boolean,
 *   collections: string[]|undefined }} `collections` is undefined when
 *   `--only` is absent (every collection)
 */
function parseResyncArgs(argv, validNames) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        only: { type: 'string', multiple: true },
        reconcile: { type: 'boolean' },
        export: { type: 'boolean' },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (e) {
    throw new Error(
      `${e.message}\n${USAGE}\nCollections: ${validNames.join(', ')}`
    );
  }

  const result = {
    reconcileOnly: values.reconcile === true,
    withExport: values.export === true,
    collections: undefined,
  };
  if (!values.only) return result;

  const names = values.only
    .flatMap((value) => value.split(','))
    .map((n) => n.trim())
    .filter((n) => n.length > 0);
  if (names.length === 0) {
    throw new Error(
      `--only needs at least one collection: ${validNames.join(', ')}`
    );
  }

  const unknown = names.filter((n) => !validNames.includes(n));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown search collection ${unknown.join(', ')} (expected one of ${validNames.join(', ')})`
    );
  }
  result.collections = [...new Set(names)];
  return result;
}

module.exports = { parseResyncArgs };
