/* eslint-disable no-await-in-loop */
const should = require('should');
const sinon = require('sinon');
const supertest = require('supertest');
const MfaService = require('../../../../api/services/MfaService');
const TokenService = require('../../../../api/services/TokenService');
const AuthTokenService = require('../../AuthTokenService');
const { generateCode } = require('../../../helpers/totp');

const ADMIN_EMAIL = 'admin1@admin1.com';
const ADMIN_PASSWORD = 'testtest';
const NON_ADMIN_EMAIL = 'user1@user1.com';
const NON_ADMIN_PASSWORD = 'testtest';
const DEV_SECRET = 'JBSWY3DPEHPK3PXP';
const ADMIN_ID = 1;
const MINUTE_MS = 60 * 1000;

const login = (body) =>
  supertest(sails.hooks.http.app)
    .post('/api/v1/login')
    .send(body)
    .set('Content-Type', 'application/json')
    .set('Accept', 'application/json');

const failLogins = async (count, expectedStatuses) => {
  for (let i = 0; i < count; i += 1) {
    const res = await login({ email: ADMIN_EMAIL, password: 'wrongpassword' });
    should(res.status).equal(expectedStatuses(i));
  }
};

const shouldBeLockedOut = (res) => {
  should(res.status).equal(429);
  should(res.body).deepEqual({
    status: 'TooManyAttempts',
    message: 'Too many failed login attempts. Please try again later.',
  });
  should(Number(res.headers['retry-after'])).be.above(0);
};

