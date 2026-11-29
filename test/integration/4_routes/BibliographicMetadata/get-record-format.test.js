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

    describe('with several ids', () => {
      const get = (ids) =>
        supertest(sails.hooks.http.app)
          .get(`/api/v1/bibliographic-metadata/${ids}/format/marc21`)
          .set('Accept', 'application/json');

      it('should answer in the request order, not the database order', async () => {
        const res = await get('3,1,2').expect(200);
        should(res.body.map((entry) => entry.id)).eql([3, 1, 2]);
        res.body.forEach((entry) => {
          should(entry.metadata).be.ok();
          should(entry).not.have.property('error');
        });
      });

      it('should give each record its own metadata', async () => {
        const [ordered, reversed] = await Promise.all([
          get('1,2,3'),
          get('3,2,1'),
        ]);
        should(reversed.body.map((entry) => entry.metadata)).eql(
          ordered.body.map((entry) => entry.metadata).reverse()
        );
      });

      it('should keep the place of an id that does not exist', async () => {
        const res = await get('2,424242,1').expect(200);
        should(res.body.map((entry) => entry.id)).eql([2, 424242, 1]);
        should(res.body[1].metadata).be.null();
        should(res.body[1].error).equal('Record not found');
        should(res.body[0].metadata).be.ok();
        should(res.body[2].metadata).be.ok();
      });

      it('should answer once per occurrence of a duplicated id', async () => {
        const res = await get('1,1,2').expect(200);
        should(res.body.map((entry) => entry.id)).eql([1, 1, 2]);
        should(res.body[1].metadata).eql(res.body[0].metadata);
      });

      it('should answer 404 when none of the ids exists', async () => {
        await get('424242,424243').expect(404);
      });
    });
  });
});
