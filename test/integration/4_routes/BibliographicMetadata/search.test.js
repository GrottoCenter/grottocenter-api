const supertest = require('supertest');
const sinon = require('sinon');

describe('BibliographicMetadata search', () => {
  describe('POST /api/v1/bibliographic-metadata/search', () => {
    it('should return 200 with empty body', (done) => {
      supertest(sails.hooks.http.app)
        .post('/api/v1/bibliographic-metadata/search')
        .send({})
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200)
        .then((res) => {
          res.body.should.have.property('data').which.is.an.Array();
          res.body.data.should.have.length(0);
          res.body.should.have.property('total', 0);
          done();
        })
        .catch(done);
    });

    it('should return 200 with search results and total', async () => {
      const stub = sinon
        .stub(sails.services.bibliographicmetadataservice, 'searchMetadata')
        .resolves({ rows: [{ id: 1, title: 'Test' }], total: 1 });

      try {
        const res = await supertest(sails.hooks.http.app)
          .post('/api/v1/bibliographic-metadata/search')
          .send({ query: 'test' })
          .set('Content-type', 'application/json')
          .set('Accept', 'application/json')
          .expect(200);
        res.body.data.should.deepEqual([{ id: 1, title: 'Test' }]);
        res.body.total.should.equal(1);
      } finally {
        stub.restore();
      }
    });

    it('should return 400 with a diagnostic on an unsupported field', async () => {
      const res = await supertest(sails.hooks.http.app)
        .post('/api/v1/bibliographic-metadata/search')
        .send({ and: [{ title: 'Document' }, { publication_year: 1990 }] })
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(400);
      res.body.should.have.property('error', 'UNSUPPORTED_SEARCH_FIELD');
      res.body.should.have.property('field', 'publication_year');
    });

    it('should accept the any field and return matching records', async () => {
      const res = await supertest(sails.hooks.http.app)
        .post('/api/v1/bibliographic-metadata/search')
        .send({ any: 'Document' })
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);
      res.body.data.length.should.be.greaterThan(0);
      res.body.total.should.equal(res.body.data.length);
    });

    const search = (body) =>
      supertest(sails.hooks.http.app)
        .post('/api/v1/bibliographic-metadata/search')
        .send(body)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json');

    it('should match % and _ literally instead of as wildcards', async () => {
      // None of the fixtures contains `%`, `\\`, `__` or `D_c`
      for (const term of ['%%', '__', '\\\\', 'Doc%', 'D_c']) {
        for (const field of ['title', 'any', 'author', 'publisher']) {
          // eslint-disable-next-line no-await-in-loop
          const res = await search({ [field]: term }).expect(200);
          res.body.total.should.equal(0, `${field}=${term}`);
        }
      }
    });

    it('should match a literal underscore, and no longer any character in its place', async () => {
      // Fixture titles "Document 3|5|10|16|19 on interactive_resource"
      for (const field of ['title', 'any']) {
        // eslint-disable-next-line no-await-in-loop
        const exact = await search({ [field]: 'interactive_resource' }).expect(
          200
        );
        exact.body.total.should.equal(5, `${field}: literal _`);
        // eslint-disable-next-line no-await-in-loop
        const other = await search({ [field]: 'interactive resource' }).expect(
          200
        );
        other.body.total.should.equal(0, `${field}: _ is not a wildcard`);
      }
    });

    it('should answer 400 for a text term shorter than two characters', async () => {
      for (const field of ['title', 'any', 'author', 'publisher']) {
        // eslint-disable-next-line no-await-in-loop
        const res = await search({ [field]: '%' }).expect(400);
        res.body.should.have.property('error', 'UNSUPPORTED_SEARCH_FIELD');
        res.body.should.have.property('field', field);
        res.body.message.should.match(/at least 2 characters/);
      }
      await search({ title: ' a ' }).expect(400);
    });

    it('should return a total larger than data.length when truncated', async () => {
      const original = sails.config.custom.biblioSearchMaxRows;
      sails.config.custom.biblioSearchMaxRows = 1;
      try {
        const res = await supertest(sails.hooks.http.app)
          .post('/api/v1/bibliographic-metadata/search')
          .send({ title: 'Document' })
          .set('Content-type', 'application/json')
          .set('Accept', 'application/json')
          .expect(200);
        res.body.data.should.have.length(1);
        res.body.total.should.be.greaterThan(res.body.data.length);
      } finally {
        sails.config.custom.biblioSearchMaxRows = original;
      }
    });

    describe('bounds (#2058)', () => {
      const post = (body) =>
        supertest(sails.hooks.http.app)
          .post('/api/v1/bibliographic-metadata/search')
          .set('Content-type', 'application/json')
          .set('Accept', 'application/json')
          .send(body);

      it('should return 400 on a query with too many terms', async () => {
        const or = Array.from({ length: 9 }, (_, i) => ({ any: `term${i}` }));
        const res = await post({ or }).expect(400);
        res.body.should.have.property('error', 'SEARCH_QUERY_TOO_COMPLEX');
        res.body.message.should.match(/more than 8 search terms/);
      });

      it('should return 400, not 500, on a deeply nested query', async () => {
        // 5000 levels fit in the 16 KB limit only as `{"not":` repeated: use
        // 1500 (about 12 KB) to reach the query bounds rather than the body limit
        const depth = 1500;
        const raw = `${'{"not":'.repeat(depth)}{"title":"cave"}${'}'.repeat(depth)}`;
        const res = await post(raw).expect(400);
        res.body.should.have.property('error', 'SEARCH_QUERY_TOO_COMPLEX');
      });

      it('should return 400 on a term that is too long', async () => {
        const res = await post({ any: 'a'.repeat(201) }).expect(400);
        res.body.should.have.property('error', 'SEARCH_QUERY_TOO_COMPLEX');
      });

      it('should return 413 on a body over 16 KB', async () => {
        const or = Array.from({ length: 3000 }, (_, i) => ({
          any: `term${i}`,
        }));
        const res = await post({ or }).expect(413);
        res.body.should.have.property('message');
      });

      it('should return 413 on a chunked body over 16 KB', async () => {
        // Written in pieces with no Content-Length: only the check on the
        // parsed body can catch it
        const req = supertest(sails.hooks.http.app)
          .post('/api/v1/bibliographic-metadata/search')
          .set('Content-type', 'application/json');
        req.write('{"any":"');
        req.write('a'.repeat(10000));
        req.write('a'.repeat(10000));
        req.write('"}');
        const res = await req.expect(413);
        res.body.should.have.property('message');
      });

      it('should accept a body just under 16 KB and refuse one just over', async () => {
        // Whitespace padding is the only way a valid query gets near the limit
        const padded = (bytes) =>
          JSON.stringify({ any: 'cave' }) +
          ' '.repeat(bytes - JSON.stringify({ any: 'cave' }).length);
        await post(padded(16 * 1024)).expect(200);
        const res = await post(padded(16 * 1024 + 1)).expect(413);
        res.body.should.have.property('message');
      });

      it('should apply the body limit whatever the spelling of the path', async () => {
        const big = JSON.stringify({ any: 'a'.repeat(20000) });
        await Promise.all(
          [
            '/api/v1/bibliographic-metadata/search/',
            '/API/v1/bibliographic-metadata/search',
            '/api/v1/Bibliographic-Metadata/search//',
          ].map((path) =>
            supertest(sails.hooks.http.app)
              .post(path)
              .set('Content-type', 'application/json')
              .send(big)
              .expect(413)
          )
        );
      });

      describe('body limit middlewares', () => {
        const SEARCH = '/api/v1/bibliographic-metadata/search';
        // Whether the request got past the middleware, with a 20 KB body. A
        // refusal must be the 413 the endpoint promises.
        const passes = (middleware, method, path) => {
          const next = sinon.spy();
          const status = sinon.stub().returns({ json: () => {} });
          middleware(
            {
              method,
              path,
              headers: { 'content-length': '20000' },
              body: { any: 'a'.repeat(20000) },
            },
            { status },
            next
          );
          if (!next.called) status.calledOnceWith(413).should.be.true();
          return next.called;
        };

        ['searchContentLengthLimit', 'searchBodyLimit'].forEach((name) => {
          // Resolved at call time: Sails has not lifted when this file loads
          const middleware = (...args) =>
            sails.config.http.middleware[name](...args);
          it(`${name} refuses a POST to the search, however it is spelled`, () => {
            [SEARCH, `${SEARCH}/`, SEARCH.toUpperCase(), `${SEARCH}//`].forEach(
              (path) => passes(middleware, 'POST', path).should.be.false()
            );
          });

          it(`${name} lets other methods and other paths through`, () => {
            passes(middleware, 'GET', SEARCH).should.be.true();
            passes(middleware, 'PUT', SEARCH).should.be.true();
            passes(
              middleware,
              'POST',
              '/api/v1/bibliographic-metadata/count'
            ).should.be.true();
            passes(
              middleware,
              'POST',
              '/api/v1/bibliographic-metadata/search-other'
            ).should.be.true();
          });
        });
      });

      it('should return 400 when the search outlives the timeout', async () => {
        const original = sails.config.custom.biblioSearchTimeoutMs;
        sails.config.custom.biblioSearchTimeoutMs = 100;
        const stub = sinon
          .stub(sails.services.bibliographicmetadataservice, 'buildSearchSQL')
          .returns({ sql: 'SELECT pg_sleep(2)', params: [], empty: false });
        try {
          const start = Date.now();
          const res = await post({ any: 'Document' }).expect(400);
          res.body.should.have.property('error', 'SEARCH_TIMEOUT');
          res.body.message.should.match(/took longer than 0.1 s/);
          stub.callCount.should.be.greaterThan(0);
          (Date.now() - start).should.be.below(1500);
        } finally {
          stub.restore();
          sails.config.custom.biblioSearchTimeoutMs = original;
        }
      });

      it('should scope the timeout to the search transaction', async () => {
        const spy = sinon.spy(sails, 'sendNativeQuery');
        try {
          await sails.services.bibliographicmetadataservice.executeSearch(
            'SELECT 1 AS n',
            []
          );
          spy.firstCall.args[0].should.match(
            /^SET LOCAL statement_timeout = \d+$/
          );
          spy.secondCall.args[0].should.equal('SELECT 1 AS n');
        } finally {
          spy.restore();
        }
      });

      it('should leave no timeout on any pooled connection after a timeout', async () => {
        const original = sails.config.custom.biblioSearchTimeoutMs;
        sails.config.custom.biblioSearchTimeoutMs = 100;
        try {
          await sails.services.bibliographicmetadataservice
            .executeSearch('SELECT pg_sleep(2)', [])
            .should.be.rejectedWith({ code: 'SEARCH_TIMEOUT' });
        } finally {
          sails.config.custom.biblioSearchTimeoutMs = original;
        }
        // Several concurrent reads reach several pooled connections. The idle
        // value is '0' (read on this database before any search).
        const results = await Promise.all(
          Array.from({ length: 6 }, () =>
            sails.sendNativeQuery(
              'SELECT pg_sleep(0.1), current_setting($1) AS t',
              ['statement_timeout']
            )
          )
        );
        results.forEach(({ rows }) => rows[0].t.should.equal('0'));
      });

      it('should not report a client cancellation as a timeout', async () => {
        await sails.services.bibliographicmetadataservice
          .executeSearch('SELECT pg_cancel_backend(pg_backend_pid())', [])
          .should.be.rejected()
          .then((error) => {
            error.should.not.have.property('code', 'SEARCH_TIMEOUT');
          });
      });
    });
  });
});
