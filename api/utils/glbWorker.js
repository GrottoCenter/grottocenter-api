const fs = require('node:fs/promises');
const sharp = require('sharp');
const {
  HOST_FAILURE,
  TEXTURE_SKIPPED,
  workerExitCode,
} = require('./glbWorkerProtocol');

sharp.concurrency(1);
sharp.cache(false);

// Avoid loading the rasterizer and its Draco/meshopt decoders for previews.
const processGlb =
  process.argv[2] === 'Preview'
    ? require('./glbPreview').generatePreview
    : require('./glbRenderer').renderGlb;

async function main() {
  const input = await fs.readFile('source.glb');
  let textureSkipped = false;
  const result = await processGlb(input, {
    onTextureSkipped: () => {
      textureSkipped = true;
    },
  }).catch((error) => {
    process.stderr.write(error.message);
    process.exitCode = workerExitCode(error);
    return null;
  });
  if (result) await fs.writeFile('result', result);
  if (textureSkipped) process.stderr.write(`${TEXTURE_SKIPPED}\n`);
}

main().catch((error) => {
  process.stderr.write(error.message);
  process.exitCode = HOST_FAILURE;
});
