const sharp = require('sharp');
const { NodeIO } = require('@gltf-transform/core');
const {
  readGlbJson,
  declaredBytes,
  checkAccessorBounds,
} = require('./glbValidation');
const runGlbWorker = require('./runGlbWorker');

const MAX_SOURCE_BYTES = 100 * 1024 ** 2;
const MAX_GEOMETRY_BYTES = 64 * 1024 ** 2;
const MAX_TEXTURE_BYTES = 128 * 1024 ** 2;
const MAX_EDGE = 1024;
const MAX_INPUT_EDGE = 8192;
const MAX_IMAGES = 256;
const BIN_CHUNK = 0x004e4942;
const align = (n) => Math.ceil(n / 4) * 4;

// V1 supports a single embedded binary buffer. Check the manifest before
// passing any untrusted sizes or resources to the decoders.
function inspect(buffer) {
  if (buffer.length < 20 || buffer.readUInt32LE(12) > 4 * 1024 ** 2) {
    throw new Error('Invalid or oversized GLB manifest');
  }
  // Detect undeclared extensions at any depth. Reject them after parsing
  // because readGlbJson treats a throwing reviver as malformed JSON.
  let hasExtension = false;
  const json = readGlbJson(buffer, (key, value) => {
    if (key === 'extensions') hasExtension = true;
    return value;
  });
  if (
    hasExtension ||
    json?.extensionsUsed?.length ||
    json?.extensionsRequired?.length
  ) {
    throw new Error('Unsupported GLB extension');
  }
  if (
    !json ||
    json.asset?.version !== '2.0' ||
    buffer.readUInt32LE(4) !== 2 ||
    buffer.readUInt32LE(8) !== buffer.length ||
    !json.scenes?.length ||
    !json.meshes?.length ||
    !json.accessors?.length ||
    !json.bufferViews?.length
  ) {
    throw new Error('Invalid GLB scene');
  }
  const {
    images = [],
    textures = [],
    buffers = [],
    bufferViews,
    accessors,
  } = json;
  if (
    buffers.length !== 1 ||
    buffers[0].uri !== undefined ||
    images.some((i) => i.uri !== undefined) ||
    accessors.some((a) => a.sparse || !Number.isInteger(a.bufferView))
  ) {
    throw new Error('Unsupported or external GLB resources');
  }
  if (
    images.length > MAX_IMAGES ||
    textures.length > MAX_IMAGES ||
    declaredBytes(json) > MAX_GEOMETRY_BYTES
  ) {
    throw new Error('GLB exceeds preview budget');
  }
  const start = 28 + buffer.readUInt32LE(12);
  const length = buffers[0].byteLength;
  if (
    start % 4 ||
    !Number.isSafeInteger(length) ||
    length < 1 ||
    start + align(length) !== buffer.length ||
    buffer.readUInt32LE(start - 8) !== align(length) ||
    buffer.readUInt32LE(start - 4) !== BIN_CHUNK
  ) {
    throw new Error('Invalid GLB binary chunk');
  }
  const imageViews = new Set(images.map((i) => i.bufferView));
  const parts = bufferViews.map(
    ({ buffer: index, byteOffset = 0, byteLength }) => {
      if (
        index !== 0 ||
        !Number.isSafeInteger(byteOffset) ||
        byteOffset < 0 ||
        !Number.isSafeInteger(byteLength) ||
        byteLength <= 0 ||
        byteOffset + byteLength > length
      ) {
        throw new Error('Invalid GLB buffer view');
      }
      return buffer.subarray(
        start + byteOffset,
        start + byteOffset + byteLength
      );
    }
  );
  // Repacking copies every view once. Reject overlapping or aliased data
  // that could expand a small input or mix pixels and geometry.
  let end = 0;
  for (const part of [...parts].sort((a, b) => a.byteOffset - b.byteOffset)) {
    if (part.byteOffset < end) throw new Error('Overlapping GLB views');
    end = part.byteOffset + part.length;
  }
  if (
    imageViews.size !== images.length ||
    accessors.some((a) => !parts[a.bufferView] || imageViews.has(a.bufferView))
  ) {
    throw new Error('Invalid GLB view reference');
  }
  accessors.forEach((a) => checkAccessorBounds(a, bufferViews[a.bufferView]));
  return { json, parts, images, textures };
}

const decoder = (bytes) =>
  sharp(bytes, { limitInputPixels: MAX_INPUT_EDGE ** 2, failOn: 'warning' });

