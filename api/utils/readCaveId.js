const parseId = require('./parseId');

module.exports = (req) => {
  const { id } = req.params;
  const value = parseId(id);
  if (value !== null) return { value };

  return {
    error: sails.helpers.formatStructuredError(
      req,
      `Invalid cave ID: ${id}`,
      'E_BAD_REQUEST',
      { field: 'id', value: id }
    ),
  };
};
