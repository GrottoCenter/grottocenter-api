const should = require('should');
const supertest = require('supertest');
const AuthTokenService = require('../../AuthTokenService');
const AuthService = require('../../../../api/services/AuthService');

describe('Account change-password', () => {
  let userToken;
  let originalPasswordHash;

  before(async () => {
    userToken = await AuthTokenService.getRawBearerUserToken();
    // user1 has id=3 in fixtures
    const caver = await TCaver.findOne({ id: 3 });
    originalPasswordHash = caver.password;
  });

  describe('PATCH /api/v1/account/password', () => {
    it('should return 400 when missing password', async () => {
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account/password')
        .send({})
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(400);
    });

    it('should return 400 when password too short', async () => {
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account/password')
        .send({ password: 'short' })
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(400);
    });

    it('should return 400 when password lacks uppercase', async () => {
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account/password')
        .send({ password: 'new_password1!' })
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(400);
    });

    it('should return 400 when password lacks special character', async () => {
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account/password')
        .send({ password: 'NewPassword123' })
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(400);
    });

    it('should return 400 when missing token for reset', async () => {
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account/password')
        .send({ password: 'New_password1!' })
        .set('Accept', 'application/json')
        .expect(400);
    });

    describe('with a session token', () => {
      const NEW_PASSWORD = 'New_password1!';

      afterEach(async () => {
        await TCaver.updateOne({ id: 3 }).set({
          password: originalPasswordHash,
        });
      });

      it('should return 400 and keep the password when the current password is missing', async () => {
        const res = await supertest(sails.hooks.http.app)
          .patch('/api/v1/account/password')
          .send({ password: NEW_PASSWORD })
          .set('Authorization', userToken)
          .set('Accept', 'application/json')
          .expect(400);

        should(res.body.message).equal(
          'You must provide your current password to set a new one.'
        );
        const caver = await TCaver.findOne({ id: 3 });
        should(caver.password).equal(originalPasswordHash);
      });

      it('should return 400 and keep the password when the current password is not a string', async () => {
        await supertest(sails.hooks.http.app)
          .patch('/api/v1/account/password')
          .send({ password: NEW_PASSWORD, currentPassword: ['testtest'] })
          .set('Authorization', userToken)
          .set('Accept', 'application/json')
          .expect(400);

        const caver = await TCaver.findOne({ id: 3 });
        should(caver.password).equal(originalPasswordHash);
      });

      it('should return 403 and keep the password when the current password is wrong', async () => {
        const res = await supertest(sails.hooks.http.app)
          .patch('/api/v1/account/password')
          .send({ password: NEW_PASSWORD, currentPassword: 'Wrong_password1!' })
          .set('Authorization', userToken)
          .set('Accept', 'application/json')
          .expect(403);

        should(res.body.message).equal('Current password is incorrect.');
        const caver = await TCaver.findOne({ id: 3 });
        should(caver.password).equal(originalPasswordHash);
      });

      it('should set the new password when the current password matches', async () => {
        await supertest(sails.hooks.http.app)
          .patch('/api/v1/account/password')
          .send({
            password: NEW_PASSWORD,
            currentPassword: AuthTokenService.TEST_PASSWORD,
          })
          .set('Authorization', userToken)
          .set('Accept', 'application/json')
          .expect(204);

        const caver = await TCaver.findOne({ id: 3 });
        should(
          await AuthService.verifyPassword(caver.password, NEW_PASSWORD)
        ).be.true();
      });
    });
  });

  after(async () => {
    // Restore original password hash directly in DB (bypasses validation)
    await TCaver.updateOne({ id: 3 }).set({
      password: originalPasswordHash,
    });
  });
});
