const fc = require('fast-check');
const normalizeRoutePath = require('../../../api/utils/normalizeRoutePath');

const segment = fc.oneof(
  fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/),
  fc.constantFrom('.', '..', '')
);
const requestPath = fc
  .array(segment, { maxLength: 8 })
  .map((parts) => `/${parts.join('/')}`);

describe('normalizeRoutePath (property)', () => {
  it('is idempotent', () => {
    fc.assert(
      fc.property(requestPath, (p) => {
        const once = normalizeRoutePath(p);
        return normalizeRoutePath(once) === once;
      })
    );
  });

  it('ignores case and a trailing slash', () => {
    fc.assert(
      fc.property(requestPath, (p) => {
        const base = normalizeRoutePath(p);
        return (
          normalizeRoutePath(p.toUpperCase()) === base &&
          normalizeRoutePath(`${p}/`) === base
        );
      })
    );
  });

  it('always yields a rooted, lower-case path with no dot segment or trailing slash', () => {
    fc.assert(
      fc.property(requestPath, (p) => {
        const out = normalizeRoutePath(p);
        const parts = out.split('/').slice(1);
        return (
          out.startsWith('/') &&
          out === out.toLowerCase() &&
          (out === '/' || !out.endsWith('/')) &&
          !parts.includes('.') &&
          !parts.includes('..')
        );
      })
    );
  });
});
