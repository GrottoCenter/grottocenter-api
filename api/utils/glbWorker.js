const fs = require('node:fs/promises');
const sharp = require('sharp');
const { GlbRenderError } = require('./glbValidation');

sharp.concurrency(1);
sharp.cache(false);

// Avoid loading the rasterizer and its Draco/meshopt decoders for previews.
const processGlb =
  process.argv[2] === 'Preview'
    ? require('./glbPreview').generatePreview
    : require('./glbRenderer').renderGlb;

fs.readFile('source.glb')
  .then(processGlb)
  .then((result) => (result ? fs.writeFile('result', result) : undefined))
  .catch((error) => {
    process.stderr.write(error.message);
    process.exitCode = error instanceof GlbRenderError ? 2 : 1;
  });
