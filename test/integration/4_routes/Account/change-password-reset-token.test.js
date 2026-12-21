const supertest = require('supertest');
const should = require('should');
const sinon = require('sinon');

const NEW_PASSWORD = 'New_password1!';
const REJECTED = 'The password reset token has expired.';
const targetCaverId = 3; // user1

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

// A token whose payload is attacker-chosen and whose signature is garbage.
const unsignedToken = (payload) =>
  `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(payload)}.AAAA`;

const sendReset = (body) =>
  supertest(sails.hooks.http.app)
    .patch('/api/v1/account/password')
    .send(body)
    .set('Content-type', 'application/json')
    .set('Accept', 'application/json');

describe('Account change-password with a reset token', () => {
  let TokenService;
  let AuthService;
  let AccountNotificationService;
  let originalPasswordHash;

  before(() => {
    // eslint-disable-next-line global-require
    TokenService = require('../../../../api/services/TokenService');
    // eslint-disable-next-line global-require
    AuthService = require('../../../../api/services/AuthService');
    // eslint-disable-next-line global-require
    AccountNotificationService = require('../../../../api/services/AccountNotificationService');
  });

  beforeEach(async () => {
    const caver = await TCaver.findOne({ id: targetCaverId });
    originalPasswordHash = caver.password;
  });

  afterEach(async () => {
    sinon.restore();
    await TCaver.updateOne({ id: targetCaverId }).set({
      password: originalPasswordHash,
      banned: false,
    });
  });

  const issueResetToken = async ({
    subject = TokenService.RESET_PASSWORD_SUBJECT,
    ttl = sails.config.custom.passwordResetTokenTTL,
  } = {}) => {
    const caver = await TCaver.findOne({ id: targetCaverId });
    return TokenService.issue(
      { userId: caver.id },
      ttl,
      subject,
      TokenService.getResetPasswordTokenSalt(caver)
    );
  };

  const passwordIsUnchanged = async () => {
    const caver = await TCaver.findOne({ id: targetCaverId });
    should(caver.password).equal(originalPasswordHash);
  };

  it('changes the password with a valid reset token', async () => {
    const token = await issueResetToken();

    await sendReset({ password: NEW_PASSWORD, token }).expect(204);

    const caver = await TCaver.findOne({ id: targetCaverId });
    should(caver.password).not.equal(originalPasswordHash);
  });

  it('answers the same 400 whether or not an object userId matches a caver', async () => {
    // Before the fix, a userId object was passed to TCaver.findOne as
    // criteria, so the status (403 vs 404) told whether a column matched.
    const matching = await sendReset({
      password: NEW_PASSWORD,
      token: unsignedToken({
        userId: { id: targetCaverId, mail: { startsWith: 'user' } },
      }),
    }).expect(400);
    const notMatching = await sendReset({
      password: NEW_PASSWORD,
      token: unsignedToken({
        userId: { id: targetCaverId, mail: { startsWith: 'zzz' } },
      }),
    }).expect(400);

    should(notMatching.body).eql(matching.body);
    await passwordIsUnchanged();
  });

  it('answers 400, not 500, when an object userId would match several cavers', async () => {
    await sendReset({
      password: NEW_PASSWORD,
      token: unsignedToken({ userId: { mail: { contains: '@' } } }),
    }).expect(400);
  });

  it('answers 400 for a userId of 0', async () => {
    await sendReset({
      password: NEW_PASSWORD,
      token: unsignedToken({ userId: 0 }),
    }).expect(400);
    await passwordIsUnchanged();
  });

  it('answers 403, not 404, for an unknown caver id', async () => {
    const res = await sendReset({
      password: NEW_PASSWORD,
      token: unsignedToken({ userId: 2147483647 }),
    }).expect(403);

    should(res.body).have.property('message', REJECTED);
  });

  it('answers 403 for a token with a forged signature', async () => {
    const res = await sendReset({
      password: NEW_PASSWORD,
      token: unsignedToken({ userId: targetCaverId, sub: 'Reset password' }),
    }).expect(403);

    should(res.body).have.property('message', REJECTED);
    await passwordIsUnchanged();
  });

  it('answers 403 for a correctly signed token with another subject', async () => {
    const token = await issueResetToken({ subject: 'Authentication' });

    const res = await sendReset({ password: NEW_PASSWORD, token }).expect(403);

    should(res.body).have.property('message', REJECTED);
    await passwordIsUnchanged();
  });

  it('answers 403 for a correctly signed token that has expired', async () => {
    const token = await issueResetToken({ ttl: -10 });

    const res = await sendReset({ password: NEW_PASSWORD, token }).expect(403);

    should(res.body).have.property('message', REJECTED);
    await passwordIsUnchanged();
  });

  it('answers 400, not 500, for a token whose payload is not JSON', async () => {
    const token = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${Buffer.from(
      'not json'
    ).toString('base64url')}.AAAA`;

    await sendReset({ password: NEW_PASSWORD, token }).expect(400);
    await passwordIsUnchanged();
  });

  // Runs `change` against the caver while the new password is being hashed,
  // after every check on the token has passed.
  const changeCaverDuringHashing = (change) => {
    const { createHashedPassword } = AuthService;
    return sinon
      .stub(AuthService, 'createHashedPassword')
      .callsFake(async (plain) => {
        await TCaver.updateOne({ id: targetCaverId }).set(change);
        return createHashedPassword(plain);
      });
  };

  it('answers 403 and keeps the password when the caver is banned during hashing', async () => {
    const token = await issueResetToken();
    const hashStub = changeCaverDuringHashing({ banned: true });
    const notifyStub = sinon
      .stub(AccountNotificationService, 'notifyPasswordChanged')
      .resolves();

    const res = await sendReset({ password: NEW_PASSWORD, token }).expect(403);

    should(hashStub.callCount).equal(1);
    should(notifyStub.callCount).equal(0);
    should(res.body).have.property('message', REJECTED);
    await passwordIsUnchanged();
  });

  it('answers 403 and keeps the newer password when it changes during hashing', async () => {
    const token = await issueResetToken();
    const newerHash = 'newer-hash-set-meanwhile';
    const hashStub = changeCaverDuringHashing({ password: newerHash });
    const notifyStub = sinon
      .stub(AccountNotificationService, 'notifyPasswordChanged')
      .resolves();

    const res = await sendReset({ password: NEW_PASSWORD, token }).expect(403);

    should(hashStub.callCount).equal(1);
    should(notifyStub.callCount).equal(0);
    should(res.body).have.property('message', REJECTED);
    const caver = await TCaver.findOne({ id: targetCaverId });
    should(caver.password).equal(newerHash);
  });

  it('answers 400 when the token is not a string', async () => {
    await sendReset({
      password: NEW_PASSWORD,
      token: { userId: targetCaverId },
    }).expect(400);
    await passwordIsUnchanged();
  });
});
