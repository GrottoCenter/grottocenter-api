const should = require('should');
const supertest = require('supertest');
const AuthTokenService = require('../../AuthTokenService');

describe('Point associations (#1978)', () => {
  const request = () => supertest(sails.hooks.http.app);
  const url = '/api/v1/points';
  let token;
  const ids = [];
  before(async () => {
    token = await AuthTokenService.getRawBearerUserToken();
  });
  after(async () => {
    await TPoint.destroy({ id: ids });
  });
  const create = async (target) => {
    const { body } = await request()
      .post(url)
      .set('Authorization', token)
      .send({ label: 'Scope test', underground: true, ...target })
      .expect(200);
    ids.push(body.id);
    return body;
  };
  it('resolves an entrance and a network and rejects mismatched and obsolete filters', async () => {
    const single = await create({ entranceId: 3 });
    should(single.association).eql({ type: 'entrance', id: 3, name: null });
    should(single).not.have.property('entrance');
    should(single).not.have.property('network');
    should(single).not.have.property('caveId');
    const network = await create({ networkId: 1 });
    should(network.association).eql({
      type: 'network',
      id: 1,
      name: 'The cave with name 7',
    });
    const list = await request()
      .get(`${url}?networkId=1&query=Scope%20test&underground=true`)
      .expect(200);
    should(list.body.total).equal(1);
    should(list.body.points[0].id).equal(network.id);
    should(list.body.points[0].association).eql(network.association);
    await request().get(`${url}?entranceId=1`).expect(400);
    await request().get(`${url}?networkId=2`).expect(400);
    await request().get(`${url}?caveId=1`).expect(400);
    await request().get(`${url}?entranceId=3&networkId=1`).expect(400);
  });
  it('preserves filtered totals with matching surface points and an empty collection', async () => {
    const target = 'entranceId=3&query=FilterStation';
    const list = async (filters = '') =>
      (await request().get(`${url}?${target}&size=1${filters}`).expect(200))
        .body;
    should(await list()).match({ total: 0, points: [] });
    const a = await create({ entranceId: 3, label: 'FilterStation A' });
    const b = await create({
      entranceId: 3,
      label: 'FilterStation B',
      underground: false,
      latitude: 0,
      longitude: 0,
    });
    await create({ networkId: 1, label: 'FilterStation C' });
    should(await list()).match({ total: 2, points: [{ id: a.id }] });
    should(await list('&page=2')).match({ total: 2, points: [{ id: b.id }] });
    should(await list('&underground=false')).match({
      total: 1,
      points: [{ id: b.id }],
    });
    await request()
      .post(url)
      .set('Authorization', token)
      .send({ label: 'Former association', underground: true, caveId: 1 })
      .expect(400);
  });
  it('keeps omitted fields, distinguishes clearing and conditionally attaches once', async () => {
    const point = await create({ networkId: 1 });
    const patch = (body) =>
      request()
        .patch(`${url}/${point.id}`)
        .set('Authorization', token)
        .send(body);
    const renamed = await patch({ label: 'renamed' }).expect(200);
    should(renamed.body.association).eql(point.association);
    const cleared = await patch({ networkId: null }).expect(200);
    should(cleared.body.association).be.null();
    should(cleared.body.canAssociate).equal(true);
    await patch({ entranceId: 3, onlyIfDetached: true }).expect(200);
    await patch({ networkId: 1, onlyIfDetached: true }).expect(409);
  });
  it('derives entrance and network presentation without rewriting the point', async () => {
    const cave = await TCave.create({}).fetch();
    const add = () =>
      TEntrance.create({
        cave: cave.id,
        author: 1,
        latitude: '45',
        longitude: '5',
      }).fetch();
    const first = await add();
    const point = await create({ entranceId: first.id });
    try {
      const detail = () =>
        request()
          .get(`${url}/${point.id}`)
          .set('Authorization', token)
          .expect(200);
      should(point.association).eql({
        type: 'entrance',
        id: first.id,
        name: null,
      });
      await TName.create({
        entrance: first.id,
        name: 'Gouffre A',
        isMain: true,
        author: 1,
        language: 'fra',
        dateInscription: new Date(),
      });
      await TEntrance.updateOne(first.id).set({ isSensitive: true });
      const publicPoint = await request().get(`${url}/${point.id}`).expect(200);
      should(publicPoint.body.association).eql({
        type: 'entrance',
        id: first.id,
        name: 'Gouffre A',
      });
      should(publicPoint.body).not.have.property('canAssociate');
      const second = await add();
      should((await detail()).body.association).eql({
        type: 'network',
        id: cave.id,
        name: null,
      });
      await request().get(`${url}?entranceId=${first.id}`).expect(400);
      await TEntrance.update({ id: [first.id, second.id] }).set({
        isDeleted: true,
      });
      await request().get(`${url}?entranceId=${first.id}`).expect(400);
      await request().get(`${url}?networkId=${cave.id}`).expect(400);
      const { body } = await detail();
      should(body.association).be.null();
      should(body.canAssociate).equal(false);
      should((await TPoint.findOne(point.id)).cave).equal(cave.id);
    } finally {
      await TPoint.destroy({ id: point.id });
      await TName.destroy({ entrance: first.id });
      await TEntrance.destroy({ cave: cave.id });
      await TCave.destroy({ id: cave.id });
    }
  });
});
