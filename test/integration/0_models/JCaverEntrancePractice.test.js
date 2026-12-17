const should = require('should');

describe('Entrance practice database constraints', () => {
  const insert = (status) =>
    sails.sendNativeQuery(
      'INSERT INTO j_caver_entrance_explorer (id_caver, id_entrance, status) VALUES ($1, $2, $3)',
      [1, 4, status]
    );

  afterEach(async () => {
    await JCaverEntrancePractice.destroy({ caver: 1, entrance: 4 });
  });

  it('rejects a second status for an existing pair', async () => {
    await insert('goal');
    await should(insert('explored')).be.rejectedWith({
      raw: { error: { code: '23505' } },
    });
    should(await JCaverEntrancePractice.count({ caver: 1, entrance: 4 })).equal(
      1
    );
  });

  it('rejects invalid and null statuses', async () => {
    await should(insert('queued')).be.rejectedWith({
      raw: { error: { code: '23514' } },
    });
    await should(insert(null)).be.rejectedWith({
      raw: { error: { code: '23502' } },
    });
  });
});
