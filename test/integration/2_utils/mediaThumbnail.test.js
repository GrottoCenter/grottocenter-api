const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const should = require('should');
const sinon = require('sinon');
const sharp = require('sharp');
const media = require('../../../api/utils/media/render');
const { runRendererProcess } = require('../../../api/utils/runRendererProcess');

const fixture = (name) => path.resolve(__dirname, '../../fixtures/media', name);
const processFixture = (name, mime = 'application/pdf') =>
  media.withTemporaryDirectory(async (dir) => {
    await fs.copyFile(fixture(name), path.join(dir, 'source'));
    return media.render(dir, mime);
  });

describe('Media thumbnail renderers', () => {
  describe('renderer launch failures', () => {
    // FFMPEG_PATH is captured when the module loads.
    const loadRenderer = () => {
      const id = require.resolve('../../../api/utils/media/render');
      const cached = require.cache[id];
      delete require.cache[id];
      try {
        // eslint-disable-next-line global-require
        return require('../../../api/utils/media/render');
      } finally {
        if (cached) require.cache[id] = cached;
        else delete require.cache[id];
      }
    };

    afterEach(() => sinon.restore());

    it('propagates EMFILE when spawn fails before creating stderr', async () => {
      const error = Object.assign(new Error('spawn EMFILE'), {
        code: 'EMFILE',
      });
      sinon.stub(childProcess, 'spawn').callsFake(() => {
        const child = new EventEmitter();
        process.nextTick(() => child.emit('error', error));
        return child;
      });
      const renderer = loadRenderer();
      await assert.rejects(
        renderer.render(__dirname, 'application/pdf'),
        (err) => err === error
      );
    });

    it('treats a missing FFmpeg as a host failure at startup and during rendering', async () => {
      await media.withTemporaryDirectory(async (dir) => {
        const missing = path.join(dir, 'missing-ffmpeg');
        sinon.replace(process, 'env', {
          ...process.env,
          FFMPEG_PATH: missing,
          PDF_THUMBNAILS_ENABLED: 'false',
          VIDEO_THUMBNAILS_ENABLED: 'true',
        });
        const renderer = loadRenderer();
        const isMissing = (error) =>
          !(error instanceof renderer.InvalidMediaError) &&
          error.message.includes(missing);
        await assert.rejects(renderer.checkRenderers(), isMissing);
        await fs.copyFile(fixture('short.mp4'), path.join(dir, 'source'));
        await assert.rejects(renderer.render(dir, 'video/mp4'), isMissing);
      });
    });

    it('propagates a video decoder killed by a signal for retry', async () => {
      sinon.stub(childProcess, 'spawn').callsFake(() => {
        const child = new EventEmitter();
        child.stderr = new EventEmitter();
        process.nextTick(() => child.emit('close', null, 'SIGKILL'));
        return child;
      });
      const renderer = loadRenderer();
      await media.withTemporaryDirectory(async (dir) => {
        await fs.copyFile(fixture('short.mp4'), path.join(dir, 'source'));
        await assert.rejects(
          renderer.render(dir, 'video/mp4'),
          (error) =>
            !(error instanceof renderer.InvalidMediaError) &&
            error.message.includes('SIGKILL')
        );
      });
    });
  });

  it('only renders the first page of a multipage survey at all three widths', async () => {
    const result = await processFixture('multi.pdf');
    const variants = await Promise.all(
      Object.values(result).map((buffer) => sharp(buffer).metadata())
    );
    should(variants.map((m) => [m.format, m.width, m.height])).eql([
      ['webp', 480, 320],
      ['webp', 1280, 853],
      ['webp', 1920, 1280],
    ]);
  });
  it('keeps the complete width of an unusually wide survey', async () => {
    const { small } = await processFixture('wide.pdf');
    should(await sharp(small).metadata()).containDeep({
      width: 480,
      height: 40,
    });
  });
  it('honors scan rotation and renders on white', async () => {
    const { small } = await processFixture('scan.pdf');
    const { info, data } = await sharp(small)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    should([info.width, info.height]).eql([480, 768]);
    should(data[0]).be.above(245);
    const index = (120 * info.width + 360) * 3;
    should(data[index]).be.above(200);
    should(data[index + 1]).be.below(50);
  });
  it('rejects encrypted and invalid inputs', async () => {
    await should(processFixture('locked.pdf')).be.rejectedWith(
      /encode\.js.*password/i
    );
    await should(processFixture('short.mp4')).be.rejectedWith(
      media.InvalidMediaError
    );
  });
  it('cancels the actual process, then removes the job directory', async () => {
    let temporary;
    await should(
      media.withTemporaryDirectory(async (dir) => {
        temporary = dir;
        await fs.copyFile(fixture('multi.pdf'), path.join(dir, 'source'));
        await media.render(dir, 'application/pdf', { timeoutMs: 1 });
      })
    ).be.rejectedWith({ name: 'TimeoutError' });
    await should(fs.stat(temporary)).be.rejectedWith({ code: 'ENOENT' });
  });
  (process.platform === 'linux' ? it : it.skip)(
    'terminates a renderer when its monitored resident memory exceeds the limit',
    async () => {
      const read = sinon.stub(fs, 'readFile').callThrough();
      read
        .withArgs(sinon.match(/^\/proc\/\d+\/status$/), 'utf8')
        .resolves('VmRSS: 524289 kB\n');
      try {
        const result = await runRendererProcess(
          process.execPath,
          ['-e', 'setTimeout(() => {}, 4000)'],
          {
            cwd: __dirname,
            signal: AbortSignal.timeout(3000),
            cpuSeconds: 30,
            maxOutputBytes: media.MAX_SOURCE_BYTES,
          }
        );
        should(result).containDeep({ exceeded: true, killedBy: 'SIGKILL' });
      } finally {
        read.restore();
      }
    }
  );
  // Production and CI build a restricted FFmpeg. Developers can supply an
  // equivalent local binary without provisioning one for unrelated tests.
  const video =
    process.env.FFMPEG_PATH ||
    existsSync(path.resolve(__dirname, '../../../bin/ffmpeg'))
      ? it
      : it.skip;
  for (const [name, type, width, height] of [
    ['short.mp4', 'video/mp4', 320, 180],
    ['rotated.mp4', 'video/mp4', 360, 720],
    ['sample.avi', 'video/x-msvideo', 480, 270],
    ['sample.mpeg', 'video/mpeg', 480, 270],
  ]) {
    video(`extracts a native poster for ${name}`, async () => {
      const result = await processFixture(name, type);
      should(Object.keys(result)).eql(['small']);
      should(await sharp(result.small).metadata()).containDeep({
        width,
        height,
        format: 'webp',
      });
    });
  }
  video('rejects invalid video data', async () => {
    await should(processFixture('multi.pdf', 'video/mp4')).be.rejectedWith(
      /ffmpeg.*: .+/i
    );
  });
}).timeout(30000);
