const should = require('should');
const supertest = require('supertest');
const AuthTokenService = require('../../AuthTokenService');

const json = (req) =>
  req.set('Content-type', 'application/json').set('Accept', 'application/json');

// #1961: restoration, permanent deletion and deleted-point access, for each
// role of the matrix (roles are not hierarchical).
describe('Point lifecycle', () => {
  const tokens = {};
  let planDocumentId;
  let fileId;
  const createdPointIds = [];
  const createdObservationIds = [];

  const createPoint = async (data = {}) => {
    const point = await TPoint.create({
      label: 'Lifecycle point',
      cave: 1,
      author: 1,
      underground: true,
      ...data,
    }).fetch();
    createdPointIds.push(point.id);
    return point;
  };

  const request = (method, url, role) => {
    const req = supertest(sails.hooks.http.app)[method](url);
    if (role !== 'anonymous') req.set('Authorization', tokens[role]);
    return json(req);
  };

  before(async () => {
    tokens.user = await AuthTokenService.getRawBearerUserToken();
    tokens.moderator = await AuthTokenService.getRawBearerModeratorToken();
    tokens.administrator = await AuthTokenService.getRawBearerAdminToken();
    tokens.both = await AuthTokenService.getRawBearerAllGroupsToken();
    const plan = await TDocument.create({
      author: 1,
      type: 13,
      cave: 1,
      isValidated: true,
      license: 1,
    }).fetch();
    planDocumentId = plan.id;
    fileId = (
      await TFile.create({
        document: plan.id,
        fileFormat: 103,
        fileName: 'plan.svg',
        path: 'plan.svg',
        isValidated: true,
        dateInscription: new Date(),
      }).fetch()
    ).id;
  });

  after(async () => {
    await TObservation.destroy({ id: createdObservationIds });
    await TDescription.destroy({ point: createdPointIds });
    await TDescription.destroy({ point: createdPointIds });
    await TName.destroy({ point: createdPointIds });
    await TName.destroy({ point: createdPointIds });
    await TDocument.update({ point: createdPointIds }).set({ point: null });
    await JPointFilePosition.destroy({ point: createdPointIds });
    await TPoint.destroy({ id: createdPointIds });
    await TFile.destroy({ id: fileId });
    await TDocument.destroy({ id: planDocumentId });
  });

  describe('Deleted-point access', () => {
    const cases = [
      ['anonymous', 404],
      ['user', 404],
      ['moderator', 200],
      ['administrator', 200],
      ['both', 200],
    ];

    cases.forEach(([role, status]) => {
      it(`answers ${status} to ${role} for the details and positions of a deleted point`, async () => {
        const point = await createPoint({ isDeleted: true });
        const details = await request(
          'get',
          `/api/v1/points/${point.id}`,
          role
        ).expect(status);
        if (status === 200) should(details.body.isDeleted).be.true();
        await request(
          'get',
          `/api/v1/points/${point.id}/positions`,
          role
        ).expect(status);
        await request(
          'get',
          `/api/v1/points/${point.id}/documents`,
          role
        ).expect(status);
      });
    });

    it('keeps deleted points out of the list', async () => {
      const label = `deleted-list-${Date.now()}`;
      await createPoint({ label, isDeleted: true });
      const res = await request(
        'get',
        `/api/v1/points?query=${label}`,
        'both'
      ).expect(200);
      should(res.body.total).equal(0);
    });
  });

  describe('POST /api/v1/points/:id/restore', () => {
    it('returns 401 without a token', async () => {
      const point = await createPoint({ isDeleted: true });
      await request(
        'post',
        `/api/v1/points/${point.id}/restore`,
        'anonymous'
      ).expect(401);
    });

    it('returns 403 for a regular user', async () => {
      const point = await createPoint({ isDeleted: true });
      await request(
        'post',
        `/api/v1/points/${point.id}/restore`,
        'user'
      ).expect(403);
      should((await TPoint.findOne({ id: point.id })).isDeleted).be.true();
    });

    ['moderator', 'administrator', 'both'].forEach((role) => {
      it(`restores a deleted point for ${role}`, async () => {
        const point = await createPoint({ isDeleted: true });
        const res = await request(
          'post',
          `/api/v1/points/${point.id}/restore`,
          role
        ).expect(200);
        should(res.body).match({ id: point.id, isDeleted: false });
        should(res.body.reviewer).be.an.Object();
        should((await TPoint.findOne({ id: point.id })).isDeleted).be.false();
      });
    });

    it('returns 404 for a point that is not deleted', async () => {
      const point = await createPoint();
      await request(
        'post',
        `/api/v1/points/${point.id}/restore`,
        'moderator'
      ).expect(404);
    });

    it('returns 404 for an unknown point', async () => {
      await request(
        'post',
        '/api/v1/points/999999/restore',
        'moderator'
      ).expect(404);
    });

    it('brings the point back with its positions', async () => {
      const point = await createPoint({ isDeleted: true });
      await JPointFilePosition.create({
        point: point.id,
        file: fileId,
        u: 1,
        v: 0,
      });
      const res = await request(
        'post',
        `/api/v1/points/${point.id}/restore`,
        'moderator'
      ).expect(200);
      should(res.body.positionCount).equal(1);
    });

    describe('administrative area', () => {
      let enqueueStub;

      beforeEach(() => {
        // eslint-disable-next-line global-require
        const sinon = require('sinon');
        enqueueStub = sinon
          .stub(sails.services.enrichmentqueueservice, 'enqueue')
          .resolves('job');
      });

      afterEach(() => enqueueStub.restore());

      it('requests the area of a point with coordinates restored without one', async () => {
        // Created or moved, then deleted before its job ran: the job skipped it.
        const point = await createPoint({
          underground: false,
          latitude: '45.9',
          longitude: '6.12',
          isDeleted: true,
        });
        await request(
          'post',
          `/api/v1/points/${point.id}/restore`,
          'moderator'
        ).expect(200);
        should(enqueueStub.callCount).equal(1);
        should(enqueueStub.firstCall.args).deepEqual([point.id, 'point']);
      });

      it('requests nothing for a point restored with its area or without coordinates', async () => {
        const resolved = await createPoint({
          underground: false,
          latitude: '45.9',
          longitude: '6.12',
          country: 'FR',
          city: 'Annecy',
          isDeleted: true,
        });
        const svgOnly = await createPoint({ isDeleted: true });
        await request(
          'post',
          `/api/v1/points/${resolved.id}/restore`,
          'moderator'
        ).expect(200);
        await request(
          'post',
          `/api/v1/points/${svgOnly.id}/restore`,
          'moderator'
        ).expect(200);
        should(enqueueStub.callCount).equal(0);
      });
    });
  });

  describe('DELETE /api/v1/points/:id?isPermanent', () => {
    it('soft-deletes by default, for a moderator', async () => {
      const point = await createPoint();
      await request('delete', `/api/v1/points/${point.id}`, 'moderator').expect(
        200
      );
      should((await TPoint.findOne({ id: point.id })).isDeleted).be.true();
    });

    ['false', '0'].forEach((value) => {
      it(`soft-deletes with isPermanent=${value}`, async () => {
        const point = await createPoint();
        await request(
          'delete',
          `/api/v1/points/${point.id}?isPermanent=${value}`,
          'moderator'
        ).expect(200);
        const stored = await TPoint.findOne({ id: point.id });
        should(stored).have.property('isDeleted', true);
      });
    });

    it('returns 400 for an invalid isPermanent, before anything is written', async () => {
      const point = await createPoint();
      await request(
        'delete',
        `/api/v1/points/${point.id}?isPermanent=yes`,
        'administrator'
      ).expect(400);
      should((await TPoint.findOne({ id: point.id })).isDeleted).be.false();
    });

    it('returns 403 to a moderator-only account for a permanent delete', async () => {
      const point = await createPoint();
      await request(
        'delete',
        `/api/v1/points/${point.id}?isPermanent=true`,
        'moderator'
      ).expect(403);
      const stored = await TPoint.findOne({ id: point.id });
      should(stored).have.property('isDeleted', false);
    });

    it('returns 404 for an unknown point', async () => {
      await request(
        'delete',
        '/api/v1/points/999999?isPermanent=true',
        'administrator'
      ).expect(404);
    });

    ['administrator', 'both'].forEach((role) => {
      it(`permanently deletes a point for ${role}, already soft-deleted or not`, async () => {
        const [live, deleted] = await Promise.all([
          createPoint(),
          createPoint({ isDeleted: true }),
        ]);
        for (const point of [live, deleted]) {
          // eslint-disable-next-line no-await-in-loop
          const res = await request(
            'delete',
            `/api/v1/points/${point.id}?isPermanent=1`,
            role
          ).expect(200);
          should(res.body).match({ id: point.id, isDeleted: true });
          // eslint-disable-next-line no-await-in-loop
          should(await TPoint.findOne({ id: point.id })).be.undefined();
        }
      });
    });

    it('removes positions, descriptions and names, and detaches documents', async () => {
      const point = await createPoint();
      const attached = await TDocument.create({
        author: 1,
        type: 13,
        license: 1,
        point: point.id,
      }).fetch();
      await JPointFilePosition.create({
        point: point.id,
        file: fileId,
        u: 1,
        v: 0,
      });
      await TDescription.create({
        author: 1,
        title: 'T',
        body: 'B',
        language: 'fra',
        point: point.id,
      });
      await TName.create({
        author: 1,
        name: 'N',
        language: 'fra',
        isMain: true,
        point: point.id,
      });

      const res = await request(
        'delete',
        `/api/v1/points/${point.id}?isPermanent=true`,
        'administrator'
      ).expect(200);
      should(res.body).match({
        positionCount: 0,
        documents: [],
      });

      should(await TPoint.findOne({ id: point.id })).be.undefined();
      should(await JPointFilePosition.count({ point: point.id })).equal(0);
      should(await TDescription.count({ point: point.id })).equal(0);
      should(await TName.count({ point: point.id })).equal(0);
      const document = await TDocument.findOne({ id: attached.id });
      should(document).have.property('point', null);
      await TDocument.destroy({ id: attached.id });
    });

    it('refuses with 409 and changes nothing while an observation references the point', async () => {
      const point = await createPoint();
      const observation = await TObservation.create({
        author: 1,
        point: point.id,
        observationType: 1,
        observationTypeCode: 'TEST',
        isDeleted: true,
      }).fetch();
      createdObservationIds.push(observation.id);
      await JPointFilePosition.create({
        point: point.id,
        file: fileId,
        u: 1,
        v: 0,
      });

      const res = await request(
        'delete',
        `/api/v1/points/${point.id}?isPermanent=true`,
        'administrator'
      ).expect(409);
      should(res.body).match({
        code: 'E_POINT_HAS_DEPENDENCIES',
        metadata: { observations: [observation.id], riggings: [] },
      });

      const stored = await TPoint.findOne({ id: point.id });
      should(stored).have.property('isDeleted', false);
      should(await JPointFilePosition.count({ point: point.id })).equal(1);
    });
  });
});
