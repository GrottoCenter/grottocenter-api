const { parentPort, workerData } = require('worker_threads');
// Avoid loading the rasterizer and its Draco/meshopt decoders for previews.
const preview = workerData.operation === 'Preview';
const processGlb = preview
  ? require('./glbPreview').generatePreview
  : require('./glbRenderer').renderGlb;

processGlb(workerData.glb)
  .then((result) =>
    parentPort.postMessage({ result }, result && preview ? [result.buffer] : [])
  )
  .catch((err) =>
    parentPort.postMessage({
      error: { name: err.constructor.name, message: err.message },
    })
  );
