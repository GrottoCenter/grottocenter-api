const isScalar = (value) =>
  ['string', 'number', 'boolean'].includes(typeof value);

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
    if (Array.isArray(value)) {
      const invalidIndex = value.findIndex(
        (item) =>
          !isScalar(item) &&
          !(
            allowOpenDataQualityBounds &&
            field === 'dataQuality' &&
            item === null
          )
      );
      if (invalidIndex !== -1) {
        return invalidFilter(
          req,
          `filter.${field}[${invalidIndex}]`,
          'a string, number, or boolean'
        );
      }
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
