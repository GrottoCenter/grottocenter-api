const should = require('should');
const { parseOnlyArg } = require('../../../api/dbSync/resyncArgs');

const VALID = ['massifs', 'entrances', 'caves', 'documents'];

describe('resyncArgs', () => {
  describe('parseOnlyArg()', () => {
    it('returns null without --only, so every collection is resynced', () => {
      should(parseOnlyArg([], VALID)).be.null();
      should(parseOnlyArg(['--reconcile', '--export'], VALID)).be.null();
    });

    it('reads a comma-separated list after --only', () => {
      should(parseOnlyArg(['--only', 'entrances,caves'], VALID)).eql([
        'entrances',
        'caves',
      ]);
    });

    it('reads the --only=<list> form next to other options', () => {
      should(
        parseOnlyArg(['--reconcile', '--only=documents', '--export'], VALID)
      ).eql(['documents']);
    });

    it('ignores spaces, empty items and duplicates', () => {
      should(parseOnlyArg(['--only', ' caves, ,caves,massifs '], VALID)).eql([
        'caves',
        'massifs',
      ]);
    });

    it('rejects --only without a value, listing the valid names', () => {
      should(() => parseOnlyArg(['--only'], VALID)).throw(
        '--only needs at least one collection: massifs, entrances, caves, documents'
      );
      should(() => parseOnlyArg(['--only', '--reconcile'], VALID)).throw(
        /--only needs at least one collection/
      );
      should(() => parseOnlyArg(['--only='], VALID)).throw(
        /--only needs at least one collection/
      );
    });

    it('rejects an unknown collection instead of resyncing everything', () => {
      should(() => parseOnlyArg(['--only', 'entrances,entrance'], VALID)).throw(
        'Unknown search collection entrance (expected one of massifs, entrances, caves, documents)'
      );
    });
  });
});
