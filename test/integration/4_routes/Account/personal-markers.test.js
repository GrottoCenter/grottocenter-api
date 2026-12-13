const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const sinon = require('sinon');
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
  const createOwner = () =>
    TCaver.create({
      nickname: 'Marker owner',
      mail: `${randomUUID()}@example.com`,
      language: 'fra',
      dateInscription: new Date(),
    });
  const issueToken = ({ id, nickname }) =>
    `Bearer ${sails.services.tokenservice.issue(
      { id, nickname, groups: [], iat: Math.floor(Date.now() / 1000) - 1 },
      3600,
      'Authentication'
    )}`;

  it('requires authentication on every route', async () => {
    const id = randomUUID();
    const responses = await Promise.all([
      request.get(path).expect(401),
      put('Bearer invalid', id).expect(401),
      request.delete(`${path}/${id}`).expect(401),
    ]);
    responses.forEach(({ body }) => assert.equal(body.code, 'E_UNAUTHORIZED'));
  });

  it('returns a structured 401 for a revoked token', async () => {
    const owner = await createOwner().fetch();
    const token = issueToken(owner);
    const blacklist = sails.services.blacklistservice;
    try {
      await list(token).expect(200, []);
      await blacklist.revoke(owner.id);
      const { body } = await list(token).expect(401);
      assert.equal(body.code, 'E_UNAUTHORIZED');
    } finally {
      blacklist.getCache().delete(owner.id);
      await TTokenBlacklist.destroy({ id_caver: owner.id });
      await TCaver.destroyOne({ id: owner.id });
    }
  });

  it('returns a structured 401 for a signed token without iat', async () => {
    const owner = await TCaver.findOne({ mail: 'user1@user1.com' });
    const token = jwt.sign(
      { id: owner.id, nickname: owner.nickname, groups: [] },
      sails.services.tokenservice.tokenSalt,
      { noTimestamp: true, expiresIn: 3600, subject: 'Authentication' }
    );

    const { body } = await list(`Bearer ${token}`).expect(401);
    assert.equal(body.code, 'E_UNAUTHORIZED');
  });

  it('logs marker failures with stack frames and keeps database values private', async () => {
    const service = sails.services.personalmarkerservice;
    const sensitiveValue = '12.345678, -45.678912';
    const error = new Error(`Unexpected value\n    at ${sensitiveValue}`);
    error.code = 'E_QUERY_FAILED';
    error.raw = {
      error: {
        code: '22003',
        detail: `Failing row contains (${sensitiveValue})`,
      },
    };
    const sandbox = sinon.createSandbox();
    try {
      sandbox.stub(service, 'list').rejects(error);
      sandbox.stub(service, 'put').rejects(error);
      sandbox.stub(service, 'remove').rejects(error);
      const log = sandbox.stub(sails.log, 'error');
      const id = randomUUID();
      const expected = { message: 'An internal server error occurred.' };
      await list(firstSession).expect(500, expected);
      await put(firstSession, id).expect(500, expected);
      await remove(firstSession, id).expect(500, expected);

      const failures = log.args
        .filter(
          ([message]) =>
            typeof message === 'string' && message.startsWith('Sending 500')
        )
        .map(([, data]) => data);
      assert.deepEqual(
        failures.map(({ message }) => message),
        [
          'Failed to list personal markers.',
          'Failed to save personal marker.',
          'Failed to delete personal marker.',
        ]
      );
      failures.forEach((failure) => {
        assert.equal(failure.code, 'E_QUERY_FAILED');
        assert.deepEqual(failure.cause, { code: '22003' });
        assert.match(failure.stack, /at .*personal-markers\.test\.js:\d+:\d+/);
      });
      assert.ok(!JSON.stringify(log.args).includes(sensitiveValue));
    } finally {
      sandbox.restore();
    }
  });

  it('rejects marker writes with a valid token for a deleted account', async () => {
    const owner = await createOwner().fetch();
    const token = issueToken(owner);
    await TCaver.destroyOne({ id: owner.id });

    const id = randomUUID();
    const responses = await Promise.all([
      put(token, id).expect(401),
      remove(token, id).expect(401),
    ]);
    responses.forEach(({ body }) => assert.equal(body.code, 'E_UNAUTHORIZED'));
    await list(token).expect(200, []);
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
    await put(otherAccount, id, otherCoordinates).expect(201, {
      id,
      ...otherCoordinates,
    });
    await remove(otherAccount, id).expect(204, '');
    await list(firstSession).expect(200, [marker]);
  });

  it('blocks a late PUT when DELETE reaches the account first', async () => {
    const id = randomUUID();
    await remove(secondSession, id).expect(204, '');
    await remove(firstSession, id).expect(204, '');
    const { body } = await put(firstSession, id).expect(409);
    assert.equal(body.code, 'E_PERSONAL_MARKER_DELETED');
    await list(firstSession).expect(200, []);
    await put(otherAccount, id).expect(201, { id, ...coordinates });
  });

  it('purges expired tombstones and preserves recent deletions and active markers', async () => {
    const activeId = randomUUID();
    const recentId = randomUUID();
    const expiredId = randomUUID();
    await put(firstSession, activeId).expect(201);
    await remove(firstSession, recentId).expect(204);
    await remove(firstSession, expiredId).expect(204);
    await CommonService.query(
      `UPDATE t_personal_marker SET created_at = now() - interval '31 days'
       WHERE id IN ($1, $2)`,
      [activeId, expiredId]
    );
    await CommonService.query(
      'UPDATE t_personal_marker SET deleted_at = created_at WHERE id = $1',
      [expiredId]
    );

    await CommonService.query('SELECT personal_marker_purge_tombstones()');

    await list(firstSession).expect(200, [{ id: activeId, ...coordinates }]);
    const { body } = await put(firstSession, recentId).expect(409);
    assert.equal(body.code, 'E_PERSONAL_MARKER_DELETED');
    await put(firstSession, expiredId).expect(201);
  });

  it('caps concurrent additions per account while allowing retries and deletions', async () => {
    const owner = await TCaver.findOne({ mail: 'user1@user1.com' });
    await CommonService.query(
      `INSERT INTO t_personal_marker (id_caver, id, latitude, longitude)
       SELECT $1, gen_random_uuid(), $2, $3 FROM generate_series(1, 999)`,
      [owner.id, coordinates.latitude, coordinates.longitude]
    );

    const ids = [randomUUID(), randomUUID()];
    const responses = await Promise.all([
      put(firstSession, ids[0]),
      put(secondSession, ids[1]),
    ]);
    assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 409]);
    const [{ body: created }, { body: rejected }] = responses.sort(
      (a, b) => a.status - b.status
    );
    assert.equal(rejected.code, 'E_PERSONAL_MARKER_LIMIT');
    const rejectedId = ids.find((id) => id !== created.id);
    const { body: markers } = await list(firstSession).expect(200);
    assert.equal(markers.length, 1000);

    await put(secondSession, created.id).expect(200, created);
    await put(otherAccount, rejectedId).expect(201);
    await remove(firstSession, created.id).expect(204, '');
    const { body } = await put(secondSession, created.id).expect(409);
    assert.equal(body.code, 'E_PERSONAL_MARKER_DELETED');
    await put(firstSession, rejectedId).expect(201);
  });

  it('caps total rows during concurrent deletes and preserves existing markers and retries', async () => {
    const owner = await TCaver.findOne({ mail: 'user1@user1.com' });
    await CommonService.query(
      `INSERT INTO t_personal_marker (id_caver, id, latitude, longitude)
       SELECT $1, gen_random_uuid(), $2, $3 FROM generate_series(1, 999)`,
      [owner.id, coordinates.latitude, coordinates.longitude]
    );
    await CommonService.query(
      `INSERT INTO t_personal_marker (id_caver, id, deleted_at)
       SELECT $1, gen_random_uuid(), now() FROM generate_series(1, 3999)`,
      [owner.id]
    );
    const activeId = randomUUID();
    await put(firstSession, activeId).expect(201);

    const ids = [randomUUID(), randomUUID()];
    const responses = await Promise.all([
      remove(firstSession, ids[0]),
      remove(secondSession, ids[1]),
    ]);
    assert.deepEqual(responses.map(({ status }) => status).sort(), [204, 409]);
    const rejectedIndex = responses.findIndex(({ status }) => status === 409);
    assert.equal(
      responses[rejectedIndex].body.code,
      'E_PERSONAL_MARKER_RECORD_LIMIT'
    );
    const rejectedId = ids[rejectedIndex];
    const recordedId = ids.find((id) => id !== rejectedId);
    const { rows } = await CommonService.query(
      'SELECT id FROM t_personal_marker WHERE id_caver = $1 AND id IN ($2, $3)',
      [owner.id, rejectedId, recordedId]
    );
    assert.deepEqual(rows, [{ id: recordedId }]);

    await put(secondSession, activeId).expect(200, {
      id: activeId,
      ...coordinates,
    });
    const bothLimits = await put(firstSession, rejectedId).expect(409);
    assert.equal(bothLimits.body.code, 'E_PERSONAL_MARKER_RECORD_LIMIT');
    await remove(firstSession, recordedId).expect(204, '');
    await remove(firstSession, activeId).expect(204, '');
    const recordLimit = await put(firstSession, rejectedId).expect(409);
    assert.equal(recordLimit.body.code, 'E_PERSONAL_MARKER_RECORD_LIMIT');
    const deletedPut = await put(secondSession, activeId).expect(409);
    assert.equal(deletedPut.body.code, 'E_PERSONAL_MARKER_DELETED');
    await put(otherAccount, rejectedId).expect(201);

    await CommonService.query(
      `UPDATE t_personal_marker SET deleted_at = now() - interval '31 days'
       WHERE id_caver = $1 AND id = $2`,
      [owner.id, recordedId]
    );
    await CommonService.query('SELECT personal_marker_purge_tombstones()');
    await put(firstSession, rejectedId).expect(201);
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
      const owner = await createOwner().fetch().usingConnection(db);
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

  it('deletes private markers belonging to the source of an administrator merge', async () => {
    const source = await createOwner().fetch();
    const target = await createOwner().fetch();
    try {
      const sourceToken = issueToken(source);
      const targetToken = issueToken(target);
      const targetMarker = { id: randomUUID(), ...coordinates };
      await put(sourceToken, randomUUID()).expect(201);
      await remove(sourceToken, randomUUID()).expect(204);
      await put(targetToken, targetMarker.id).expect(201);

      const adminToken = await AuthTokenService.getRawBearerAdminToken();
      await request
        .delete(`/api/v1/cavers/${source.id}`)
        .query({ entityId: target.id })
        .set('Authorization', adminToken)
        .expect(200);

      const { rows } = await CommonService.query(
        'SELECT id_caver, id, deleted_at FROM t_personal_marker WHERE id_caver IN ($1, $2)',
        [source.id, target.id]
      );
      assert.deepEqual(rows, [
        { id_caver: target.id, id: targetMarker.id, deleted_at: null },
      ]);
    } finally {
      await TCaver.destroy({ id: [source.id, target.id] });
    }
  });
});
