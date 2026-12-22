/**
 * Reads the `--only` option of scripts/resync-search.js: the search collections
 * to resync, comma-separated, as `--only entrances,caves` or
 * `--only=entrances,caves`.
 *
 * Returns null when the option is absent (every collection). Throws when it has
 * no value or names an unknown collection, so a typo never falls back to a
 * full resync.
 *
 * @param {string[]} argv the script's arguments (process.argv.slice(2))
 * @param {string[]} validNames the search collection names
 * @returns {string[]|null}
 */
function parseOnlyArg(argv, validNames) {
  const index = argv.findIndex(
    (a) => a === '--only' || a.startsWith('--only=')
  );
  if (index === -1) return null;

  const arg = argv[index];
  const value =
    arg === '--only' ? argv[index + 1] : arg.slice('--only='.length);
  const names = (value ?? '')
    .split(',')
    .map((n) => n.trim())
    .filter((n) => n.length > 0 && !n.startsWith('--'));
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
  return [...new Set(names)];
}

module.exports = { parseOnlyArg };
