const should = require('should');
const supertest = require('supertest');
const AuthTokenService = require('../../AuthTokenService');

const json = (req) =>
  req.set('Content-type', 'application/json').set('Accept', 'application/json');

// #1961: descriptions, names, observations and documents of a point.
describe('Point related resources', () => {
  let userToken;
  let point;
  const createdDocumentIds = [];
  const createdObservationIds = [];

  before(async () => {
    userToken = await AuthTokenService.getRawBearerUserToken();
    point = await TPoint.create({
      label: 'Related point',
      author: 1,
      underground: true,
    }).fetch();
  });

  after(async () => {
    await TObservation.destroy({ id: createdObservationIds });
    await TDescription.destroy({ point: point.id });
    await TDescription.destroy({ point: point.id });
    await TName.destroy({ point: point.id });
    await TName.destroy({ point: point.id });
    await TDocument.destroy({ id: createdDocumentIds });
    await TPoint.destroy({ id: point.id });
  });

  describe('POST /api/v1/descriptions', () => {
    ['pointId', 'point'].forEach((param) => {
      it(`creates a description of a point with ${param}`, async () => {
        const res = await json(
          supertest(sails.hooks.http.app)
            .post('/api/v1/descriptions')
            .set('Authorization', userToken)
            .send({
              title: `By ${param}`,
              body: 'Body',
              language: 'fra',
              [param]: point.id,
            })
        ).expect(200);
        const stored = await TDescription.findOne({ id: res.body.id });
        should(stored).have.property('point', point.id);
      });
    });

    it('returns 400 for a deleted point', async () => {
      const deleted = await TPoint.create({
        label: 'Deleted related point',
        author: 1,
        underground: true,
        isDeleted: true,
      }).fetch();
      await json(
        supertest(sails.hooks.http.app)
          .post('/api/v1/descriptions')
          .set('Authorization', userToken)
          .send({
            title: 'T',
            body: 'B',
            language: 'fra',
            pointId: deleted.id,
          })
      ).expect(400);
      await TPoint.destroy({ id: deleted.id });
    });
  });

  describe('GET /api/v1/points/:id', () => {
    it('includes the descriptions, names and latest observations', async () => {
      await TName.create({
        author: 1,
        name: 'Other name',
        language: 'fra',
        isMain: false,
        point: point.id,
      });
      const observations = await Promise.all(
        ['2026-01-01', '2026-03-01', '2026-02-01'].map((date) =>
          TObservation.create({
            author: 1,
            point: point.id,
            observationType: 1,
            observationTypeCode: 'TEST',
            observationDate: new Date(date),
          }).fetch()
        )
      );
      const deletedObservation = await TObservation.create({
        author: 1,
        point: point.id,
        observationType: 1,
        observationTypeCode: 'TEST',
        isDeleted: true,
      }).fetch();
      createdObservationIds.push(
        ...observations.map((o) => o.id),
        deletedObservation.id
      );

      const res = await json(
        supertest(sails.hooks.http.app).get(`/api/v1/points/${point.id}`)
      ).expect(200);
      should(res.body.descriptionCount).equal(2);
      should(res.body.descriptions.map((d) => d.title)).containDeep([
        'By pointId',
        'By point',
      ]);
      should(res.body.names.map((n) => n.name)).deepEqual(['Other name']);
      should(res.body.observationCount).equal(3);
      should(res.body.observations.map((o) => o.id)).deepEqual([
        observations[1].id,
        observations[2].id,
        observations[0].id,
      ]);
      should(res.body.observations[0]).have.keys(
        'id',
        'observationDate',
        'observationTypeCode',
        'dateInscription'
      );
    });
  });

  describe('GET /api/v1/points/:id/documents', () => {
    it('pages the non-deleted documents attached to the point, by id', async () => {
      const documents = await Promise.all(
        [false, false, false, true].map((isDeleted) =>
          TDocument.create({
            author: 1,
            type: 13,
            license: 1,
            point: point.id,
            isDeleted,
          }).fetch()
        )
      );
      createdDocumentIds.push(...documents.map((d) => d.id));
      const live = documents
        .filter((d) => !d.isDeleted)
        .map((d) => d.id)
        .sort((a, b) => a - b);

      const get = (page) =>
        json(
          supertest(sails.hooks.http.app).get(
            `/api/v1/points/${point.id}/documents?page=${page}&size=2`
          )
        ).expect(200);
      const [first, second] = await Promise.all([get(1), get(2)]);
      should(first.body).match({ page: 1, size: 2, total: 3 });
      should(
        [...first.body.documents, ...second.body.documents].map((d) => d.id)
      ).deepEqual(live);
    });

    it('returns 400 for a size over 100', async () => {
      await json(
        supertest(sails.hooks.http.app).get(
          `/api/v1/points/${point.id}/documents?size=101`
        )
      ).expect(400);
    });

    it('returns 404 for an unknown point', async () => {
      await json(
        supertest(sails.hooks.http.app).get('/api/v1/points/999999/documents')
      ).expect(404);
    });
  });
});
