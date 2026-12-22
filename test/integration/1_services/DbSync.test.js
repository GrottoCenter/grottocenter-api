const should = require('should');
const sinon = require('sinon');
// Required at load time, together: dbSync is not a Sails service, and the
// copies Sails re-requires when it lifts are not the ones it holds
const FileService = require('../../../api/services/FileService');
const typesense = require('../../../config/typesense');
const {
  makeDbSync,
  ensureSearchDbIsPopulated,
} = require('../../../api/dbSync/dbSync');

describe('DbSync', () => {
  describe('makeDbSync()', () => {
    let uploadStub;
    let setMetadataStub;
    let createCollectionStub;
    let switchAliasStub;
    let importDocumentsStub;

    beforeEach(() => {
      uploadStub = sinon.stub(FileService.dbExport, 'upload');
      setMetadataStub = sinon.stub(FileService.dbExport, 'setMetadata');

      createCollectionStub = sinon
        .stub(typesense, 'createTimestampedCollection')
        .callsFake(async (schema) => `${schema.name}_test`);
      importDocumentsStub = sinon.stub(typesense, 'importDocuments').resolves();
      switchAliasStub = sinon
        .stub(typesense, 'switchCollectionAlias')
        .resolves();
    });

    afterEach(() => {
      sinon.restore();
    });

    it('rebuilds and switches the search collection of every entity', async () => {
      await makeDbSync();

      const names = [
        'massifs',
        'entrances',
        'caves',
        'documents',
        'organizations',
        'persons',
        'devices',
      ];
      should(createCollectionStub.getCalls().map((c) => c.args[0].name)).eql(
        names
      );
      should(switchAliasStub.getCalls().map((c) => c.args[0])).eql(names);
    });

    it('rebuilds only the listed collections, in the usual order', async () => {
      await makeDbSync({ collections: ['documents', 'entrances'] });

      should(createCollectionStub.getCalls().map((c) => c.args[0].name)).eql([
        'entrances',
        'documents',
      ]);
      should(switchAliasStub.getCalls().map((c) => c.args[0])).eql([
        'entrances',
        'documents',
      ]);
    });

    it('rebuilds nothing when a listed collection is unknown', async () => {
      await makeDbSync({
        collections: ['entrances', 'entrance'],
      }).should.be.rejectedWith(/Unknown search collection entrance \(/);

      should(createCollectionStub.called).be.false();
      should(importDocumentsStub.called).be.false();
      should(switchAliasStub.called).be.false();
    });

    it('imports the fixture rows into the timestamped collections', async () => {
      await makeDbSync();

      const imported = {};
      for (const call of importDocumentsStub.getCalls()) {
        const [collectionName, documents] = call.args;
        imported[collectionName] = (imported[collectionName] ?? []).concat(
          documents.map((d) => d.id)
        );
      }
      should(imported.entrances_test.sort((a, b) => a - b)).eql([
        1, 2, 3, 4, 5, 6, 7, 8, 999,
      ]);
    });

    it('no longer writes the file export', async () => {
      await makeDbSync();

      should(uploadStub.called).be.false();
      should(setMetadataStub.called).be.false();
    });

    it('keeps syncing the other collections when an import fails', async () => {
      importDocumentsStub.rejects(
        Object.assign(new Error('import failed'), { importResults: [] })
      );

      await makeDbSync().should.be.rejectedWith(/^Search DB sync failed for /);

      // Every collection with rows fails, none hangs, none is switched
      should(createCollectionStub.callCount).equal(7);
      should(switchAliasStub.called).be.false();
    });

    it('throws once done when one collection failed, naming it', async () => {
      importDocumentsStub
        .withArgs('caves_test')
        .rejects(
          Object.assign(new Error('import failed'), { importResults: [] })
        );

      await makeDbSync().should.be.rejectedWith(
        'Search DB sync failed for caves'
      );

      // The other collections were still rebuilt and switched
      should(switchAliasStub.getCalls().map((c) => c.args[0])).eql([
        'massifs',
        'entrances',
        'documents',
        'organizations',
        'persons',
        'devices',
      ]);
    });

    it('fails a single-collection rebuild that did not go through', async () => {
      importDocumentsStub.rejects(
        Object.assign(new Error('import failed'), { importResults: [] })
      );

      await makeDbSync({ collections: ['entrances'] }).should.be.rejectedWith(
        'Search DB sync failed for entrances'
      );
      should(switchAliasStub.called).be.false();
    });
  });

  describe('ensureSearchDbIsPopulated()', () => {
    afterEach(() => {
      sinon.restore();
    });

    it('logs a failed initial sync instead of leaving it unhandled', async () => {
      sinon.stub(typesense, 'isPopulated').resolves(false);
      sinon
        .stub(typesense, 'createTimestampedCollection')
        .rejects(new Error('Typesense unreachable'));
      const logged = new Promise((resolve) => {
        sinon.stub(sails.log, 'error').callsFake((message, err) => {
          if (message === '[dbSync] Initial search DB sync failed') {
            resolve(err);
          }
        });
      });

      // Does not wait for the sync: the API starts meanwhile
      await ensureSearchDbIsPopulated();

      const err = await logged;
      should(err.message).startWith('Search DB sync failed for ');
    });
  });
});
