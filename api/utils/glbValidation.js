const GLB_MAGIC = 0x46546c67; // 'glTF'
const GLB_JSON_CHUNK = 0x4e4f534a; // 'JSON'
const MAX_GLB_BYTES = 100 * 1024 ** 2;
const COMPONENT_BYTES = {
  5120: 1,
  5121: 1,
  5122: 2,
  5123: 2,
  5125: 4,
  5126: 4,
};
const TYPE_COMPONENTS = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
};

class GlbRenderError extends Error {}

/**
 * Read the JSON chunk of a GLB without decoding anything else.
 * @returns {object|null} null when the buffer is not a GLB (left to the parser)
 */
const readGlbJson = (glbBuffer, reviver) => {
  const buffer = Buffer.from(
    glbBuffer.buffer,
    glbBuffer.byteOffset,
    glbBuffer.byteLength
  );
  if (buffer.length < 20 || buffer.readUInt32LE(0) !== GLB_MAGIC) return null;
  const jsonLength = buffer.readUInt32LE(12);
  if (
    buffer.readUInt32LE(16) !== GLB_JSON_CHUNK ||
    20 + jsonLength > buffer.length
  ) {
    return null;
  }
  try {
    return JSON.parse(buffer.toString('utf8', 20, 20 + jsonLength), reviver);
  } catch (err) {
    return null;
  }
};

const nonNegativeInteger = (value, what) => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new GlbRenderError(`Model has an invalid ${what}`);
  }
  return value;
};

const accessorCount = (accessor) =>
  nonNegativeInteger(accessor && accessor.count, 'accessor');

const declaredBytes = (json) => {
  const accessors = json.accessors || [];
  let decodedBytes = 0;
  accessors.forEach((accessor) => {
    const components = TYPE_COMPONENTS[accessor.type] || 16;
    const bytes = COMPONENT_BYTES[accessor.componentType] || 4;
    decodedBytes += accessorCount(accessor) * components * bytes;
  });
  // Every meshopt view is decoded into count × byteStride bytes, whether an
  // accessor uses it or not
  (json.bufferViews || []).forEach((view) => {
    const meshopt = view.extensions && view.extensions.EXT_meshopt_compression;
    if (meshopt) {
      decodedBytes +=
        nonNegativeInteger(meshopt.count, 'buffer view') *
        nonNegativeInteger(meshopt.byteStride, 'buffer view');
    }
  });
  return decodedBytes;
};

// Core, dense accessors only. Do not let a truncated view borrow bytes from
// a neighbouring image or geometry stream during validation or repacking.
function checkAccessorBounds(accessor, view) {
  const { type, componentType, byteOffset = 0 } = accessor;
  const components = TYPE_COMPONENTS[type];
  const bytes = COMPONENT_BYTES[componentType];
  const size = components * bytes;
  const { byteStride = size } = view;
  const count = accessorCount(accessor);
  if (
    !Number.isInteger(size) ||
    !count ||
    !Number.isSafeInteger(byteOffset) ||
    byteOffset < 0 ||
    byteOffset % bytes ||
    !Number.isSafeInteger(byteStride) ||
    byteStride < size ||
    byteStride > 252 ||
    byteOffset + (count - 1) * byteStride + size > view.byteLength
  ) {
    throw new GlbRenderError('Invalid GLB accessor range');
  }
}

module.exports = {
  GlbRenderError,
  MAX_GLB_BYTES,
  readGlbJson,
  accessorCount,
  declaredBytes,
  checkAccessorBounds,
};
