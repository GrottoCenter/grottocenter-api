// One process per file. PDFium's WASM memory and Sharp's native allocations
// are reclaimed on exit, independently of the long-lived Sails process.
const fs = require('node:fs/promises');
const sharp = require('sharp');
const thumbnails = require('../../services/ThumbnailService');

const MAX_PIXELS = 12000000;
async function firstPage() {
  // eslint-disable-next-line global-require
  const { PDFiumLibrary } = require('@hyzyla/pdfium');
  const library = await PDFiumLibrary.init();
  try {
    const doc = await library.loadDocument(await fs.readFile('source'));
    try {
      const page = doc.getPage(0);
      const { originalWidth: w, originalHeight: h } = page.getOriginalSize();
      if (![w, h].every((n) => Number.isFinite(n) && n >= 1))
        throw new Error('Invalid dimensions');
      const scale = 3072 / Math.max(w, h);
      const width = Math.floor(w * scale);
      const height = Math.floor(h * scale);
      if (!width || !height || width * height > MAX_PIXELS)
        throw new Error('Invalid page size');
      const image = await page.render({
        width,
        height,
        scale: 1,
        transparent: false,
        colorSpace: 'RGBA',
        render: ({ data }) =>
          sharp(data, { raw: { width, height, channels: 4 } })
            .png()
            .toBuffer(),
      });
      return Buffer.from(image.data);
    } finally {
      doc.destroy();
    }
  } finally {
    library.destroy();
  }
}

async function encode() {
  sharp.concurrency(1);
  sharp.cache(false);
  const png =
    process.argv[2] === 'pdf' ? await firstPage() : await fs.readFile('frame');
  const { width } = await sharp(png, {
    limitInputPixels: MAX_PIXELS,
  }).metadata();
  // Process one variant at a time to limit native memory while the intermediate
  // and the PDFium heap may still be resident.
  const variants = thumbnails.getApplicableVariants(width, { poster: true });
  for (const variant of variants) {
    // eslint-disable-next-line no-await-in-loop
    const buffer = await thumbnails.resize(png, variant.width);
    // eslint-disable-next-line no-await-in-loop
    await fs.writeFile(variant.name, buffer);
  }
}
encode().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  // Distinguish rejected input from a failure to load Node or its modules.
  process.exitCode = error.code ? 1 : 2;
});
