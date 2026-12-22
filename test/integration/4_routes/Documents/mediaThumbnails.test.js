const supertest = require('supertest');
const should = require('should');

describe('Document media thumbnails (#1963, #2129)', () => {
  for (const [fileFormat, suffix] of [
    [1, 'pdf'],
    [6, 'mp4'],
  ]) {
    it(`exposes partial ${suffix} posters only alongside their original`, async () => {
      const file = await TFile.create({
        dateInscription: new Date(),
        fileName: `media.${suffix}`,
        path: `original.${suffix}`,
        fileFormat,
        document: 1,
        isValidated: true,
      }).fetch();
      const fetchFile = async () => {
        const { body } = await supertest(sails.hooks.http.app)
          .get('/api/v1/documents/1')
          .expect(200);
        return body.files.find((f) => f.id === file.id);
      };
      try {
        const pending = await fetchFile();
        should(pending.thumbnails).be.null();
        const key = `thumbnails/small/media/v1/${file.id}-test.webp`;
        await TFile.updateOne(file.id).set({ thumbnailSmall: key });
        const ready = await fetchFile();
        should(ready.thumbnails).eql({
          small: FileService.document.getUrl(key),
          medium: null,
          large: null,
        });
        should(ready.completePath).equal(pending.completePath);
        should(ready.modelPreviewUrl).be.null();
        await TFile.updateOne(file.id).set({ isValidated: false });
        should(await fetchFile()).be.undefined();
      } finally {
        await TFile.destroyOne(file.id);
      }
    });
  }
});
