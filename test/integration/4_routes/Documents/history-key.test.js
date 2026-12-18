const supertest = require('supertest');
const should = require('should');
const CaverService = require('../../../../api/services/CaverService');
const AuthTokenService = require('../../AuthTokenService');
const {
  ATTACH_DOCUMENT_HISTO_TRIGGER,
  DETACH_DOCUMENT_HISTO_TRIGGER,
} = require('../../../customSQL');

describe('Document history key (#2046)', () => {
  let token;
  let documentId;
  let caverIds;

  const query = (sql, params = [documentId]) =>
    sails.getDatastore().sendNativeQuery(sql, params);

  const history = async () =>
    (
      await query(`
        SELECT pages, identifier_pdf_page_offset, id_author, id_reviewer, id_validator
        FROM h_document WHERE id = $1 ORDER BY date_reviewed
      `)
    ).rows;

  const updateDocument = (pages) =>
    supertest(sails.hooks.http.app)
      .put(`/api/v1/documents/${documentId}/new-entities`)
      .set('Authorization', token)
      .send({ document: { pages } })
      .expect(200);

  before(async () => {
    token = await AuthTokenService.getRawBearerModeratorToken();
    await sails.sendNativeQuery(ATTACH_DOCUMENT_HISTO_TRIGGER);
  });

  after(() => sails.sendNativeQuery(DETACH_DOCUMENT_HISTO_TRIGGER));

  beforeEach(async () => {
    caverIds = [];
    const document = await TDocument.create({
      author: 1,
      type: 1,
      dateInscription: new Date('2020-01-01T00:00:00Z'),
      dateReviewed: new Date('2021-01-01T00:00:00Z'),
      pages: '20',
      identifier: 'https://example.org/document.pdf',
      identifierType: 'url',
      identifierPdfPageOffset: 6,
    }).fetch();
    documentId = document.id;
  });

  afterEach(async () => {
    await query('DELETE FROM h_document WHERE id = $1');
    await TDocument.destroy({ id: documentId });
    await TCaver.destroy({ id: caverIds });
  });

  // Old writers could leave a live row sharing its date with a different
  // snapshot. Keep the saved snapshot and append the current version.
  const insertCollidingSnapshot = () =>
    query(`
      INSERT INTO h_document (id, id_author, id_reviewer, id_validator, id_type,
                              date_reviewed, pages, identifier_pdf_page_offset)
      SELECT id, id_author, id_reviewer, id_validator, id_type, date_reviewed, '10', 5
      FROM t_document WHERE id = $1
    `);

  it('updates a blocked document and keeps both versions', async () => {
    await insertCollidingSnapshot();
    await updateDocument('30');
    await updateDocument('40');

    const rows = await history();
    should(rows.map((row) => row.pages)).eql(['10', '20', '30']);
    should(rows.map((row) => row.identifier_pdf_page_offset)).eql([5, 6, 6]);
    should((await TDocument.findOne(documentId)).pages).equal('40');
  });

  it('stores distinct snapshots for three updates in one transaction', async () => {
    const setPages = 'UPDATE t_document SET pages = $2 WHERE id = $1';
    await sails.getDatastore().transaction(async (db) => {
      await query(setPages, [documentId, '30']).usingConnection(db);
      await query(setPages, [documentId, '40']).usingConnection(db);
      await query(setPages, [documentId, '50']).usingConnection(db);
    });
    await updateDocument('60');

    const rows = await history();
    should(rows.map((row) => row.pages)).eql(['20', '30', '40', '50']);
  });

  [
    { merge: false, allRoles: true },
    { merge: true, allRoles: true },
    { merge: false, allRoles: false },
    { merge: true, allRoles: false },
  ].forEach(({ merge, allRoles }) => {
    const operation = merge ? 'merging' : 'deleting';
    const roles = allRoles ? 'all' : 'only matching';

    it(`reassigns ${roles} document roles when ${operation} a person`, async () => {
      const source = await CaverService.createNonUserCaver({
        name: `HistoryKeySource${merge}`,
      });
      caverIds.push(source.id);
      const target = merge
        ? await CaverService.createNonUserCaver({ name: 'HistoryKeyTarget' })
        : null;
      if (target) caverIds.push(target.id);

      await TDocument.updateOne(documentId).set({
        author: allRoles ? source.id : 1,
        reviewer: source.id,
        validator: allRoles ? source.id : 2,
      });
      await insertCollidingSnapshot();
      const targetParam = target ? `?entityId=${target.id}` : '';

      await supertest(sails.hooks.http.app)
        .delete(`/api/v1/cavers/${source.id}${targetParam}`)
        .set('Authorization', token)
        .expect(200);

      const expected = {
        id_author: allRoles ? (target?.id ?? 8) : 1,
        id_reviewer: target?.id ?? null,
        id_validator: allRoles ? (target?.id ?? null) : 2,
      };
      const { rows } = await query(
        'SELECT id_author, id_reviewer, id_validator FROM t_document WHERE id = $1'
      );
      should(rows[0]).eql(expected);
      const snapshots = await history();
      should(snapshots.map((row) => row.pages)).eql(['20', '10', '20']);
      snapshots
        .slice(1)
        .forEach((snapshot) => should(snapshot).containEql(expected));
      should(await TCaver.findOne(source.id)).be.undefined();
    });
  });
});
