const crypto = require('crypto');
const CommonService = require('./CommonService');
const EntrancePracticeService = require('./EntrancePracticeService');
const NameService = require('./NameService');

// TCaver.nickname maxLength
const NICKNAME_MAX_LENGTH = 68;

module.exports = {
  isARealCaver: (email) =>
    typeof email === 'string' &&
    email !== '' &&
    !email.toLowerCase().endsWith('@mail.no'),

  getCaverType: (email) =>
    module.exports.isARealCaver(email) ? 'CAVER' : 'AUTHOR',

  reassignDocumentRoles: (sourceId, targetId, deletedCaverId) =>
    sails.getDatastore().transaction(async (db) => {
      const replacements = [sourceId, targetId ?? deletedCaverId, targetId];
      const reassignRoles = (table) =>
        CommonService.query(
          `UPDATE ${table} SET
             id_author = CASE WHEN id_author = $1 THEN $2 ELSE id_author END,
             id_reviewer = CASE WHEN id_reviewer = $1 THEN $3 ELSE id_reviewer END,
             id_validator = CASE WHEN id_validator = $1 THEN $3 ELSE id_validator END
           WHERE id_author = $1 OR id_reviewer = $1 OR id_validator = $1`,
          replacements,
          db
        );

      // The first update creates snapshots that can still reference the source.
      await reassignRoles('t_document');
      await reassignRoles('h_document');
    }),

  /**
   * Count the "real" users (@see REAL_USERS_QUERY)
   */
  countDistinctUsers: async () => {
    // Non-users caver like authors (and with the email ending with @mail.no) have no password set.
    const REAL_USERS_QUERY = 'SELECT count(password) FROM t_caver';
    const result = await CommonService.query(REAL_USERS_QUERY);
    return Number(result.rows[0].count);
  },

  /**
   * Whether client data names a non-user caver: at least one of `name`,
   * `surname` and `nickname` is a non-blank string.
   * @param {Object} caverData
   * @returns {boolean}
   */
  hasNonUserCaverName: (caverData) =>
    ['name', 'surname', 'nickname'].some(
      (field) =>
        typeof caverData?.[field] === 'string' && caverData[field].trim() !== ''
    ),

  /**
   * Build the record of a non-user caver (an author without an account) from
   * client data. Only `name`, `surname` and `nickname` are read: every account
   * field (mail, password, groups, activation, MFA...) is set here, never taken
   * from the client.
   * @param {Object} caverData
   * @returns {Object} the values to pass to TCaver.create
   */
  buildNonUserCaver: (caverData) => {
    // Blank means missing, as in hasNonUserCaverName: a nickname of spaces
    // would display as a blank credit.
    const readString = (value) =>
      typeof value === 'string' ? value.trim() || undefined : undefined;
    let nickname = readString(caverData?.nickname) ?? '';
    const name = readString(caverData?.name);
    const surname = readString(caverData?.surname);
    if (nickname === '') {
      if (name) {
        nickname += name;
      }
      if (surname) {
        const space = name ? ' ' : '';
        nickname += space + surname;
      }
      // name and surname fit their own columns, but not always side by side
      // in the nickname one
      nickname = nickname.slice(0, NICKNAME_MAX_LENGTH);
    }

    // The random part keeps placeholder mails unique (t_caver_mail_key) when
    // several are built in the same millisecond, in one request or several.
    const randomPart = String(crypto.randomInt(1e9)).padStart(9, '0');
    return {
      dateInscription: new Date(),
      mail: `${Date.now()}${randomPart}@mail.no`, // default mail for non-user caver
      mailIsValid: false,
      name,
      nickname,
      surname,
      language: '000', // default null language id
    };
  },

  /**
   * @param {Object} caverData
   * @param {string} caverData.nickname
   * @param {string} [caverData.name]
   * @param {string} [caverData.surname]
   * @throws Sails ORM errors (see https://sailsjs.com/documentation/concepts/models-and-orm/errors)
   * @returns {TCaver} the created caver
   */
  createNonUserCaver: async (caverData) =>
    TCaver.create(module.exports.buildNonUserCaver(caverData)).fetch(),

  /**
   * @param {Integer} caverId
   * @param {Object} [options]
   * @param {boolean} [options.withAccountDetails=false] also return the account
   * fields (mail, login counters, ...). The result is a plain object, so
   * `TCaver.customToJSON` does not protect them: only ask for them when the
   * requester is an administrator.
   * @throws Sails ORM errors (see https://sailsjs.com/documentation/concepts/models-and-orm/errors)
   * @description Get a caver by his id and populate it according to the user rights (using req).
   * @returns {Object}
   */
  getCaver: async (caverId, { withAccountDetails = false } = {}) => {
    const caver = await TCaver.findOne(caverId)
      // `authoredCount` below carries the real total. Deleted documents are
      // filtered in the query rather than afterwards, so they cannot consume
      // one of the slots.
      .populate('documents', {
        where: { isDeleted: false },
        limit: 10,
        sort: [{ dateInscription: 'DESC' }],
      })
      .populate('grottos')
      .populate('groups')
      .populate('subscribedToCountries')
      .populate('subscribedToMassifs')
      .populate('subscribedToRegions');

    if (!caver) return null;

    // Delete sensitive data
    delete caver.activationCode;
    delete caver.password;

    caver.type = module.exports.getCaverType(caver.mail);

    // Required here rather than at the top of the file: DocumentService pulls in
    // utils/csvHelper, which requires this service back, so a top-level capture
    // would resolve to a half-initialised module.
    // eslint-disable-next-line global-require
    const DocumentService = require('./DocumentService');

    const [authoredCount, practice] = await Promise.all([
      DocumentService.countAuthoredByCaver(caverId),
      EntrancePracticeService.listForCaver(caverId),
      NameService.setNames(caver.grottos, 'grotto'),
      NameService.setNames(caver.subscribedToMassifs, 'massif'),
    ]);

    return {
      id: caver.id,
      type: caver.type,
      banned: caver.banned,
      name: caver.name,
      surname: caver.surname,
      nickname: caver.nickname,
      language: caver.language,
      customMessage: caver.customMessage,
      avatarPath: caver.avatarPath,
      groups: caver.groups,
      grottos: caver.grottos,
      ...practice,
      documents: caver.documents,
      authoredCount,
      subscribedToMassifs: caver.subscribedToMassifs,
      subscribedToCountries: caver.subscribedToCountries,
      subscribedToRegions: caver.subscribedToRegions,
      ...(withAccountDetails && {
        mail: caver.mail,
        pendingMail: caver.pendingMail,
        mailIsValid: caver.mailIsValid,
        activated: caver.activated,
        mfaEnabled: caver.mfaEnabled,
        dateInscription: caver.dateInscription,
        dateLastConnection: caver.dateLastConnection,
        connectionCounter: caver.connectionCounter,
        loginFailedAttempts: caver.loginFailedAttempts,
        lastFailedLoginAt: caver.lastFailedLoginAt,
        totpFailedAttempts: caver.totpFailedAttempts,
      }),
    };
  },

  /**
   * @param {number} targetId id of the caver receiving the links
   * @param {string} key name of a TCaver collection (e.g. 'documents')
   * @param {Array} ids ids of the records to link to the target
   * @description Link records to a caver, skipping links that already exist.
   * The target's links are read just before the insert, and a link created
   * meanwhile by a concurrent request (double-submitted merge) is ignored
   * rather than surfacing as E_UNIQUE.
   * @throws {Error} with code E_NOT_FOUND when the target no longer exists
   * (deleted or merged by a concurrent request), so the caller keeps the
   * source's links instead of clearing them.
   * @returns {Promise<void>}
   */
  mergeCollection: async (targetId, key, ids) => {
    if (!ids || ids.length === 0) return;
    const target = await TCaver.findOne(targetId).populate(key);
    if (!target) {
      const error = new Error(
        `Merge target caver of id ${targetId} not found.`
      );
      error.code = 'E_NOT_FOUND';
      throw error;
    }
    const existingIds = new Set(target[key].map((e) => e.id));
    const idsToAdd = [...new Set(ids)].filter((id) => !existingIds.has(id));
    if (idsToAdd.length === 0) return;

    try {
      await TCaver.addToCollection(targetId, key, idsToAdd);
    } catch (error) {
      if (error.code !== 'E_UNIQUE') throw error;
      // Another request linked some of these records in the meantime: add
      // them one by one so the missing ones still get linked.
      sails.log.warn(
        `Caver ${targetId} merge: ${key} links already present, retrying one by one (${idsToAdd.join(', ')})`
      );
      for (const id of idsToAdd) {
        try {
          // eslint-disable-next-line no-await-in-loop
          await TCaver.addToCollection(targetId, key, [id]);
        } catch (innerError) {
          if (innerError.code !== 'E_UNIQUE') throw innerError;
        }
      }
    }
  },
};
