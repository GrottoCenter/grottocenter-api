const fs = require('node:fs/promises');
const path = require('node:path');
const { GlbRenderError, MAX_GLB_BYTES } = require('./glbValidation');
const { INVALID_MODEL, TEXTURE_SKIPPED } = require('./glbWorkerProtocol');
const {
  runRendererProcess,
  withTemporaryDirectory,
} = require('./runRendererProcess');

const WORKER_TIMEOUT_MS = 2 * 60 * 1000;
const WORKER_PATH = path.join(__dirname, 'glbWorker.js');
const DEPENDENCIES = path.resolve(__dirname, '../../node_modules');
class GlbWorkerError extends Error {}

const runGlbProcess = (args, cwd, signal) =>
  runRendererProcess(process.execPath, args, {
    cwd,
    signal,
    cpuSeconds: 120,
    maxOutputBytes: MAX_GLB_BYTES,
  });

const checkProcessResult = ({ code, killedBy, detail, exceeded }) => {
  if (exceeded) throw new GlbRenderError('GLB worker exceeded memory limit');
  if (code === INVALID_MODEL) throw new GlbRenderError(detail);
  if (code !== 0)
    throw new Error(`GLB worker exited with ${killedBy || code}: ${detail}`);
};

const checkGlbWorker = async () => {
  const signal = AbortSignal.timeout(5000);
  checkProcessResult(await runGlbProcess(['--version'], __dirname, signal));
};

const runGlbWorker = async (
  operation,
  glbBuffer,
  { timeoutMs = WORKER_TIMEOUT_MS, onTextureSkipped } = {}
) => {
  if (glbBuffer.byteLength > MAX_GLB_BYTES)
    throw new GlbRenderError('GLB source too large');
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    return await withTemporaryDirectory('gc-glb-', async (dir) => {
      const source = path.join(dir, 'source.glb');
      const output = path.join(dir, 'result');
      await fs.writeFile(source, glbBuffer, { signal });
      const outcome = await runGlbProcess(
        [
          '--permission',
          '--allow-addons',
          '--max-old-space-size=512',
          `--allow-fs-read=${DEPENDENCIES}`,
          `--allow-fs-read=${__dirname}`,
          `--allow-fs-read=${source}`,
          `--allow-fs-write=${output}`,
          WORKER_PATH,
          operation,
        ],
        dir,
        signal
      );
      checkProcessResult(outcome);
      if (outcome.detail.includes(TEXTURE_SKIPPED)) onTextureSkipped?.();

      const result = await fs.stat(output).catch((error) => {
        if (error.code === 'ENOENT' && operation === 'Preview') return null;
        throw error;
      });
      if (!result) return null;
      if (result.size > MAX_GLB_BYTES)
        throw new GlbRenderError('Oversized GLB worker output');
      return fs.readFile(output, { signal });
    });
  } catch (error) {
    if (signal.aborted)
      throw new GlbRenderError(`${operation} timed out after ${timeoutMs} ms`);
    if (error instanceof GlbRenderError) throw error;
    throw new GlbWorkerError(error.message, { cause: error });
  }
};

module.exports = { runGlbWorker, checkGlbWorker, GlbWorkerError };
