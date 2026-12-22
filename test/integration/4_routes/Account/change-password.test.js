const should = require('should');
const sinon = require('sinon');
const supertest = require('supertest');
const AuthTokenService = require('../../AuthTokenService');
const AuthService = require('../../../../api/services/AuthService');
const TokenService = require('../../../../api/services/TokenService');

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

      it('should use the reset token when a signed-in user opens a reset link', async () => {
        const caver = await TCaver.findOne({ id: 3 });
        const resetToken = TokenService.issue(
          { userId: caver.id },
          sails.config.custom.passwordResetTokenTTL,
          'Reset password',
          TokenService.getResetPasswordTokenSalt(caver)
        );

        await supertest(sails.hooks.http.app)
          .patch('/api/v1/account/password')
          .send({ password: NEW_PASSWORD, token: resetToken })
          .set('Authorization', userToken)
          .set('Accept', 'application/json')
          .expect(204);

        const updated = await TCaver.findOne({ id: 3 });
        should(
          await AuthService.verifyPassword(updated.password, NEW_PASSWORD)
        ).be.true();
      });

      it('should reject an invalid reset token sent along with a session', async () => {
        await supertest(sails.hooks.http.app)
          .patch('/api/v1/account/password')
          .send({
            password: NEW_PASSWORD,
            currentPassword: AuthTokenService.TEST_PASSWORD,
            token: 'anInv4lidRand0mTok3n',
          })
          .set('Authorization', userToken)
          .set('Accept', 'application/json')
          .expect(400);

        const caver = await TCaver.findOne({ id: 3 });
        should(caver.password).equal(originalPasswordHash);
      });

      describe('when the password changes while the new one is hashed', () => {
        let authService;
        let notificationService;
        let concurrentHash;

        before(async () => {
          // Required here, not at the top: Sails re-requires api/ when it
          // lifts, and the controller must see the stubs.
          // eslint-disable-next-line global-require
          authService = require('../../../../api/services/AuthService');
          // eslint-disable-next-line global-require
          notificationService = require('../../../../api/services/AccountNotificationService');
          concurrentHash = await authService.createHashedPassword(
            'Concurrent_password1!'
          );
        });

        afterEach(() => sinon.restore());

        it('should return 403, keep the concurrent password and send no notification', async () => {
          const realHash = authService.createHashedPassword;
          const hashStub = sinon
            .stub(authService, 'createHashedPassword')
            .callsFake(async (password) => {
              await TCaver.updateOne({ id: 3 }).set({
                password: concurrentHash,
              });
              return realHash(password);
            });
          const notifyStub = sinon
            .stub(notificationService, 'notifyPasswordChanged')
            .resolves();

          const res = await supertest(sails.hooks.http.app)
            .patch('/api/v1/account/password')
            .send({
              password: NEW_PASSWORD,
              currentPassword: AuthTokenService.TEST_PASSWORD,
            })
            .set('Authorization', userToken)
            .set('Accept', 'application/json')
            .expect(403);

          should(hashStub.callCount).equal(1);
          should(res.body.message).equal('Current password is incorrect.');
          const caver = await TCaver.findOne({ id: 3 });
          should(caver.password).equal(concurrentHash);
          should(notifyStub.called).be.false();
        });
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
