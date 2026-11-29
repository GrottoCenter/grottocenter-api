const supertest = require('supertest');
const should = require('should');
const AuthTokenService = require('../../AuthTokenService');

describe('Bibliographic Metadata features', () => {
  let userToken;
  let testDocumentId;

  before(async () => {
    userToken = await AuthTokenService.getRawBearerUserToken();
    const doc = await TDocument.findOne({ id: 1 });
    testDocumentId = doc.id;
  });

  describe('Get record format', () => {
    it('should return bad request when id is missing', (done) => {
      supertest(sails.hooks.http.app)
        .get('/api/v1/bibliographic-metadata//format/marc21')
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(404)
        .end(done);
    });

    it('should return bad request when format is missing', (done) => {
      supertest(sails.hooks.http.app)
        .get(`/api/v1/bibliographic-metadata/${testDocumentId}/format/`)
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(404)
        .end(done);
    });

    it('should return 400 listing the supported formats for an unknown format', async () => {
      const res = await supertest(sails.hooks.http.app)
        .get(`/api/v1/bibliographic-metadata/${testDocumentId}/format/Default`)
        .set('Accept', 'application/json')
        .expect(400);
      should(res.body.message).containEql('Default');
      should(res.body.message).containEql('marc21');
      should(res.body.message).containEql('unimarc');
    });

    it('should accept the format whatever its case', async () => {
      const res = await supertest(sails.hooks.http.app)
        .get(
          `/api/v1/bibliographic-metadata/${testDocumentId}/format/MARC21-IT`
        )
        .set('Accept', 'application/json')
        .expect(200);
      should(res.body).have.property('format', 'marc21');
      should(res.body).have.property('country', 'it');
    });

    it('should validate the format before looking up the documents', async () => {
      const res = await supertest(sails.hooks.http.app)
        .get('/api/v1/bibliographic-metadata/999999,999998/format/Default')
        .set('Accept', 'application/json')
        .expect(400);
      should(res.body.message).containEql('Unsupported format');
    });

    [
      'abc',
      '1,2,',
      ',',
      '99999999999',
      '1,99999999999',
      '0',
      '-1',
      '1e3',
      '1.5',
      '1,,2',
    ].forEach((ids) => {
      it(`should return 400 for the malformed ids "${ids}"`, async () => {
        const res = await supertest(sails.hooks.http.app)
          .get(`/api/v1/bibliographic-metadata/${ids}/format/unimarc`)
          .set('Accept', 'application/json')
          .expect(400);
        should(res.body.message).containEql('Invalid id');
      });
    });

    it('should return 400 above 100 ids and accept exactly 100', async () => {
      const ids = (n) => Array.from({ length: n }, (_, i) => i + 1).join(',');
      const tooMany = await supertest(sails.hooks.http.app)
        .get(`/api/v1/bibliographic-metadata/${ids(101)}/format/unimarc`)
        .set('Accept', 'application/json')
        .expect(400);
      should(tooMany.body.message).containEql('at most 100');
      const res = await supertest(sails.hooks.http.app)
        .get(`/api/v1/bibliographic-metadata/${ids(100)}/format/unimarc`)
        .set('Accept', 'application/json')
        .expect(200);
      should(res.body).be.an.Array();
    });

    it('should return not found for non-existent document', (done) => {
      supertest(sails.hooks.http.app)
        .get('/api/v1/bibliographic-metadata/999999/format/marc21')
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(404)
        .end((err, res) => {
          if (err) return done(err);
          should(res.body.message).containEql('not found');
          return done();
        });
    });

    it('should get single record in marc21 format', (done) => {
      supertest(sails.hooks.http.app)
        .get(`/api/v1/bibliographic-metadata/${testDocumentId}/format/marc21`)
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(200)
        .end((err, res) => {
          if (err) return done(err);
          should(res.body).have.property('metadata');
          should(res.body).have.property('format', 'marc21');
          should(res.body).not.be.an.Array();
          return done();
        });
    });

    it('should get record with country format', (done) => {
      supertest(sails.hooks.http.app)
        .get(
          `/api/v1/bibliographic-metadata/${testDocumentId}/format/marc21-FR`
        )
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(200)
        .end((err, res) => {
          if (err) return done(err);
          should(res.body).have.property('metadata');
          should(res.body).have.property('format', 'marc21');
          should(res.body).have.property('country');
          return done();
        });
    });

    it('should handle multiple document IDs', async () => {
      const doc2 = await TDocument.findOne({ id: 2 });
      if (!doc2) return;

      await supertest(sails.hooks.http.app)
        .get(
          `/api/v1/bibliographic-metadata/${testDocumentId},${doc2.id}/format/marc21`
        )
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(200)
        .then((res) => {
          should(res.body).be.an.Array();
          should(res.body.length).be.greaterThan(0);
          should(res.body[0]).have.property('metadata');
          should(res.body[0]).have.property('format', 'marc21');
        });
    });
  });
});
