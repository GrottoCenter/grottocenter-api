/* global AdminLoginProtectionService */
const should = require('should');
const sinon = require('sinon');
const LanguageService = require('../../../api/services/LanguageService');

/**
 * Helper: simulate N consecutive failed logins, refreshing the caver record
 * between each call (sequential by design — order matters).
 */
async function simulateFailures(caver, ip, count) {
  let current = caver;
  let result;
  for (let i = 0; i < count; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    result = await AdminLoginProtectionService.recordFailedLogin(current, ip);
    // eslint-disable-next-line no-await-in-loop
    current = await TCaver.findOne({ id: caver.id });
  }
  return { result, caver: current };
}

/**
 * Helper: wait for fire-and-forget promises to settle.
 */
function tick(ms = 50) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

describe('AdminLoginProtectionService - Email Notifications', () => {
  let sendEmailStub;
  let getLocaleStub;
  let logErrorStub;
  let logWarnStub;
  let adminCaver;

  before(async () => {
    // Fetch an admin caver from the test DB (caver with id 1 is admin)
    adminCaver = await TCaver.findOne({ id: 1 });
    should.exist(adminCaver);
  });

  beforeEach(async () => {
    getLocaleStub = sinon.stub(LanguageService, 'getLocale').resolves('en');
    logErrorStub = sinon.stub(sails.log, 'error');
    logWarnStub = sinon.stub(sails.log, 'warn');

    // Reset the admin caver's failure counters and email timestamp
    await TCaver.updateOne({ id: adminCaver.id }).set({
      loginFailedAttempts: 0,
      totpFailedAttempts: 0,
      lastFailedLoginAt: null,
      lastFailedTotpAt: null,
      lastSuspiciousEmailAt: null,
      banned: false,
    });

    // Refresh the caver record
    adminCaver = await TCaver.findOne({ id: adminCaver.id });
  });

  afterEach(async () => {
    // Leave admin 1 unlocked: other tests log in as admin 1 to get a token
    await TCaver.updateOne({ id: adminCaver.id }).set({
      loginFailedAttempts: 0,
      totpFailedAttempts: 0,
      lastFailedLoginAt: null,
      lastFailedTotpAt: null,
      lastSuspiciousEmailAt: null,
    });
    if (sendEmailStub) {
      sendEmailStub.restore();
      sendEmailStub = null;
    }
    getLocaleStub.restore();
    logErrorStub.restore();
    logWarnStub.restore();
  });

  describe('Suspicious login email', () => {
    it('should send suspicious email after 3 consecutive failed logins', async () => {
      sendEmailStub = sinon.stub(sails.helpers, 'sendEmail').value({
        with: sinon.stub().resolves(),
      });

      const ip = '192.168.1.100';
      await simulateFailures(adminCaver, ip, 3);
      await tick();

      should(sails.helpers.sendEmail.with.calledOnce).be.true();
      const args = sails.helpers.sendEmail.with.firstCall.args[0];
      should(args.viewName).equal('suspiciousLogin');
      should(args.viewValues.failedAttempts).equal(3);
      should(args.viewValues.sourceIp).equal('192.168.1.100');
    });

    it('should NOT send suspicious email after only 2 failed logins', async () => {
      sendEmailStub = sinon.stub(sails.helpers, 'sendEmail').value({
        with: sinon.stub().resolves(),
      });

      const ip = '10.0.0.1';
      await simulateFailures(adminCaver, ip, 2);
      await tick();

      should(sails.helpers.sendEmail.with.called).be.false();
    });

    it('should suppress duplicate emails within 15-minute cooldown', async () => {
      sendEmailStub = sinon.stub(sails.helpers, 'sendEmail').value({
        with: sinon.stub().resolves(),
      });

      const ip = '172.16.0.1';

      // Trigger 3 failures to send first email
      await simulateFailures(adminCaver, ip, 3);
      await tick();

      should(sails.helpers.sendEmail.with.calledOnce).be.true();

      // Reset counter to simulate continued failures (but no lockout)
      await TCaver.updateOne({ id: adminCaver.id }).set({
        loginFailedAttempts: 2,
      });
      adminCaver = await TCaver.findOne({ id: adminCaver.id });

      // 4th failure (counter now at 3 again) — within cooldown, should NOT send
      await AdminLoginProtectionService.recordFailedLogin(adminCaver, ip);
      await tick();

      // Still only one call — the second was suppressed by cooldown
      should(sails.helpers.sendEmail.with.callCount).equal(1);
    });

    it('should include correct IP, ISO 8601 timestamp, and failure count in email', async () => {
      sendEmailStub = sinon.stub(sails.helpers, 'sendEmail').value({
        with: sinon.stub().resolves(),
      });

      const ip = '203.0.113.42';
      await simulateFailures(adminCaver, ip, 3);
      await tick();

      should(sails.helpers.sendEmail.with.calledOnce).be.true();
      const args = sails.helpers.sendEmail.with.firstCall.args[0];
      const { viewValues } = args;

      // Verify IP
      should(viewValues.sourceIp).equal('203.0.113.42');

      // Verify failure count
      should(viewValues.failedAttempts).equal(3);

      // Verify timestamp is ISO 8601 format
      should(viewValues.lastAttemptTime).be.a.String();
      const parsed = new Date(viewValues.lastAttemptTime);
      should(parsed.toISOString()).equal(viewValues.lastAttemptTime);
    });
  });

  describe('Lockout email', () => {
    it('should send the suspicious-activity email when a lockout starts, even within the cooldown', async () => {
      sendEmailStub = sinon.stub(sails.helpers, 'sendEmail').value({
        with: sinon.stub().resolves(),
      });

      const ip = '10.20.30.40';

      // 3rd failure sends the first email, 5th starts the lockout
      const { result, caver } = await simulateFailures(adminCaver, ip, 5);
      await tick();

      should(result.locked).be.true();
      should(caver.banned).be.false();
      const calls = sails.helpers.sendEmail.with.getCalls();
      should(calls.map((c) => c.args[0].viewName)).deepEqual([
        'suspiciousLogin',
        'suspiciousLogin',
      ]);
      should(calls[1].args[0].viewValues.failedAttempts).equal(5);
      should(calls[1].args[0].viewValues.sourceIp).equal('10.20.30.40');
    });
  });

  describe('Email failure handling', () => {
    it('should log error but not block login when email sending fails', async () => {
      sendEmailStub = sinon.stub(sails.helpers, 'sendEmail').value({
        with: sinon.stub().rejects(new Error('SES delivery failure')),
      });

      const ip = '192.168.0.1';

      // Trigger 3 failures — email will fail but recordFailedLogin resolves
      const { result } = await simulateFailures(adminCaver, ip, 3);
      should(result).have.property('locked', false);

      await tick();

      // Verify error was logged
      should(logErrorStub.called).be.true();
      const errorCall = logErrorStub
        .getCalls()
        .find((c) => c.args[0].includes('SES delivery failure'));
      should.exist(
        errorCall,
        'Expected error log containing "SES delivery failure"'
      );
    });
  });
});

