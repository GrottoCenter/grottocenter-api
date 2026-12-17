const isScalar = (value) =>
  ['string', 'number', 'boolean'].includes(typeof value);

const isDataQualityBound = (value) => {
  if (value === null) return true;
  if (typeof value === 'number') return Number.isInteger(value);
  if (typeof value !== 'string') return false;
  const parsed = Number(value);
  // Non-numeric strings are omitted by the normalizer.
  return Number.isNaN(parsed) || Number.isInteger(parsed);
};

const invalidFilter = (req, field, expected) => ({
  error: sails.helpers.formatStructuredError(
    req,
    `${field} must be ${expected}.`,
    'E_BAD_REQUEST',
    { field }
  ),
});

module.exports = (req, { allowOpenDataQualityBounds = false } = {}) => {
  const filter = req.param('filter') ?? {};
  if (typeof filter !== 'object' || Array.isArray(filter)) {
    return invalidFilter(req, 'filter', 'an object keyed by search field');
  }

  for (const [field, value] of Object.entries(filter)) {
    const isDataQualityRange =
      allowOpenDataQualityBounds && field === 'dataQuality';
    if (Array.isArray(value)) {
      if (isDataQualityRange && value.length > 2) {
        return invalidFilter(
          req,
          'filter.dataQuality',
          'an array of at most two bounds'
        );
      }
      const invalidIndex = value.findIndex(
        (item) =>
          (isDataQualityRange && !isDataQualityBound(item)) ||
          (!isScalar(item) && !(isDataQualityRange && item === null))
      );
      if (invalidIndex !== -1) {
        return invalidFilter(
          req,
          `filter.${field}[${invalidIndex}]`,
          isDataQualityRange
            ? 'an integer, an integer string, or null'
            : 'a string, number, or boolean'
        );
      }
    } else if (isDataQualityRange && !isDataQualityBound(value)) {
      return invalidFilter(
        req,
        'filter.dataQuality',
        'an integer, an integer string, null, or an array of at most two bounds'
      );
    } else if (
      field === 'datePublication' &&
      value !== null &&
      typeof value !== 'string'
    ) {
      return invalidFilter(
        req,
        'filter.datePublication',
        'a string, null, or an array of strings, numbers, or booleans'
      );
    } else if (value !== null && !isScalar(value)) {
      return invalidFilter(
        req,
        `filter.${field}`,
        'a string, number, boolean, null, or an array of strings, numbers, or booleans'
      );
    }
  }

  return { filter };
};
