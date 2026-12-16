/**
 * Returns true if the value is a positive integer within PostgreSQL's
 * 32-bit signed integer range (1–2147483647).
 *
 * Suitable for validating parsed JSON bodies where the value must be a
 * number. Use `parseId` to also accept decimal strings from route params.
 *
 * @param {*} val
 * @returns {boolean}
 */
const MAX_PG_INTEGER = 2147483647;

const isValidId = (val) =>
  typeof val === 'number' &&
  Number.isInteger(val) &&
  val >= 1 &&
  val <= MAX_PG_INTEGER;

module.exports = isValidId;
