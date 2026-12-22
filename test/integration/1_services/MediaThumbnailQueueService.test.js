const assert = require('node:assert/strict');
const sinon = require('sinon');
const should = require('should');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');
const sharp = require('sharp');

describe('MediaThumbnailQueueService', () => {
  let media;
  let queue;
  let storage;
  let original;
  let boss;
  let previousBoss;
  let doc;
  let file;
  let source;
  let upload;
  let remove;
  let blob;
  let flags;
  before(async () => {
    // Sails can evict the renderer after loading the worker. Stub the copy
    // the worker retained, even when other suites loaded it before lift.
    const worker =
      require.resolve('../../../api/services/MediaThumbnailQueueService');
    const renderer = require.resolve('../../../api/utils/media/render');
    media = require.cache[worker].children.find(
      (m) => m.id === renderer
    ).exports;
    queue = sails.services.mediathumbnailqueueservice;
    storage = sails.services.fileservice;
    original = storage.getCredentialsForTest();
    previousBoss = sails.enrichmentBoss;
    source = await fs.readFile(
      path.join(__dirname, '../../fixtures/media/multi.pdf')
    );
  });
  beforeEach(async () => {
    flags = [
      process.env.PDF_THUMBNAILS_ENABLED,
      process.env.VIDEO_THUMBNAILS_ENABLED,
    ];
    process.env.PDF_THUMBNAILS_ENABLED = 'true';
    process.env.VIDEO_THUMBNAILS_ENABLED = 'true';
    boss = {
      createQueue: sinon.stub().resolves(),
      work: sinon.stub().resolves(),
      upsert: sinon.stub().resolves({ inserted: 1 }),
    };
    sails.enrichmentBoss = boss;
    upload = sinon.stub().resolves();
    remove = sinon.stub().resolves();
    blob = {
      getProperties: sinon
        .stub()
        .resolves({ etag: 'one', contentLength: source.length }),
      download: sinon.stub().callsFake(async () => ({
        readableStreamBody: Readable.from([source]),
      })),
    };
    storage.setCredentialsForTest({
      documentsBlobClient: {
        getBlockBlobClient: (key) => ({
          ...blob,
          uploadData: (buffer, opt) => upload(key, buffer, opt),
          delete: () => remove(key),
        }),
      },
    });
    doc = await TDocument.create({
      author: 1,
      type: 1,
      license: 1,
      isValidated: false,
    }).fetch();
    file = await storage.document.create(
      { originalname: 'test.pdf', buffer: source },
      doc.id,
      true,
      false
    );
    upload.resetHistory();
  });
  afterEach(async () => {
    sinon.restore();
    sails.enrichmentBoss = previousBoss;
    storage.setCredentialsForTest(original);
    ['PDF_THUMBNAILS_ENABLED', 'VIDEO_THUMBNAILS_ENABLED'].forEach(
      (name, i) => {
        if (flags[i] === undefined) delete process.env[name];
        else process.env[name] = flags[i];
      }
    );
    await TFile.destroy({ document: doc.id });
    await TDocument.destroy({ id: doc.id });
  });
  const stubRender = () =>
    sinon
      .stub(media, 'render')
      .resolves({ small: Buffer.from('webp'), medium: Buffer.from('webp') });

  it('enqueues unvalidated attachments once and publishes WebPs before moderation', async () => {
    should(boss.upsert.calledOnce).be.true();
    should(boss.upsert.firstCall.args).eql([
      'media-thumbnail',
      { fileId: file.id },
      { singletonKey: `file-${file.id}`, priority: 0 },
    ]);
    should(file.thumbnailSmall).be.null();
    process.env.VIDEO_THUMBNAILS_ENABLED = 'false';
    await queue.start();
    should(boss.work.firstCall.args[1]).eql({
      batchSize: 1,
      localConcurrency: 1,
    });
    await boss.work.firstCall.args[2]([{ data: { fileId: file.id } }]);
    should(upload.callCount).equal(3);
    const saved = await TFile.findOne(file.id);
    should(saved.isValidated).be.false();
    should(saved.path).equal(file.path);
    should(saved.thumbnailSmall).startWith(
      `thumbnails/small/media/v1/${file.id}-`
    );
    should(blob.download.firstCall.args[2].conditions).eql({ ifMatch: 'one' });
    const [, buffer, options] = upload
      .getCalls()
      .find((c) => c.args[0] === saved.thumbnailSmall).args;
    should(options.blobHTTPHeaders.blobContentType).equal('image/webp');
    should(await sharp(buffer).metadata()).containDeep({
      format: 'webp',
      width: 480,
    });
    await queue.processFile(file.id);
    should(blob.download.calledOnce).be.true();
    await storage.document.delete(file);
    should(remove.callCount).equal(4);
    should(remove.calledWith(saved.thumbnailSmall)).be.true();
    await queue.processFile(file.id);
    should(blob.download.calledOnce).be.true();
  });

  it('never enqueues a rolled-back upload and tolerates a queue outage', async () => {
    boss.upsert.resetHistory();
    await should(
      sails.getDatastore().transaction(async (db) => {
        await storage.document.create(
          { originalname: 'clip.mp4', buffer: source },
          doc.id,
          true,
          true,
          db
        );
        throw new Error('rollback');
      })
    ).be.rejected();
    should(boss.upsert.called).be.false();
    boss.upsert.rejects(new Error('offline'));
    const clip = await storage.document.create(
      { originalname: 'clip.mp4', buffer: source },
      doc.id,
      true
    );
    should(boss.upsert.calledOnce).be.true();
    should(await TFile.findOne(clip.id)).containDeep({
      path: clip.path,
      thumbnailSmall: null,
    });
  });

  it('respects disabled formats, soft deletes and previously completed small posters', async () => {
    process.env.PDF_THUMBNAILS_ENABLED = 'false';
    await queue.processFile(file.id);
    process.env.PDF_THUMBNAILS_ENABLED = 'true';
    await TDocument.updateOne(doc.id).set({ isDeleted: true });
    await queue.processFile(file.id);
    await TDocument.updateOne(doc.id).set({ isDeleted: false });
    await TFile.updateOne(file.id).set({
      thumbnailSmall: 'thumbnails/small/existing.webp',
    });
    await queue.processFile(file.id);
    should(blob.getProperties.called).be.false();
  });

  it('excludes remote URLs from jobs and backfill', async () => {
    await TFile.updateOne(file.id).set({ path: 'https://example.org/a.pdf' });
    await queue.processFile(file.id);
    should(blob.getProperties.called).be.false();
    const stats = await queue.backfill({ ids: [file.id], dryRun: true });
    should(stats).containDeep({ eligible: 0, skipped: 1 });
  });

  it('skips an oversized original and retries incomplete downloads', async () => {
    blob.getProperties
      .onFirstCall()
      .resolves({ contentLength: media.MAX_SOURCE_BYTES + 1 });
    await queue.processFile(file.id);
    should(blob.download.called).be.false();
    blob.download.resolves({ readableStreamBody: Readable.from(['short']) });
    await should(queue.processFile(file.id)).be.rejectedWith(
      'Incomplete media download'
    );
    blob.download.resolves({
      readableStreamBody: Readable.from([source, source]),
    });
    await should(queue.processFile(file.id)).be.rejectedWith(
      'Media download exceeded declared size'
    );
    should(upload.called).be.false();
  });

  it('reports an unusable renderer before consuming jobs', async () => {
    sinon.stub(media, 'checkRenderers').rejects(new Error('missing ffmpeg'));
    await should(queue.start()).be.rejectedWith('missing ffmpeg');
    should(boss.work.called).be.false();
  });

  it('propagates spawn failures and render deadlines to pg-boss', async () => {
    const render = stubRender();
    const job = [{ data: { fileId: file.id } }];
    render.rejects(
      Object.assign(new Error('spawn failed'), { code: 'ENOENT' })
    );
    await should(queue.processJob(job)).be.rejectedWith({ code: 'ENOENT' });
    render.rejects(new DOMException('render deadline', 'TimeoutError'));
    await should(queue.processJob(job)).be.rejectedWith({
      name: 'TimeoutError',
    });
    should(upload.called).be.false();
  });

  it('warns about invalid media and removes the entire workspace without retrying', async () => {
    const warn = sinon.stub(sails.log, 'warn');
    const render = stubRender().rejects(
      new media.InvalidMediaError('protected')
    );
    await queue.processFile(file.id);
    should(warn.calledWithMatch(sinon.match.string, 'protected')).be.true();
    should(render.calledOnce).be.true();
    await should(fs.stat(render.firstCall.args[0])).be.rejectedWith({
      code: 'ENOENT',
    });
    should(upload.called).be.false();
    should((await TFile.findOne(file.id)).thumbnailSmall).be.null();
  });

  it('waits for partial writes and cleans up before retrying', async () => {
    stubRender();
    upload.onFirstCall().rejects(new Error('storage error'));
    upload.onSecondCall().callsFake(() => delay(20));
    await should(queue.processFile(file.id)).be.rejectedWith('storage error');
    should(remove.callCount).equal(2);
    should((await TFile.findOne(file.id)).thumbnailSmall).be.null();
    await queue.processFile(file.id);
    const saved = await TFile.findOne(file.id);
    should(saved.thumbnailSmall).be.a.String();
    should(remove.calledWith(saved.thumbnailSmall)).be.false();
  });

  it('stops cancelled jobs before publishing and cleans uploaded variants', async () => {
    stubRender();
    const controller = new AbortController();
    upload.onFirstCall().callsFake(async () => controller.abort());
    await should(
      queue.processJob([
        { data: { fileId: file.id }, signal: controller.signal },
      ])
    ).be.rejected();
    should(remove.callCount).equal(2);
    should((await TFile.findOne(file.id)).thumbnailSmall).be.null();
  });

  ['lock', 'update'].forEach((stage) => {
    it(`rolls back a replacement cancelled during the publication ${stage}`, async () => {
      stubRender();
      const previous = `thumbnails/small/media/v1/${file.id}-old.webp`;
      await TFile.updateOne(file.id).set({ thumbnailSmall: previous });
      const controller = new AbortController();
      const query = CommonService.query.bind(CommonService);
      sinon.stub(CommonService, 'query').callsFake(async (...args) => {
        const result = await query(...args);
        if (stage === 'lock' && args[0].includes('FOR SHARE'))
          controller.abort();
        return result;
      });
      const update = TFile.updateOne.bind(TFile);
      const write = sinon.stub(TFile, 'updateOne').callsFake((criteria) => ({
        set: (values) => ({
          usingConnection: async (db) => {
            const result = await update(criteria)
              .set(values)
              .usingConnection(db);
            if (stage === 'update') controller.abort();
            return result;
          },
        }),
      }));
      await should(
        queue.processFile(file.id, {
          signal: controller.signal,
          replace: [previous, null, null],
        })
      ).be.rejectedWith({ name: 'AbortError' });
      should(write.called).equal(stage === 'update');
      should((await TFile.findOne(file.id)).thumbnailSmall).equal(previous);
      should(upload.callCount).equal(2);
      should(remove.callCount).equal(2);
      for (const call of upload.getCalls()) {
        should(remove.calledWith(call.args[0])).be.true();
      }
    });
  });

  it('removes all losing uploads when deleted during storage', async () => {
    stubRender();
    upload.onFirstCall().callsFake(() => TFile.destroyOne(file.id));
    await queue.processFile(file.id);
    should(remove.callCount).equal(2);
    should(await TFile.findOne(file.id)).be.undefined();
  });

  it('prevents new publication if the document is soft deleted during rendering', async () => {
    stubRender();
    upload
      .onFirstCall()
      .callsFake(() => TDocument.updateOne(doc.id).set({ isDeleted: true }));
    await queue.processFile(file.id);
    should(remove.callCount).equal(2);
    should((await TFile.findOne(file.id)).thumbnailSmall).be.null();
  });

  it('publishes one winner across concurrent attempts without deleting it', async () => {
    let resume;
    const pending = new Promise((resolve) => {
      resume = resolve;
    });
    const render = stubRender();
    render.callsFake(async () => {
      if (render.calledTwice) resume();
      await pending;
      return { small: Buffer.from('small') };
    });
    await Promise.all([queue.processFile(file.id), queue.processFile(file.id)]);
    const saved = await TFile.findOne(file.id);
    should(upload.calledTwice).be.true();
    should(remove.calledOnce).be.true();
    should(remove.calledWith(saved.thumbnailSmall)).be.false();
    should(upload.calledWith(saved.thumbnailSmall)).be.true();
  });

  it('rechecks ambiguous commits before deleting blobs', async () => {
    stubRender();
    const update = TFile.updateOne.bind(TFile);
    sinon.stub(TFile, 'updateOne').callsFake((criteria) => ({
      set: (values) => ({
        usingConnection: async () => {
          await update(criteria).set(values);
          throw new Error('lost acknowledgement');
        },
      }),
    }));
    await should(queue.processFile(file.id)).be.rejectedWith(
      'lost acknowledgement'
    );
    should(remove.called).be.false();
    should((await TFile.findOne(file.id)).thumbnailSmall).be.a.String();
  });

  it('preserves the publication error and uploads if the cleanup read fails', async () => {
    stubRender();
    const warning = sinon.stub(sails.log, 'warn');
    const publishError = new Error('lost commit acknowledgement');
    const readError = new Error('database unavailable during cleanup');
    sinon.stub(CommonService, 'query').rejects(publishError);
    const read = sinon.stub(TFile, 'findOne').callThrough();
    read.onSecondCall().rejects(readError);

    await assert.rejects(queue.processFile(file.id), (error) => {
      assert.equal(error.cause, publishError);
      return true;
    });
    should(read.calledTwice).be.true();
    should(upload.callCount).equal(2);
    should(remove.called).be.false();
    should(
      warning.calledWithMatch(/cleanup check failed/, readError.message)
    ).be.true();
  });

  it('paginates dry runs, skips completed work and guards forced replacements', async () => {
    const second = await storage.document.create(
      { originalname: 'clip.mp4', buffer: source },
      doc.id,
      true
    );
    boss.upsert.resetHistory();
    const ids = [file.id, second.id];
    const first = await queue.backfill({ ids, dryRun: true, limit: 1 });
    should(first).containDeep({ eligible: 1, enqueued: 0, lastId: file.id });
    should(boss.upsert.called).be.false();
    const next = await queue.backfill({
      ids,
      type: 'video',
      afterId: first.lastId,
      boss,
    });
    should(next.enqueued).equal(1);
    should(boss.upsert.firstCall.args[2]).eql({
      singletonKey: `file-${second.id}-backfill`,
      priority: -1,
    });
    const render = stubRender();
    await queue.processFile(file.id);
    const previous = (await TFile.findOne(file.id)).thumbnailSmall;
    should((await queue.backfill({ ids, type: 'pdf', boss })).skipped).equal(1);
    await queue.backfill({ ids, type: 'pdf', force: true, boss });
    const data = boss.upsert.lastCall.args[1];
    await queue.processJob([{ data }]);
    await queue.processJob([{ data }]);
    should(render.calledTwice).be.true();
    should(remove.calledWith(previous)).be.true();
    should((await TFile.findOne(file.id)).thumbnailSmall).not.equal(previous);
  });
}).timeout(30000);
