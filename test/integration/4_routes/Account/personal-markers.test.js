const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const supertest = require('supertest');
const AuthTokenService = require('../../AuthTokenService');

const path = '/api/v1/account/personal-markers';
const coordinates = { latitude: 45.5, longitude: 6.5 };

describe('Account personal markers', () => {
  let firstSession;
  let secondSession;
  let otherAccount;
  let request;

  before(async () => {
    request = supertest(sails.hooks.http.app);
    firstSession = await AuthTokenService.getRawBearerUserToken();
    secondSession = await AuthTokenService.getRawBearerUserToken();
    otherAccount = await AuthTokenService.getRawBearerLeaderToken();
  });

  afterEach(async () => {
    await CommonService.query('DELETE FROM t_personal_marker');
  });

  const list = (token) => request.get(path).set('Authorization', token);
  const put = (token, id, body = coordinates) =>
    request.put(`${path}/${id}`).set('Authorization', token).send(body);
  const remove = (token, id) =>
    request.delete(`${path}/${id}`).set('Authorization', token);

  it('requires authentication on every route', async () => {
    const id = randomUUID();
    const responses = await Promise.all([
      request.get(path).expect(401),
      put('Bearer invalid', id).expect(401),
      request.delete(`${path}/${id}`).expect(401),
    ]);
    responses.forEach(({ body }) => assert.equal(body.code, 'E_UNAUTHORIZED'));
  });

  it('shares changes across sessions and blocks a PUT replay after deletion', async () => {
    const id = randomUUID();
    const marker = { id, ...coordinates };

    await list(firstSession)
      .expect('Cache-Control', 'private, no-store')
      .expect(200, []);
    await put(firstSession, id).expect(201, marker);
    await list(secondSession).expect(200, [marker]);
    await put(secondSession, id.toUpperCase()).expect(200, marker);
    await remove(secondSession, id).expect(204, '');
    await remove(firstSession, id).expect(204, '');
    await list(firstSession).expect(200, []);
    const { body } = await put(firstSession, id).expect(409);
    assert.equal(body.code, 'E_PERSONAL_MARKER_DELETED');
    const { rows } = await CommonService.query(
      'SELECT latitude, longitude, deleted_at IS NOT NULL AS deleted FROM t_personal_marker WHERE id = $1',
      [id]
    );
    assert.deepEqual(rows, [
      { latitude: null, longitude: null, deleted: true },
    ]);
  });

  it('scopes each UUID to the authenticated account', async () => {
    const id = randomUUID();
    const marker = { id, ...coordinates };
    const otherCoordinates = { latitude: -90, longitude: 180 };

    await put(firstSession, id).expect(201, marker);
    await list(otherAccount).expect(200, []);
    await remove(otherAccount, id).expect(204, '');
    await list(firstSession).expect(200, [marker]);
    await put(otherAccount, id, otherCoordinates).expect(201, {
      id,
      ...otherCoordinates,
    });
    await remove(otherAccount, id).expect(204, '');
    await list(firstSession).expect(200, [marker]);
  });

  it('keeps concurrent distinct additions and accepts one copy of concurrent identical requests', async () => {
    const id = randomUUID();
    const anotherId = randomUUID();
    const responses = await Promise.all([
      put(firstSession, id),
      put(secondSession, id),
      put(secondSession, anotherId),
    ]);
    assert.deepEqual(
      responses
        .slice(0, 2)
        .map(({ status }) => status)
        .sort(),
      [200, 201]
    );
    assert.equal(responses[2].status, 201);
    const { body } = await list(firstSession).expect(200);
    assert.deepEqual(
      body.map((marker) => marker.id).sort(),
      [id, anotherId].sort()
    );

    const conflict = await put(firstSession, id, {
      ...coordinates,
      latitude: 1,
    }).expect(409);
    assert.equal(conflict.body.code, 'E_PERSONAL_MARKER_UUID_CONFLICT');
  });

  it('validates path UUIDs and finite numeric coordinates in range', async () => {
    const id = randomUUID();
    const responses = await Promise.all([
      put(firstSession, 'not-a-uuid').expect(400),
      remove(firstSession, 'not-a-uuid').expect(400),
      put(firstSession, id, { latitude: '45.5', longitude: 6.5 }).expect(400),
      put(firstSession, id, { latitude: -91, longitude: 6.5 }).expect(400),
      put(firstSession, id, { latitude: 45.5, longitude: 181 }).expect(400),
      put(firstSession, id, { latitude: null, longitude: 180 }).expect(400),
      put(firstSession, id, {}).expect(400),
      request
        .put(`${path}/${id}`)
        .set('Authorization', firstSession)
        .set('Content-Type', 'application/json')
        .send('{"latitude":1e999,"longitude":0}')
        .expect(400),
    ]);
    responses.forEach(({ body }) =>
      assert.equal(body.code, 'E_INVALID_PERSONAL_MARKER')
    );
    await put(firstSession, id, { latitude: 90, longitude: -180 }).expect(201);
  });

  it('cascades permanent account removal to active and deleted marker rows', async () => {
    await sails.getDatastore().transaction(async (db) => {
      const owner = await TCaver.create({
        nickname: 'Marker owner',
        mail: `${randomUUID()}@mail.no`,
        language: 'fra',
        dateInscription: new Date(),
      })
        .fetch()
        .usingConnection(db);
      await CommonService.query(
        `INSERT INTO t_personal_marker (id_caver, id, latitude, longitude, deleted_at)
         VALUES ($1, $2, 45, 6, NULL), ($1, $3, NULL, NULL, now())`,
        [owner.id, randomUUID(), randomUUID()],
        db
      );
      await TCaver.destroyOne({ id: owner.id }).usingConnection(db);
      const { rows } = await CommonService.query(
        'SELECT id FROM t_personal_marker WHERE id_caver = $1',
        [owner.id],
        db
      );
      assert.deepEqual(rows, []);
    });
  });
});
