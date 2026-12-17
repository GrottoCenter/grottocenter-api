const isValidId = require('./isValidId');

// Accept IDs supplied as decimal strings or as numbers.
module.exports = (value) => {
  const id =
    typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return isValidId(id) ? id : null;
};