describe('AdminLoginProtectionService - Lockout', () => {
  const MINUTE_MS = 60 * 1000;
  const now = new Date('2026-06-01T12:00:00Z');
  const minutesAgo = (minutes) => new Date(now.getTime() - minutes * MINUTE_MS);
  let adminCaver;
  let logWarnStub;
  let sendEmailStub;

  before(async () => {
    adminCaver = await TCaver.findOne({ id: 1 });
  });

  beforeEach(async () => {
    logWarnStub = sinon.stub(sails.log, 'warn');
    sendEmailStub = sinon.stub(sails.helpers, 'sendEmail').value({
      with: sinon.stub().resolves(),
    });
    await TCaver.updateOne({ id: adminCaver.id }).set({
      loginFailedAttempts: 0,
      totpFailedAttempts: 0,
      lastFailedLoginAt: null,
      lastFailedTotpAt: null,
      lastSuspiciousEmailAt: null,
      banned: false,
    });
    adminCaver = await TCaver.findOne({ id: adminCaver.id });
  });

  afterEach(async () => {
    logWarnStub.restore();
    sendEmailStub.restore();
    // Leave admin 1 unlocked: other tests log in as admin 1 to get a token
    await TCaver.updateOne({ id: adminCaver.id }).set({
      loginFailedAttempts: 0,
      totpFailedAttempts: 0,
      lastFailedLoginAt: null,
      lastFailedTotpAt: null,
      lastSuspiciousEmailAt: null,
    });
  });

  describe('lockoutDurationMs()', () => {
    const settings = {
      lockoutBaseMs: 15 * MINUTE_MS,
      lockoutMaxMs: 60 * MINUTE_MS,
    };

    it('should not lock below the threshold', () => {
      should(
        AdminLoginProtectionService.lockoutDurationMs(4, 5, settings)
      ).equal(0);
    });

    it('should double the lockout per failure past the threshold, up to the cap', () => {
      should(
        [5, 6, 7, 8, 50].map((count) =>
          AdminLoginProtectionService.lockoutDurationMs(count, 5, settings)
        )
      ).deepEqual([15, 30, 60, 60, 60].map((m) => m * MINUTE_MS));
    });
  });

  describe('getLockout()', () => {
    const lockoutAt = (fields) =>
      AdminLoginProtectionService.getLockout(
        {
          loginFailedAttempts: 0,
          totpFailedAttempts: 0,
          lastFailedLoginAt: null,
          lastFailedTotpAt: null,
          ...fields,
        },
        now
      );

    it('should not lock without failures or without a failure timestamp', () => {
      should(lockoutAt({})).deepEqual({ locked: false, retryAfterSeconds: 0 });
      should(lockoutAt({ loginFailedAttempts: 9 })).deepEqual({
        locked: false,
        retryAfterSeconds: 0,
      });
    });

    it('should not lock below the password and TOTP thresholds', () => {
      should(
        lockoutAt({
          loginFailedAttempts: 4,
          totpFailedAttempts: 4,
          lastFailedLoginAt: minutesAgo(0),
          lastFailedTotpAt: minutesAgo(0),
        }).locked
      ).be.false();
    });

    it('should lock for the remaining time once the password threshold is reached', () => {
      should(
        lockoutAt({ loginFailedAttempts: 5, lastFailedLoginAt: minutesAgo(5) })
      ).deepEqual({ locked: true, retryAfterSeconds: 10 * 60 });
    });

    it('should lock once the TOTP threshold is reached', () => {
      should(
        lockoutAt({ totpFailedAttempts: 6, lastFailedTotpAt: minutesAgo(5) })
      ).deepEqual({ locked: true, retryAfterSeconds: 25 * 60 });
    });

    it('should measure the TOTP lockout from the TOTP timestamp only', () => {
      // A recent failed password does not restart a TOTP lockout that is over
      should(
        lockoutAt({
          loginFailedAttempts: 1,
          lastFailedLoginAt: minutesAgo(0),
          totpFailedAttempts: 5,
          lastFailedTotpAt: minutesAgo(120),
        }).locked
      ).be.false();
      // A TOTP count without its own timestamp is not in effect
      should(
        lockoutAt({ totpFailedAttempts: 5, lastFailedLoginAt: minutesAgo(5) })
          .locked
      ).be.false();
    });

    it('should measure the password lockout from the password timestamp only', () => {
      should(
        lockoutAt({
          loginFailedAttempts: 5,
          lastFailedLoginAt: minutesAgo(20),
          totpFailedAttempts: 1,
          lastFailedTotpAt: minutesAgo(0),
        }).locked
      ).be.false();
      should(
        lockoutAt({
          loginFailedAttempts: 5,
          lastFailedLoginAt: minutesAgo(5),
          totpFailedAttempts: 1,
          lastFailedTotpAt: minutesAgo(0),
        })
      ).deepEqual({ locked: true, retryAfterSeconds: 10 * 60 });
    });

    it('should use the longer of the password and TOTP lockouts', () => {
      should(
        lockoutAt({
          loginFailedAttempts: 5,
          lastFailedLoginAt: minutesAgo(5),
          totpFailedAttempts: 6,
          lastFailedTotpAt: minutesAgo(10),
        })
      ).deepEqual({ locked: true, retryAfterSeconds: 20 * 60 });
    });

    it('should unlock when the lockout has elapsed', () => {
      should(
        lockoutAt({ loginFailedAttempts: 5, lastFailedLoginAt: minutesAgo(15) })
          .locked
      ).be.false();
    });
  });

  describe('recordFailedLogin()', () => {
    it('should never set banned', async () => {
      await TCaver.updateOne({ id: adminCaver.id }).set({
        // 1-hour lockout over, still within the 15-minute failure window
        loginFailedAttempts: 10,
        lastFailedLoginAt: new Date(Date.now() - 70 * MINUTE_MS),
      });
      adminCaver = await TCaver.findOne({ id: adminCaver.id });

      const result = await AdminLoginProtectionService.recordFailedLogin(
        adminCaver,
        '10.0.0.1'
      );
      const caver = await TCaver.findOne({ id: adminCaver.id });

      should(result.locked).be.true();
      should(caver.banned).be.false();
      should(caver.loginFailedAttempts).equal(11);
    });

    it('should restart the password count from one when its failures have expired, keeping recent TOTP failures', async () => {
      await TCaver.updateOne({ id: adminCaver.id }).set({
        loginFailedAttempts: 4,
        totpFailedAttempts: 3,
        lastFailedLoginAt: new Date(Date.now() - 16 * MINUTE_MS),
        lastFailedTotpAt: new Date(Date.now() - 16 * MINUTE_MS),
      });
      adminCaver = await TCaver.findOne({ id: adminCaver.id });

      const result = await AdminLoginProtectionService.recordFailedLogin(
        adminCaver,
        '10.0.0.1'
      );
      const caver = await TCaver.findOne({ id: adminCaver.id });

      should(result).deepEqual({ locked: false, retryAfterSeconds: 0 });
      should(caver.loginFailedAttempts).equal(1);
      should(caver.totpFailedAttempts).equal(3);
    });

    it('should not restart an expired TOTP lockout on a wrong password', async () => {
      const ip = '10.0.0.1';
      for (let i = 0; i < 5; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await AdminLoginProtectionService.recordFailedTotp(adminCaver, ip);
      }
      // Move the TOTP lockout two hours into the past: over, but the five
      // failures stay within the 24-hour TOTP window
      await TCaver.getDatastore().sendNativeQuery(
        `UPDATE t_caver
         SET last_failed_totp_at = last_failed_totp_at - interval '2 hours'
         WHERE id = $1`,
        [adminCaver.id]
      );

      const result = await AdminLoginProtectionService.recordFailedLogin(
        adminCaver,
        ip
      );
      const caver = await TCaver.findOne({ id: adminCaver.id });

      should(result).deepEqual({ locked: false, retryAfterSeconds: 0 });
      should(caver.loginFailedAttempts).equal(1);
      should(caver.totpFailedAttempts).equal(5);
      should(caver.lastFailedLoginAt).not.be.null();
      should(Date.now() - new Date(caver.lastFailedTotpAt).getTime()).be.above(
        2 * 60 * MINUTE_MS - 60 * 1000
      );
      should(AdminLoginProtectionService.getLockout(caver).locked).be.false();
    });

    it('should count every one of concurrent failures made from the same stale record', async () => {
      const stale = { ...adminCaver };

      const results = await Promise.all(
        [1, 2, 3, 4, 5].map(() =>
          AdminLoginProtectionService.recordFailedLogin(stale, '10.0.0.1')
        )
      );
      const caver = await TCaver.findOne({ id: adminCaver.id });

      should(caver.loginFailedAttempts).equal(5);
      should(results.filter((r) => r.locked)).have.length(1);
    });

    it('should neither count nor lower the counter when the account is already locked', async () => {
      const stale = { ...adminCaver, loginFailedAttempts: 0 };
      await TCaver.updateOne({ id: adminCaver.id }).set({
        loginFailedAttempts: 5,
        lastFailedLoginAt: new Date(),
      });

      const result = await AdminLoginProtectionService.recordFailedLogin(
        stale,
        '10.0.0.1'
      );
      const caver = await TCaver.findOne({ id: adminCaver.id });

      should(result.locked).be.true();
      should(caver.loginFailedAttempts).equal(5);
      should(sails.helpers.sendEmail.with.called).be.false();
    });
  });

  describe('recordFailedTotp()', () => {
    it('should lock at the TOTP threshold without setting banned, keeping the password counter', async () => {
      await TCaver.updateOne({ id: adminCaver.id }).set({
        loginFailedAttempts: 2,
        lastFailedLoginAt: new Date(),
        totpFailedAttempts: 4,
        lastFailedTotpAt: new Date(),
      });
      adminCaver = await TCaver.findOne({ id: adminCaver.id });

      const result = await AdminLoginProtectionService.recordFailedTotp(
        adminCaver,
        '10.0.0.2'
      );
      const caver = await TCaver.findOne({ id: adminCaver.id });

      should(result.locked).be.true();
      should(result.retryAfterSeconds).be.within(15 * 60 - 1, 15 * 60);
      should(caver.banned).be.false();
      should(caver.totpFailedAttempts).equal(5);
      should(caver.loginFailedAttempts).equal(2);
    });

    it('should move only the TOTP timestamp, so a password lockout that is over stays over', async () => {
      const lastFailedLoginAt = new Date(Date.now() - 20 * MINUTE_MS);
      await TCaver.updateOne({ id: adminCaver.id }).set({
        loginFailedAttempts: 5,
        lastFailedLoginAt,
      });

      const result = await AdminLoginProtectionService.recordFailedTotp(
        adminCaver,
        '10.0.0.2'
      );
      const caver = await TCaver.findOne({ id: adminCaver.id });

      should(result).deepEqual({ locked: false, retryAfterSeconds: 0 });
      should(caver.totpFailedAttempts).equal(1);
      should(caver.loginFailedAttempts).equal(5);
      should(new Date(caver.lastFailedLoginAt).getTime()).equal(
        lastFailedLoginAt.getTime()
      );
      should(caver.lastFailedTotpAt).not.be.null();
    });

    it('should send the suspicious-activity email when a TOTP failure starts a lockout', async () => {
      await TCaver.updateOne({ id: adminCaver.id }).set({
        totpFailedAttempts: 4,
        lastFailedTotpAt: new Date(),
        lastSuspiciousEmailAt: new Date(),
      });

      await AdminLoginProtectionService.recordFailedTotp(
        adminCaver,
        '10.0.0.2'
      );
      await tick();

      should(sails.helpers.sendEmail.with.calledOnce).be.true();
      const { viewName, viewValues } =
        sails.helpers.sendEmail.with.firstCall.args[0];
      should(viewName).equal('suspiciousLogin');
      should(viewValues.failedAttempts).equal(5);
      should(viewValues.sourceIp).equal('10.0.0.2');
    });

    it('should not send an email for a TOTP failure below the threshold', async () => {
      await TCaver.updateOne({ id: adminCaver.id }).set({
        totpFailedAttempts: 3,
        lastFailedTotpAt: new Date(),
      });

      const result = await AdminLoginProtectionService.recordFailedTotp(
        adminCaver,
        '10.0.0.2'
      );
      await tick();

      should(result.locked).be.false();
      should(sails.helpers.sendEmail.with.called).be.false();
    });

    it('should keep TOTP failures for 24 hours, so paced failures still lock', async () => {
      await TCaver.updateOne({ id: adminCaver.id }).set({
        totpFailedAttempts: 4,
        lastFailedTotpAt: new Date(Date.now() - 23 * 60 * MINUTE_MS),
      });

      const result = await AdminLoginProtectionService.recordFailedTotp(
        adminCaver,
        '10.0.0.2'
      );
      const caver = await TCaver.findOne({ id: adminCaver.id });

      should(result.locked).be.true();
      should(caver.totpFailedAttempts).equal(5);
    });

    it('should forget TOTP failures 24 hours after the last one', async () => {
      await TCaver.updateOne({ id: adminCaver.id }).set({
        totpFailedAttempts: 4,
        lastFailedTotpAt: new Date(Date.now() - 24 * 60 * MINUTE_MS - 1000),
      });

      const result = await AdminLoginProtectionService.recordFailedTotp(
        adminCaver,
        '10.0.0.2'
      );
      const caver = await TCaver.findOne({ id: adminCaver.id });

      should(result.locked).be.false();
      should(caver.totpFailedAttempts).equal(1);
    });
  });
});
