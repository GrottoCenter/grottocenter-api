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
 * Each counter has its own timestamp and window: password failures count from
 * `lastFailedLoginAt`, TOTP failures from `lastFailedTotpAt`. Settings live in
 * config/custom.js (adminLoginFailureThreshold, adminTotpFailureThreshold,
 * adminLoginFailureWindow, adminTotpFailureWindow, adminLoginLockoutBase,
 * adminLoginLockoutMax).
 */

const LanguageService = require('./LanguageService');

const getSettings = () => {
  const { custom } = sails.config;
  return {
    loginThreshold: custom.adminLoginFailureThreshold || 5,
    totpThreshold: custom.adminTotpFailureThreshold || 5,
    failureWindowMs: custom.adminLoginFailureWindow ?? 900000,
    totpFailureWindowMs: custom.adminTotpFailureWindow ?? 86400000,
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
 * cause. Each counter expires on its own, counted from its own timestamp:
 * password failures `failureWindowMs` after `lastFailedLoginAt`, TOTP failures
 * `totpFailureWindowMs` after `lastFailedTotpAt`, both from the end of the
 * lockout the counter causes. A counter without a timestamp is not in effect.
 * @param {Object} caver
 * @param {number} now - epoch milliseconds
 * @param {Object} settings
 * @returns {{ login: number, totp: number, lockedUntil: number }}
 */
const activeFailures = (caver, now, settings) => {
  const counter = (count, lastFailedAt, threshold, windowMs) => {
    const last = lastFailedAt ? new Date(lastFailedAt).getTime() : NaN;
    if (Number.isNaN(last)) return { count: 0, lockedUntil: 0 };
    const lockoutMs = lockoutDurationMs(count, threshold, settings);
    return now - last < lockoutMs + windowMs
      ? { count, lockedUntil: last + lockoutMs }
      : { count: 0, lockedUntil: 0 };
  };
  const login = counter(
    caver.loginFailedAttempts || 0,
    caver.lastFailedLoginAt,
    settings.loginThreshold,
    settings.failureWindowMs
  );
  const totp = counter(
    caver.totpFailedAttempts || 0,
    caver.lastFailedTotpAt,
    settings.totpThreshold,
    settings.totpFailureWindowMs
  );
  return {
    login: login.count,
    totp: totp.count,
    lockedUntil: Math.max(login.lockedUntil, totp.lockedUntil),
  };
};

/** Timestamp column of each failure counter. */
const TIMESTAMP_FIELDS = {
  loginFailedAttempts: 'lastFailedLoginAt',
  totpFailedAttempts: 'lastFailedTotpAt',
};

const toLockout = (lockedUntil, now) =>
  lockedUntil > now
    ? { locked: true, retryAfterSeconds: Math.ceil((lockedUntil - now) / 1000) }
    : { locked: false, retryAfterSeconds: 0 };

/**
 * Count one failure on `counterField`, computed from the row locked with
 * SELECT ... FOR UPDATE, so that concurrent failures are all counted and a
 * request holding an older copy of the record cannot lower the counters.
 * Only the timestamp of `counterField` moves, so a failure of one kind never
 * extends or restarts the other counter's lockout or window. Nothing is
 * counted when the account is already locked.
 * @param {number} caverId
 * @param {'loginFailedAttempts'|'totpFailedAttempts'} counterField
 * @param {(fresh: Object, newCount: number, lockout: Object, now: Date) => boolean} shouldEmail
 *   whether to send the suspicious-activity email for this failure
 * @returns {Promise<{ caver: Object, counted: boolean, newCount: number,
 *   lockout: { locked: boolean, retryAfterSeconds: number }, email: boolean }>}
 */
const recordFailure = (caverId, counterField, shouldEmail) => {
  const settings = getSettings();
  const datastore = TCaver.getDatastore();
  return datastore.transaction(async (db) => {
    await datastore
      .sendNativeQuery('SELECT id FROM t_caver WHERE id = $1 FOR UPDATE', [
        caverId,
      ])
      .usingConnection(db);
    const fresh = await TCaver.findOne({ id: caverId }).usingConnection(db);

    const now = new Date();
    const nowMs = now.getTime();
    const active = activeFailures(fresh, nowMs, settings);
    const current = toLockout(active.lockedUntil, nowMs);
    if (current.locked) {
      return {
        caver: fresh,
        counted: false,
        newCount: 0,
        lockout: current,
        email: false,
      };
    }

    const updateValues = {
      loginFailedAttempts: active.login,
      totpFailedAttempts: active.totp,
      [TIMESTAMP_FIELDS[counterField]]: now,
    };
    updateValues[counterField] += 1;
    const newCount = updateValues[counterField];
    const lockout = toLockout(
      activeFailures(
        {
          lastFailedLoginAt: fresh.lastFailedLoginAt,
          lastFailedTotpAt: fresh.lastFailedTotpAt,
          ...updateValues,
        },
        nowMs,
        settings
      ).lockedUntil,
      nowMs
    );

    const email = shouldEmail(fresh, newCount, lockout, now);
    // The timestamp is written BEFORE sending so that later failures within
    // the cooldown window don't trigger duplicate emails. If SES fails (logged
    // but swallowed), no alert is sent during this window — an acceptable
    // trade-off vs. potential email storms.
    if (email) updateValues.lastSuspiciousEmailAt = now;

    await TCaver.updateOne({ id: caverId })
      .set({ ...updateValues })
      .usingConnection(db);

    return { caver: fresh, counted: true, newCount, lockout, email, now };
  });
};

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
   * Expired failures are dropped before counting this one, and nothing is
   * counted if the account is already locked. Updates lastFailedLoginAt and
   * sends the suspicious-activity email when due (fire-and-forget): past
   * suspiciousActivityEmailThreshold, once per cooldown, and whenever this
   * failure starts a lockout.
   * @param {Object} caver - The caver record (only its id is read)
   * @param {string} ip - Source IP address
   * @returns {Promise<{ locked: boolean, retryAfterSeconds: number }>}
   */
  async recordFailedLogin(caver, ip) {
    const suspiciousThreshold =
      sails.config.custom.suspiciousActivityEmailThreshold || 3;
    const cooldownMs =
      sails.config.custom.suspiciousActivityEmailCooldown || 900000;

    const result = await recordFailure(
      caver.id,
      'loginFailedAttempts',
      (fresh, newCount, lockout, now) => {
        if (newCount < suspiciousThreshold) return false;
        const lastEmailAt = fresh.lastSuspiciousEmailAt
          ? new Date(fresh.lastSuspiciousEmailAt)
          : null;
        const cooldownExpired =
          !lastEmailAt || now.getTime() - lastEmailAt.getTime() >= cooldownMs;
        return cooldownExpired || lockout.locked;
      }
    );
    this.afterFailure(result, ip, 'login');
    return result.lockout;
  },

  /**
   * Record a failed TOTP attempt for an admin account. Same rules as
   * recordFailedLogin, with the totpFailedAttempts counter, its
   * lastFailedTotpAt timestamp, the TOTP threshold and the TOTP failure
   * window. The suspicious-activity email is
   * sent whenever this failure starts a lockout: the password was right.
   * @param {Object} caver - The caver record (only its id is read)
   * @param {string} ip - Source IP address
   * @returns {Promise<{ locked: boolean, retryAfterSeconds: number }>}
   */
  async recordFailedTotp(caver, ip) {
    const result = await recordFailure(
      caver.id,
      'totpFailedAttempts',
      (fresh, newCount, lockout) => lockout.locked
    );
    this.afterFailure(result, ip, 'TOTP');
    return result.lockout;
  },

  /**
   * Email and log a failure counted by recordFailure.
   * @param {Object} result - recordFailure's result
   * @param {string} ip
   * @param {string} kind - 'login' or 'TOTP', for the log line
   */
  afterFailure({ caver, counted, newCount, lockout, email, now }, ip, kind) {
    if (!counted) return;
    if (email) {
      // Fire-and-forget: send suspicious login email
      this.sendSuspiciousLoginEmail(caver, {
        failedAttempts: newCount,
        lastAttemptTime: now.toISOString(),
        sourceIp: ip || 'unknown',
      });
    }
    if (lockout.locked) {
      sails.log.warn(
        `AdminLoginProtection: login of account ${caver.id} locked for ${lockout.retryAfterSeconds}s after ${newCount} failed ${kind} attempts (IP: ${ip || 'unknown'})`
      );
    }
  },

  /**
   * Reset both failure counters (successful login). Unban clears them too;
   * a password reset clears only the password counter.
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
