/**
 * Read a string request parameter, optionally constrained to a pattern.
 *
 * The query-string and body parsers turn `name[key]=value` into an object and
 * `name[]=value` into an array, so `req.param(name)` is not always a string.
 * Use this helper wherever the value is used as lookup criteria.
 *
 * Returns `{ value }` on success (`value` is `undefined` when the parameter is
 * absent, null or empty) or `{ error }` holding a structured 400 body when the
 * value is not a string or does not match `pattern`:
 *
 *   const token = readStringParam(req, 'token', {
 *     pattern: AuthService.ACTIVATION_CODE_PATTERN,
 *     description: 'a 64-character hexadecimal string',
 *   });
 *   if (token.error) return res.badRequest(token.error);
 *
 * The rejected value is not echoed in the error: the parameters this helper
 * guards are usually codes or tokens.
 *
 * @param {object} req Sails request
 * @param {string} name parameter name, as read by `req.param(name)`
 * @param {object} [options]
 * @param {RegExp} [options.pattern] anchored pattern the string must match
 *   (no `g` or `y` flag)
 * @param {string} [options.description] what a valid value is, for the error
 *   message (defaults to "a string")
 * @returns {{ value: string | undefined } | { error: object }}
 */
const readStringParam = (
  req,
  name,
  { pattern, description = 'a string' } = {}
) => {
  const raw = req.param(name);
  if (raw === undefined || raw === null || raw === '') {
    return { value: undefined };
  }
  if (typeof raw === 'string' && (!pattern || pattern.test(raw))) {
    return { value: raw };
  }
  return {
    error: sails.helpers.formatStructuredError(
      req,
      `${name} must be ${description}.`,
      'E_BAD_REQUEST',
      { field: name }
    ),
  };
};

module.exports = readStringParam;
