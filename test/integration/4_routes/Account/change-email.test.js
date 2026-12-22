const supertest = require('supertest');
const should = require('should');
const AuthTokenService = require('../../AuthTokenService');
const AuthService = require('../../../../api/services/AuthService');

describe('Account change-email', () => {
  let userToken;
  let userId;
  let userMail;

  before(async () => {
    userToken = await AuthTokenService.getRawBearerUserToken();
    const payload = await AuthTokenService.getUserToken();
    userId = payload.id;
    const user = await TCaver.findOne({ id: userId });
    userMail = user.mail;
  });

  describe('PATCH /api/v1/account (email change)', () => {
    it('should return 400 when email is empty', async () => {
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({ email: '' })
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(400);
    });

    it('should return 400 when new email is identical to current mail', async () => {
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({ email: userMail })
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(400);
    });

    it('should return 409 when email is already in use (mail)', async () => {
      // Find another user's email
      const otherUsers = await TCaver.find({ mail: { '!=': userMail } }).limit(
        1
      );
      const otherUser = otherUsers[0];
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({
          email: otherUser.mail,
          currentPassword: AuthTokenService.TEST_PASSWORD,
        })
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(409);
    });

    it('should return 400 and keep the account unchanged when the current password is missing', async () => {
      const before = await TCaver.findOne({ id: userId });
      const res = await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({ email: 'no-password@example.com' })
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(400);

      should(res.body.message).equal(
        'You must provide your current password to change your email.'
      );
      const after = await TCaver.findOne({ id: userId });
      should(after.pendingMail).equal(before.pendingMail);
      should(after.activationCode).equal(before.activationCode);
    });

    it('should return 403 and keep the account unchanged when the current password is wrong', async () => {
      const before = await TCaver.findOne({ id: userId });
      const res = await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({
          email: 'wrong-password@example.com',
          currentPassword: 'Wrong_password1!',
        })
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(403);

      should(res.body.message).equal('Current password is incorrect.');
      const after = await TCaver.findOne({ id: userId });
      should(after.pendingMail).equal(before.pendingMail);
      should(after.activationCode).equal(before.activationCode);
    });

    it('should check the current password before telling whether the email is in use', async () => {
      const otherUsers = await TCaver.find({ mail: { '!=': userMail } }).limit(
        1
      );
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({ email: otherUsers[0].mail })
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(400);
    });

    it('should store new email in pendingMail, activationCode and set mailIsValid to false', async () => {
      const newEmail = 'newemail@example.com';
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({
          email: newEmail,
          currentPassword: AuthTokenService.TEST_PASSWORD,
        })
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(204);

      const updatedUser = await TCaver.findOne({ id: userId });
      updatedUser.mail.should.equal(userMail);
      updatedUser.pendingMail.should.equal(newEmail);
      updatedUser.activationCode.should.be.a.String().and.not.empty();
      updatedUser.mailIsValid.should.be.false();
    });

    it('should overwrite previous pendingMail and activationCode on new request', async () => {
      const firstEmail = 'first@example.com';
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({
          email: firstEmail,
          currentPassword: AuthTokenService.TEST_PASSWORD,
        })
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(204);

      const firstUser = await TCaver.findOne({ id: userId });
      const firstCode = firstUser.activationCode;

      const secondEmail = 'second@example.com';
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({
          email: secondEmail,
          currentPassword: AuthTokenService.TEST_PASSWORD,
        })
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(204);

      const secondUser = await TCaver.findOne({ id: userId });
      secondUser.pendingMail.should.equal(secondEmail);
      secondUser.activationCode.should.be.a.String().and.not.empty();
      secondUser.activationCode.should.not.equal(firstCode);
    });

    it('should allow resubmitting the same pending email (to resend verification)', async () => {
      const pendingEmail = 'same-pending@example.com';
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({
          email: pendingEmail,
          currentPassword: AuthTokenService.TEST_PASSWORD,
        })
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(204);

      const firstUser = await TCaver.findOne({ id: userId });
      const firstCode = firstUser.activationCode;

      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({
          email: pendingEmail,
          currentPassword: AuthTokenService.TEST_PASSWORD,
        })
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(204);

      const secondUser = await TCaver.findOne({ id: userId });
      secondUser.pendingMail.should.equal(pendingEmail);
      secondUser.activationCode.should.be.a.String().and.not.empty();
      secondUser.activationCode.should.not.equal(firstCode);
    });

    it('should return 409 when email is already in use (pendingMail)', async () => {
      const secondUserToken =
        await AuthTokenService.getRawBearerModeratorToken();
      const sharedPendingEmail = 'shared-pending@example.com';

      // First user claims it
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({
          email: sharedPendingEmail,
          currentPassword: AuthTokenService.TEST_PASSWORD,
        })
        .set('Authorization', userToken)
        .set('Accept', 'application/json')
        .expect(204);

      // Second user tries to claim the SAME email - should get 409
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({
          email: sharedPendingEmail,
          currentPassword: AuthTokenService.TEST_PASSWORD,
        })
        .set('Authorization', secondUserToken)
        .set('Accept', 'application/json')
        .expect(409);

      // Clean up first user's pendingMail for other tests
      await TCaver.updateOne({ id: userId }).set({
        pendingMail: null,
        mailIsValid: true,
      });
    });

    it('should allow login with old email while email change is pending', async () => {
      const newEmail = 'pending-login@example.com';
      const userPassword = AuthTokenService.TEST_PASSWORD;

      // Initiate change
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({
          email: newEmail,
          currentPassword: AuthTokenService.TEST_PASSWORD,
        })
        .set('Authorization', userToken)
        .expect(204);

      // Try login with OLD email - should work
      await supertest(sails.hooks.http.app)
        .post('/api/v1/login')
        .send({ email: userMail, password: userPassword })
        .expect(200);

      // Try login with NEW email - should fail
      await supertest(sails.hooks.http.app)
        .post('/api/v1/login')
        .send({ email: newEmail, password: userPassword })
        .expect(401);
    });

    it('should cancel pending email change if current email is submitted', async () => {
      // 1. Initiate a change
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({
          email: 'temporary@example.com',
          currentPassword: AuthTokenService.TEST_PASSWORD,
        })
        .set('Authorization', userToken)
        .expect(204);

      // 2. Submit current email to cancel
      const res = await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({ email: userMail })
        .set('Authorization', userToken)
        .expect(200);

      res.body.message.should.equal('Pending email change cancelled.');

      // 3. Verify database state
      const updatedUser = await TCaver.findOne({ id: userId });
      updatedUser.mail.should.equal(userMail);
      should(updatedUser.pendingMail).be.null();
      should(updatedUser.activationCode).be.null();
      updatedUser.mailIsValid.should.be.true();
    });

    describe('cancelling along with other fields', () => {
      const pending = {
        activationCode: 'change-email-cancel-code',
        mailIsValid: false,
        pendingMail: 'change-email-cancel@example.com',
      };
      let original;

      before(async () => {
        original = await TCaver.findOne({ id: userId });
      });

      beforeEach(async () => {
        // Waterline renames the keys of the object passed to set().
        await TCaver.updateOne({ id: userId }).set({ ...pending });
      });

      after(async () => {
        await TCaver.updateOne({ id: userId }).set({
          activationCode: original.activationCode,
          mailIsValid: original.mailIsValid,
          name: original.name,
          pendingMail: original.pendingMail,
        });
      });

      it('should reject an invalid field and keep the pending change', async () => {
        await supertest(sails.hooks.http.app)
          .patch('/api/v1/account')
          .send({ email: userMail, language: 'zzz' })
          .set('Authorization', userToken)
          .expect(400);

        const user = await TCaver.findOne({ id: userId });
        should(user).containDeep(pending);
      });

      it('should save the other fields in the same request', async () => {
        const res = await supertest(sails.hooks.http.app)
          .patch('/api/v1/account')
          .send({ email: userMail, name: 'Cancelled Along' })
          .set('Authorization', userToken)
          .expect(200);

        res.body.message.should.equal('Pending email change cancelled.');
        const user = await TCaver.findOne({ id: userId });
        should(user.name).equal('Cancelled Along');
        should(user.pendingMail).be.null();
        should(user.activationCode).be.null();
        should(user.mailIsValid).be.true();
      });
    });
  });

  describe('GET /api/v1/verify-email', () => {
    it('should commit pending email change and clear pending fields', async () => {
      const newEmail = 'verified@example.com';
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({
          email: newEmail,
          currentPassword: AuthTokenService.TEST_PASSWORD,
        })
        .set('Authorization', userToken)
        .expect(204);

      const user = await TCaver.findOne({ id: userId });
      const code = user.activationCode;

      await supertest(sails.hooks.http.app)
        .get(`/api/v1/verify-email?token=${code}`)
        .expect(200);

      const updatedUser = await TCaver.findOne({ id: userId });
      updatedUser.mail.should.equal(newEmail);
      should(updatedUser.pendingMail).be.null();
      should(updatedUser.activationCode).be.null();
      updatedUser.mailIsValid.should.be.true();
    });

    it('should return 409 and clear pendingMail if new email is taken by then', async () => {
      const newEmail = 'taken@example.com';
      await supertest(sails.hooks.http.app)
        .patch('/api/v1/account')
        .send({
          email: newEmail,
          currentPassword: AuthTokenService.TEST_PASSWORD,
        })
        .set('Authorization', userToken)
        .expect(204);

      const user = await TCaver.findOne({ id: userId });
      const code = user.activationCode;

      // Create another user with that email in the meantime
      await TCaver.create({
        mail: newEmail,
        nickname: 'TheStealer',
        mailIsValid: true,
        dateInscription: new Date(),
      });

      try {
        await supertest(sails.hooks.http.app)
          .get(`/api/v1/verify-email?token=${code}`)
          .expect(409);

        const updatedUser = await TCaver.findOne({ id: userId });
        updatedUser.mail.should.equal(userMail);
        should(updatedUser.pendingMail).be.null();
        should(updatedUser.activationCode).be.null();
      } finally {
        await TCaver.destroy({ mail: newEmail });
      }
    });

    it('should handle signup verification (null pendingMail) correctly', async () => {
      const signupEmail = 'signup@example.com';
      const signupCode = AuthService.generateActivationCode();
      await TCaver.create({
        mail: signupEmail,
        nickname: 'Newbie',
        activationCode: signupCode,
        activated: false,
        mailIsValid: false,
        dateInscription: new Date(),
      });

      try {
        await supertest(sails.hooks.http.app)
          .get(`/api/v1/verify-email?token=${signupCode}`)
          .expect(200);

        const updatedUser = await TCaver.findOne({ mail: signupEmail });
        updatedUser.mail.should.equal(signupEmail);
        should(updatedUser.pendingMail).be.null();
        updatedUser.activated.should.be.true();
        updatedUser.mailIsValid.should.be.true();
      } finally {
        await TCaver.destroy({ mail: signupEmail });
      }
    });

    it('should not return 409 when user own mail equals pendingMail', async () => {
      const code = AuthService.generateActivationCode();
      await TCaver.updateOne({ id: userId }).set({
        pendingMail: userMail,
        activationCode: code,
        mailIsValid: false,
      });

      await supertest(sails.hooks.http.app)
        .get(`/api/v1/verify-email?token=${code}`)
        .expect(200);

      const updatedUser = await TCaver.findOne({ id: userId });
      updatedUser.mail.should.equal(userMail);
      should(updatedUser.pendingMail).be.null();
      should(updatedUser.activationCode).be.null();
      updatedUser.mailIsValid.should.be.true();
    });

    it("should return 409 and clear pendingMail if new email is already in use as another user's pendingMail", async () => {
      const otherUsers = await TCaver.find({ mail: { '!=': userMail } }).limit(
        1
      );
      const otherUser = otherUsers[0];
      const pendingEmail = 'shared-pending@example.com';

      await TCaver.updateOne({ id: otherUser.id }).set({
        pendingMail: pendingEmail,
      });

      const code = AuthService.generateActivationCode();
      try {
        await TCaver.updateOne({ id: userId }).set({
          pendingMail: pendingEmail,
          activationCode: code,
          mailIsValid: false,
        });

        await supertest(sails.hooks.http.app)
          .get(`/api/v1/verify-email?token=${code}`)
          .expect(409);

        const updatedUser = await TCaver.findOne({ id: userId });
        updatedUser.mail.should.equal(userMail);
        should(updatedUser.pendingMail).be.null();
        should(updatedUser.activationCode).be.null();
      } finally {
        await TCaver.updateOne({ id: otherUser.id }).set({
          pendingMail: null,
        });
      }
    });
  });

  afterEach(async () => {
    // Restore user state
    if (userId) {
      await TCaver.updateOne({ id: userId }).set({
        mail: userMail,
        pendingMail: null,
        mailIsValid: true,
        activationCode: null,
      });
    }
  });
});
