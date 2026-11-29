/**
 * Escapes the characters that `LIKE` and `ILIKE` treat as wildcards (`%`, `_`) and
 * the escape character itself (`\`), so a user term is matched literally.
 *
 * @param {string|number} value - Term typed by the caller
 * @returns {string} Term safe to place inside `'%' || term || '%'`
 */
module.exports = (value) => String(value).replace(/[\\%_]/g, '\\$&');
