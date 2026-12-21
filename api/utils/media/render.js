const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { VARIANTS } = require('../../services/ThumbnailService');

const FORMATS = new Map([
  ['application/pdf', 'pdf'],
  ['video/mp4', 'mov'],
  ['video/x-msvideo', 'avi'],
  ['video/mpeg', 'mpeg'],
]);
const MAX_SOURCE_BYTES = 100 * 1024 * 1024;
const MAX_FRAME_BYTES = 48 * 1024 * 1024;
const MAX_RSS_KIB = 512 * 1024;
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

// Only the supervisor touches Azure and the database. Start each child directly
// so cancellation can kill it and wait for close before removing its directory.
async function run(command, args, cwd, signal, stdio = 'ignore') {
  signal.throwIfAborted();
  // prlimit execs the target in place. The PID we watch and kill remains
  // the renderer's. Fail closed on Linux hosts missing util-linux.
  const [executable, ...argv] =
    process.platform === 'linux'
      ? [
          '/usr/bin/prlimit',
          '--core=0',
          '--cpu=30',
          `--fsize=${MAX_FRAME_BYTES}`,
          '--',
          command,
          ...args,
        ]
      : [command, ...args];
  const child = spawn(executable, argv, {
    cwd,
    stdio,
    windowsHide: true,
    env: {
      SystemRoot: process.env.SystemRoot,
      MALLOC_ARENA_MAX: '2',
      UV_THREADPOOL_SIZE: '2',
    },
  });
  const stop = () => child.kill('SIGKILL');
  signal.addEventListener('abort', stop, { once: true });
  // Linux reports native and WASM allocations in RSS. This watchdog supplements
  // the platform memory limit, since V8's heap cap excludes those allocations.
  let exceeded = false;
  let monitor;
  if (process.platform === 'linux' && child.pid) {
    monitor = setInterval(async () => {
      try {
        const status = await fs.readFile(`/proc/${child.pid}/status`, 'utf8');
        const rss = Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1]);
        if (rss > MAX_RSS_KIB) {
          exceeded = true;
          stop();
        }
      } catch (error) {
        // The proc entry disappears when the process exits.
        if (error.code !== 'ENOENT' && error.code !== 'ESRCH') stop();
      }
    }, 100);
  }
  try {
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    signal.throwIfAborted();
    if (exceeded) throw new Error('Renderer exceeded memory limit');
    if (code !== 0) throw new Error(`Renderer exited with code ${code}`);
  } finally {
    clearInterval(monitor);
    signal.removeEventListener('abort', stop);
  }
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
      await run(FFMPEG, args, dir, signal, [input.fd, output.fd, 'ignore']);
      const { size } = await output.stat();
      if (size > MAX_FRAME_BYTES) throw new Error('Frame too large');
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
      throw new Error('No video frame');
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
  if (!buffers.small) throw new Error('No poster generated');
  return buffers;
}

async function withTemporaryDirectory(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gc-media-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
module.exports = {
  FORMATS,
  MAX_SOURCE_BYTES,
  enabled,
  render,
  withTemporaryDirectory,
};
