const supertest = require('supertest');
const should = require('should');
const AuthTokenService = require('../../AuthTokenService');

describe('Document update-with-new-entities', () => {
  let moderatorToken;
  let testDocId;

  before(async () => {
    moderatorToken = await AuthTokenService.getRawBearerModeratorToken();
    const doc = await TDocument.create({
      author: 1,
      type: 1,
      license: 1,
      isValidated: true,
    }).fetch();
    testDocId = doc.id;
  });

  after(async () => {
    await TDocument.destroy({ id: testDocId });
  });

  describe('Update with new entities', () => {
    it('should return 404 when document does not exist', (done) => {
      supertest(sails.hooks.http.app)
        .put('/api/v1/documents/999999/new-entities')
        .send({
          document: { title: 'Test' },
          newAuthors: [],
          newDescriptions: [],
        })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(404, done);
    });

    it('should return 404 when document is deleted', async () => {
      const deletedDoc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
        isDeleted: true,
      }).fetch();
      await supertest(sails.hooks.http.app)
        .put(`/api/v1/documents/${deletedDoc.id}/new-entities`)
        .send({
          document: { title: 'Test' },
          newAuthors: [],
          newDescriptions: [],
        })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(404);
    });

    it('should update document without new entities', (done) => {
      supertest(sails.hooks.http.app)
        .put(`/api/v1/documents/${testDocId}/new-entities`)
        .send({
          document: { authors: [1], descriptions: [] },
          newAuthors: [],
          newDescriptions: [],
        })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200)
        .end((err, res) => {
          if (err) return done(err);
          should(res.body).have.property('id', testDocId);
          return done();
        });
    });

    it('should update document with new authors', (done) => {
      supertest(sails.hooks.http.app)
        .put(`/api/v1/documents/${testDocId}/new-entities`)
        .send({
          document: { authors: [1], descriptions: [] },
          newAuthors: [{ name: 'New Author', surname: 'Test' }],
          newDescriptions: [],
        })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200)
        .end(async (err, res) => {
          if (err) return done(err);
          should(res.body).have.property('id', testDocId);
          const doc = await TDocument.findOne(testDocId).populate('authors');
          should(doc.authors.length).be.greaterThan(1);
          return done();
        });
    });

    it('should return 400 when new description is missing language', (done) => {
      supertest(sails.hooks.http.app)
        .put(`/api/v1/documents/${testDocId}/new-entities`)
        .send({
          document: { authors: [1], descriptions: [] },
          newAuthors: [],
          newDescriptions: [
            {
              title: 'No Language Desc',
              body: 'Missing language field',
              author: 1,
            },
          ],
        })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(400)
        .end((err, res) => {
          if (err) return done(err);
          should(res.text).match(/language/);
          return done();
        });
    });

    it('should update document with new descriptions', (done) => {
      supertest(sails.hooks.http.app)
        .put(`/api/v1/documents/${testDocId}/new-entities`)
        .send({
          document: { authors: [1], descriptions: [] },
          newAuthors: [],
          newDescriptions: [
            {
              title: 'New Desc',
              body: 'Test body',
              language: 'eng',
              author: 1,
            },
          ],
        })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200)
        .end(async (err, res) => {
          if (err) return done(err);
          should(res.body).have.property('id', testDocId);
          const doc =
            await TDocument.findOne(testDocId).populate('descriptions');
          should(doc.descriptions.length).be.greaterThan(0);
          return done();
        });
    });

    it('should update document with both new authors and descriptions', (done) => {
      supertest(sails.hooks.http.app)
        .put(`/api/v1/documents/${testDocId}/new-entities`)
        .send({
          document: { authors: [1], descriptions: [] },
          newAuthors: [
            {
              name: 'Another',
              surname: 'Author',
              mail: `test-${Date.now()}@example.com`,
            },
          ],
          newDescriptions: [
            {
              title: 'Another Desc',
              body: 'Another body',
              language: 'fra',
              author: 1,
            },
          ],
        })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200)
        .end(async (err, res) => {
          if (err) return done(err);
          should(res.body).have.property('id', testDocId);
          return done();
        });
    });

    it('should replace authors collection (remove old, add new)', async () => {
      // Seed doc with caver 1 as author
      await TDocument.replaceCollection(testDocId, 'authors').members([1]);

      await supertest(sails.hooks.http.app)
        .put(`/api/v1/documents/${testDocId}/new-entities`)
        .send({
          document: { authors: [6] },
          newAuthors: [],
          newDescriptions: [],
        })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);

      const doc = await TDocument.findOne(testDocId).populate('authors');
      const authorIds = doc.authors.map((a) => a.id);
      // Caver 6 should be present, caver 1 should have been replaced
      should(authorIds).containEql(6);
      should(authorIds).not.containEql(1);
    });

    it('should clear authors collection when empty array is sent', async () => {
      // Seed doc with caver 1 as author
      await TDocument.replaceCollection(testDocId, 'authors').members([1]);

      await supertest(sails.hooks.http.app)
        .put(`/api/v1/documents/${testDocId}/new-entities`)
        .send({
          document: { authors: [] },
          newAuthors: [],
          newDescriptions: [],
        })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);

      const doc = await TDocument.findOne(testDocId).populate('authors');
      should(doc.authors).have.length(0);
    });

    it('should leave authors unchanged when field is absent from request', async () => {
      // Seed doc with caver 1 as author
      await TDocument.replaceCollection(testDocId, 'authors').members([1]);

      await supertest(sails.hooks.http.app)
        .put(`/api/v1/documents/${testDocId}/new-entities`)
        .send({
          // authors is intentionally absent
          document: { type: 1 },
          newAuthors: [],
          newDescriptions: [],
        })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);

      const doc = await TDocument.findOne(testDocId).populate('authors');
      const authorIds = doc.authors.map((a) => a.id);
      should(authorIds).containEql(1);
    });

    it('should replace authorsOrganization collection', async () => {
      // Seed with grotto 2
      await TDocument.replaceCollection(
        testDocId,
        'authorsOrganization'
      ).members([2]);

      await supertest(sails.hooks.http.app)
        .put(`/api/v1/documents/${testDocId}/new-entities`)
        .send({
          document: { authorsOrganization: [1] },
          newAuthors: [],
          newDescriptions: [],
        })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);

      const doc = await TDocument.findOne(testDocId).populate(
        'authorsOrganization'
      );
      const grottoIds = doc.authorsOrganization.map((g) => g.id);
      should(grottoIds).containEql(1);
      should(grottoIds).not.containEql(2);
    });

    it('should ignore stale authorsGrotto field sent by old clients', async () => {
      // Seed with grotto 1 as an existing org author
      await TDocument.replaceCollection(
        testDocId,
        'authorsOrganization'
      ).members([1]);

      await supertest(sails.hooks.http.app)
        .put(`/api/v1/documents/${testDocId}/new-entities`)
        .send({
          // stale client sends old field name — must have no effect
          document: { authorsGrotto: [2] },
          newAuthors: [],
          newDescriptions: [],
        })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);

      const doc = await TDocument.findOne(testDocId).populate(
        'authorsOrganization'
      );
      const grottoIds = doc.authorsOrganization.map((g) => g.id);
      // grotto 1 must be untouched — authorsGrotto was silently ignored
      should(grottoIds).containEql(1);
      should(grottoIds).not.containEql(2);
    });

    it('should preserve existing authors when newAuthors are added without document.authors', async () => {
      // Seed doc with caver 1 as an existing author
      await TDocument.replaceCollection(testDocId, 'authors').members([1]);

      await supertest(sails.hooks.http.app)
        .put(`/api/v1/documents/${testDocId}/new-entities`)
        .send({
          // document.authors is intentionally absent — client only wants to add a new caver
          document: { type: 1 },
          newAuthors: [
            {
              name: 'Extra',
              surname: 'Author',
              mail: `extra-author-${Date.now()}@example.com`,
            },
          ],
          newDescriptions: [],
        })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);

      const doc = await TDocument.findOne(testDocId).populate('authors');
      const authorIds = doc.authors.map((a) => a.id);
      // Caver 1 must still be present — not silently wiped by the new author merge
      should(authorIds).containEql(1);
      // At least one extra author was added
      should(doc.authors.length).be.greaterThan(1);
    });

    it('should return 400 for an author id that does not exist', async () => {
      await TDocument.replaceCollection(testDocId, 'authors').members([1]);

      const res = await supertest(sails.hooks.http.app)
        .put(`/api/v1/documents/${testDocId}/new-entities`)
        .send({
          document: { type: 1, authors: [99999999] },
          newAuthors: [],
          newDescriptions: [],
        })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        // Without the pre-flight check replaceCollection fails on
        // j_document_caver_author_t_caver_fk and this is a 500.
        .expect(400);

      should(JSON.stringify(res.body ?? res.text)).match(/99999999/);

      // Nothing must have been written — the check runs before the transaction.
      const doc = await TDocument.findOne(testDocId).populate('authors');
      should(doc.authors.map((a) => a.id)).deepEqual([1]);
    });

    it('should return 400 for a subject code that does not exist', async () => {
      await supertest(sails.hooks.http.app)
        .put(`/api/v1/documents/${testDocId}/new-entities`)
        .send({
          // 9.99 is absent from test/fixtures/tsubject.json
          document: { type: 1, subjects: ['9.99'] },
          newAuthors: [],
          newDescriptions: [],
        })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(400);
    });

    // The primary keys are int4. A finite value outside that domain makes the
    // adapter throw while evaluating the lookup criterion, so these returned 500
    // even with the existence check in place.
    const outOfDomainIds = [
      ['a fractional author id', 1.5],
      ['an author id beyond int4', 2147483648],
    ];

    outOfDomainIds.forEach(([label, badId]) => {
      it(`should return 400 for ${label}`, async () => {
        await TDocument.replaceCollection(testDocId, 'authors').members([1]);

        await supertest(sails.hooks.http.app)
          .put(`/api/v1/documents/${testDocId}/new-entities`)
          .send({
            document: { type: 1, authors: [badId] },
            newAuthors: [],
            newDescriptions: [],
          })
          .set('Authorization', moderatorToken)
          .set('Content-type', 'application/json')
          .set('Accept', 'application/json')
          .expect(400);

        const doc = await TDocument.findOne(testDocId).populate('authors');
        should(doc.authors.map((a) => a.id)).deepEqual([1]);
      });
    });
  });
  describe('Identifier PDF page offset (#1936)', () => {
    let docId;

    const send = (document) =>
      supertest(sails.hooks.http.app)
        .put(`/api/v1/documents/${docId}/new-entities`)
        .send({ document, newAuthors: [], newDescriptions: [] })
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json');

    const storedOffset = async () =>
      (await TDocument.findOne(docId)).identifierPdfPageOffset;

    beforeEach(async () => {
      const doc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
        isValidated: true,
        identifier: 'https://example.org/bulletin.pdf',
        identifierType: 'url',
        identifierPdfPageOffset: 3,
      }).fetch();
      docId = doc.id;
    });

    afterEach(async () => {
      await TDocument.destroy({ id: docId });
    });

    it('should set positive, negative and zero offsets', async () => {
      await send({ identifierPdfPageOffset: 1 }).expect(200);
      should(await storedOffset()).equal(1);
      await send({ identifierPdfPageOffset: '-126' }).expect(200);
      should(await storedOffset()).equal(-126);
      await send({ identifierPdfPageOffset: 0 }).expect(200);
      should(await storedOffset()).equal(0);
    });

    it('should clear the offset with null', async () => {
      await send({ identifierPdfPageOffset: null }).expect(200);
      should(await storedOffset()).be.null();
    });

    it('should leave the offset unchanged when it is omitted', async () => {
      await send({ pages: '12-14' }).expect(200);
      should(await storedOffset()).equal(3);
    });

    it('should clear the offset when the URL changes without one', async () => {
      await send({ identifier: 'https://example.org/other.pdf' }).expect(200);
      should(await storedOffset()).be.null();
    });

    it('should keep a replacement offset sent with a new URL', async () => {
      await send({
        identifier: 'https://example.org/other.pdf',
        identifierType: 'url',
        identifierPdfPageOffset: 5,
      }).expect(200);
      should(await storedOffset()).equal(5);
    });

    it('should return 400 for an offset on a non-URL identifier', async () => {
      await send({
        identifier: '1234-5678',
        identifierType: 'issn',
        identifierPdfPageOffset: 1,
      }).expect(400);
      should(await storedOffset()).equal(3);
    });

    it('should return 400 for a fractional offset', async () => {
      await send({ identifierPdfPageOffset: 1.5 }).expect(400);
      should(await storedOffset()).equal(3);
    });
  });
});
