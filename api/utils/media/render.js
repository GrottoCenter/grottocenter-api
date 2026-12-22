const fs = require('node:fs/promises');
const path = require('node:path');
const {
  runRendererProcess,
  withTemporaryDirectory,
} = require('../runRendererProcess');
const { VARIANTS } = require('../../services/ThumbnailService');

const FORMATS = new Map([
  ['application/pdf', 'pdf'],
  ['video/mp4', 'mov'],
  ['video/x-msvideo', 'avi'],
  ['video/mpeg', 'mpeg'],
]);
const MAX_SOURCE_BYTES = 100 * 1024 * 1024;
const MAX_FRAME_BYTES = 48 * 1024 * 1024;
class InvalidMediaError extends Error {}

const ROOT = path.resolve(__dirname, '../../..');
const FFMPEG = process.env.FFMPEG_PATH || path.join(ROOT, 'bin', 'ffmpeg');
const enabled = (mime) => {
  const format = FORMATS.get(mime);
  if (!format) return false;
  return (
    (format === 'pdf'
      ? process.env.PDF_THUMBNAILS_ENABLED
      : process.env.VIDEO_THUMBNAILS_ENABLED) === 'true'
  );
};

async function run(command, args, cwd, signal, stdio) {
  const { code, killedBy, detail, exceeded } = await runRendererProcess(
    command,
    args,
    { cwd, signal, stdio, cpuSeconds: 30, maxOutputBytes: MAX_FRAME_BYTES }
  );
  if (exceeded) throw new InvalidMediaError('Renderer exceeded memory limit');
  if (code === 0) return;
  const video = command === FFMPEG;
  const name = video ? FFMPEG : 'encode.js';
  const reason = killedBy || `code ${code}`;
  const message = `${name} exited with ${reason}: ${detail}`;
  // prlimit itself can fail to exec the binary. The dynamic loader also
  // reports a missing library via stderr and exit status 127.
  if (code === null || code === 127 || detail.startsWith('prlimit:'))
    throw new Error(message);
  if (video || code === 2) throw new InvalidMediaError(message);
  throw new Error(message);
}

// Exercise the actual Linux prlimit wrapper and loader before accepting jobs.
async function checkRenderers() {
  const signal = AbortSignal.timeout(5000);
  if (enabled('application/pdf'))
    await run(process.execPath, ['--version'], ROOT, signal);
  if (enabled('video/mp4')) await run(FFMPEG, ['-version'], ROOT, signal);
}

// A regular descriptor supports seeking without granting the demuxer file or
// network protocols. Reopen it for short clips that end before the first seek.
async function extractFrame(dir, format, signal, seek) {
  const input = await fs.open(path.join(dir, 'source'), 'r');
  try {
    const output = await fs.open(path.join(dir, 'frame'), 'w');
    try {
      // Seek on output so decoding starts with the stream headers. Input
      // seeking can land between MPEG sequence headers and lose dimensions.
      // prettier-ignore
      const args = [
        '-nostdin', '-loglevel', 'error', '-threads', '2',
        '-max_pixels', '16000000', '-protocol_whitelist', 'fd',
        '-f', format, '-i', 'fd:', '-ss', seek,
        '-map', '0:V:0', '-frames:v', '1', '-filter_threads', '1',
        '-vf', "scale=w='min(3072,iw)':h='min(3072,ih)':force_original_aspect_ratio=decrease:reset_sar=1",
        '-threads', '1', '-fs', String(MAX_FRAME_BYTES),
        '-c:v', 'png', '-f', 'image2pipe', 'pipe:1',
      ];
      await run(FFMPEG, args, dir, signal, [input.fd, output.fd]);
      const { size } = await output.stat();
      if (size > MAX_FRAME_BYTES)
        throw new InvalidMediaError('Frame too large');
      return size > 0;
    } finally {
      await output.close();
    }
  } finally {
    await input.close();
  }
}

async function render(dir, mime, { signal, timeoutMs = 30000 } = {}) {
  const format = FORMATS.get(mime);
  if (!format) throw new Error('Unsupported media type');
  const timeout = AbortSignal.timeout(timeoutMs);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  if (format !== 'pdf' && !(await extractFrame(dir, format, deadline, '1'))) {
    if (!(await extractFrame(dir, format, deadline, '0')))
      throw new InvalidMediaError('No video frame');
  }
  await run(
    process.execPath,
    [
      '--permission',
      '--allow-addons',
      '--max-old-space-size=128',
      `--allow-fs-read=${path.join(ROOT, 'node_modules')}`,
      `--allow-fs-read=${require.resolve('../../services/ThumbnailService')}`,
      `--allow-fs-read=${dir}`,
      `--allow-fs-write=${dir}`,
      path.join(__dirname, 'encode.js'),
      format,
    ],
    dir,
    deadline
  );
  const buffers = {};
  for (const { name } of VARIANTS) {
    // eslint-disable-next-line no-await-in-loop
    const buffer = await fs
      .readFile(path.join(dir, name), { signal: deadline })
      .catch((err) => {
        if (err.code === 'ENOENT') return null;
        throw err;
      });
    if (buffer) buffers[name] = buffer;
  }
  if (!buffers.small) throw new InvalidMediaError('No poster generated');
  return buffers;
}

module.exports = {
  InvalidMediaError,
  checkRenderers,
  FORMATS,
  MAX_SOURCE_BYTES,
  enabled,
  render,
  withTemporaryDirectory: (fn) => withTemporaryDirectory('gc-media-', fn),
};
