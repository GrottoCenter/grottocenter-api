const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const should = require('should');
const sinon = require('sinon');
const sharp = require('sharp');
const { cubeGlb } = require('../../helpers/glbModels');

const GLB_FORMAT_ID = 104;

const spawnFailure = (error) => {
  const child = new EventEmitter();
  process.nextTick(() => child.emit('error', error));
  return child;
};

describe('GlbProcessingQueueService', () => {
  let GlbProcessingQueueService;
  let FileService;
  let originalBoss;
  let originalCredentials;

  before(() => {
    /* eslint-disable global-require */
    GlbProcessingQueueService = require('../../../api/services/GlbProcessingQueueService');
    /* eslint-enable global-require */
    // The instance the job calls: the module required here is not it
    FileService = sails.services.fileservice;
    originalBoss = sails.enrichmentBoss;
    originalCredentials = FileService.getCredentialsForTest();
  });

  afterEach(() => {
    sails.enrichmentBoss = originalBoss;
    FileService.setCredentialsForTest(originalCredentials);
    sinon.restore();
  });

  describe('start()', () => {
    it('creates the queue and registers its worker', async () => {
      const boss = {
        createQueue: sinon.stub().resolves(),
        work: sinon.stub().resolves('worker-id'),
      };
      sails.enrichmentBoss = boss;

      await GlbProcessingQueueService.start();

      should(boss.createQueue.calledOnce).be.true();
      const [queueName, queueOptions] = boss.createQueue.firstCall.args;
      should(queueName).equal('glb-thumbnail');
      should(queueOptions).have.properties({ retryLimit: 2 });
      // Longer than the render worker timeout, with room for the transfers
      should(queueOptions.expireInSeconds).be.aboveOrEqual(5 * 60);
      should(boss.work.calledOnce).be.true();
      should(boss.work.firstCall.args).eql([
        'glb-thumbnail',
        GlbProcessingQueueService.processJob,
      ]);
      should(boss.createQueue.calledBefore(boss.work)).be.true();
    });

    it('does nothing when pg-boss is not available', async () => {
      sails.enrichmentBoss = null;
      await should(GlbProcessingQueueService.start()).be.fulfilled();
    });

    it('keeps the queue available for producers when the renderer probe fails', async () => {
      const boss = {
        createQueue: sinon.stub().resolves(),
        work: sinon.stub().resolves(),
      };
      sails.enrichmentBoss = boss;
      const error = Object.assign(new Error('spawn failed'), {
        code: 'ENOENT',
      });
      sinon.stub(childProcess, 'spawn').callsFake(() => spawnFailure(error));

      await assert.rejects(
        GlbProcessingQueueService.start(),
        (failure) => failure === error
      );
      should(boss.createQueue.calledOnce).be.true();
      should(boss.work.called).be.false();
    });
  });

  describe('enqueue()', () => {
    it('sends one job per file', async () => {
      const boss = { upsert: sinon.stub().resolves({ inserted: 1 }) };
      sails.enrichmentBoss = boss;

      await GlbProcessingQueueService.enqueue(42);

      should(boss.upsert.calledOnce).be.true();
      should(boss.upsert.firstCall.args).eql([
        'glb-thumbnail',
        { fileId: 42 },
        { singletonKey: 'file-42', priority: 0 },
      ]);
    });

    it('keeps backfill upserts separate from a pending upload for the same file', async () => {
      const boss = { upsert: sinon.stub().resolves({ inserted: 1 }) };
      await GlbProcessingQueueService.enqueue(42, { boss });
      await GlbProcessingQueueService.enqueue(42, { boss, backfill: true });

      should(boss.upsert.args.map(([, , options]) => options)).eql([
        { singletonKey: 'file-42', priority: 0 },
        { singletonKey: 'file-42-backfill', priority: -1 },
      ]);
    });

    it('does nothing when pg-boss is not available', async () => {
      sails.enrichmentBoss = null;
      await should(GlbProcessingQueueService.enqueue(42)).be.fulfilled();
    });
  });

  describe('processJob()', () => {
    it('processes the file of each job and skips jobs without one', async () => {
      const processFile = sinon
        .stub(GlbProcessingQueueService, 'processFile')
        .resolves();
      sinon.stub(sails.log, 'warn');

      await GlbProcessingQueueService.processJob([
        { id: 'a', data: { fileId: 1 } },
        { id: 'b' },
        { id: 'c', data: { fileId: 3 } },
      ]);

      should(processFile.args).eql([
        [1, undefined],
        [3, undefined],
      ]);
    });

    it('rethrows a file failure so pg-boss retries the job', async () => {
      sinon
        .stub(GlbProcessingQueueService, 'processFile')
        .rejects(new Error('storage down'));
      await should(
        GlbProcessingQueueService.processJob([{ id: 'a', data: { fileId: 1 } }])
      ).be.rejectedWith('storage down');
    });
  });

  describe('processFile()', () => {
    let file;
    let blobs;
    let downloadToBuffer;
    let uploadData;
    let deleteIfExists;
    let getProperties;

    beforeEach(async () => {
      file = await TFile.create({
        dateInscription: new Date(),
        fileName: 'cave-scan.glb',
        document: 1,
        fileFormat: GLB_FORMAT_ID,
        path: '123-cave-scan.glb',
        isValidated: true,
      }).fetch();

      blobs = { '123-cave-scan.glb': Buffer.from(await cubeGlb()) };
      downloadToBuffer = sinon.stub().callsFake(async function download() {
        if (!(this.path in blobs)) throw new Error('BlobNotFound');
        return blobs[this.path];
      });
      uploadData = sinon.stub().resolves();
      deleteIfExists = sinon.stub().resolves();
      getProperties = sinon.stub().callsFake(async () => ({
        contentLength: blobs[file.path]?.length ?? 4,
        etag: 'test',
      }));
      FileService.setCredentialsForTest({
        documentsBlobClient: {
          getBlockBlobClient: (blobPath) => ({
            path: blobPath,
            downloadToBuffer,
            getProperties,
            deleteIfExists: () => deleteIfExists(blobPath),
            delete: () => delete blobs[blobPath],
            uploadData: (buffer, options) => uploadData(blobPath, options),
          }),
        },
      });
    });

    afterEach(async () => {
      await TFile.destroyOne(file.id);
    });

    it('renders the model and stores its three thumbnails', async function renders() {
      this.timeout(20000);
      await GlbProcessingQueueService.processFile(file.id);

      const updated = await TFile.findOne(file.id);
      should(updated).have.properties({
        modelPreviewPath: file.path,
        thumbnailSmall: 'thumbnails/small/123-cave-scan.webp',
        thumbnailMedium: 'thumbnails/medium/123-cave-scan.webp',
        thumbnailLarge: 'thumbnails/large/123-cave-scan.webp',
      });
      should(uploadData.args.map(([blobPath]) => blobPath).sort()).eql([
        'thumbnails/large/123-cave-scan.webp',
        'thumbnails/medium/123-cave-scan.webp',
        'thumbnails/small/123-cave-scan.webp',
      ]);
      uploadData.args.forEach(([, options]) =>
        should(options.blobHTTPHeaders.blobContentType).equal('image/webp')
      );
    });

    it('gives up without error when the model cannot be rendered', async () => {
      blobs['123-cave-scan.glb'] = Buffer.from('not a model');
      sinon.stub(sails.log, 'error');

      await GlbProcessingQueueService.processFile(file.id);

      const updated = await TFile.findOne(file.id);
      should(updated.thumbnailSmall).be.null();
      should(updated.thumbnailMedium).be.null();
      should(updated.thumbnailLarge).be.null();
      should(uploadData.called).be.false();
      should(updated.modelPreviewPath).be.null();
    });

    ['poster', 'preview'].forEach((operation, index) => {
      it(`retries a GLB job after an EMFILE launching the ${operation}`, async () => {
        const error = Object.assign(new Error('spawn failed'), {
          code: 'EMFILE',
        });
        const spawn = sinon.stub(childProcess, 'spawn').callThrough();
        spawn.onCall(index).callsFake(() => spawnFailure(error));
        const jobs = [{ id: 'glb-job', data: { fileId: file.id } }];

        await assert.rejects(
          GlbProcessingQueueService.processJob(jobs),
          (failure) => {
            assert.equal(failure.cause, error);
            return true;
          }
        );
        const incomplete = await TFile.findOne(file.id);
        should(incomplete.thumbnailSmall).equal(
          index === 0 ? null : 'thumbnails/small/123-cave-scan.webp'
        );
        should(incomplete.modelPreviewPath).equal(
          index === 0 ? file.path : null
        );
        should(spawn.callCount).equal(2);

        await GlbProcessingQueueService.processJob(jobs);
        const complete = await TFile.findOne(file.id);
        should(complete.thumbnailSmall).equal(
          'thumbnails/small/123-cave-scan.webp'
        );
        should(complete.modelPreviewPath).equal(file.path);
        should(spawn.callCount).equal(3);
      }).timeout(20000);
    });

    it('does nothing for a file that no longer exists', async () => {
      sinon.stub(sails.log, 'info');
      await GlbProcessingQueueService.processFile(file.id + 1000000);
      should(downloadToBuffer.called).be.false();
    });

    it('throws when the model cannot be downloaded', async () => {
      delete blobs['123-cave-scan.glb'];
      await should(
        GlbProcessingQueueService.processFile(file.id)
      ).be.rejectedWith('BlobNotFound');
    });

    it('throws when the thumbnails cannot be uploaded', async function uploadFails() {
      this.timeout(20000);
      uploadData.rejects(new Error('upload failed'));
      sinon.stub(sails.log, 'error');

      await should(
        GlbProcessingQueueService.processFile(file.id)
      ).be.rejectedWith(/Thumbnail upload failed/);

      const updated = await TFile.findOne(file.id);
      should(updated.thumbnailSmall).be.null();
      should(updated.modelPreviewPath).equal(file.path);
    });

    const withPoster = () =>
      TFile.updateOne(file.id).set({
        thumbnailSmall: 's.webp',
        thumbnailMedium: 'm.webp',
        thumbnailLarge: 'l.webp',
      });

    const largeTexture = async () => {
      const texturePng = await sharp({
        create: { width: 1600, height: 400, channels: 3, background: 'blue' },
      })
        .png()
        .toBuffer();
      blobs[file.path] = Buffer.from(await cubeGlb({ texturePng }));
    };

    it('does not download an oversized source', async () => {
      getProperties.resolves({ contentLength: 101 * 1024 ** 2 });
      await GlbProcessingQueueService.processFile(file.id);
      should(downloadToBuffer.called).be.false();
      should(uploadData.called).be.false();
    });

    it('stores the GLB with its MIME type, skips completed jobs and cleans up on delete', async () => {
      await largeTexture();
      await withPoster();
      await GlbProcessingQueueService.processFile(file.id);
      const updated = await TFile.findOne(file.id);
      should(updated.modelPreviewPath).startWith(
        `model-previews/v1/${file.id}-`
      );
      should(uploadData.firstCall.args).eql([
        updated.modelPreviewPath,
        { blobHTTPHeaders: { blobContentType: 'model/gltf-binary' } },
      ]);
      await GlbProcessingQueueService.processFile(file.id);
      should(uploadData.calledOnce).be.true();
      should(downloadToBuffer.calledOnce).be.true();
      await FileService.document.deleteModelPreview(file.path, file.path);
      should(deleteIfExists.called).be.false();
      await FileService.document.delete(updated);
      should(blobs[file.path]).be.undefined();
      should(deleteIfExists.firstCall.args).eql([updated.modelPreviewPath]);
    }).timeout(20000);

    it('keeps the poster when interactive processing rejects a compressed model', async () => {
      blobs[file.path] = Buffer.from(await cubeGlb({ draco: true }));
      await GlbProcessingQueueService.processFile(file.id);
      const updated = await TFile.findOne(file.id);
      should(updated.thumbnailLarge).be.ok();
      should(updated.modelPreviewPath).be.null();
    }).timeout(20000);

    it('keeps the poster on preview storage failure and retries only the missing preview', async () => {
      await largeTexture();
      uploadData.onCall(3).rejects(new Error('preview storage unavailable'));
      await should(
        GlbProcessingQueueService.processFile(file.id)
      ).be.rejectedWith(/preview storage/);
      const first = await TFile.findOne(file.id);
      should(first.thumbnailLarge).be.ok();
      should(first.modelPreviewPath).be.null();
      await GlbProcessingQueueService.processFile(file.id);
      should((await TFile.findOne(file.id)).modelPreviewPath).be.ok();
      should(uploadData.callCount).equal(5);
    }).timeout(20000);

    ['delete', 'replace', 'publish concurrently'].forEach((action) => {
      it(`discards the losing upload when another request intervenes: ${action}`, async () => {
        await withPoster();
        await largeTexture();
        const winner = `model-previews/v1/${file.id}-abcd.glb`;
        uploadData.callsFake(async () => {
          if (action === 'delete') await TFile.destroyOne(file.id);
          else
            await TFile.updateOne(file.id).set(
              action === 'replace'
                ? { path: 'new.glb' }
                : { modelPreviewPath: winner }
            );
        });
        await GlbProcessingQueueService.processFile(file.id);
        should(deleteIfExists.args).eql([[uploadData.firstCall.args[0]]]);
        const updated = await TFile.findOne(file.id);
        if (action === 'delete') should(updated).be.undefined();
        else
          should(updated.modelPreviewPath).equal(
            action === 'replace' ? null : winner
          );
      }).timeout(15000);
    });

    it('keeps a published preview on failed regeneration and retires it only after a successful swap', async () => {
      await largeTexture();
      await withPoster();
      const previous = `model-previews/v1/${file.id}-abcd.glb`;
      await TFile.updateOne(file.id).set({ modelPreviewPath: previous });
      uploadData.onFirstCall().rejects(new Error('storage unavailable'));
      await should(
        GlbProcessingQueueService.processFile(file.id, previous)
      ).be.rejectedWith(/storage/);
      should((await TFile.findOne(file.id)).modelPreviewPath).equal(previous);
      should(deleteIfExists.called).be.false();
      await GlbProcessingQueueService.processFile(file.id, previous);
      should(deleteIfExists.args).eql([[previous]]);
      await GlbProcessingQueueService.processFile(file.id, previous);
      should(uploadData.callCount).equal(2);
    }).timeout(20000);

    it('backfills targeted files at low priority, respecting dry runs, versions and moderation', async () => {
      const boss = { upsert: sinon.stub().resolves({ inserted: 1 }) };
      const options = { boss, ids: [file.id] };
      const run = (extra) =>
        GlbProcessingQueueService.backfill({ ...options, ...extra });
      should(await run({ dryRun: true })).eql({
        eligible: 1,
        skipped: 0,
        enqueued: 0,
      });
      should(boss.upsert.called).be.false();
      should((await run()).enqueued).equal(1);
      should(boss.upsert.firstCall.args).eql([
        'glb-thumbnail',
        { fileId: file.id },
        { singletonKey: `file-${file.id}-backfill`, priority: -1 },
      ]);
      await TFile.updateOne(file.id).set({ modelPreviewPath: file.path });
      should((await run()).skipped).equal(1);
      should((await run({ force: true })).enqueued).equal(1);
      should(boss.upsert.lastCall.args[1].replacePath).equal(file.path);
      should(boss.upsert.lastCall.args[2]).eql({
        singletonKey: `file-${file.id}-replace`,
        priority: -1,
      });
      await TFile.updateOne(file.id).set({ isValidated: false });
      should((await run({ force: true })).eligible).equal(0);
    });
  });
});
