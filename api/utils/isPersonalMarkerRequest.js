module.exports = ({ path }) =>
  /^\/api\/v1\/account\/personal-markers(?:\/|$)/i.test(path);
