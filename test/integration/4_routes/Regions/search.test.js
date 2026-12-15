const supertest = require('supertest');
const should = require('should');

describe('Region features', () => {
  describe('Search', () => {
    before(async () => {
      const countries = await TCountry.find().select(['id']);
      sails.services.regionsearchservice.loadCountryNames(
        countries.map(({ id }) => id)
      );
    });

    const search = (params) =>
      supertest(sails.hooks.http.app)
        .post('/api/v1/regions/search/logical/or')
        .send(params)
        .expect(200);

    const montenegro = { type: 'country', iso: 'ME', name: 'Црна Гора' };
    const france = { type: 'country', iso: 'FR', name: 'France' };
    const ain = { type: 'region', iso: 'FR-01', name: 'Ain' };

    for (const query of [
      'Montenegro',
      'mOnTeNeGrO',
      'tenegro',
      montenegro.name,
      'ME',
    ]) {
      it(`returns Montenegro by ISO or name for "${query}"`, async () => {
        const { body } = await search({ query, limit: 1 });
        should(body).eql({
          results: [montenegro],
          totalCount: 1,
          totalPages: 1,
        });
      });
    }

    for (const query of ['ain', 'FR-01']) {
      it(`ranks the exact region match for "${query}" first`, async () => {
        const { body } = await search({ query, limit: 1 });
        should(body.results).eql([ain]);
      });
    }

    it('returns a country only once when both names match', async () => {
      const { body } = await search({ query: 'France' });
      should(body).eql({ results: [france], totalCount: 1, totalPages: 1 });
    });

    it('keeps the sentinel searchable by code', async () => {
      const { body } = await search({ query: '00' });
      should(body.results).containEql({
        type: 'country',
        iso: '00',
        name: '-Undefined-',
      });
    });

    it('returns no matches for an unknown name', async () => {
      const { body } = await search({ query: 'unknown-country-or-region' });
      should(body).eql({ results: [], totalCount: 0, totalPages: 0 });
    });

    it('applies one stable limit and offset across countries and regions', async () => {
      const pages = [[france], [ain], []];
      const responses = await Promise.all(
        pages.map((_, offset) => search({ query: 'fr', limit: 1, offset }))
      );
      responses.forEach(({ body }, offset) => {
        should(body).eql({
          results: pages[offset],
          totalCount: 2,
          totalPages: 2,
        });
      });
    });

    it('returns an empty result without a query', async () => {
      const { body } = await search({});
      should(body).eql({ results: [], totalCount: 0, totalPages: 0 });
    });

    it('returns no matches for a query containing only LIKE wildcards', async () => {
      const { body } = await search({ query: '%_' });
      should(body).eql({ results: [], totalCount: 0, totalPages: 0 });
    });

    it('rejects a non-string query', async () => {
      await supertest(sails.hooks.http.app)
        .post('/api/v1/regions/search/logical/or')
        .send({ query: ['ME'] })
        .expect(400);
    });
  });
});