describe('Auth features', () => {
  describe('Admin login lockout', () => {
    let adminToken;
    let originalPasswordHash;

    before(async () => {
      adminToken = await AuthTokenService.getRawBearerAdminToken();
      originalPasswordHash = (await TCaver.findOne({ id: ADMIN_ID })).password;
    });

    // Clean admin state (no MFA, so a right password answers
    // MfaEnrollmentRequired) before and after each test
    const resetAdmin = () =>
      TCaver.updateOne({ id: ADMIN_ID }).set({
        banned: false,
        password: originalPasswordHash,
        loginFailedAttempts: 0,
        totpFailedAttempts: 0,
        mfaEnabled: false,
        totpSecret: null,
        lastUsedTotp: null,
        lastUsedTotpAt: null,
        lastFailedLoginAt: null,
        lastFailedTotpAt: null,
      });

    beforeEach(resetAdmin);

    afterEach(async () => {
      sinon.restore();
      await resetAdmin();
    });

    it('should not lock admin after 4 failed logins', async () => {
      await failLogins(4, () => 401);

      const caver = await TCaver.findOne({ id: ADMIN_ID });
      should(caver.banned).equal(false);
      should(caver.loginFailedAttempts).equal(4);

      const res = await login({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
      should(res.status).equal(401);
      should(res.body).have.property('status', 'MfaEnrollmentRequired');
    });

    it('should lock admin temporarily, without banning, after 5 failed logins', async () => {
      await failLogins(5, (i) => (i < 4 ? 401 : 429));

      const caver = await TCaver.findOne({ id: ADMIN_ID });
      should(caver.banned).equal(false);
      should(caver.loginFailedAttempts).equal(5);
    });

    it('should answer the same lockout response whatever the password while locked, without counting it', async () => {
      await failLogins(5, (i) => (i < 4 ? 401 : 429));

      const withRightPassword = await login({
        email: ADMIN_EMAIL,
        password: ADMIN_PASSWORD,
      });
      const withWrongPassword = await login({
        email: ADMIN_EMAIL,
        password: 'wrongpassword',
      });
      shouldBeLockedOut(withRightPassword);
      shouldBeLockedOut(withWrongPassword);

      const caver = await TCaver.findOne({ id: ADMIN_ID });
      should(caver.loginFailedAttempts).equal(5);
    });

    it('should accept the right password once the lockout has expired', async () => {
      await TCaver.updateOne({ id: ADMIN_ID }).set({
        loginFailedAttempts: 5,
        lastFailedLoginAt: new Date(Date.now() - 16 * MINUTE_MS),
      });

      const res = await login({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
      should(res.status).equal(401);
      should(res.body).have.property('status', 'MfaEnrollmentRequired');

      const caver = await TCaver.findOne({ id: ADMIN_ID });
      should(caver.loginFailedAttempts).equal(0);
    });

    it('should lock for longer when a failure follows an expired lockout', async () => {
      await TCaver.updateOne({ id: ADMIN_ID }).set({
        loginFailedAttempts: 5,
        lastFailedLoginAt: new Date(Date.now() - 16 * MINUTE_MS),
      });

      const res = await login({
        email: ADMIN_EMAIL,
        password: 'wrongpassword',
      });
      shouldBeLockedOut(res);
      // Second lockout: twice the 15-minute base
      should(Number(res.headers['retry-after'])).be.within(29 * 60, 30 * 60);

      const caver = await TCaver.findOne({ id: ADMIN_ID });
      should(caver.loginFailedAttempts).equal(6);
    });

    it('should forget failures older than the failure window', async () => {
      await TCaver.updateOne({ id: ADMIN_ID }).set({
        loginFailedAttempts: 4,
        lastFailedLoginAt: new Date(Date.now() - 16 * MINUTE_MS),
      });

      await failLogins(1, () => 401);

      const caver = await TCaver.findOne({ id: ADMIN_ID });
      should(caver.loginFailedAttempts).equal(1);
    });

    it('should return generic mismatch for banned admin', async () => {
      // Directly ban the admin (moderation ban, set by another administrator)
      await TCaver.updateOne({ id: ADMIN_ID }).set({ banned: true });

      const res = await login({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });

      should(res.status).equal(401);
      should(res.body).have.property('status', 'Mismatch');
      should(res.body).have.property('message', 'Invalid email or password.');
    });

    it('should reset counter on successful login before threshold', async () => {
      await failLogins(3, () => 401);

      let caver = await TCaver.findOne({ id: ADMIN_ID });
      should(caver.loginFailedAttempts).equal(3);

      // Admin without MFA gets enrollment required (credentials were valid)
      const successRes = await login({
        email: ADMIN_EMAIL,
        password: ADMIN_PASSWORD,
      });
      should(successRes.status).equal(401);
      should(successRes.body).have.property('status', 'MfaEnrollmentRequired');

      caver = await TCaver.findOne({ id: ADMIN_ID });
      should(caver.loginFailedAttempts).equal(0);

      // 3 more failed attempts should not lock the account
      await failLogins(3, () => 401);

      caver = await TCaver.findOne({ id: ADMIN_ID });
      should(caver.banned).equal(false);
      should(caver.loginFailedAttempts).equal(3);
    });

    it('should not affect non-admin accounts with 5+ failed logins', async () => {
      for (let i = 0; i < 6; i += 1) {
        await login({
          email: NON_ADMIN_EMAIL,
          password: 'wrongpassword',
        }).expect(401);
      }

      const res = await login({
        email: NON_ADMIN_EMAIL,
        password: NON_ADMIN_PASSWORD,
      });

      should(res.status).equal(200);
      should(res.body).have.property('status', 'Success');
      should(res.body).have.property('token');
    });

    it('should lock admin temporarily, without banning, after 5 failed TOTP attempts', async () => {
      await TCaver.updateOne({ id: ADMIN_ID }).set({
        mfaEnabled: true,
        totpSecret: MfaService.encryptSecret(DEV_SECRET),
      });

      for (let i = 0; i < 5; i += 1) {
        const res = await login({
          email: ADMIN_EMAIL,
          password: ADMIN_PASSWORD,
          totpCode: '000000',
        });
        if (i < 4) {
          should(res.status).equal(401);
          should(res.body).have.property('status', 'InvalidTotpCode');
        } else {
          shouldBeLockedOut(res);
        }
      }

      const caver = await TCaver.findOne({ id: ADMIN_ID });
      should(caver.banned).equal(false);
      should(caver.totpFailedAttempts).equal(5);

      // A valid code is refused with the same response while locked
      const res = await login({
        email: ADMIN_EMAIL,
        password: ADMIN_PASSWORD,
        totpCode: await generateCode(),
      });
      shouldBeLockedOut(res);
    });

    it('should clear the lockout when an administrator unbans the account', async () => {
      await failLogins(5, (i) => (i < 4 ? 401 : 429));

      const unbanRes = await supertest(sails.hooks.http.app)
        .post(`/api/v1/cavers/${ADMIN_ID}/unban`)
        .set('Authorization', adminToken)
        .set('Accept', 'application/json');
      should(unbanRes.status).equal(200);
      should(unbanRes.body).have.property('banned', false);

      const caver = await TCaver.findOne({ id: ADMIN_ID });
      should(caver.banned).equal(false);
      should(caver.loginFailedAttempts).equal(0);
      should(caver.totpFailedAttempts).equal(0);

      // One more failure does not lock again
      await failLogins(1, () => 401);

      const res = await login({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
      should(res.status).equal(401);
      should(res.body).have.property('status', 'MfaEnrollmentRequired');
    });

    it('should clear the failure counters on unban of a banned account', async () => {
      await TCaver.updateOne({ id: ADMIN_ID }).set({
        banned: true,
        loginFailedAttempts: 5,
        totpFailedAttempts: 2,
        lastFailedLoginAt: new Date(),
      });

      await supertest(sails.hooks.http.app)
        .post(`/api/v1/cavers/${ADMIN_ID}/unban`)
        .set('Authorization', adminToken)
        .set('Accept', 'application/json')
        .expect(200);

      const caver = await TCaver.findOne({ id: ADMIN_ID });
      should(caver.banned).equal(false);
      should(caver.loginFailedAttempts).equal(0);
      should(caver.totpFailedAttempts).equal(0);
    });

    const NEW_PASSWORD = 'New_password1!';

    const resetPassword = async () => {
      const caver = await TCaver.findOne({ id: ADMIN_ID });
      const resetToken = TokenService.issue(
        { userId: caver.id },
        sails.config.custom.passwordResetTokenTTL,
        'Reset password',
        TokenService.getResetPasswordTokenSalt(caver)
      );
      // Keep the shared admin token valid for the other tests
      const revokeStub = sinon
        .stub(sails.services.blacklistservice, 'revoke')
        .resolves();

      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account/password')
        .send({ password: NEW_PASSWORD, token: resetToken })
        .set('Content-Type', 'application/json')
        .set('Accept', 'application/json')
        .expect(204);

      should(revokeStub.calledOnce).be.true();
    };

    it('should clear a lockout caused by failed passwords after a password reset', async () => {
      await failLogins(5, (i) => (i < 4 ? 401 : 429));

      await resetPassword();

      const updated = await TCaver.findOne({ id: ADMIN_ID });
      should(updated.loginFailedAttempts).equal(0);

      const res = await login({ email: ADMIN_EMAIL, password: NEW_PASSWORD });
      should(res.status).equal(401);
      should(res.body).have.property('status', 'MfaEnrollmentRequired');
    });

    it('should keep a lockout caused by failed TOTP codes after a password reset', async () => {
      await TCaver.updateOne({ id: ADMIN_ID }).set({
        mfaEnabled: true,
        totpSecret: MfaService.encryptSecret(DEV_SECRET),
      });
      for (let i = 0; i < 5; i += 1) {
        await login({
          email: ADMIN_EMAIL,
          password: ADMIN_PASSWORD,
          totpCode: '000000',
        });
      }

      await resetPassword();

      const updated = await TCaver.findOne({ id: ADMIN_ID });
      should(updated.totpFailedAttempts).equal(5);

      const res = await login({
        email: ADMIN_EMAIL,
        password: NEW_PASSWORD,
        totpCode: await generateCode(),
      });
      shouldBeLockedOut(res);
    });

    it('should refuse the login when a lockout started while the password was being checked', async () => {
      await TCaver.updateOne({ id: ADMIN_ID }).set({
        mfaEnabled: true,
        totpSecret: MfaService.encryptSecret(DEV_SECRET),
      });
      // Required here, after Sails has lifted: the controller's copy
      // eslint-disable-next-line global-require
      const authService = require('../../../../api/services/AuthService');
      const { authenticate } = authService;
      // Another request starts a lockout during this one's password check
      const authenticateStub = sinon
        .stub(authService, 'authenticate')
        .callsFake(async (...args) => {
          await TCaver.updateOne({ id: ADMIN_ID }).set({
            loginFailedAttempts: 5,
            lastFailedLoginAt: new Date(),
          });
          return authenticate(...args);
        });

      const res = await login({
        email: ADMIN_EMAIL,
        password: ADMIN_PASSWORD,
        totpCode: await generateCode(),
      });

      should(authenticateStub.callCount).equal(1);
      shouldBeLockedOut(res);
      const caver = await TCaver.findOne({ id: ADMIN_ID });
      should(caver.loginFailedAttempts).equal(5);
      should(caver.lastUsedTotp).be.null();
    });
  });
});
