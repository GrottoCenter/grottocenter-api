const path = require('node:path');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const should = require('should');
const sharp = require('sharp');
const media = require('../../../api/utils/media/render');

const fixture = (name) => path.resolve(__dirname, '../../fixtures/media', name);
const processFixture = (name, mime = 'application/pdf') =>
  media.withTemporaryDirectory(async (dir) => {
    await fs.copyFile(fixture(name), path.join(dir, 'source'));
    return media.render(dir, mime);
  });

describe('Media thumbnail renderers', () => {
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
