const should = require('should');
const { parseResyncArgs } = require('../../../api/dbSync/resyncArgs');

const VALID = ['massifs', 'entrances', 'caves', 'documents'];
const parse = (argv) => parseResyncArgs(argv, VALID);

describe('resyncArgs', () => {
  describe('parseResyncArgs()', () => {
    it('rebuilds every collection without arguments', () => {
      should(parse([])).eql({
        reconcileOnly: false,
        withExport: false,
        collections: undefined,
      });
    });

    it('reads --reconcile and --export', () => {
      should(parse(['--reconcile', '--export'])).eql({
        reconcileOnly: true,
        withExport: true,
        collections: undefined,
      });
    });

    it('reads a comma-separated list after --only', () => {
      should(parse(['--only', 'entrances,caves']).collections).eql([
        'entrances',
        'caves',
      ]);
    });

    it('reads the --only=<list> form next to the other options', () => {
      should(parse(['--reconcile', '--only=documents', '--export'])).eql({
        reconcileOnly: true,
        withExport: true,
        collections: ['documents'],
      });
    });

    it('collects every occurrence of a repeated --only', () => {
      should(
        parse(['--only', 'entrances', '--only', 'caves,massifs']).collections
      ).eql(['entrances', 'caves', 'massifs']);
    });

    it('ignores spaces, empty items and duplicates within one value', () => {
      should(parse(['--only', ' caves, ,caves,massifs ']).collections).eql([
        'caves',
        'massifs',
      ]);
    });

    it('rejects a list split by an unquoted space after a comma', () => {
      // The shell passes `--only entrances, caves` as three arguments
      should(() => parse(['--only', 'entrances,', 'caves'])).throw(
        /Unexpected argument 'caves'/
      );
    });

    it('rejects a misspelled option instead of rebuilding everything', () => {
      should(() => parse(['--olny', 'entrances'])).throw(
        /Unknown option '--olny'/
      );
      should(() => parse(['--Only', 'entrances'])).throw(
        /Unknown option '--Only'/
      );
      should(() => parse(['--reconcil'])).throw(/Unknown option '--reconcil'/);
      should(() => parse(['--olny', 'entrances'])).throw(
        /Collections: massifs, entrances, caves, documents$/
      );
    });

    it('rejects --only without a value, listing the valid collections', () => {
      const listed = /Collections: massifs, entrances, caves, documents$/;
      should(() => parse(['--only'])).throw(/argument missing/);
      should(() => parse(['--only'])).throw(listed);
      should(() => parse(['--only', '--reconcile'])).throw(/ambiguous/);
      should(() => parse(['--only', '--reconcile'])).throw(listed);
      should(() => parse(['--only='])).throw(
        '--only needs at least one collection: massifs, entrances, caves, documents'
      );
    });

    it('rejects an unknown collection, listing the valid ones', () => {
      should(() => parse(['--only', 'entrances,entrance'])).throw(
        'Unknown search collection entrance (expected one of massifs, entrances, caves, documents)'
      );
    });
  });
});
