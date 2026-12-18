const should = require('should');
const supertest = require('supertest');

describe('GET /documents/:id interactive preview (#2123)', () => {
  let file;
  beforeEach(async () => {
    file = await TFile.create({
      dateInscription: new Date(),
      fileName: 'scan.glb',
      path: 'scan.glb',
      fileFormat: 104,
      document: 1,
      isValidated: true,
      thumbnailLarge: 'thumbnails/large/scan.webp',
    }).fetch();
  });
  afterEach(async () => {
    await TFile.destroyOne(file.id);
  });

  const fetchFile = async () => {
    const { body } = await supertest(sails.hooks.http.app)
      .get('/api/v1/documents/1')
      .expect(200);
    return body.files.find((f) => f.id === file.id);
  };

  it('keeps the original and poster available before, after and without a preview', async () => {
    const pending = await fetchFile();
    should(pending.modelPreviewUrl).be.null();
    should(pending.completePath).endWith('/scan.glb');
    should(pending.thumbnails.large).endWith('/thumbnails/large/scan.webp');
    await TFile.updateOne(file.id).set({
      modelPreviewPath: 'model-previews/v1/scan.glb',
    });
    const ready = await fetchFile();
    should(ready.modelPreviewUrl).endWith('/model-previews/v1/scan.glb');
    should(ready.completePath).equal(pending.completePath);
    should(ready.thumbnails).eql(pending.thumbnails);
    await TFile.updateOne(file.id).set({ modelPreviewPath: file.path });
    should((await fetchFile()).modelPreviewUrl).equal(pending.completePath);
  });
  it('excludes the preview of an unvalidated attachment', async () => {
    await TFile.updateOne(file.id).set({
      isValidated: false,
      modelPreviewPath: 'private.glb',
    });
    should(await fetchFile()).be.undefined();
  });
});
