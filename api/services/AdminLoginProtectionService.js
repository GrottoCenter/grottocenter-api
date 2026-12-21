/**
 * AdminLoginProtectionService.js
 *
 * @description :: Counts failed login and TOTP attempts on Administrator
 *                 accounts, locks admin login temporarily once a threshold
 *                 is reached, and sends suspicious-activity email
 *                 notifications. All state is persisted in the database
 *                 (stateless service). It never sets `banned`: that flag is
 *                 reserved for bans decided by an administrator.
 *
 * Both counters share `lastFailedLoginAt`. Settings live in config/custom.js
 * (adminLoginFailureThreshold, adminTotpFailureThreshold,
 * adminLoginFailureWindow, adminLoginLockoutBase, adminLoginLockoutMax).
 */

const LanguageService = require('./LanguageService');

const getSettings = () => {
  const { custom } = sails.config;
  return {
    loginThreshold: custom.adminLoginFailureThreshold || 5,
    totpThreshold: custom.adminTotpFailureThreshold || 5,
    failureWindowMs: custom.adminLoginFailureWindow ?? 900000,
    lockoutBaseMs: custom.adminLoginLockoutBase ?? 900000,
    lockoutMaxMs: custom.adminLoginLockoutMax ?? 3600000,
  };
};

/**
 * Lockout caused by `count` failures: none below `threshold`, then
 * `lockoutBaseMs` doubled for each failure past the threshold, capped at
 * `lockoutMaxMs`.
 * @param {number} count
 * @param {number} threshold
 * @param {{ lockoutBaseMs: number, lockoutMaxMs: number }} settings
 * @returns {number} milliseconds
 */
const lockoutDurationMs = (
  count,
  threshold,
  { lockoutBaseMs, lockoutMaxMs }
) =>
  count >= threshold
    ? Math.min(lockoutBaseMs * 2 ** (count - threshold), lockoutMaxMs)
    : 0;

/**
 * Failure counters still in effect at `now`, and the end of the lockout they
 * cause. Failures expire `failureWindowMs` after the last one, or after the end
 * of the lockout it caused; a missing timestamp means nothing is in effect.
 * @param {Object} caver
 * @param {number} now - epoch milliseconds
 * @param {Object} settings
 * @returns {{ login: number, totp: number, lockedUntil: number }}
 */
const activeFailures = (caver, now, settings) => {
  const none = { login: 0, totp: 0, lockedUntil: 0 };
  if (!caver.lastFailedLoginAt) return none;
  const last = new Date(caver.lastFailedLoginAt).getTime();
  if (Number.isNaN(last)) return none;

  const login = caver.loginFailedAttempts || 0;
  const totp = caver.totpFailedAttempts || 0;
  const lockoutMs = Math.max(
    lockoutDurationMs(login, settings.loginThreshold, settings),
    lockoutDurationMs(totp, settings.totpThreshold, settings)
  );
  if (now - last >= lockoutMs + settings.failureWindowMs) return none;
  return { login, totp, lockedUntil: last + lockoutMs };
};

const toLockout = (lockedUntil, now) =>
  lockedUntil > now
    ? { locked: true, retryAfterSeconds: Math.ceil((lockedUntil - now) / 1000) }
    : { locked: false, retryAfterSeconds: 0 };

