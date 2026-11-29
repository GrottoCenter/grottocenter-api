const isValidId = require('./isValidId');

/**
 * Reads a comma-separated list of ids (`1,2,3`) from a route parameter. Every id must
 * be a plain positive integer that fits a Postgres `integer` column, and the list can
 * hold at most `maxIds` ids.
 *
 * @param {string} raw - Raw route parameter
 * @param {number} maxIds - Largest number of ids accepted
 * @returns {{ ids: number[]|null, error: string|null }} `error` explains the first
 * problem found; `ids` is null then.
 */
module.exports = (raw, maxIds) => {
  const parts = String(raw)
    .split(',')
    .map((part) => part.trim());
  if (parts.length > maxIds) {
    return {
      ids: null,
      error: `Too many ids: at most ${maxIds} per request, got ${parts.length}`,
    };
  }
  const invalid = parts.find(
    (part) => !/^\d+$/.test(part) || !isValidId(Number(part))
  );
  if (invalid !== undefined) {
    return {
      ids: null,
      error: `Invalid id "${invalid}": expected positive integers up to 2147483647, separated by commas`,
    };
  }
  return { ids: parts.map(Number), error: null };
};
