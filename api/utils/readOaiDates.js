// `YYYY-MM-DD`, or the OAI-PMH second granularity `YYYY-MM-DDThh:mm:ss[.fff]Z`
const OAI_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d+)?Z)?$/;

// Date.parse rolls `2025-02-31` over to March: compare the parts to catch it
const isRealDate = (value) => {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
};

/**
 * Reads the optional `from` and `until` query parameters of the list endpoints.
 * Each one must be a `YYYY-MM-DD` date or a UTC datetime, and a real date
 * (`2025-02-31` is rejected).
 *
 * @param {Object} query - `req.query`
 * @returns {{ error: string|null }} `error` is the message to answer a 400 with, or
 * null when both parameters are absent or valid
 */
module.exports = (query) => {
  const invalid = ['from', 'until'].find((name) => {
    const value = query[name];
    return (
      Boolean(value) &&
      (typeof value !== 'string' ||
        !OAI_DATE.test(value) ||
        !isRealDate(value) ||
        Number.isNaN(Date.parse(value)))
    );
  });
  return {
    error: invalid
      ? `Invalid ${invalid} date parameter. Expected format: YYYY-MM-DD, or YYYY-MM-DDThh:mm:ssZ`
      : null,
  };
};
