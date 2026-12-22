const fs = require('node:fs/promises');
const sharp = require('sharp');

sharp.concurrency(1);
sharp.cache(false);

// Avoid loading the rasterizer and its Draco/meshopt decoders for previews.
const processGlb =
  process.argv[2] === 'Preview'
    ? require('./glbPreview').generatePreview
    : require('./glbRenderer').renderGlb;

// Some dependencies load native code or WASM on first use.
const HOST_ERRORS = new Set([
  'EMFILE',
  'ENFILE',
  'ENOMEM',
  'ERR_ACCESS_DENIED',
  'MODULE_NOT_FOUND',
  'ERR_MODULE_NOT_FOUND',
]);

async function main() {
  const input = await fs.readFile('source.glb');
  const result = await processGlb(input).catch((error) => {
    if (HOST_ERRORS.has(error.code)) throw error;
    process.stderr.write(error.message);
    process.exitCode = 2;
    return null;
  });
  if (result) await fs.writeFile('result', result);
}

main().catch((error) => {
  process.stderr.write(error.message);
  process.exitCode = 1;
});
