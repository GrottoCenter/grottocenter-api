const path = require('path');
const { Worker } = require('worker_threads');
const { GlbRenderError } = require('./glbValidation');

const WORKER_TIMEOUT_MS = 2 * 60 * 1000;
// Pixel and texture buffers live outside the V8 heap; the heap only holds the
// parsed glTF document
const WORKER_MAX_HEAP_MB = 512;

module.exports = (
  operation,
  glbBuffer,
  { timeoutMs = WORKER_TIMEOUT_MS } = {}
) =>
  new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'glbWorker.js'), {
      workerData: { operation, glb: glbBuffer },
      resourceLimits: { maxOldGenerationSizeMb: WORKER_MAX_HEAP_MB },
    });
    let settled = false;
    let timer = null;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate().then(() => fn(value), reject);
    };
    timer = setTimeout(
      () =>
        settle(
          reject,
          new GlbRenderError(`${operation} timed out after ${timeoutMs} ms`)
        ),
      timeoutMs
    );
    worker.on('message', ({ result, error }) => {
      if (error) {
        settle(
          reject,
          error.name === GlbRenderError.name
            ? new GlbRenderError(error.message)
            : new Error(error.message)
        );
      } else {
        settle(
          resolve,
          result &&
            Buffer.from(result.buffer, result.byteOffset, result.byteLength)
        );
      }
    });
    worker.on('error', (err) =>
      settle(reject, new GlbRenderError(`GLB worker failed: ${err.message}`))
    );
    worker.on('exit', (code) =>
      settle(reject, new GlbRenderError(`GLB worker exited with code ${code}`))
    );
  });
