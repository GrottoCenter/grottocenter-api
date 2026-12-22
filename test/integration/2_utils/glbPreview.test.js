const should = require('should');
const sharp = require('sharp');
const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const sinon = require('sinon');
const { NodeIO } = require('@gltf-transform/core');
const {
  generatePreview,
  generatePreviewInWorker,
} = require('../../../api/utils/glbPreview');
const { readGlbJson } = require('../../../api/utils/glbValidation');
const {
  cubeGlb,
  declaredOnlyGlb,
  solidPng,
} = require('../../helpers/glbModels');

const image = (width, height) =>
  sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 200, g: 10, b: 50, alpha: 0.5 },
    },
  })
    .png()
    .toBuffer();

const changeManifest = (bytes, change) => {
  const glb = Buffer.from(bytes);
  const json = readGlbJson(glb);
  change(json);
  const bin = glb.subarray(28 + glb.readUInt32LE(12));
  const result = declaredOnlyGlb(json, bin.length);
  bin.copy(result, result.length - bin.length);
  return result;
};

describe('GLB interactive preview', () => {
  it('reuses validated originals with no textures or small textures', async () => {
    should(await generatePreview(await cubeGlb())).be.null();
    const texturePng = await solidPng({ r: 0, g: 100, b: 200 });
    should(await generatePreview(await cubeGlb({ texturePng }))).be.null();
  });

  it('validates a reusable original in a child process and cleans its workspace', async () => {
    const spawn = sinon.spy(childProcess, 'spawn');
    try {
      const source = await cubeGlb();
      should(await generatePreviewInWorker(source)).be.null();
      should(spawn.calledOnce).be.true();
      const [, args, { cwd, env }] = spawn.firstCall.args;
      should(args).containEql('--permission');
      should(Object.keys(env)).eql([
        'SystemRoot',
        'MALLOC_ARENA_MAX',
        'UV_THREADPOOL_SIZE',
      ]);
      await should(fs.stat(cwd)).be.rejectedWith({ code: 'ENOENT' });
    } finally {
      spawn.restore();
    }
  });

  it('resizes only the image, preserving alpha, UVs, bindings, transforms and geometry', async () => {
    const source = await cubeGlb({
      texturePng: await image(1600, 800),
      alphaMode: 'BLEND',
      node: { translation: [4, 3, 2] },
    });
    const original = Buffer.from(source);
    const result = await generatePreviewInWorker(source);
    should(Buffer.from(source).equals(original)).be.true();
    const before = readGlbJson(source);
    const after = readGlbJson(result);
    for (const key of [
      'accessors',
      'meshes',
      'scenes',
      'nodes',
      'materials',
      'textures',
      'images',
    ]) {
      should(after[key]).eql(before[key]);
    }
    const io = new NodeIO();
    const input = (await io.readBinary(source)).getRoot();
    const output = (await io.readBinary(result)).getRoot();
    output
      .listAccessors()
      .forEach((a, i) =>
        should(a.getArray()).eql(input.listAccessors()[i].getArray())
      );
    const png = output.listTextures()[0].getImage();
    should(await sharp(png).metadata()).have.properties({
      format: 'png',
      width: 1024,
      height: 512,
      hasAlpha: true,
    });
    should(
      (
        await sharp(png)
          .extract({ left: 0, top: 0, width: 1, height: 1 })
          .raw()
          .toBuffer()
      )[3]
    ).be.approximately(128, 1);
  }).timeout(15000);

  it('keeps JPEG encoding and aspect ratio on an interactive preview', async () => {
    const jpeg = await sharp(await image(480, 1920))
      .jpeg()
      .toBuffer();
    const glb = changeManifest(await cubeGlb({ texturePng: jpeg }), (j) =>
      Object.assign(j.images[0], { mimeType: 'image/jpeg' })
    );
    const result = await generatePreview(glb);
    const doc = await new NodeIO().readBinary(result);
    const texture = doc.getRoot().listTextures()[0];
    should(texture.getMimeType()).equal('image/jpeg');
    should(texture.getSize()).eql([256, 1024]);
    should(await generatePreview(result)).be.null();
  });

  it('reduces further when the aggregate texture budget would be exceeded', async () => {
    const glb = await cubeGlb({ texturePng: await image(1024, 1024) });
    const many = changeManifest(glb, (json) => {
      Object.assign(json, {
        textures: Array.from({ length: 32 }, () => ({ source: 0 })),
      });
    });
    const output = await generatePreview(many);
    const doc = await new NodeIO().readBinary(output);
    should(doc.getRoot().listTextures()[0].getSize()).eql([512, 512]);
  });

  it('reports declared extensions as unsupported', async () => {
    const declared = changeManifest(await cubeGlb(), (j) =>
      Object.assign(j, { extensionsUsed: ['EXT_unknown'] })
    );
    await should(generatePreview(declared)).be.rejectedWith(
      'Unsupported GLB extension'
    );
  });

  it('reports undeclared nested extensions as unsupported', async () => {
    const nested = changeManifest(await cubeGlb(), (j) =>
      Object.assign(j.nodes[0], { extensions: { EXT_unknown: {} } })
    );
    await should(generatePreview(nested)).be.rejectedWith(
      'Unsupported GLB extension'
    );
  });

  it('rejects invalid headers, truncated buffers and external resources', async () => {
    const glb = await cubeGlb();
    for (const source of [
      Buffer.from('not glb'),
      glb.subarray(0, glb.length - 1),
      changeManifest(glb, (j) =>
        Object.assign(j.buffers[0], { uri: 'file:///external.bin' })
      ),
      changeManifest(glb, (j) =>
        Object.assign(j, { images: [{ uri: 'https://example.invalid/a.png' }] })
      ),
      changeManifest(glb, (j) =>
        Object.assign(j.bufferViews[0], { byteLength: 999999 })
      ),
      changeManifest(glb, (j) =>
        Object.assign(j.accessors[0], { byteOffset: 4 })
      ),
      changeManifest(glb, (j) =>
        Object.assign(j.accessors[0], { count: 100000000 })
      ),
    ]) {
      // eslint-disable-next-line no-await-in-loop
      await should(generatePreview(source)).be.rejected();
    }
  });

  it('rejects invalid image bytes and excessively wide images before resizing', async () => {
    const glb = await cubeGlb({ texturePng: await image(8193, 2) });
    await should(generatePreview(glb)).be.rejectedWith(/texture dimensions/);
    const invalid = await cubeGlb({ texturePng: Buffer.from('bad image') });
    await should(generatePreview(invalid)).be.rejected();
  });

  it('bounds worker execution time', async () => {
    await should(
      generatePreviewInWorker(await cubeGlb(), { timeoutMs: 1 })
    ).be.rejectedWith(/timed out/);
  });
});
