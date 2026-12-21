const supertest = require('supertest');
const should = require('should');
const AuthTokenService = require('../../AuthTokenService');

describe('Document update-with-new-entities rights', () => {
  let userToken;
  let adminToken;
  let moderatorToken;
  let documentId;

  before(async () => {
    userToken = await AuthTokenService.getRawBearerUserToken();
    adminToken = await AuthTokenService.getRawBearerAdminToken();
    moderatorToken = await AuthTokenService.getRawBearerModeratorToken();
  });

  beforeEach(async () => {
    documentId = (
      await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
        isValidated: false,
        pages: '10',
      }).fetch()
    ).id;
  });

  afterEach(async () => {
    await TDocument.destroy({ id: documentId });
  });

  const put = (body, token) =>
    supertest(sails.hooks.http.app)
      .put(`/api/v1/documents/${documentId}/new-entities`)
      .send(body)
      .set('Authorization', token)
      .set('Content-type', 'application/json')
      .set('Accept', 'application/json');

  it('refuses a user who is not a Moderator and writes nothing', async () => {
    await put(
      {
        document: { isValidated: true, pages: '20' },
        newAuthors: [{ name: 'Refused', surname: 'Author' }],
      },
      userToken
    ).expect(403);

    const document = await TDocument.findOne(documentId);
    should(document).match({ isValidated: false, pages: '10' });
    should(
      await TCaver.findOne({ name: 'Refused', surname: 'Author' })
    ).be.undefined();
  });

  it('refuses an Administrator who is not a Moderator and writes nothing', async () => {
    await put({ document: { pages: '20' } }, adminToken).expect(403);

    should(await TDocument.findOne(documentId)).match({ pages: '10' });
  });

  it('rejects a batch holding an author without any name and writes nothing', async () => {
    await put(
      {
        document: { pages: '20' },
        newAuthors: [
          { name: 'Valid', surname: 'BlankBatch' },
          { name: ' ', surname: '', nickname: null },
        ],
      },
      moderatorToken
    ).expect(400);

    const document = await TDocument.findOne(documentId).populate('authors');
    should(document.pages).equal('10');
    should(document.authors).have.length(0);
    should(await TCaver.findOne({ surname: 'BlankBatch' })).be.undefined();
  });

  it('creates new authors as credit-only persons, ignoring account fields', async () => {
    await put(
      {
        document: {},
        newAuthors: [
          {
            name: 'Credit',
            surname: 'Only',
            mail: 'credit.only@example.com',
            password: 'not-a-real-hash',
            activated: true,
            mfaEnabled: false,
            banned: false,
            groups: [1, 2],
          },
          { nickname: 'Second credit' },
        ],
      },
      moderatorToken
    ).expect(200);

    const document = await TDocument.findOne(documentId).populate('authors');
    should(document.authors).have.length(2);
    const created = await TCaver.find({
      id: document.authors.map((a) => a.id),
    }).populate('groups');
    const first = created.find((c) => c.name === 'Credit');
    should(first).match({ surname: 'Only', nickname: 'Credit Only' });
    should(created.find((c) => c.nickname === 'Second credit')).be.ok();

    for (const caver of created) {
      should(caver.mail).match(/^\d+@mail\.no$/);
      should(caver.password == null).be.true();
      should(caver.activated).not.be.true();
      should(caver.groups).have.length(0);
    }

    await TCaver.destroy({ id: created.map((c) => c.id) });
  });
});
