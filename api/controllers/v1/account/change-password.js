const jwt = require('jsonwebtoken');

const AccountNotificationService = require('../../../services/AccountNotificationService');
const AuthService = require('../../../services/AuthService');
const RightService = require('../../../services/RightService');
const TokenService = require('../../../services/TokenService');
const parseId = require('../../../utils/parseId');

const RESET_TOKEN_REJECTED = 'The password reset token has expired.';
const JWT_ERRORS = new Set([
  'JsonWebTokenError',
  'TokenExpiredError',
  'NotBeforeError',
]);

module.exports = async (req, res) => {
  const password = req.param('password');

  if (!password) {
    return res.badRequest('You must provide a password.');
  }
  const validation = AuthService.validatePassword(password);
  if (!validation.valid) {
    return res.badRequest(validation.message);
  }

  // A reset token takes precedence: a signed-in user who opens a reset link
  // sends both, and the reset branch fully verifies the token.
  if (req.token && !req.param('token')) {
    // Password change from a session: a session token alone must not be
    // enough to take the account over, so the current password is required.
    const currentPassword = req.param('currentPassword');
    if (!currentPassword || typeof currentPassword !== 'string') {
      return res.badRequest(
        'You must provide your current password to set a new one.'
      );
    }
    const caver = await TCaver.findOne({ id: req.token.id });
    if (!caver) {
      return res.notFound({
        message: `Caver with id ${req.token.id} not found.`,
      });
    }
    if (!(await AuthService.verifyPassword(caver.password, currentPassword))) {
      return res.forbidden('Current password is incorrect.');
    }

    // Write only if the password is still the one just verified: a concurrent
    // change in the meantime leaves no row to update.
    const updatedCaver = await TCaver.updateOne({
      id: req.token.id,
      password: caver.password,
    }).set({
      password: await AuthService.createHashedPassword(password),
    });
    if (!updatedCaver) {
      return res.forbidden('Current password is incorrect.');
    }

    AccountNotificationService.notifyPasswordChanged({
      email: caver.mail,
      nickname: caver.nickname,
      languageId: caver.language,
    });

    // Revoke all existing tokens for admin users (fire-and-forget)
    const isAdmin = RightService.hasGroup(
      req.token.groups,
      RightService.G.ADMINISTRATOR
    );
    if (isAdmin) {
      BlacklistService.revoke(req.token.id).catch((err) => {
        sails.log.error(
          `Failed to revoke tokens for admin caver ${req.token.id} after password change:`,
          err
        );
      });
    }

    return res.ok();
  }
  const token = req.param('token');
  if (!token || typeof token !== 'string') {
    return res.badRequest('You must provide a reset password token.');
  }

  // The token is signed with a key derived from the caver's own record, so the
  // caver id has to be read before the signature can be checked. Only a plain
  // id may reach the query: any other value would act as Waterline criteria.
  let decodedToken = null;
  try {
    decodedToken = jwt.decode(token);
  } catch (err) {
    // Malformed payload (jws parses it without a try): handled below like any
    // undecodable token.
  }
  const userId = parseId(decodedToken?.userId);
  if (userId === null) {
    return res.badRequest("Invalid token, can't decode it.");
  }

  // From here on every rejection gets the same answer, so that the response
  // tells nothing about the account (existence, ban, or which check failed).

  const userFound = await TCaver.findOne({ id: userId });
  if (!userFound) {
    return res.forbidden(RESET_TOKEN_REJECTED);
  }
  if (userFound.banned === true) {
    sails.log.warn(
      `Banned caver ${userFound.id} attempted password change via reset token`
    );
    return res.forbidden(RESET_TOKEN_REJECTED);
  }

  let verifiedToken;
  try {
    verifiedToken = await new Promise((resolve, reject) => {
      TokenService.verify(
        token,
        (err, decoded) => (err ? reject(err) : resolve(decoded)),
        TokenService.getResetPasswordTokenSalt(userFound)
      );
    });
  } catch (err) {
    if (JWT_ERRORS.has(err.name)) {
      return res.forbidden(RESET_TOKEN_REJECTED);
    }
    sails.log.error('Password reset token verification failed:', err);
    return res.serverError(
      'An unexpected error occured when verifying the password reset token.'
    );
  }
  if (
    verifiedToken.sub !== TokenService.RESET_PASSWORD_SUBJECT ||
    parseId(verifiedToken.userId) !== userId
  ) {
    return res.forbidden(RESET_TOKEN_REJECTED);
  }

  // Hashing is slow: write only if the account is still the one the token was
  // checked against. A ban, another password change or a concurrent use of
  // the same token in the meantime leaves no row to update. The failed
  // password counter is cleared too, which lifts a login lockout caused by
  // failed passwords. The TOTP counter is kept: a reset proves control of the
  // mailbox, not of the second factor.
  const hashedPassword = await AuthService.createHashedPassword(password);
  const updatedCaver = await TCaver.updateOne({
    id: userId,
    password: userFound.password,
    banned: false,
  }).set({
    password: hashedPassword,
    loginFailedAttempts: 0,
  });
  if (!updatedCaver) {
    return res.forbidden(RESET_TOKEN_REJECTED);
  }

  // Revoke all existing tokens for admin users (fire-and-forget)
  const caverWithGroups = await TCaver.findOne({ id: userId }).populate(
    'groups'
  );
  if (
    caverWithGroups &&
    RightService.hasGroup(caverWithGroups.groups, RightService.G.ADMINISTRATOR)
  ) {
    BlacklistService.revoke(userId).catch((revokeErr) => {
      sails.log.error(
        `Failed to revoke tokens for admin caver ${userId} after password reset:`,
        revokeErr
      );
    });
  }

  AccountNotificationService.notifyPasswordChanged({
    email: userFound.mail,
    nickname: userFound.nickname,
    languageId: userFound.language,
  });

  return res.ok();
};