async function measure({ images, parts, textures }) {
  const sizes = [];
  for (const { bufferView, mimeType } of images) {
    const data = parts[bufferView];
    const png =
      mimeType === 'image/png' &&
      data?.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    const jpeg =
      mimeType === 'image/jpeg' && data?.[0] === 255 && data[1] === 216;
    if (!png && !jpeg) throw new Error('Unsupported embedded image');
    // eslint-disable-next-line no-await-in-loop
    const { width, height, pages, format } = await decoder(data).metadata();
    if (
      width > MAX_INPUT_EDGE ||
      height > MAX_INPUT_EDGE ||
      pages > 1 ||
      format !== (png ? 'png' : 'jpeg')
    )
      throw new Error('Invalid texture dimensions or format');
    sizes.push({ width, height, copies: 0 });
  }
  textures.forEach(({ source }) => {
    if (!Number.isInteger(source) || !sizes[source])
      throw new Error('Invalid texture source');
    sizes[source].copies += 1;
  });
  return sizes;
}

// Count all mip levels, including the long tail of very narrow images.
function textureBytes(width, height) {
  let total = 0;
  let w = width;
  let h = height;
  while (w > 1 || h > 1) {
    total += w * h * 4;
    w = Math.max(1, Math.floor(w / 2));
    h = Math.max(1, Math.floor(h / 2));
  }
  return total + 4;
}

function fits(sizes, edge) {
  return (
    sizes.reduce((n, { width, height, copies }) => {
      const scale = Math.min(1, edge / Math.max(width, height));
      return (
        n +
        Math.max(1, copies) *
          textureBytes(Math.ceil(width * scale), Math.ceil(height * scale))
      );
    }, 0) <= MAX_TEXTURE_BYTES
  );
}

// Keep all non-image views byte-for-byte, including interleaved attributes.
// Only buffer offsets, lengths and resized image bytes change.
function repack({ json, parts }) {
  let length = 0;
  const bufferViews = parts.map((part, i) => {
    const view = {
      ...json.bufferViews[i],
      byteOffset: length,
      byteLength: part.length,
    };
    length += align(part.length);
    return view;
  });
  const manifest = Buffer.from(
    JSON.stringify({
      ...json,
      bufferViews,
      buffers: [{ ...json.buffers[0], byteLength: length }],
    })
  );
  const start = 28 + align(manifest.length);
  if (start + length > MAX_SOURCE_BYTES) throw new Error('Oversized preview');
  const output = Buffer.alloc(start + length);
  output.write('glTF');
  output.writeUInt32LE(2, 4);
  output.writeUInt32LE(output.length, 8);
  output.writeUInt32LE(start - 28, 12);
  output.write('JSON', 16);
  manifest.copy(output, 20);
  output.fill(32, 20 + manifest.length, start - 8);
  output.writeUInt32LE(length, start - 8);
  output.writeUInt32LE(BIN_CHUNK, start - 4);
  parts.forEach((part, i) =>
    part.copy(output, start + bufferViews[i].byteOffset)
  );
  return output;
}

// null means a validated original is suitable. A failure throws and must
// never cause an unverified original to be advertised as a preview.
async function generatePreview(bytes) {
  if (bytes.byteLength > MAX_SOURCE_BYTES)
    throw new Error('GLB source too large');
  const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const model = inspect(source);
  const sizes = await measure(model);
  let edge = MAX_EDGE;
  while (!fits(sizes, edge)) edge /= 2;
  let changed = false;
  for (const [i, { bufferView, mimeType }] of model.images.entries()) {
    const { width, height } = sizes[i];
    const image = decoder(model.parts[bufferView]);
    if (Math.max(width, height) > edge) {
      image.resize(edge, edge, { fit: 'inside', withoutEnlargement: true });
      if (mimeType === 'image/jpeg') image.jpeg({ quality: 85 });
      else image.png();
      // eslint-disable-next-line no-await-in-loop
      model.parts[bufferView] = await image.toBuffer();
      changed = true;
    } else {
      // Metadata alone cannot detect a truncated JPEG.
      // eslint-disable-next-line no-await-in-loop
      await image.resize(1, 1).raw().toBuffer();
    }
  }
  const output = changed ? repack(model) : source;
  if (changed) {
    const actual = await measure(inspect(output));
    if (
      !fits(actual, Infinity) ||
      actual.some((s) => Math.max(s.width, s.height) > MAX_EDGE)
    ) {
      throw new Error('Preview exceeds texture budget');
    }
  }
  const doc = await new NodeIO().readBinary(output);
  const root = doc.getRoot();
  const scene = root.getDefaultScene() || root.listScenes()[0];
  let visible = false;
  scene.traverse((node) => {
    if (
      node
        .getMesh()
        ?.listPrimitives()
        .some((p) => p.getAttribute('POSITION')?.getCount())
    )
      visible = true;
  });
  if (!visible) throw new Error('No geometry in GLB scene');
  return changed ? output : null;
}

module.exports = {
  MAX_SOURCE_BYTES,
  generatePreview,
  generatePreviewInWorker: (glb, options) =>
    runGlbWorker('Preview', glb, options),
};
