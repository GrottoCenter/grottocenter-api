const supertest = require('supertest');
const assert = require('assert');

describe('Search quick-search', () => {
  describe('POST /api/v1/search', () => {
    it('should return 400 when missing query', async () => {
      await supertest(sails.hooks.http.app)
        .post('/api/v1/search')
        .send({})
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(400);
    });

    it('should return 404 for non-existent query', async () => {
      await supertest(sails.hooks.http.app)
        .post('/api/v1/search')
        .send({ query: 'nonexistentquerythatdoesnotexist12345' })
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(404);
    });

    it('should accept omitted entities', async () => {
      await supertest(sails.hooks.http.app)
        .post('/api/v1/search')
        .send({ query: 'nonexistentquerythatdoesnotexist12345' })
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(404);
    });

    it('should accept an empty entities array', async () => {
      await supertest(sails.hooks.http.app)
        .post('/api/v1/search')
        .send({
          query: 'nonexistentquerythatdoesnotexist12345',
          entities: [],
        })
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(404);
    });

    it('should accept entities as an array', async () => {
      await supertest(sails.hooks.http.app)
        .post('/api/v1/search')
        .send({
          query: 'nonexistentquerythatdoesnotexist12345',
          entities: ['networks'],
        })
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(404);
    });

    it('should return 400 when entities is not an array', async () => {
      const response = await supertest(sails.hooks.http.app)
        .post('/api/v1/search')
        .send({
          query: 'Veryovkina',
          entities: 'networks',
        })
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(400);

      assert.strictEqual(
        response.body.message,
        'entities must be an array of entity names'
      );
    });
  });
});
