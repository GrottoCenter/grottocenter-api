const childProcess = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const MAX_RSS_KIB = 512 * 1024;
const MAX_STDERR_BYTES = 2048;

// Only the supervisor touches Azure and the database. Start each child directly
// so cancellation can kill it and wait for close before removing its directory.
async function runRendererProcess(
  command,
  args,
  { cwd, signal, cpuSeconds, maxOutputBytes, stdio = ['ignore', 'ignore'] }
) {
  signal.throwIfAborted();
  // prlimit execs the target in place. The PID we watch and kill remains
  // the renderer's. Fail closed on Linux hosts missing util-linux.
  const [executable, ...argv] =
    process.platform === 'linux'
      ? [
          '/usr/bin/prlimit',
          '--core=0',
          `--cpu=${cpuSeconds}`,
          `--fsize=${maxOutputBytes}`,
          '--',
          command,
          ...args,
        ]
      : [command, ...args];
  const child = childProcess.spawn(executable, argv, {
    cwd,
    stdio: [...stdio, 'pipe'],
    windowsHide: true,
    env: {
      SystemRoot: process.env.SystemRoot,
      MALLOC_ARENA_MAX: '2',
      UV_THREADPOOL_SIZE: '2',
    },
  });
  // once also rejects on 'error'. EMFILE/ENFILE can leave stderr unset.
  const closed = once(child, 'close');
  // Drain the pipe even after reaching the cap so a noisy decoder cannot block.
  const stderr = Buffer.alloc(MAX_STDERR_BYTES);
  let length = 0;
  child.stderr?.on('data', (chunk) => {
    length += chunk.copy(stderr, length);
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
    const [code, killedBy] = await closed;
    signal.throwIfAborted();
    const detail = stderr
      .toString('utf8', 0, length)
      .trim()
      .replace(/\s+/g, ' ');
    return { code, killedBy, detail, exceeded };
  } finally {
    clearInterval(monitor);
    signal.removeEventListener('abort', stop);
  }
}

async function withTemporaryDirectory(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
module.exports = { runRendererProcess, withTemporaryDirectory };
