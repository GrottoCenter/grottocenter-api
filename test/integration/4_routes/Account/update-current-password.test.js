const should = require('should');
const sinon = require('sinon');
const supertest = require('supertest');
const AuthTokenService = require('../../AuthTokenService');

const USER_ID = 3; // user1
const NEW_PASSWORD = 'New_password1!';
const NEW_EMAIL = 'current-password-check@example.com';

describe('Account update - current password', () => {
  let userToken;
  let original;
  let authService;
  let notificationService;

  const patchAccount = (body) =>
    supertest(sails.hooks.http.app)
      .patch('/api/v1/account')
      .send(body)
      .set('Authorization', userToken)
      .set('Accept', 'application/json');

  before(async () => {
    userToken = await AuthTokenService.getRawBearerUserToken();
    original = await TCaver.findOne({ id: USER_ID });
    // Required here, not at the top: Sails re-requires api/ when it lifts,
    // and the controller must see the stubs.
    // eslint-disable-next-line global-require
    authService = require('../../../../api/services/AuthService');
    // eslint-disable-next-line global-require
    notificationService = require('../../../../api/services/AccountNotificationService');
  });

  beforeEach(() => {
    // Keep emails out of the tests; the assertions are on the stored state.
    sinon.stub(authService, 'sendVerificationEmail').resolves();
    sinon.stub(notificationService, 'notifyPasswordChanged').resolves();
  });

  afterEach(async () => {
    sinon.restore();
    await TCaver.updateOne({ id: USER_ID }).set({
      password: original.password,
      pendingMail: original.pendingMail,
      activationCode: original.activationCode,
      mailIsValid: original.mailIsValid,
    });
  });

  it('should return 400 and change nothing when the current password is not a string', async () => {
    await patchAccount({
      email: NEW_EMAIL,
      currentPassword: ['testtest'],
    }).expect(400);

    const caver = await TCaver.findOne({ id: USER_ID });
    should(caver.pendingMail).equal(original.pendingMail);
  });

  it('should store both the new email and the new password with a correct current password', async () => {
    await patchAccount({
      email: NEW_EMAIL,
      password: NEW_PASSWORD,
      currentPassword: AuthTokenService.TEST_PASSWORD,
    }).expect(204);

    const caver = await TCaver.findOne({ id: USER_ID });
    should(caver.pendingMail).equal(NEW_EMAIL);
    should(
      await authService.verifyPassword(caver.password, NEW_PASSWORD)
    ).be.true();
  });

  it('should return 403 and store neither the email nor the password with a wrong current password', async () => {
    await patchAccount({
      email: NEW_EMAIL,
      password: NEW_PASSWORD,
      currentPassword: 'Wrong_password1!',
    }).expect(403);

    const caver = await TCaver.findOne({ id: USER_ID });
    should(caver.pendingMail).equal(original.pendingMail);
    should(caver.password).equal(original.password);
  });

  describe('when the password changes concurrently', () => {
    let concurrentHash;

    before(async () => {
      concurrentHash = await authService.createHashedPassword(
        'Concurrent_password1!'
      );
    });

    // Stubs an async AuthService method so that the stored password changes
    // while it runs, between the check and the write.
    const changePasswordDuring = (method) => {
      const real = authService[method];
      return sinon.stub(authService, method).callsFake(async (...args) => {
        const result = await real(...args);
        await TCaver.updateOne({ id: USER_ID }).set({
          password: concurrentHash,
        });
        return result;
      });
    };

    it('should return 403 and not set the pending email', async () => {
      // Changes the password right after it is verified.
      const stub = changePasswordDuring('verifyPassword');

      const res = await patchAccount({
        email: NEW_EMAIL,
        currentPassword: AuthTokenService.TEST_PASSWORD,
      }).expect(403);

      should(stub.callCount).equal(1);
      should(res.body.message).equal('Current password is incorrect.');
      const caver = await TCaver.findOne({ id: USER_ID });
      should(caver.pendingMail).equal(original.pendingMail);
      should(caver.password).equal(concurrentHash);
      should(authService.sendVerificationEmail.called).be.false();
    });

    it('should return 403 and keep the concurrent password', async () => {
      const stub = changePasswordDuring('createHashedPassword');

      await patchAccount({
        password: NEW_PASSWORD,
        currentPassword: AuthTokenService.TEST_PASSWORD,
      }).expect(403);

      should(stub.callCount).equal(1);
      const caver = await TCaver.findOne({ id: USER_ID });
      should(caver.password).equal(concurrentHash);
      should(notificationService.notifyPasswordChanged.called).be.false();
    });
  });
});
