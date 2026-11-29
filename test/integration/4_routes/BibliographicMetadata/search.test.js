const supertest = require('supertest');
const sinon = require('sinon');

describe('BibliographicMetadata search', () => {
  describe('POST /api/v1/bibliographic-metadata/search', () => {
    it('should return 200 with empty body', (done) => {
      supertest(sails.hooks.http.app)
        .post('/api/v1/bibliographic-metadata/search')
        .send({})
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200)
        .then((res) => {
          res.body.should.have.property('data').which.is.an.Array();
          res.body.data.should.have.length(0);
          res.body.should.have.property('total', 0);
          done();
        })
        .catch(done);
    });

    it('should return 200 with search results and total', async () => {
      const stub = sinon
        .stub(sails.services.bibliographicmetadataservice, 'searchMetadata')
        .resolves({ rows: [{ id: 1, title: 'Test' }], total: 1 });

      try {
        const res = await supertest(sails.hooks.http.app)
          .post('/api/v1/bibliographic-metadata/search')
          .send({ query: 'test' })
          .set('Content-type', 'application/json')
          .set('Accept', 'application/json')
          .expect(200);
        res.body.data.should.deepEqual([{ id: 1, title: 'Test' }]);
        res.body.total.should.equal(1);
      } finally {
        stub.restore();
      }
    });

    it('should return 400 with a diagnostic on an unsupported field', async () => {
      const res = await supertest(sails.hooks.http.app)
        .post('/api/v1/bibliographic-metadata/search')
        .send({ and: [{ title: 'Document' }, { publication_year: 1990 }] })
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(400);
      res.body.should.have.property('error', 'UNSUPPORTED_SEARCH_FIELD');
      res.body.should.have.property('field', 'publication_year');
    });

    it('should accept the any field and return matching records', async () => {
      const res = await supertest(sails.hooks.http.app)
        .post('/api/v1/bibliographic-metadata/search')
        .send({ any: 'Document' })
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);
      res.body.data.length.should.be.greaterThan(0);
      res.body.total.should.equal(res.body.data.length);
    });

    const search = (body) =>
      supertest(sails.hooks.http.app)
        .post('/api/v1/bibliographic-metadata/search')
        .send(body)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json');

    it('should match % and _ literally instead of as wildcards', async () => {
      // None of the fixtures contains `%`, `\\`, `__` or `D_c`
      for (const term of ['%%', '__', '\\\\', 'Doc%', 'D_c']) {
        for (const field of ['title', 'any', 'author', 'publisher']) {
          // eslint-disable-next-line no-await-in-loop
          const res = await search({ [field]: term }).expect(200);
          res.body.total.should.equal(0, `${field}=${term}`);
        }
      }
    });

    it('should match a literal underscore, and no longer any character in its place', async () => {
      // Fixture titles "Document 3|5|10|16|19 on interactive_resource"
      for (const field of ['title', 'any']) {
        // eslint-disable-next-line no-await-in-loop
        const exact = await search({ [field]: 'interactive_resource' }).expect(
          200
        );
        exact.body.total.should.equal(5, `${field}: literal _`);
        // eslint-disable-next-line no-await-in-loop
        const other = await search({ [field]: 'interactive resource' }).expect(
          200
        );
        other.body.total.should.equal(0, `${field}: _ is not a wildcard`);
      }
    });

    it('should answer 400 for a text term shorter than two characters', async () => {
      for (const field of ['title', 'any', 'author', 'publisher']) {
        // eslint-disable-next-line no-await-in-loop
        const res = await search({ [field]: '%' }).expect(400);
        res.body.should.have.property('error', 'UNSUPPORTED_SEARCH_FIELD');
        res.body.should.have.property('field', field);
        res.body.message.should.match(/at least 2 characters/);
      }
      await search({ title: ' a ' }).expect(400);
    });

    it('should return a total larger than data.length when truncated', async () => {
      const original = sails.config.custom.biblioSearchMaxRows;
      sails.config.custom.biblioSearchMaxRows = 1;
      try {
        const res = await supertest(sails.hooks.http.app)
          .post('/api/v1/bibliographic-metadata/search')
          .send({ title: 'Document' })
          .set('Content-type', 'application/json')
          .set('Accept', 'application/json')
          .expect(200);
        res.body.data.should.have.length(1);
        res.body.total.should.be.greaterThan(res.body.data.length);
      } finally {
        sails.config.custom.biblioSearchMaxRows = original;
      }
    });
  });
});