module.exports = {
  lockoutDurationMs,

  /**
   * Whether admin login is currently locked for this caver.
   * @param {Object} caver - The caver record
   * @param {Date} [now]
   * @returns {{ locked: boolean, retryAfterSeconds: number }}
   */
  getLockout(caver, now = new Date()) {
    const settings = getSettings();
    const { lockedUntil } = activeFailures(caver, now.getTime(), settings);
    return toLockout(lockedUntil, now.getTime());
  },

  /**
   * Record a failed login attempt (wrong password) for an admin account.
   * Expired failures are dropped before counting this one. Updates
   * lastFailedLoginAt and sends the suspicious-activity email when due
   * (fire-and-forget): past suspiciousActivityEmailThreshold, once per
   * cooldown, and whenever this failure starts a lockout.
   * Must not be called while the account is locked (see getLockout).
   * @param {Object} caver - The caver record
   * @param {string} ip - Source IP address
   * @returns {Promise<{ locked: boolean, retryAfterSeconds: number }>}
   */
  async recordFailedLogin(caver, ip) {
    const settings = getSettings();
    const suspiciousThreshold =
      sails.config.custom.suspiciousActivityEmailThreshold || 3;
    const cooldownMs =
      sails.config.custom.suspiciousActivityEmailCooldown || 900000;

    const now = new Date();
    const active = activeFailures(caver, now.getTime(), settings);
    const newCount = active.login + 1;

    const updateValues = {
      loginFailedAttempts: newCount,
      totpFailedAttempts: active.totp,
      lastFailedLoginAt: now,
    };
    const lockout = toLockout(
      activeFailures(updateValues, now.getTime(), settings).lockedUntil,
      now.getTime()
    );

    if (newCount >= suspiciousThreshold) {
      const lastEmailAt = caver.lastSuspiciousEmailAt
        ? new Date(caver.lastSuspiciousEmailAt)
        : null;
      const cooldownExpired =
        !lastEmailAt || now.getTime() - lastEmailAt.getTime() >= cooldownMs;

      if (cooldownExpired || lockout.locked) {
        // Update the timestamp BEFORE sending so that concurrent requests
        // within the cooldown window don't trigger duplicate emails.
        // If SES fails (logged but swallowed), no alert is sent during this
        // window — an acceptable trade-off vs. potential email storms.
        updateValues.lastSuspiciousEmailAt = now;
        // Fire-and-forget: send suspicious login email
        this.sendSuspiciousLoginEmail(caver, {
          failedAttempts: newCount,
          lastAttemptTime: now.toISOString(),
          sourceIp: ip || 'unknown',
        });
      }
    }

    await TCaver.updateOne({ id: caver.id }).set(updateValues);

    if (lockout.locked) {
      sails.log.warn(
        `AdminLoginProtection: login of account ${caver.id} locked for ${lockout.retryAfterSeconds}s after ${newCount} failed login attempts (IP: ${ip || 'unknown'})`
      );
    }

    return lockout;
  },

  /**
   * Record a failed TOTP attempt for an admin account. Same rules as
   * recordFailedLogin, with the totpFailedAttempts counter and the TOTP
   * threshold; no email is sent.
   * @param {Object} caver - The caver record
   * @returns {Promise<{ locked: boolean, retryAfterSeconds: number }>}
   */
  async recordFailedTotp(caver) {
    const settings = getSettings();
    const now = new Date();
    const active = activeFailures(caver, now.getTime(), settings);
    const newCount = active.totp + 1;

    const updateValues = {
      loginFailedAttempts: active.login,
      totpFailedAttempts: newCount,
      lastFailedLoginAt: now,
    };
    const lockout = toLockout(
      activeFailures(updateValues, now.getTime(), settings).lockedUntil,
      now.getTime()
    );

    await TCaver.updateOne({ id: caver.id }).set(updateValues);

    if (lockout.locked) {
      sails.log.warn(
        `AdminLoginProtection: login of account ${caver.id} locked for ${lockout.retryAfterSeconds}s after ${newCount} failed TOTP attempts`
      );
    }

    return lockout;
  },

  /**
   * Reset failure counters (successful login, unban, password reset).
   * @param {number} caverId
   * @returns {Promise<void>}
   */
  async resetCounters(caverId) {
    await TCaver.updateOne({ id: caverId }).set({
      loginFailedAttempts: 0,
      totpFailedAttempts: 0,
    });
  },

  /**
   * Check if an account is banned (by an administrator).
   * @param {Object} caver - The caver record
   * @returns {boolean}
   */
  isAccountBanned(caver) {
    return caver.banned === true;
  },

  /**
   * Send a suspicious-login notification email (fire-and-forget).
   * Errors are caught and logged — this method never throws.
   * @param {Object} caver - The caver record
   * @param {Object} details
   * @param {number} details.failedAttempts
   * @param {string} details.lastAttemptTime - ISO 8601 UTC
   * @param {string} details.sourceIp
   */
  sendSuspiciousLoginEmail(
    caver,
    { failedAttempts, lastAttemptTime, sourceIp }
  ) {
    const doSend = async () => {
      const locale =
        (await LanguageService.getLocale(caver.language)) ||
        sails.config.i18n.defaultLocale;

      await sails.helpers.sendEmail.with({
        allowResponse: false,
        emailSubject: 'Suspicious Login Activity',
        locale,
        recipientEmail: caver.mail,
        viewName: 'suspiciousLogin',
        viewValues: {
          recipientName: caver.nickname,
          failedAttempts,
          lastAttemptTime,
          sourceIp,
        },
      });
    };

    // Fire-and-forget with error logging
    doSend().catch((error) => {
      sails.log.error(
        `AdminLoginProtection: failed to send suspicious-login email for caver ${caver.id} at ${new Date().toISOString()}: ${error.message}`
      );
    });
  },
};
