/* eslint-disable global-require */
const supertest = require('supertest');
const sinon = require('sinon');
const should = require('should');

describe('Search entrance cave counts', () => {
  let SearchService;
  let buildDocuments;

  before(() => {
    SearchService = require('../../../../api/services/SearchService');
    ({ buildDocuments } = require('../../../../api/dbSync/searchDocuments'));
  });

  afterEach(() => sinon.restore());

  [
    ['/api/v1/search', 'multiCollectionsSearch'],
    ['/api/v1/advanced-search', 'collectionSearch'],
  ].forEach(([path, method]) => {
    it(`preserves indexed cave counts in ${path}`, async () => {
      const documents = await buildDocuments('entrances', [1, 3]);
      sinon.stub(SearchService, method).resolves({
        hits: documents.map((document) => ({
          document,
          collection: 'entrances',
        })),
        found: documents.length,
        out_of: documents.length,
        page: 1,
        request_params: { collection_name: 'entrances' },
      });

      const res = await supertest(sails.hooks.http.app)
        .post(path)
        .send({ query: 'test', entity: 'entrances', entities: ['entrances'] })
        .expect(200);

      should(res.body.results.map((entrance) => entrance.cave.nbEntrances)).eql(
        [2, 1]
      );
    });
  });
});
