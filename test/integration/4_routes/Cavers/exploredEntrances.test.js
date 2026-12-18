const { randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const supertest = require('supertest');
const should = require('should');
const sinon = require('sinon');
const CaverService = require('../../../../api/services/CaverService');
const AuthTokenService = require('../../AuthTokenService');

describe('Caver explored entrances features', () => {
  let userToken;
  let userId;
  let moderatorToken;
  let moderatorId;
  let testCave;
  let testEntrance;
  let practiceService;

  before(async () => {
    // eslint-disable-next-line global-require
    practiceService = require('../../../../api/services/EntrancePracticeService');
    userToken = await AuthTokenService.getRawBearerUserToken();
    const tokenData = await AuthTokenService.getUserToken();
    userId = tokenData.id;

    moderatorToken = await AuthTokenService.getRawBearerModeratorToken();
    const moderatorTokenData = await AuthTokenService.getModeratorToken();
    moderatorId = moderatorTokenData.id;

    testCave = await TCave.create({
      author: userId,
      dateInscription: new Date(),
      dateReviewed: new Date(),
    }).fetch();

    testEntrance = await TEntrance.create({
      author: userId,
      dateInscription: new Date(),
      latitude: '45.5',
      longitude: '6.5',
      cave: testCave.id,
      geology: 'Q35758',
    }).fetch();
  });

  after(async () => {
    // Clean up junction rows first (FK constraint)
    await sails.sendNativeQuery(
      'DELETE FROM j_caver_entrance_explorer WHERE id_entrance = $1',
      [testEntrance.id]
    );
    if (testEntrance) await TEntrance.destroyOne({ id: testEntrance.id });
    if (testCave) await TCave.destroyOne({ id: testCave.id });
  });

  describe('Personal practice status', () => {
    let path;
    let adminToken;
    const client = () => supertest(sails.hooks.http.app);
    const setStatus = (status) =>
      client()
        .put(`${path}/practice`)
        .set('Authorization', userToken)
        .send({ status });
    const clearStatus = () =>
      client().delete(`${path}/practice`).set('Authorization', userToken);
    const profile = async (token) => {
      const request = client().get(`/api/v1/cavers/${userId}`);
      if (token) request.set('Authorization', token);
      const { body } = await request.expect(200);
      return {
        goals: body.goalEntrances.filter(({ id }) => id === testEntrance.id),
        explored: body.exploredEntrances.filter(
          ({ id }) => id === testEntrance.id
        ),
      };
    };

    before(async () => {
      path = `/api/v1/entrances/${testEntrance.id}/cavers/${userId}`;
      adminToken = await AuthTokenService.getRawBearerAdminToken();
    });

    afterEach(async () => {
      await JCaverEntrancePractice.destroy({ entrance: testEntrance.id });
      await TEntrance.updateOne(testEntrance.id).set({ isSensitive: false });
    });

    it('disables goal writes during rollout and still allows exploration writes and removal', async () => {
      const { custom } = sails.config;
      const previous = custom.entranceGoalsEnabled;
      custom.entranceGoalsEnabled = false;
      try {
        const { body } = await setStatus('goal').expect(503);
        should(body).have.property('code', 'E_GOALS_UNAVAILABLE');
        should(
          await JCaverEntrancePractice.count({
            entrance: testEntrance.id,
            caver: userId,
          })
        ).equal(0);

        await setStatus('explored').expect(204);
        await clearStatus().expect(204);
      } finally {
        custom.entranceGoalsEnabled = previous;
      }
    });

    it('returns a structured 401 for a revoked token', async () => {
      const owner = await TCaver.create({
        nickname: 'Practice owner',
        mail: `${randomUUID()}@example.com`,
        language: 'fra',
        dateInscription: new Date(),
      }).fetch();
      const blacklist = sails.services.blacklistservice;
      const token = sails.services.tokenservice.issue(
        {
          id: owner.id,
          nickname: owner.nickname,
          groups: [],
          iat: Math.floor(Date.now() / 1000) - 1,
        },
        3600,
        'Authentication'
      );
      const request = () =>
        client()
          .delete(
            `/api/v1/entrances/${testEntrance.id}/cavers/${owner.id}/practice`
          )
          .set('Authorization', `Bearer ${token}`);

      try {
        await request().expect(204);
        await blacklist.revoke(owner.id);
        const { body } = await request().expect(401);
        should(body).have.property('code', 'E_UNAUTHORIZED');
      } finally {
        blacklist.getCache().delete(owner.id);
        await TTokenBlacklist.destroy({ id_caver: owner.id });
        await TCaver.destroyOne({ id: owner.id });
      }
    });

    it('returns a structured 401 for a signed token without iat', async () => {
      const token = jwt.sign(
        { id: userId, nickname: 'Practice owner', groups: [] },
        sails.services.tokenservice.tokenSalt,
        { noTimestamp: true, expiresIn: 3600, subject: 'Authentication' }
      );
      const { body } = await client()
        .delete(`${path}/practice`)
        .set('Authorization', `Bearer ${token}`)
        .expect(401);
      should(body).have.property('code', 'E_UNAUTHORIZED');
    });

    it('sets and clears both statuses, with idempotent repeats', async () => {
      await setStatus('goal').expect(204);
      await setStatus('goal').expect(204);
      let state = await profile();
      should(state.goals).have.length(1);
      should(state.goals[0]).have.properties('name', 'latitude', 'longitude');
      should(state.explored).eql([]);

      await setStatus('explored').expect(204);
      await setStatus('explored').expect(204);
      state = await profile();
      should(state.goals).eql([]);
      should(state.explored).have.length(1);

      await setStatus('goal').expect(204);
      await clearStatus().expect(204);
      await clearStatus().expect(204);
      should(await profile()).eql({ goals: [], explored: [] });

      await setStatus('explored').expect(204);
      await clearStatus().expect(204);
      should(await profile()).eql({ goals: [], explored: [] });
    });

    it('validates authentication, ownership, path IDs, status and eligibility', async () => {
      await client().delete(`${path}/practice`).expect(401);
      await client()
        .put(`${path}/practice`)
        .set('Authorization', moderatorToken)
        .send({ status: 'goal' })
        .expect(403);
      await client()
        .delete(`${path}/practice`)
        .set('Authorization', adminToken)
        .expect(403);
      await client()
        .put(`/api/v1/entrances/9999999999/cavers/${userId}/practice`)
        .set('Authorization', userToken)
        .send({ status: 'goal' })
        .expect(400);
      await client()
        .delete(`/api/v1/entrances/99999999/cavers/${userId}/practice`)
        .set('Authorization', userToken)
        .expect(404);
      await setStatus(undefined).expect(400);
      await setStatus(['goal']).expect(400);
      await setStatus('GOAL').expect(400);
    });

    it('keeps the legacy DELETE away from goals and converts goals through the legacy PUT', async () => {
      await setStatus('goal').expect(204);
      await client()
        .delete(path)
        .set('Authorization', moderatorToken)
        .expect(404);
      should((await profile()).goals).have.length(1);
      await client().put(path).set('Authorization', moderatorToken).expect(204);
      await client().put(path).set('Authorization', moderatorToken).expect(409);
      const { goals, explored } = await profile();
      should(goals).eql([]);
      should(explored).have.length(1);
    });

    it('rejects malformed IDs on both legacy routes', async () => {
      const badPaths = [
        `/api/v1/entrances/${testEntrance.id}bad/cavers/${userId}`,
        `/api/v1/entrances/${testEntrance.id}/cavers/9999999999`,
      ];
      await Promise.all(
        badPaths.flatMap((badPath) => [
          client().put(badPath).set('Authorization', userToken).expect(404),
          client().delete(badPath).set('Authorization', userToken).expect(404),
        ])
      );
    });

    it('passes numeric IDs from both legacy routes to the practice service', async () => {
      const mutate = sinon.spy(practiceService, 'mutate');
      const legacyPath = `/api/v1/entrances/0${testEntrance.id}/cavers/0${userId}`;
      try {
        await client()
          .put(legacyPath)
          .set('Authorization', userToken)
          .expect(204);
        await client()
          .delete(legacyPath)
          .set('Authorization', userToken)
          .expect(204);

        should(mutate.callCount).equal(2);
        mutate.args.forEach(([ids]) => {
          should(ids).have.properties({
            entranceId: testEntrance.id,
            caverId: userId,
          });
        });
      } finally {
        mutate.restore();
      }
    });

    it('retains a concurrent goal even when the legacy DELETE races with it', async () => {
      await setStatus('explored').expect(204);
      const [, deletion] = await Promise.all([
        setStatus('goal').expect(204),
        client().delete(path).set('Authorization', userToken),
      ]);
      should([204, 404]).containEql(deletion.status);
      const { goals, explored } = await profile();
      should(goals).have.length(1);
      should(explored).eql([]);
    });

    it('writes practice status while an unrelated permanent operation holds its locks', async () => {
      await sails.getDatastore().transaction(async (db) => {
        await practiceService.lockLifecycle(db);
        await sails
          .sendNativeQuery('SELECT id FROM t_entrance WHERE id = 4 FOR UPDATE')
          .usingConnection(db);
        await sails
          .sendNativeQuery('SELECT id FROM t_caver WHERE id = 1 FOR UPDATE')
          .usingConnection(db);
        await setStatus('goal').timeout({ deadline: 3000 }).expect(204);
      });
      should((await profile()).goals).have.length(1);
    }).timeout(7000);

    it('keeps one row after competing PUTs', async () => {
      await Promise.all([
        setStatus('explored').expect(204),
        setStatus('goal').expect(204),
      ]);
      should(
        await JCaverEntrancePractice.count({
          entrance: testEntrance.id,
          caver: userId,
        })
      ).equal(1);
      const { goals, explored } = await profile();
      should(goals.length + explored.length).equal(1);
    });

    it('applies the same coordinate permissions to both lists', async () => {
      await TEntrance.updateOne(testEntrance.id).set({ isSensitive: true });
      const readers = [undefined, userToken, moderatorToken];
      await setStatus('goal').expect(204);
      const hiddenGoals = await Promise.all(readers.map(profile));
      hiddenGoals.forEach(({ goals }) => {
        should(goals[0]).have.properties({ latitude: null, longitude: null });
      });
      should((await profile(adminToken)).goals[0]).have.properties({
        latitude: 45.5,
        longitude: 6.5,
      });

      await setStatus('explored').expect(204);
      const hiddenExplorations = await Promise.all(readers.map(profile));
      hiddenExplorations.forEach(({ explored }) => {
        should(explored[0]).have.properties({
          latitude: null,
          longitude: null,
        });
      });
      should((await profile(adminToken)).explored[0]).have.properties({
        latitude: 45.5,
        longitude: 6.5,
      });
    });

    it('hides a redirected goal, rejects writes, and shows it again after restore', async () => {
      await setStatus('goal').expect(204);
      // The test schema does not install the production entrance delete trigger.
      await TEntrance.updateOne(testEntrance.id).set({
        isDeleted: true,
        redirectTo: 4,
      });
      try {
        should((await profile()).goals).eql([]);
        await clearStatus().expect(404);
      } finally {
        await client()
          .post(`/api/v1/entrances/${testEntrance.id}/restore`)
          .set('Authorization', moderatorToken)
          .expect(200);
      }
      should((await profile()).goals).have.length(1);
    });
  });

  describe('PUT /api/v1/entrances/:entranceId/cavers/:caverId', () => {
    afterEach(async () => {
      // Clean up any relationship created during tests
      await sails.sendNativeQuery(
        'DELETE FROM j_caver_entrance_explorer WHERE id_entrance = $1',
        [testEntrance.id]
      );
    });

    it('should return 401 when not authenticated', (done) => {
      supertest(sails.hooks.http.app)
        .put(`/api/v1/entrances/${testEntrance.id}/cavers/${userId}`)
        .expect(401, done);
    });

    it('should return 403 when trying to add explored entrance to another user', (done) => {
      supertest(sails.hooks.http.app)
        .put(`/api/v1/entrances/${testEntrance.id}/cavers/${moderatorId}`)
        .set('Authorization', userToken)
        .expect(403, done);
    });

    it('should return 404 on non-existing entrance', (done) => {
      supertest(sails.hooks.http.app)
        .put(`/api/v1/entrances/987654321/cavers/${userId}`)
        .set('Authorization', userToken)
        .expect(404, done);
    });

    it('should return 404 on non-existing caver', (done) => {
      supertest(sails.hooks.http.app)
        .put(`/api/v1/entrances/${testEntrance.id}/cavers/987654321`)
        .set('Authorization', moderatorToken)
        .expect(404, done);
    });

    it('should return 204 and add explored entrance to own profile', async () => {
      await supertest(sails.hooks.http.app)
        .put(`/api/v1/entrances/${testEntrance.id}/cavers/${userId}`)
        .set('Authorization', userToken)
        .expect(204);

      const caver = await CaverService.getCaver(userId);
      const found = caver.exploredEntrances.some(
        (e) => e.id === testEntrance.id
      );
      should(found).be.true();
    });

    it('should return 204 when moderator adds explored entrance to another user', async () => {
      await supertest(sails.hooks.http.app)
        .put(`/api/v1/entrances/${testEntrance.id}/cavers/${moderatorId}`)
        .set('Authorization', moderatorToken)
        .expect(204);
    });

    it('should return 409 when relationship already exists', async () => {
      // Create the relationship first
      await sails.sendNativeQuery(
        'INSERT INTO j_caver_entrance_explorer (id_entrance, id_caver) VALUES ($1, $2)',
        [testEntrance.id, userId]
      );

      await supertest(sails.hooks.http.app)
        .put(`/api/v1/entrances/${testEntrance.id}/cavers/${userId}`)
        .set('Authorization', userToken)
        .expect(409);
    });
  });

  describe('DELETE /api/v1/entrances/:entranceId/cavers/:caverId', () => {
    beforeEach(async () => {
      // Ensure relationship exists for delete tests
      await sails.sendNativeQuery(
        'INSERT INTO j_caver_entrance_explorer (id_entrance, id_caver) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [testEntrance.id, userId]
      );
      await sails.sendNativeQuery(
        'INSERT INTO j_caver_entrance_explorer (id_entrance, id_caver) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [testEntrance.id, moderatorId]
      );
    });

    afterEach(async () => {
      await sails.sendNativeQuery(
        'DELETE FROM j_caver_entrance_explorer WHERE id_entrance = $1',
        [testEntrance.id]
      );
    });

    it('should return 401 when not authenticated', (done) => {
      supertest(sails.hooks.http.app)
        .delete(`/api/v1/entrances/${testEntrance.id}/cavers/${userId}`)
        .expect(401, done);
    });

    it('should return 403 when trying to remove explored entrance from another user', (done) => {
      supertest(sails.hooks.http.app)
        .delete(`/api/v1/entrances/${testEntrance.id}/cavers/${moderatorId}`)
        .set('Authorization', userToken)
        .expect(403, done);
    });

    it('should return 404 on non-existing entrance', (done) => {
      supertest(sails.hooks.http.app)
        .delete(`/api/v1/entrances/987654321/cavers/${userId}`)
        .set('Authorization', userToken)
        .expect(404, done);
    });

    it('should return 404 on non-existing caver', (done) => {
      supertest(sails.hooks.http.app)
        .delete(`/api/v1/entrances/${testEntrance.id}/cavers/987654321`)
        .set('Authorization', moderatorToken)
        .expect(404, done);
    });

    it('should return 404 when relationship does not exist', async () => {
      // Remove the relationship first
      await sails.sendNativeQuery(
        'DELETE FROM j_caver_entrance_explorer WHERE id_entrance = $1 AND id_caver = $2',
        [testEntrance.id, userId]
      );

      await supertest(sails.hooks.http.app)
        .delete(`/api/v1/entrances/${testEntrance.id}/cavers/${userId}`)
        .set('Authorization', userToken)
        .expect(404);
    });

    it('should return 204 and remove explored entrance from own profile', async () => {
      await supertest(sails.hooks.http.app)
        .delete(`/api/v1/entrances/${testEntrance.id}/cavers/${userId}`)
        .set('Authorization', userToken)
        .expect(204);

      const caver = await CaverService.getCaver(userId);
      const found = caver.exploredEntrances.some(
        (e) => e.id === testEntrance.id
      );
      should(found).be.false();
    });

    it('should return 204 when moderator removes explored entrance from another user', async () => {
      await supertest(sails.hooks.http.app)
        .delete(`/api/v1/entrances/${testEntrance.id}/cavers/${moderatorId}`)
        .set('Authorization', moderatorToken)
        .expect(204);
    });
  });
});
