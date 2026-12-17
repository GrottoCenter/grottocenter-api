const supertest = require('supertest');
const should = require('should');

const AuthTokenService = require('../../AuthTokenService');

describe('Cave features', () => {
  let userToken;
  before(async () => {
    userToken = await AuthTokenService.getRawBearerUserToken();
  });

  describe('Update', () => {
    describe('Request validation', () => {
      const invalidIds = [
        'undefined',
        '0',
        '-1',
        '1.5',
        '1e2',
        '2147483648',
        '  ',
      ];
      invalidIds.forEach((id) => {
        it(`returns 400 for invalid cave ID ${JSON.stringify(id)}`, async () => {
          const response = await supertest(sails.hooks.http.app)
            .put(`/api/v1/caves/${encodeURIComponent(id)}`)
            .set('Authorization', userToken)
            .send({ isDiving: false })
            .expect(400);

          should(response.body).have.properties({
            code: 'E_BAD_REQUEST',
            message: `Invalid cave ID: ${id}`,
            metadata: { field: 'id', value: id },
          });
        });
      });

      it('accepts 2147483647 and returns 404 when that cave is absent', async () => {
        const response = await supertest(sails.hooks.http.app)
          .put('/api/v1/caves/2147483647')
          .set('Authorization', userToken)
          .send({ isDiving: false })
          .expect(404);

        should(response.body.message).equal(
          'Cave with id 2147483647 not found.'
        );
      });

      it('identifies the field and value for an invalid isDiving parameter', async () => {
        const response = await supertest(sails.hooks.http.app)
          .put('/api/v1/caves/1')
          .set('Authorization', userToken)
          .send({ isDiving: 'maybe' })
          .expect(400);

        should(response.body).have.properties({
          code: 'E_BAD_REQUEST',
          metadata: { field: 'isDiving', value: 'maybe' },
        });
      });
    });

    describe('Successful updates', () => {
      const caveId = 1;
      let initialScalars = {};
      let initialEntranceIds = [];
      let initialNameData = {};

      before(async () => {
        const cave = await TCave.findOne(caveId)
          .populate('entrances')
          .populate('names');
        initialScalars = {
          depth: cave.depth,
          isDiving: cave.isDiving,
          length: cave.length,
          temperature: cave.temperature,
        };
        initialEntranceIds = cave.entrances.map((e) => e.id);
        if (cave.names.length > 0) {
          initialNameData = {
            id: cave.names[0].id,
            name: cave.names[0].name,
            language: cave.names[0].language,
          };
        }
      });

      after(async () => {
        // Restore scalar fields
        await TCave.updateOne(caveId).set(initialScalars);

        // Restore entrance associations
        await TCave.replaceCollection(caveId, 'entrances').members(
          initialEntranceIds
        );

        // Restore name if it was changed
        if (initialNameData.id) {
          await TName.updateOne(initialNameData.id).set({
            name: initialNameData.name,
            language: initialNameData.language,
          });
        }
      });

      it('returns 200 when updating cave ID 1, the minimum valid ID', (done) => {
        const newValues = {
          depth: 100,
          isDiving: true,
          length: 100,
          temperature: 10,
        };
        supertest(sails.hooks.http.app)
          .put(`/api/v1/caves/${caveId}`)
          .set('Authorization', userToken)
          .set('Content-type', 'application/json')
          .set('Accept', 'application/json')
          .send(newValues)
          .expect(200)
          .end((err, res) => {
            if (err) return done(err);
            const { body: cave } = res;
            for (const key of Object.keys(newValues)) {
              should(cave[key]).equal(newValues[key]);
            }
            return done();
          });
      });

      it('should return code 200 on entrances update', (done) => {
        supertest(sails.hooks.http.app)
          .put(`/api/v1/caves/${caveId}`)
          .set('Authorization', userToken)
          .set('Content-type', 'application/json')
          .set('Accept', 'application/json')
          .send({
            entrances: [1, 2],
          })
          .expect(200)
          .end(async (err) => {
            if (err) return done(err);
            const populatedCave =
              await TCave.findOne(caveId).populate('entrances');
            // populate() has no guaranteed order, so compare the set of ids
            const entranceIds = populatedCave.entrances
              .map((e) => e.id)
              .sort((a, b) => a - b);
            should(entranceIds).deepEqual([1, 2]);
            return done();
          });
      });

      it('accepts a leading-zero ID and clears empty coordinates', async () => {
        const response = await supertest(sails.hooks.http.app)
          .put(`/api/v1/caves/00${caveId}`)
          .set('Authorization', userToken)
          .set('Content-type', 'application/json')
          .set('Accept', 'application/json')
          .send({
            latitude: '',
            longitude: '',
          })
          .expect(200);

        should(response.body.id).equal(caveId);
        // latitude/longitude are deprecated on TCave and not exposed
        // by the toCave converter, so verify at the DB level.
        const cave = await TCave.findOne(caveId);
        should(cave.latitude).equal(null);
        should(cave.longitude).equal(null);
      });

      it('should return code 200 on name update', async () => {
        await supertest(sails.hooks.http.app)
          .put(`/api/v1/caves/${caveId}`)
          .set('Authorization', userToken)
          .set('Content-type', 'application/json')
          .set('Accept', 'application/json')
          .send({
            name: {
              text: 'new cave name',
              language: 'fra',
            },
          })
          .expect(200);

        const populatedCave = await TCave.findOne(caveId).populate('names');
        should(populatedCave.names[0].name).equal('new cave name');
        should(populatedCave.names[0].language).equal('fra');
      });
    });
  });
});
