const supertest = require('supertest');
const should = require('should');
const sinon = require('sinon');
const CaverService = require('../../../../api/services/CaverService');
const AuthTokenService = require('../../AuthTokenService');

describe('Caver features', () => {
  let moderatorToken;
  let adminToken;
  before(async () => {
    moderatorToken = await AuthTokenService.getRawBearerModeratorToken();
    adminToken = await AuthTokenService.getRawBearerAdminToken();
  });

  describe('Delete', () => {
    it('should return 404 when caver does not exist', (done) => {
      supertest(sails.hooks.http.app)
        .delete('/api/v1/cavers/999999')
        .set('Authorization', adminToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(404, done);
    });

    it('should return 403 when trying to delete default deleted caver', (done) => {
      supertest(sails.hooks.http.app)
        .delete('/api/v1/cavers/8')
        .set('Authorization', adminToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(403, done);
    });

    it('should delete an author as moderator', (done) => {
      supertest(sails.hooks.http.app)
        .delete('/api/v1/cavers/5')
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200, done);
    });

    it('should return 403 when moderator tries to delete a caver with password', (done) => {
      supertest(sails.hooks.http.app)
        .delete('/api/v1/cavers/6')
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(403, done);
    });

    it('should delete a caver with password as admin', (done) => {
      supertest(sails.hooks.http.app)
        .delete('/api/v1/cavers/101')
        .set('Authorization', adminToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200, done);
    });

    it('should return 400 when merge target does not exist', (done) => {
      supertest(sails.hooks.http.app)
        .delete('/api/v1/cavers/100?entityId=999999')
        .set('Authorization', adminToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(400, done);
    });

    ['true', '6bad', '2147483648'].forEach((entityId) => {
      it(`rejects invalid caver merge target ${entityId}`, async () => {
        await supertest(sails.hooks.http.app)
          .delete('/api/v1/cavers/100')
          .query({ entityId })
          .set('Authorization', adminToken)
          .expect(400);
        should(await TCaver.findOne(100)).not.be.undefined();
      });
    });

    it('rejects a caver merge into itself', async () => {
      await supertest(sails.hooks.http.app)
        .delete('/api/v1/cavers/100')
        .query({ entityId: 100 })
        .set('Authorization', adminToken)
        .expect(400);
      should(await TCaver.findOne(100)).not.be.undefined();
    });

    it('should keep the source and its links when the target disappears during the merge', async () => {
      const source = await CaverService.createNonUserCaver({
        name: 'VanishingMergeSource',
      });
      const target = await CaverService.createNonUserCaver({
        name: 'VanishingMergeTarget',
      });
      await JCaverEntrancePractice.createEach([
        { caver: source.id, entrance: 4, status: 'explored' },
        { caver: source.id, entrance: 5, status: 'goal' },
      ]);

      // The controller's existence check sees the target; every later lookup
      // behaves as if a concurrent request had deleted it in between.
      const originalFindOne = TCaver.findOne.bind(TCaver);
      let targetLookups = 0;
      const findOneStub = sinon
        .stub(TCaver, 'findOne')
        .callsFake((criteria, ...rest) => {
          if (criteria === target.id) {
            targetLookups += 1;
            if (targetLookups > 1) {
              return {
                populate: async () => undefined,
                select: () => ({ usingConnection: async () => undefined }),
              };
            }
          }
          return originalFindOne(criteria, ...rest);
        });

      try {
        await supertest(sails.hooks.http.app)
          .delete(`/api/v1/cavers/${source.id}?entityId=${target.id}`)
          .set('Authorization', moderatorToken)
          .set('Content-type', 'application/json')
          .set('Accept', 'application/json')
          .expect(409);
      } finally {
        findOneStub.restore();
      }
      should(targetLookups).be.above(1);

      const sourceAfter = await CaverService.getCaver(source.id);
      should(sourceAfter).not.be.undefined();
      should(sourceAfter.exploredEntrances.map((e) => e.id)).eql([4]);
      should(sourceAfter.goalEntrances.map((e) => e.id)).eql([5]);

      await JCaverEntrancePractice.destroy({ caver: source.id });
      await TCaver.destroy({ id: [source.id, target.id] });
    });

    it('rolls back practice links if the physical deletion fails', async () => {
      const source = await CaverService.createNonUserCaver({
        nickname: 'PracticeRollbackSource',
      });
      const target = await CaverService.createNonUserCaver({
        nickname: 'PracticeRollbackTarget',
      });
      await JCaverEntrancePractice.createEach([
        { caver: source.id, entrance: 4, status: 'explored' },
        { caver: target.id, entrance: 4, status: 'goal' },
      ]);
      const destroy = sinon.stub(TCaver, 'destroyOne').returns({
        usingConnection: async () => {
          throw new Error('Simulated foreign key rejection');
        },
      });

      try {
        await supertest(sails.hooks.http.app)
          .delete(`/api/v1/cavers/${source.id}?entityId=${target.id}`)
          .set('Authorization', moderatorToken)
          .expect(500);
        should(destroy.calledOnce).be.true();
        should(
          await JCaverEntrancePractice.findOne({
            caver: source.id,
            entrance: 4,
          })
        ).have.property('status', 'explored');
        should(
          await JCaverEntrancePractice.findOne({
            caver: target.id,
            entrance: 4,
          })
        ).have.property('status', 'goal');
      } finally {
        destroy.restore();
        await JCaverEntrancePractice.destroy({ caver: [source.id, target.id] });
        await TCaver.destroy({ id: [source.id, target.id] });
      }
    });

    it('should merge source caver data into target and delete source', async () => {
      // Verify source caver exists and has data before merge
      const sourceBefore = await CaverService.getCaver(102);
      should(sourceBefore).not.be.null();
      should(sourceBefore.exploredEntrances).have.length(2);
      should(sourceBefore.documents).have.length(1);
      should(sourceBefore.subscribedToRegions).have.length(1);

      // Verify target caver before merge
      const targetBefore = await CaverService.getCaver(103);
      should(targetBefore).not.be.null();
      should(targetBefore.exploredEntrances).have.length(1);
      should(targetBefore.documents).have.length(1);
      should(targetBefore.subscribedToRegions).have.length(0);

      // An exploration wins whether it is on the source or the target.
      await JCaverEntrancePractice.createEach([
        { caver: 103, entrance: 4, status: 'goal' },
        { caver: 102, entrance: 6, status: 'goal' },
      ]);

      // Perform the merge
      const res = await supertest(sails.hooks.http.app)
        .delete('/api/v1/cavers/102?entityId=103')
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);

      should(res.body).have.property('id', 102);

      // toCaver converts documents as citations, so the response must carry
      // the citation fields that getCaver alone does not populate.
      should(res.body.documents).have.length(1);
      should(res.body.documents[0]).have.property('id', 3);
      should(res.body.documents[0]).have.property('identifierType', 'issn');
      const citationAuthorIds = res.body.documents[0].authors.map((a) => a.id);
      should(citationAuthorIds).containDeep([102]);

      // Verify source caver is deleted
      const sourceAfter = await TCaver.findOne(102);
      should(sourceAfter).be.undefined();

      // Verify target caver received the merged data
      const targetAfter = await CaverService.getCaver(103);
      should(targetAfter).not.be.null();
      // Target should have its own entrance (6) + source's entrances (4, 5)
      should(targetAfter.exploredEntrances).have.length(3);
      const exploredEntranceIds = targetAfter.exploredEntrances.map(
        (e) => e.id
      );
      should(exploredEntranceIds).containDeep([4, 5, 6]);
      // Target should have its own document (4) + source's document (3)
      should(targetAfter.documents).have.length(2);
      const documentIds = targetAfter.documents.map((d) => d.id);
      should(documentIds).containDeep([3, 4]);
      // Target should have source's region subscription (FR-01)
      should(targetAfter.subscribedToRegions).have.length(1);
      should(targetAfter.subscribedToRegions[0].id).equal('FR-01');
    });
  });

  // https://github.com/GrottoCenter/grottocenter-api/issues/1730
  describe('Delete, avatar', () => {
    let FileService;
    let originalCredentials;
    let deleteBlob;

    before(() => {
      // The global is the instance the services call
      ({ FileService } = global);
      originalCredentials = FileService.getCredentialsForTest();
      deleteBlob = sinon.stub().resolves();
      FileService.setCredentialsForTest({
        documentsBlobClient: {
          getBlockBlobClient: (blobPath) => ({
            deleteIfExists: async (options) => deleteBlob(blobPath, options),
          }),
        },
      });
    });

    beforeEach(() => deleteBlob.resetHistory());

    after(() => {
      FileService.setCredentialsForTest(originalCredentials);
    });

    const pendingPaths = async () =>
      (
        await CommonService.query(
          'SELECT blob_path FROM t_avatar_pending_deletion'
        )
      ).rows.map((r) => r.blob_path);

    const createCaver = async (name, avatarPath) => {
      const caver = await CaverService.createNonUserCaver({ name });
      return TCaver.updateOne({ id: caver.id }).set({ avatarPath });
    };

    it('should delete the avatar of a deleted caver', async () => {
      const caver = await createCaver(
        'AvatarDeleted',
        'avatars/cavers/deleted.webp'
      );
      await supertest(sails.hooks.http.app)
        .delete(`/api/v1/cavers/${caver.id}`)
        .set('Authorization', moderatorToken)
        .set('Accept', 'application/json')
        .expect(200);
      should(await TCaver.findOne(caver.id)).be.undefined();
      should(deleteBlob.getCalls().map((c) => c.args[0])).eql([
        'avatars/cavers/deleted.webp',
      ]);
      should(await pendingPaths()).be.empty();
    });

    it('should delete the avatar of a merged caver and keep the target one', async () => {
      const source = await createCaver(
        'AvatarMergeSource',
        'avatars/cavers/merge-source.webp'
      );
      const target = await createCaver(
        'AvatarMergeTarget',
        'avatars/cavers/merge-target.webp'
      );
      try {
        await supertest(sails.hooks.http.app)
          .delete(`/api/v1/cavers/${source.id}?entityId=${target.id}`)
          .set('Authorization', moderatorToken)
          .set('Accept', 'application/json')
          .expect(200);
        should(await TCaver.findOne(source.id)).be.undefined();
        should(deleteBlob.getCalls().map((c) => c.args[0])).eql([
          'avatars/cavers/merge-source.webp',
        ]);
        should((await TCaver.findOne(target.id)).avatarPath).equal(
          'avatars/cavers/merge-target.webp'
        );
      } finally {
        await TCaver.destroy({ id: target.id });
      }
    });

    it('should keep the avatar recorded for deletion when storage fails', async () => {
      const caver = await createCaver(
        'AvatarStorageDown',
        'avatars/cavers/storage-down.webp'
      );
      deleteBlob.rejects(new Error('storage down'));
      try {
        await supertest(sails.hooks.http.app)
          .delete(`/api/v1/cavers/${caver.id}`)
          .set('Authorization', moderatorToken)
          .set('Accept', 'application/json')
          .expect(200);
        should(await pendingPaths()).eql(['avatars/cavers/storage-down.webp']);
      } finally {
        deleteBlob.resolves();
        await CommonService.query('DELETE FROM t_avatar_pending_deletion');
      }
    });
  });
});
