const should = require('should');
const sinon = require('sinon');
const AuthTokenService = require('../AuthTokenService');
const CaverService = require('../../../api/services/CaverService');

describe('CaverService', () => {
  const userReq = {};
  const adminReq = {};
  before(async () => {
    userReq.token = await AuthTokenService.getUserToken();
    adminReq.token = await AuthTokenService.getAdminToken();
  });

  describe('createNonUserCaver()', () => {
    const caver1Data = {
      name: 'Bob',
      nickname: 'Test_B0b_1',
      surname: 'Test1',
    };
    const caver2Data = {
      name: 'Bobby',
      surname: 'Test2',
    };

    it('should create a non user caver with a specified nickname and return it', async () => {
      const errorHandler = (e) => e;
      const newCaver = await CaverService.createNonUserCaver(
        caver1Data,
        errorHandler
      );
      should(newCaver.name).equal(caver1Data.name);
      should(newCaver.surname).equal(caver1Data.surname);
      should(newCaver.nickname).equal(caver1Data.nickname);
      should(newCaver.mail).containEql('@mail.no');
    });

    it('should create a non user caver and return it', async () => {
      const errorHandler = (e) => e;
      const newCaver = await CaverService.createNonUserCaver(
        caver2Data,
        errorHandler
      );
      should(newCaver.name).equal(caver2Data.name);
      should(newCaver.surname).equal(caver2Data.surname);
      should(newCaver.nickname).equal(
        `${caver2Data.name} ${caver2Data.surname}`
      );
      should(newCaver.mail).containEql('@mail.no');
    });

    it('should create a non user caver with only name', async () => {
      const caverData = { name: 'OnlyName' };
      const newCaver = await CaverService.createNonUserCaver(caverData);
      should(newCaver.name).equal('OnlyName');
      should(newCaver.nickname).equal('OnlyName');
      await TCaver.destroyOne({ id: newCaver.id });
    });

    it('should create a non user caver with only surname', async () => {
      const caverData = { surname: 'OnlySurname' };
      const newCaver = await CaverService.createNonUserCaver(caverData);
      should(newCaver.surname).equal('OnlySurname');
      should(newCaver.nickname).equal('OnlySurname');
      await TCaver.destroyOne({ id: newCaver.id });
    });

    after(async () => {
      const res1 = await TCaver.destroyOne(caver1Data);
      const res2 = await TCaver.destroyOne(caver2Data);
      should(res1).not.be.undefined();
      should(res2).not.be.undefined();
    });
  });

  describe('getCaver()', () => {
    const testCaver = (caver) => {
      should(caver.id).equal(6);
      should(caver.name).equal('Axel');
      should(caver.nickname).equal('Caver1');
      should(caver.surname).equal('Cavo');
      should(caver.documents.length).equal(3);
      should(caver.documents).containDeep([{ id: 1 }, { id: 2 }, { id: 4 }]);
      // `documents` is a capped preview, `authoredCount` the real total; here
      // the fixture set is small enough that they agree.
      should(caver.authoredCount).equal(3);
      should(caver.groups.length).equal(1);
      should(caver.grottos.length).equal(2);
      should(caver.grottos).containDeep([{ id: 1 }, { id: 2 }]);
      should(caver.groups).containDeep([{ id: 1 }]);
      should(caver.exploredEntrances.length).equal(2);
      should(caver.exploredEntrances).containDeep([{ id: 4 }, { id: 5 }]);
      should.not.exist(caver.exploredCaves);
      should.not.exist(caver.exploredNetworks);
      should(caver.language).equal('fra');
      should.not.exist(caver.password);
      should.not.exist(caver.activationCode);
    };

    it('should return null for a not existing caver', async () => {
      const caver = await CaverService.getCaver(123456789);
      should(caver).be.null();
    });

    it('should return a view of the caver', async () => {
      const caver = await CaverService.getCaver(6);
      testCaver(caver);
      should.exist(caver.grottos);
      should.exist(caver.groups);
      should(caver.type).equal('CAVER');
    });

    const ACCOUNT_FIELDS = [
      'mail',
      'pendingMail',
      'mailIsValid',
      'activated',
      'mfaEnabled',
      'dateInscription',
      'dateLastConnection',
      'connectionCounter',
      'loginFailedAttempts',
      'lastFailedLoginAt',
      'totpFailedAttempts',
    ];

    it('should leave out the account fields by default', async () => {
      const caver = await CaverService.getCaver(6);
      ACCOUNT_FIELDS.forEach((f) => should(caver).not.have.property(f));
    });

    it('should return the account fields when asked, but never a secret', async () => {
      const caver = await CaverService.getCaver(6, {
        withAccountDetails: true,
      });
      should(caver).have.properties(ACCOUNT_FIELDS);
      should(caver.mail).equal('caver1@caver1.com');
      ['password', 'activationCode', 'totpSecret', 'login'].forEach((f) =>
        should(caver).not.have.property(f)
      );
    });

    it('should return an author with type AUTHOR', async () => {
      const author = await CaverService.createNonUserCaver({
        nickname: 'TestAuthor',
        name: 'Test',
        surname: 'Author',
      });
      const result = await CaverService.getCaver(author.id);
      should(result.type).equal('AUTHOR');
      await TCaver.destroyOne({ id: author.id });
    });
  });

  describe('isARealCaver()', () => {
    it('should return true for a regular email', () => {
      should(CaverService.isARealCaver('Caver@test.com')).equal(true);
    });

    it('should return false for a placeholder @mail.no email', () => {
      should(CaverService.isARealCaver('author@MAIL.no')).equal(false);
    });

    it('should return false when email is null', () => {
      should(CaverService.isARealCaver(null)).equal(false);
    });

    it('should return false when email is undefined', () => {
      should(CaverService.isARealCaver(undefined)).equal(false);
    });

    it('should return false when email is empty string', () => {
      should(CaverService.isARealCaver('')).equal(false);
    });

    it('should return false when email is not a string', () => {
      should(CaverService.isARealCaver({ mail: 'caver@test.com' })).equal(
        false
      );
      should(CaverService.isARealCaver(['caver@test.com'])).equal(false);
    });
  });

  describe('countDistinctUsers()', () => {
    it('should return the count of real users', async () => {
      const count = await CaverService.countDistinctUsers();
      should(count).be.a.Number();
      should(count).be.greaterThan(0);
    });
  });

  describe('createNonUserCaver() - edge cases', () => {
    let createdCavers = [];

    afterEach(async () => {
      await Promise.all(
        createdCavers.map((caver) => TCaver.destroyOne({ id: caver.id }))
      );
      createdCavers = [];
    });

    it('should create caver with only name when nickname is empty', async () => {
      const caverData = { nickname: '', name: 'OnlyName' };
      const newCaver = await CaverService.createNonUserCaver(caverData);
      createdCavers.push(newCaver);
      should(newCaver.nickname).equal('OnlyName');
      should(newCaver.name).equal('OnlyName');
    });

    it('should create caver with only surname when nickname is empty', async () => {
      const caverData = { nickname: '', surname: 'OnlySurname' };
      const newCaver = await CaverService.createNonUserCaver(caverData);
      createdCavers.push(newCaver);
      should(newCaver.nickname).equal('OnlySurname');
      should(newCaver.surname).equal('OnlySurname');
    });

    it('should create caver with empty nickname when no data provided', async () => {
      const caverData = { nickname: '' };
      const newCaver = await CaverService.createNonUserCaver(caverData);
      createdCavers.push(newCaver);
      should(newCaver.nickname).equal('');
    });

    it('should create caver when caverData is null', async () => {
      const newCaver = await CaverService.createNonUserCaver(null);
      createdCavers.push(newCaver);
      should(newCaver.nickname).equal('');
    });

    it('should create caver when caverData is undefined', async () => {
      const newCaver = await CaverService.createNonUserCaver(undefined);
      createdCavers.push(newCaver);
      should(newCaver.nickname).equal('');
    });
  });

  describe('buildNonUserCaver()', () => {
    it('should build distinct placeholder mails for two batches built in the same millisecond', async () => {
      const clock = sinon.useFakeTimers({
        now: new Date('2026-12-21T12:00:00Z'),
        toFake: ['Date'],
      });
      let first;
      let second;
      try {
        first = CaverService.buildNonUserCaver({ name: 'FrozenClockA' });
        second = CaverService.buildNonUserCaver({ name: 'FrozenClockB' });
      } finally {
        clock.restore();
      }

      should(first.mail).match(/^\d+@mail\.no$/);
      should(second.mail).match(/^\d+@mail\.no$/);
      should(first.mail).not.equal(second.mail);
      const created = await TCaver.createEach([first, second]).fetch();
      try {
        should(created).have.length(2);
      } finally {
        await TCaver.destroy({ id: created.map((c) => c.id) });
      }
    });

    it('should bound a nickname built from a long name and surname to 68 characters, keeping both', async () => {
      const name = 'N'.repeat(36);
      const surname = 'S'.repeat(32);

      const built = CaverService.buildNonUserCaver({ name, surname });

      should(built.nickname).equal(`${name} ${'S'.repeat(31)}`);
      should(built.nickname).have.length(68);
      should(built).match({ name, surname });
      const created = await TCaver.create(built).fetch();
      await TCaver.destroyOne({ id: created.id });
    });

    it('should build the nickname from the name and surname when the nickname is blank', () => {
      const built = CaverService.buildNonUserCaver({
        name: 'Jane',
        surname: 'Doe',
        nickname: ' ',
      });

      should(built).match({
        name: 'Jane',
        surname: 'Doe',
        nickname: 'Jane Doe',
      });
    });

    it('should build the nickname from the surname alone, without a leading space, when the name is blank', () => {
      const built = CaverService.buildNonUserCaver({
        name: '  ',
        surname: 'Doe',
      });

      should(built.nickname).equal('Doe');
      should(built.name).be.undefined();
    });

    it('should keep a nickname built from a name and surname of 68 characters in all', () => {
      const built = CaverService.buildNonUserCaver({
        name: 'N'.repeat(35),
        surname: 'S'.repeat(32),
      });

      should(built.nickname).equal(`${'N'.repeat(35)} ${'S'.repeat(32)}`);
    });
  });

  describe('hasNonUserCaverName()', () => {
    it('should accept data with a single non-blank name, surname or nickname', () => {
      should(CaverService.hasNonUserCaverName({ name: 'A' })).be.true();
      should(CaverService.hasNonUserCaverName({ surname: 'B' })).be.true();
      should(CaverService.hasNonUserCaverName({ nickname: 'C' })).be.true();
    });

    it('should reject data whose names are missing, blank or not strings', () => {
      should(CaverService.hasNonUserCaverName(null)).be.false();
      should(CaverService.hasNonUserCaverName({})).be.false();
      should(
        CaverService.hasNonUserCaverName({
          name: ' ',
          surname: '',
          nickname: 3,
        })
      ).be.false();
    });
  });

  describe('mergeCollection()', () => {
    let target;
    let addStub;

    const linkedMassifIds = async () =>
      (
        await TCaver.findOne(target.id).populate('subscribedToMassifs')
      ).subscribedToMassifs
        .map((e) => e.id)
        .sort((a, b) => a - b);

    beforeEach(async () => {
      target = await CaverService.createNonUserCaver({ name: 'MergeTarget' });
      await TCaver.addToCollection(target.id, 'subscribedToMassifs', [1]);
    });

    afterEach(async () => {
      if (addStub) addStub.restore();
      addStub = null;
      await TCaver.replaceCollection(target.id, 'subscribedToMassifs', []);
      await TCaver.destroyOne({ id: target.id });
    });

    it('should link only the records the target does not have yet', async () => {
      await CaverService.mergeCollection(
        target.id,
        'subscribedToMassifs',
        [1, 2, 100]
      );
      should(await linkedMassifIds()).eql([1, 2, 100]);
    });

    it('should do nothing when every record is already linked', async () => {
      addStub = sinon.spy(TCaver, 'addToCollection');
      await CaverService.mergeCollection(target.id, 'subscribedToMassifs', [1]);
      should(addStub.callCount).equal(0);
      should(await linkedMassifIds()).eql([1]);
    });

    it('should still link the missing records when a concurrent request linked one first (#1922)', async () => {
      const original = TCaver.addToCollection.bind(TCaver);
      let raced = false;
      addStub = sinon
        .stub(TCaver, 'addToCollection')
        .callsFake(async (id, key, ids) => {
          if (!raced) {
            // A concurrent merge links massif 2 between the read of the
            // target's links and this insert.
            raced = true;
            await original(id, key, [2]);
            const error = new Error('Would violate uniqueness constraint');
            error.code = 'E_UNIQUE';
            throw error;
          }
          if (ids.includes(2)) {
            const error = new Error('Would violate uniqueness constraint');
            error.code = 'E_UNIQUE';
            throw error;
          }
          return original(id, key, ids);
        });

      await CaverService.mergeCollection(
        target.id,
        'subscribedToMassifs',
        [2, 100]
      );
      should(await linkedMassifIds()).eql([1, 2, 100]);
    });

    it('should throw E_NOT_FOUND when the target no longer exists', async () => {
      const error = await CaverService.mergeCollection(
        999999,
        'subscribedToMassifs',
        [2]
      ).then(
        () => null,
        (e) => e
      );
      should(error).not.be.null();
      should(error.code).equal('E_NOT_FOUND');
    });

    it('should rethrow errors other than E_UNIQUE', async () => {
      addStub = sinon
        .stub(TCaver, 'addToCollection')
        .rejects(Object.assign(new Error('boom'), { code: 'E_OTHER' }));
      await should(
        CaverService.mergeCollection(target.id, 'subscribedToMassifs', [2])
      ).be.rejectedWith('boom');
    });
  });
});
