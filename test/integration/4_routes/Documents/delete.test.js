const supertest = require('supertest');
const should = require('should');
const sinon = require('sinon');
const AuthTokenService = require('../../AuthTokenService');
const deleteIsPermanentCases = require('../../deleteIsPermanentCases');

describe('Document delete', () => {
  let userToken;
  let moderatorToken;
  let adminToken;
  let storage;
  before(async () => {
    // The controller requires FileService directly during the Sails lift.
    // eslint-disable-next-line global-require
    storage = require('../../../../api/services/FileService').document;
    userToken = await AuthTokenService.getRawBearerUserToken();
    moderatorToken = await AuthTokenService.getRawBearerModeratorToken();
    adminToken = await AuthTokenService.getRawBearerAdminToken();
  });

  describe('Delete', () => {
    it('should return 403 when user is not a moderator', async () => {
      const doc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
      }).fetch();
      await supertest(sails.hooks.http.app)
        .delete(`/api/v1/documents/${doc.id}`)
        .set('Authorization', userToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(403);
      await TDocument.destroy({ id: doc.id });
    });

    it('should return 404 when document does not exist', async () => {
      await supertest(sails.hooks.http.app)
        .delete('/api/v1/documents/999999')
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(404);
    });

    it('should soft delete a document', async () => {
      const doc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
        isValidated: true,
      }).fetch();

      const res = await supertest(sails.hooks.http.app)
        .delete(`/api/v1/documents/${doc.id}`)
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);

      should(res.body.isDeleted).be.true();
    });

    it('should soft delete with redirectTo', async () => {
      const targetDoc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
        isValidated: true,
      }).fetch();

      const doc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
        isValidated: true,
      }).fetch();

      const res = await supertest(sails.hooks.http.app)
        .delete(`/api/v1/documents/${doc.id}?entityId=${targetDoc.id}`)
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);

      should(res.body.isDeleted).be.true();
      should(res.body.redirectTo).equal(targetDoc.id);
    });

    it('should handle already deleted document', async () => {
      const doc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
        isValidated: true,
        isDeleted: true,
      }).fetch();

      await supertest(sails.hooks.http.app)
        .delete(`/api/v1/documents/${doc.id}`)
        .set('Authorization', moderatorToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);
    });

    [false, true].forEach((mixed) => {
      const kind = mixed ? 'mixed' : 'pending-only';
      it(`refuses a permanent merge of ${kind} attachments before changing either document`, async () => {
        const base = { author: 1, type: 1, license: 1 };
        const proposal = {
          reviewerId: 2,
          documentData: { type: 17 },
          descriptionData: { title: 'Target proposal', body: 'Test' },
        };
        const target = await TDocument.create({
          ...base,
          modifiedDocJson: proposal,
        }).fetch();
        const source = await TDocument.create({
          ...base,
          isDeleted: mixed,
        }).fetch();
        try {
          const attachment = {
            document: source.id,
            fileFormat: 1,
            fileName: 'pending.pdf',
            path: 'pending.pdf',
            dateInscription: new Date(),
            thumbnailSmall: 'thumbnails/small/pending.webp',
          };
          const pending = await TFile.create({
            ...attachment,
            isValidated: false,
          }).fetch();
          if (mixed) {
            await TFile.create({
              ...attachment,
              fileName: 'accepted.pdf',
              path: 'accepted.pdf',
              isValidated: true,
            });
          }
          await TDocument.updateOne(source.id).set({
            modifiedDocJson: { ...proposal, newFiles: [pending] },
          });
          await supertest(sails.hooks.http.app)
            .delete(
              `/api/v1/documents/${source.id}?isPermanent=true&entityId=${target.id}`
            )
            .set('Authorization', adminToken)
            .expect(409);
          const saved = await TDocument.findOne(source.id);
          should(saved.isDeleted).equal(mixed);
          should(saved.redirectTo).be.null();
          should(saved.modifiedDocJson.newFiles[0].id).equal(pending.id);
          should((await TDocument.findOne(target.id)).modifiedDocJson).eql(
            proposal
          );
          should(await TFile.count({ document: source.id })).equal(
            mixed ? 2 : 1
          );
          should(await TFile.findOne(pending.id)).containDeep({
            document: source.id,
            isValidated: false,
            thumbnailSmall: attachment.thumbnailSmall,
          });
        } finally {
          await TFile.destroy({ document: [source.id, target.id] });
          await TDocument.destroy({ id: [source.id, target.id] });
        }
      });
    });

    it('permanently merges after a refused update and removes legacy leftover attachments', async () => {
      const base = { author: 1, type: 1, license: 1, isValidated: true };
      const source = await TDocument.create({ ...base }).fetch();
      const target = await TDocument.create({ ...base }).fetch();
      const remove = sinon.stub(storage, 'deleteStorage').resolves();
      try {
        const file = await TFile.create({
          document: source.id,
          fileFormat: 1,
          fileName: 'refused.pdf',
          path: 'refused.pdf',
          dateInscription: new Date(),
          isValidated: false,
          thumbnailSmall: 'thumbnails/small/refused.webp',
        }).fetch();
        await sails.services.documentservice.updateDocument({
          documentId: source.id,
          reviewerId: 1,
          documentData: { type: 17 },
          descriptionData: { title: 'Updated', body: 'Updated body' },
          newFiles: [file],
        });
        const response = await supertest(sails.hooks.http.app)
          .put('/api/v1/documents/validate')
          .set('Authorization', moderatorToken)
          .send({
            documents: [
              { id: source.id, isValidated: false, validationComment: 'No' },
            ],
          })
          .expect(200);
        should(response.body[0].status).equal('rejected');
        should((await TDocument.findOne(source.id)).modifiedDocJson).be.null();
        should(await TFile.findOne(file.id)).be.undefined();
        should(
          remove.calledOnceWithMatch({
            id: file.id,
            thumbnailSmall: file.thumbnailSmall,
          })
        ).be.true();

        const leftover = await TFile.create({
          document: source.id,
          fileFormat: 1,
          fileName: 'leftover.pdf',
          path: 'leftover.pdf',
          dateInscription: new Date(),
          isValidated: false,
          thumbnailSmall: 'thumbnails/small/leftover.webp',
        }).fetch();

        await supertest(sails.hooks.http.app)
          .delete(
            `/api/v1/documents/${source.id}?isPermanent=true&entityId=${target.id}`
          )
          .set('Authorization', adminToken)
          .expect(200);
        should(await TDocument.findOne(source.id)).be.undefined();
        should(await TFile.findOne(leftover.id)).be.undefined();
        should(remove.callCount).equal(2);
        should(
          remove.secondCall.calledWithMatch({
            id: leftover.id,
            thumbnailSmall: leftover.thumbnailSmall,
          })
        ).be.true();
      } finally {
        remove.restore();
        await TFile.destroy({ document: [source.id, target.id] });
        await TDocument.destroy({ id: [source.id, target.id] });
      }
    });

    it('permanently deletes pending attachments and their thumbnails', async () => {
      const doc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
      }).fetch();
      const file = await TFile.create({
        document: doc.id,
        fileFormat: 1,
        fileName: 'pending.pdf',
        path: 'pending.pdf',
        isValidated: false,
        dateInscription: new Date(),
        thumbnailSmall: 'thumbnails/small/pending.webp',
      }).fetch();
      const remove = sinon.stub(storage, 'deleteStorage').resolves();
      try {
        await supertest(sails.hooks.http.app)
          .delete(`/api/v1/documents/${doc.id}?isPermanent=true`)
          .set('Authorization', adminToken)
          .expect(200);
        should(await TFile.findOne(file.id)).be.undefined();
        should(
          remove.calledOnceWithMatch({
            id: file.id,
            thumbnailSmall: file.thumbnailSmall,
          })
        ).be.true();
      } finally {
        remove.restore();
        await TFile.destroy({ id: file.id });
      }
    });

    it('should permanently delete a document', async () => {
      const doc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
        isValidated: true,
        isDeleted: true,
      }).fetch();

      await supertest(sails.hooks.http.app)
        .delete(`/api/v1/documents/${doc.id}?isPermanent=true`)
        .set('Authorization', adminToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);

      const deleted = await TDocument.findOne(doc.id);
      should(deleted).be.undefined();
    });

    it('should permanently delete and merge into another document', async () => {
      const targetDoc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
        isValidated: true,
      }).fetch();

      const doc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
        isValidated: true,
        isDeleted: true,
      }).fetch();

      const file = await TFile.create({
        document: doc.id,
        fileFormat: 1,
        fileName: 'accepted.pdf',
        path: 'accepted.pdf',
        dateInscription: new Date(),
        thumbnailSmall: 'thumbnails/small/accepted.webp',
        isValidated: true,
      }).fetch();
      try {
        await supertest(sails.hooks.http.app)
          .delete(
            `/api/v1/documents/${doc.id}?isPermanent=true&entityId=${targetDoc.id}`
          )
          .set('Authorization', adminToken)
          .set('Content-type', 'application/json')
          .set('Accept', 'application/json')
          .expect(200);

        should(await TDocument.findOne(doc.id)).be.undefined();
        should(await TFile.findOne(file.id)).containDeep({
          document: targetDoc.id,
          isValidated: true,
          thumbnailSmall: file.thumbnailSmall,
        });
      } finally {
        await TFile.destroy({ id: file.id });
        await TDocument.destroy({ id: [doc.id, targetDoc.id] });
      }
    });

    it('should permanently delete a document with entrance associations', async () => {
      const doc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
        isValidated: true,
        isDeleted: true,
      }).fetch();

      await TDocument.addToCollection(doc.id, 'entrances', [1]);

      await supertest(sails.hooks.http.app)
        .delete(`/api/v1/documents/${doc.id}?isPermanent=true`)
        .set('Authorization', adminToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);

      const deleted = await TDocument.findOne(doc.id);
      should(deleted).be.undefined();
      const junctions = await JDocumentEntrance.find({ document: doc.id });
      should(junctions).have.length(0);
    });

    it('should permanently delete a non-deleted document with entrance associations (two-step flow)', async () => {
      // Reproduces #1596: non-deleted doc + junction rows + isPermanent in one request
      const doc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
        isValidated: true,
        isDeleted: false,
      }).fetch();

      await TDocument.addToCollection(doc.id, 'entrances', [1]);

      await supertest(sails.hooks.http.app)
        .delete(`/api/v1/documents/${doc.id}?isPermanent=true`)
        .set('Authorization', adminToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);

      const deleted = await TDocument.findOne(doc.id);
      should(deleted).be.undefined();
      const junctions = await JDocumentEntrance.find({ document: doc.id });
      should(junctions).have.length(0);
    });

    it('should merge entrance associations when permanently deleting into another document', async () => {
      const targetDoc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
        isValidated: true,
      }).fetch();

      const doc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
        isValidated: true,
        isDeleted: true,
      }).fetch();

      await TDocument.addToCollection(doc.id, 'entrances', [1]);

      await supertest(sails.hooks.http.app)
        .delete(
          `/api/v1/documents/${doc.id}?isPermanent=true&entityId=${targetDoc.id}`
        )
        .set('Authorization', adminToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);

      const deleted = await TDocument.findOne(doc.id);
      should(deleted).be.undefined();
      const sourceJunctions = await JDocumentEntrance.find({
        document: doc.id,
      });
      should(sourceJunctions).have.length(0);
      const targetWithEntrances = await TDocument.findOne(
        targetDoc.id
      ).populate('entrances');
      const entranceIds = targetWithEntrances.entrances.map((e) => e.id);
      should(entranceIds).containEql(1);
    });

    it('should permanently delete a document with bibliographic metadata', async () => {
      const doc = await TDocument.create({
        author: 1,
        type: 1,
        license: 1,
        isValidated: true,
        isDeleted: true,
      }).fetch();

      await sails.sendNativeQuery(
        `INSERT INTO t_bibliographic_metadata (id_document, oai_identifier, last_update, metadata_status)
         VALUES ($1, $2, NOW(), 'registered')`,
        [doc.id, `oai:grottocenter.org:${doc.id}`]
      );

      await supertest(sails.hooks.http.app)
        .delete(`/api/v1/documents/${doc.id}?isPermanent=true`)
        .set('Authorization', adminToken)
        .set('Content-type', 'application/json')
        .set('Accept', 'application/json')
        .expect(200);

      const deleted = await TDocument.findOne(doc.id);
      should(deleted).be.undefined();
      const { rows } = await sails.sendNativeQuery(
        'SELECT * FROM t_bibliographic_metadata WHERE id_document = $1',
        [doc.id]
      );
      should(rows).have.length(0);
    });
  });

  describe('Permanent delete of a plan with points positioned on it', () => {
    // The test database is built by Waterline, without foreign keys: install
    // the one of sql/9_58_2026_12_22_point_file_positions.sql that a hard delete
    // of a referenced plan would violate.
    before(async () => {
      await sails.sendNativeQuery(`
        ALTER TABLE j_point_file_position
          DROP CONSTRAINT IF EXISTS j_point_file_position_file_fk;
        ALTER TABLE j_point_file_position
          ADD CONSTRAINT j_point_file_position_file_fk
          FOREIGN KEY (id_file) REFERENCES t_file(id) NOT VALID;
      `);
    });

    after(async () => {
      await sails.sendNativeQuery(
        'ALTER TABLE j_point_file_position DROP CONSTRAINT IF EXISTS j_point_file_position_file_fk'
      );
    });

    // The plan is already soft-deleted, as in the other permanent delete
    // tests: the test database has no histo_delete trigger turning the first
    // DELETE into a soft delete.
    const createPositionedPoints = async () => {
      const [plan, section] = await Promise.all(
        [true, false].map((isDeleted) =>
          TDocument.create({
            author: 1,
            type: 13,
            license: 1,
            isValidated: true,
            isDeleted,
          }).fetch()
        )
      );
      const points = await Promise.all([
        TPoint.create({ label: 'On the plan', author: 1 }).fetch(),
        TPoint.create({
          label: 'Deleted, on the plan',
          author: 1,
          isDeleted: true,
        }).fetch(),
      ]);
      const pointIds = points.map((p) => p.id);
      const [a, b] = await TFile.createEach(
        [plan, section].map((d) => ({
          fileName: 'survey.svg',
          path: 'survey.svg',
          document: d.id,
          fileFormat: 103,
          isValidated: true,
          dateInscription: new Date(),
        }))
      ).fetch();
      await JPointFilePosition.createEach([
        ...pointIds.map((point, i) => ({
          point,
          file: a.id,
          u: i,
          v: i,
          dateInscription: new Date(),
        })),
        {
          point: pointIds[0],
          file: b.id,
          u: 0.9,
          v: 0.9,
          dateInscription: new Date(),
        },
      ]);
      return { plan, section, pointIds, a, b };
    };
    const checkPositions = async ({ section, pointIds, a, b }, target) => {
      should(await TPoint.count({ id: pointIds })).equal(2);
      should(await JPointFilePosition.count({ file: a.id })).equal(
        target ? 2 : 0
      );
      if (target) should((await TFile.findOne(a.id)).document).equal(target.id);
      should(await JPointFilePosition.count({ file: b.id })).equal(1);
      await JPointFilePosition.destroy({ point: pointIds });
      await TFile.destroy({ id: [a.id, b.id] });
      await TPoint.destroy({ id: pointIds });
      await TDocument.destroy({ id: section.id });
    };

    it('removes the positions on it and keeps those on other documents', async () => {
      const seeded = await createPositionedPoints();

      await supertest(sails.hooks.http.app)
        .delete(`/api/v1/documents/${seeded.plan.id}?isPermanent=true`)
        .set('Authorization', adminToken)
        .set('Accept', 'application/json')
        .expect(200);

      should(await TDocument.findOne(seeded.plan.id)).be.undefined();
      await checkPositions(seeded);
    });

    it('keeps positions on transferred files when merging the plan into another document', async () => {
      const seeded = await createPositionedPoints();
      const target = await TDocument.create({
        author: 1,
        type: 13,
        license: 1,
        isValidated: true,
      }).fetch();

      await supertest(sails.hooks.http.app)
        .delete(
          `/api/v1/documents/${seeded.plan.id}?isPermanent=true&entityId=${target.id}`
        )
        .set('Authorization', adminToken)
        .set('Accept', 'application/json')
        .expect(200);

      should(await TDocument.findOne(seeded.plan.id)).be.undefined();
      await checkPositions(seeded, target);
      await TDocument.destroy({ id: target.id });
    });

    it('refuses to merge annotated files into a map without changing either document', async () => {
      const { plan, section, pointIds, a, b } = await createPositionedPoints();
      await TDocument.updateOne(plan.id).set({ isDeleted: false });
      await TDocument.updateOne(section.id).set({ type: 19 });
      try {
        const { body } = await supertest(sails.hooks.http.app)
          .delete(
            `/api/v1/documents/${plan.id}?isPermanent=true&entityId=${section.id}`
          )
          .set('Authorization', adminToken)
          .set('Accept', 'application/json')
          .expect(409);

        should(body.message).match(/positionStrategy=remove/);
        should(await TDocument.findOne(plan.id)).match({
          isDeleted: false,
          redirectTo: null,
        });
        should(await TDocument.findOne(section.id)).match({
          type: 19,
          isDeleted: false,
        });
        should((await TFile.findOne(a.id)).document).equal(plan.id);
        should((await TFile.findOne(b.id)).document).equal(section.id);
        should(await JPointFilePosition.count({ file: a.id })).equal(2);
        should(await JPointFilePosition.count({ file: b.id })).equal(1);
      } finally {
        await JPointFilePosition.destroy({ point: pointIds });
        await TFile.destroy({ id: [a.id, b.id] });
        await TPoint.destroy({ id: pointIds });
        await TDocument.destroy({ id: [plan.id, section.id] });
      }
    });

    it('discards hidden positions from the soft-deleted source only when instructed', async () => {
      const { plan, section, pointIds, a, b } = await createPositionedPoints();
      const merge = (query) =>
        supertest(sails.hooks.http.app)
          .delete(`/api/v1/documents/${plan.id}`)
          .query(query)
          .set('Authorization', adminToken);
      const remove = { isPermanent: true, positionStrategy: 'remove' };
      try {
        await merge(remove).expect(400);
        await merge({ ...remove, entityId: 2147483647 }).expect(404);
        await merge({ ...remove, entityId: section.id }).expect(400);

        await TDocument.updateOne(section.id).set({ type: 19 });
        await merge({ isPermanent: true, entityId: section.id }).expect(409);
        should(await JPointFilePosition.count({ file: a.id })).equal(2);

        await merge({ ...remove, entityId: section.id }).expect(200);
        should(await TDocument.findOne(plan.id)).be.undefined();
        should((await TFile.findOne(a.id)).document).equal(section.id);
        should(await JPointFilePosition.count({ file: a.id })).equal(0);
        should(await JPointFilePosition.count({ file: b.id })).equal(1);
        should(await TPoint.count({ id: pointIds })).equal(2);
      } finally {
        await JPointFilePosition.destroy({ point: pointIds });
        await TFile.destroy({ id: [a.id, b.id] });
        await TPoint.destroy({ id: pointIds });
        await TDocument.destroy({ id: [plan.id, section.id] });
      }
    });
  });

  deleteIsPermanentCases({
    getToken: () => adminToken,

    getModeratorToken: () => moderatorToken,
    getModel: () => TDocument,
    createEntity: () =>
      TDocument.create({ author: 1, type: 1, license: 1 }).fetch(),
    deleteUrl: (id) => `/api/v1/documents/${id}`,
    findEntity: (id) => TDocument.findOne(id),
    observe: 'notification',
  });
});
