const isScalar = (value) =>
  value === null || ['string', 'number', 'boolean'].includes(typeof value);

const invalidFilter = (req, field, expected) => ({
  error: sails.helpers.formatStructuredError(
    req,
    `${field} must be ${expected}.`,
    'E_BAD_REQUEST',
    { field }
  ),
});

module.exports = (req) => {
  const filter = req.param('filter') ?? {};
  if (typeof filter !== 'object' || Array.isArray(filter)) {
    return invalidFilter(req, 'filter', 'an object keyed by search field');
  }

  const scalarTypes = 'a string, number, boolean, or null';
  for (const [field, value] of Object.entries(filter)) {
    if (Array.isArray(value)) {
      const invalidIndex = value.findIndex((item) => !isScalar(item));
      if (invalidIndex !== -1) {
        return invalidFilter(
          req,
          `filter.${field}[${invalidIndex}]`,
          scalarTypes
        );
      }
    } else if (!isScalar(value)) {
      return invalidFilter(
        req,
        `filter.${field}`,
        `${scalarTypes}, or an array of those values`
      );
    }
  }

  return { filter };
};
