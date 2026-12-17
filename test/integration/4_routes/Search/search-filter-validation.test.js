/* eslint-disable global-require */
const supertest = require('supertest');
const sinon = require('sinon');
const should = require('should');

describe('Search filter validation', () => {
  let search;
  let multiSearch;

  beforeEach(() => {
    const typesense = require('../../../../config/typesense');
    search = sinon.stub(typesense, 'search').resolves({
      hits: [],
      found: 0,
      out_of: 0,
      page: 1,
      request_params: { collection_name: 'documents' },
    });
    multiSearch = sinon.stub(typesense, 'multiSearch');
  });

  afterEach(() => {
    sinon.restore();
  });

  const post = (route, body) =>
    supertest(sails.hooks.http.app).post(`/api/v1/${route}`).send(body);

  const checkBadFilter = async (request, field) => {
    const { body } = await request.expect(400);
    should(body.code).equal('E_BAD_REQUEST');
    should(body.message).containEql(field);
    should(body.metadata.field).equal(field);
    sinon.assert.notCalled(search);
    sinon.assert.notCalled(multiSearch);
  };

  const documentSearch = { query: 'Spelunca', entity: 'documents', size: 60 };
  const dateRange = { gte: '1907-01-01', lte: '1907-12-31' };

  const routes = [
    ['advanced-search', documentSearch],
    [
      'advanced-search/export',
      { ...documentSearch, columns: ['id'], columnsName: ['ID'] },
    ],
    ['field-search', { ...documentSearch, field: 'type' }],
    ['search', { query: 'Spelunca', entities: ['documents'] }],
  ];

  routes.forEach(([route, body]) => {
    it(`rejects an object-valued filter on POST /${route}`, async () => {
      await checkBadFilter(
        post(route, { ...body, filter: { datePublication: dateRange } }),
        'filter.datePublication'
      );
    });
  });

  it('rejects an object-valued filter in the device search query', async () => {
    await checkBadFilter(
      supertest(sails.hooks.http.app)
        .get('/api/v1/devices/search')
        .query({ 'filter[name][value]': 'Logger' }),
      'filter.name'
    );
  });

  it('rejects an array as the filter map', async () => {
    await checkBadFilter(
      post('advanced-search', { ...documentSearch, filter: ['1907'] }),
      'filter'
    );
  });

  it('rejects a scalar as the filter map', async () => {
    await checkBadFilter(
      post('advanced-search', { ...documentSearch, filter: 'abc' }),
      'filter'
    );
  });

  it('rejects an object inside a filter array', async () => {
    await checkBadFilter(
      post('advanced-search', {
        ...documentSearch,
        filter: { datePublication: ['1907', dateRange] },
      }),
      'filter.datePublication[1]'
    );
  });

  it('rejects null inside a filter array', async () => {
    await checkBadFilter(
      post('advanced-search', {
        ...documentSearch,
        filter: { type: ['Article', null] },
      }),
      'filter.type[1]'
    );
  });

  routes.slice(0, 2).forEach(([route, body]) => {
    [
      [true, 'filter.dataQuality'],
      [false, 'filter.dataQuality'],
      [[10, 20, 90], 'filter.dataQuality'],
      [[true, 50], 'filter.dataQuality[0]'],
      [[50, false], 'filter.dataQuality[1]'],
      [50.5, 'filter.dataQuality'],
      ['50.5', 'filter.dataQuality'],
      [-0.5, 'filter.dataQuality'],
      [100.5, 'filter.dataQuality'],
      [[50.5, 75], 'filter.dataQuality[0]'],
      [[50, '75.5'], 'filter.dataQuality[1]'],
      [[' 5.05e1 ', null], 'filter.dataQuality[0]'],
      ['Infinity', 'filter.dataQuality'],
    ].forEach(([dataQuality, field]) => {
      it(`rejects invalid dataQuality ${JSON.stringify(dataQuality)} on POST /${route}`, async () => {
        await checkBadFilter(
          post(route, { ...body, filter: { dataQuality } }),
          field
        );
      });
    });
  });

  routes.slice(2).forEach(([route, body]) => {
    it(`rejects open dataQuality bounds on POST /${route}`, async () => {
      await checkBadFilter(
        post(route, { ...body, filter: { dataQuality: [50, null] } }),
        'filter.dataQuality[1]'
      );
    });

    ['', ' \t\n '].forEach((dataQuality) => {
      it(`omits blank dataQuality on POST /${route}`, async () => {
        multiSearch.resolves({
          hits: [],
          found: 0,
          out_of: 0,
          page: 1,
        });

        await post(route, {
          ...body,
          filter: { type: 'Article', dataQuality },
        }).expect(200);

        const params =
          route === 'search'
            ? multiSearch.firstCall.args[0][0]
            : search.firstCall.args[1];
        should(params.filter_by).equal(
          '(type:`Article`) && validationStatus:!=pending'
        );
      });
    });
  });

  ['', ' \t\n '].forEach((dataQuality) => {
    it('omits blank dataQuality in device search query', async () => {
      await supertest(sails.hooks.http.app)
        .get('/api/v1/devices/search')
        .query({
          'filter[name]': 'Logger',
          'filter[dataQuality]': dataQuality,
        })
        .expect(200);

      sinon.assert.calledOnce(search);
      should(search.firstCall.args[1].filter_by).equal('name:`Logger`');
    });
  });

  [
    [[50, null], 'dataQuality:[50..100]'],
    [[null, 75], 'dataQuality:[0..75]'],
    [[null, null], 'dataQuality:[0..100]'],
    [50, 'dataQuality:[50..100]'],
    [[50], 'dataQuality:[50..100]'],
    [0, 'dataQuality:[0..100]'],
    ['0', 'dataQuality:[0..100]'],
    [' 50 ', 'dataQuality:[50..100]'],
    [[50, ''], 'dataQuality:[50..100]'],
    [[' \t ', 75], 'dataQuality:[0..75]'],
    [['', ''], 'dataQuality:[0..100]'],
    ['50.0', 'dataQuality:[50..100]'],
    [['-10', '110'], 'dataQuality:[0..100]'],
    [['5e1', '7.5e1'], 'dataQuality:[50..75]'],
  ].forEach(([dataQuality, expectedFilter]) => {
    it(`normalizes ${JSON.stringify(dataQuality)} for export`, async () => {
      await post('advanced-search/export', {
        query: 'test',
        entity: 'entrances',
        filter: { dataQuality },
        columns: ['id'],
        columnsName: ['ID'],
      }).expect(200);

      sinon.assert.calledOnce(search);
      should(search.firstCall.args[1].filter_by).equal(expectedFilter);
    });
  });

  [
    [null, 'country:`FR`'],
    [[], 'country:`FR`'],
    ['', 'country:`FR`'],
    [' \t\n ', 'country:`FR`'],
    [[50, null], 'country:`FR` || dataQuality:[50..100]'],
    [[null, null], 'country:`FR` || dataQuality:[0..100]'],
  ].forEach(([dataQuality, expectedFilter]) => {
    it(`normalizes ${JSON.stringify(dataQuality)} for geographic export`, async () => {
      await post('advanced-search/export', {
        query: 'test',
        entity: 'entrances',
        format: 'geojson',
        filter: { country: 'FR', dataQuality },
        matchAllFields: false,
      }).expect(200);

      sinon.assert.calledOnce(search);
      should(search.firstCall.args[1].filter_by).equal(expectedFilter);
    });
  });

  ['advanced-search', 'advanced-search/export'].forEach((route) => {
    [null, [], '', ' \t\n '].forEach((dataQuality) => {
      ['entrances', 'documents'].forEach((entity) => {
        it(`omits ${JSON.stringify(dataQuality)} dataQuality on ${route} for ${entity} with OR filters`, async () => {
          const filter =
            entity === 'entrances'
              ? { country: 'FR', name: 'Cave' }
              : { type: ['Article', 'Book'], hasFiles: false };

          await post(route, {
            query: 'test',
            entity,
            filter: { ...filter, dataQuality },
            matchAllFields: false,
            columns: ['id'],
            columnsName: ['ID'],
          }).expect(200);

          sinon.assert.calledOnce(search);
          should(search.firstCall.args[1].filter_by).equal(
            entity === 'entrances'
              ? 'country:`FR` || name:`Cave`'
              : '(type:=[`Article`,`Book`] || hasFiles:=false) && validationStatus:!=pending'
          );
        });
      });
    });
  });

  [1907, true].forEach((datePublication) => {
    it(`rejects ${typeof datePublication} as a single publication date`, async () => {
      await checkBadFilter(
        post('advanced-search', {
          ...documentSearch,
          filter: { datePublication },
        }),
        'filter.datePublication'
      );
    });
  });

  it('still searches for date prefixes with list, boolean and null filters', async () => {
    await post('advanced-search', {
      ...documentSearch,
      filter: {
        datePublication: '1907',
        type: ['Article', 'Book'],
        hasFiles: false,
        id: null,
      },
    }).expect(200);

    should(search.firstCall.args[1].filter_by).equal(
      '(datePublication:=1907* && type:=[`Article`,`Book`] && hasFiles:=false) && validationStatus:!=pending'
    );
  });
});
