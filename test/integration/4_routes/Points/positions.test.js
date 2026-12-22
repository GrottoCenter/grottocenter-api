const should = require('should');
const supertest = require('supertest');
const sinon = require('sinon');
const waitForLockWait = require('../../waitForLockWait');
const AuthTokenService = require('../../AuthTokenService');

describe('Positions on survey files (#2135)', () => {
  let token;
  let moderator;
  let doc;
  let plan;
  let section;
  let point;
  let documentService;
  let fileService;
  const api = () => supertest(sails.hooks.http.app);
  const url = (file) => `/api/v1/files/${file.id}/points`;
  const position = (file) =>
    `/api/v1/points/${point.id}/file-positions/${file.id}`;
  const place = (file, u = 0, v = 1) =>
    api().put(position(file)).set('Authorization', token).send({ u, v });
  const read = (file) => api().get(url(file)).expect(200);
  const updateWithNewEntities = (body) =>
    api()
      .put(`/api/v1/documents/${doc.id}/new-entities`)
      .set('Authorization', moderator)
      .send(body);
  const updateDuringCollectionResolution = async (body, concurrentChanges) => {
    const paused = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const { resolveM2MMembers } = documentService;
    sinon
      .stub(documentService, 'resolveM2MMembers')
      .callThrough()
      .onFirstCall()
      .callsFake(async (collections) => {
        paused.resolve();
        await resume.promise;
        return resolveM2MMembers(collections);
      });

    const pendingEdit = updateWithNewEntities(body).then(
      (response) => response
    );
    try {
      await Promise.race([
        paused.promise,
        pendingEdit.then(() => {
          throw new Error('The pending edit completed before it could pause.');
        }),
      ]);
      await concurrentChanges();
    } finally {
      resume.resolve();
      await Promise.allSettled([pendingEdit]);
    }
    return pendingEdit;
  };
  const newFile = (name, validated = true, extra = {}) =>
    TFile.create({
      fileName: name,
      path: name,
      fileFormat: 100,
      document: doc.id,
      isValidated: validated,
      dateInscription: new Date(),
      ...extra,
    }).fetch();
  const submit = (changes = {}) =>
    documentService.updateDocument({
      documentId: doc.id,
      reviewerId: 1,
      documentData: { type: 13 },
      descriptionData: { title: 'Revised survey' },
      ...changes,
    });
  const review = (isValidated = true) =>
    api()
      .put('/api/v1/documents/validate')
      .set('Authorization', moderator)
      .send({
        documents: [{ id: doc.id, isValidated, validationComment: 'review' }],
      });
  before(async () => {
    token = await AuthTokenService.getRawBearerUserToken();
    moderator = await AuthTokenService.getRawBearerModeratorToken();
    // eslint-disable-next-line global-require
    documentService = require('../../../../api/services/DocumentService');
    // eslint-disable-next-line global-require
    fileService = require('../../../../api/services/FileService');
  });
  beforeEach(async () => {
    doc = await TDocument.create({
      author: 1,
      license: 1,
      type: 13,
      isValidated: true,
      cave: 1,
    }).fetch();
    plan = await newFile('plan.jpg');
    section = await newFile('section.svg', true, { fileFormat: 103 });
    point = await TPoint.create({
      author: 1,
      cave: 1,
      label: 'P25',
      underground: true,
    }).fetch();
    sinon.stub(fileService.document, 'deleteStorage').resolves();
  });
  afterEach(async () => {
    sinon.restore();
    await JPointFilePosition.destroy({ point: point.id });
    await TFile.destroy({ document: doc.id });
    await TDocument.destroy({ id: doc.id });
    await TPoint.destroy({ id: point.id });
  });
  it('returns scope on an empty plan, even when linked only via member entrances', async () => {
    await TDocument.updateOne(doc.id).set({ cave: null });
    await TDocument.addToCollection(doc.id, 'entrances', [1, 2, 3]);
    const { body } = await read(plan);
    should(body.points).eql([]);
    should(body.associations).eql([
      { type: 'entrance', id: 3, name: null },
      { type: 'network', id: 1, name: 'The cave with name 7' },
    ]);
    should(body).not.have.property('entrances');
    should(body).not.have.property('networks');
    await TDocument.replaceCollection(doc.id, 'entrances', []);
    should((await read(plan)).body.associations).eql([]);
    await place(plan).expect(400);
  });
  it('distinguishes an entrance and a network with the same id on one drawing', async () => {
    await TDocument.updateOne(doc.id).set({ cave: 3 });
    await TDocument.addToCollection(doc.id, 'entrances', [3]);
    try {
      const { body } = await read(plan);
      should(body.associations).match([
        { type: 'entrance', id: 3 },
        { type: 'network', id: 3 },
      ]);
      await TPoint.updateOne(point.id).set({ cave: 3 });
      await place(plan).expect(200);
      const { body: marked } = await read(plan);
      should(marked.points[0].association).eql(body.associations[1]);
    } finally {
      await TDocument.replaceCollection(doc.id, 'entrances', []);
    }
  });

  it('isolates two drawings, counts visible positions and paginates with file identity', async () => {
    await api().put(position(plan)).send({ u: 0, v: 0 }).expect(401);
    await api().delete(position(plan)).expect(401);
    await Promise.all([place(plan).expect(200), place(plan).expect(200)]);
    await place(section, 1, 0).expect(200);
    await place(plan, 0.2, 0.8).expect(200);
    const { body } = await read(section);
    should(body.points).match([
      {
        pointId: point.id,
        association: { type: 'network', id: 1, name: 'The cave with name 7' },
        label: 'P25',
        u: 1,
        v: 0,
        documentCount: 0,
      },
    ]);
    should(body.points[0].association).eql(body.associations[0]);
    should(body.points[0]).not.have.property('entranceId');
    should(body.points[0]).not.have.property('networkId');
    const page = await api()
      .get(`/api/v1/points/${point.id}/positions?size=1&page=2`)
      .expect(200);
    should(page.body.total).equal(2);
    should(page.body.positions[0]).match({
      fileId: section.id,
      documentId: doc.id,
      pageNumber: 1,
      u: 1,
      v: 0,
    });
    should(page.body.positions[0].document.files.map((f) => f.pointCount)).eql([
      1, 1,
    ]);
    await api()
      .delete(`${position(plan)}?pageNumber=1`)
      .set('Authorization', token)
      .expect(204);
    should((await read(plan)).body.points).eql([]);
    should((await read(section)).body.points.length).equal(1);
  });
  it('rejects invalid coordinates, page, cross-cave, deleted and unpublished records', async () => {
    await place(plan, 1.1).expect(400);
    await place(plan, '0').expect(400);
    await api()
      .get(`${url(plan)}?pageNumber=2`)
      .expect(400);
    await api()
      .put(position(plan))
      .set('Authorization', token)
      .send({ u: 1, v: 1, pageNumber: 2 })
      .expect(400);
    await TPoint.updateOne(point.id).set({ cave: 2 });
    await place(plan).expect(400);
    await TPoint.updateOne(point.id).set({ isDeleted: true });
    await place(plan).expect(404);
    await api()
      .get(url(await newFile('new.jpg', false)))
      .expect(404);
    await api()
      .get(url(await newFile('sphere.jpg', true, { isPanorama: true })))
      .expect(404);
    await api()
      .get(url(await newFile('data.pdf', true, { fileFormat: 1 })))
      .expect(404);
    await TDocument.updateOne(doc.id).set({ isValidated: false });
    await api().get(url(plan)).expect(404);
  });
  it('creates and places atomically, rejects a bad association without leaving a point', async () => {
    const data = {
      label: 'Atomic P25',
      underground: true,
      initialPosition: { fileId: plan.id, u: 0.1, v: 0.9 },
    };
    const create = (target) =>
      api()
        .post('/api/v1/points')
        .set('Authorization', token)
        .send({ ...data, ...target });
    await create({ entranceId: 3 }).expect(400);
    await create({}).expect(400);
    should(await TPoint.count({ label: data.label })).equal(0);
    const { body } = await create({ networkId: 1 }).expect(200);
    should(body.positionCount).equal(1);
    await JPointFilePosition.destroy({ point: body.id });
    await TPoint.destroy({ id: body.id });
  });
  it('restores positions after reassociation and temporary deletion', async () => {
    await place(plan).expect(200);
    await TPoint.updateOne(point.id).set({ cave: null });
    should((await read(plan)).body.points).eql([]);
    await TPoint.updateOne(point.id).set({ cave: 1, isDeleted: true });
    should((await read(plan)).body.points).eql([]);
    await TPoint.updateOne(point.id).set({ isDeleted: false });
    should((await read(plan)).body.points.length).equal(1);
  });

  it('removes positions hidden by reassociation or temporary deletion', async () => {
    await place(plan).expect(200);
    await place(section).expect(200);
    const remove = (file) =>
      api().delete(position(file)).set('Authorization', token);

    await TPoint.updateOne(point.id).set({ cave: 2 });
    await remove(plan).expect(204);
    await TPoint.updateOne(point.id).set({ isDeleted: true });
    await remove(section).expect(204);
    await remove(section).expect(404);
    should(await JPointFilePosition.count({ point: point.id })).equal(0);
    should((await TPoint.findOne(point.id)).isDeleted).be.true();
  });

  it('rolls back a type change with new entities on an annotated drawing', async () => {
    await place(plan, 0.2, 0.8).expect(200);
    const { body } = await updateWithNewEntities({
      document: { type: 19 },
    }).expect(400);

    should(body.message).match(/Remove drawing positions/);
    should((await TDocument.findOne(doc.id)).type).equal(13);
    should((await read(plan)).body.points).match([
      { pointId: point.id, u: 0.2, v: 0.8 },
    ]);
  });

  it('rejects a type change with new entities after a concurrent conversion and placement', async () => {
    await TDocument.updateOne(doc.id).set({ type: 19 });
    const { status, body } = await updateDuringCollectionResolution(
      { document: { type: 19 } },
      async () => {
        await updateWithNewEntities({ document: { type: 13 } }).expect(200);
        await place(plan, 0.2, 0.8).expect(200);
      }
    );
    should(status).equal(400);
    should(body.message).match(/Remove drawing positions/);
    should((await TDocument.findOne(doc.id)).type).equal(13);
    should((await read(plan)).body.points).match([
      { pointId: point.id, u: 0.2, v: 0.8 },
    ]);
  });

  it('creates no author when the document is deleted during an update with new entities', async () => {
    const name = 'Concurrent update author';
    const { status } = await updateDuringCollectionResolution(
      { document: { type: 19 }, newAuthors: [{ name }] },
      () => TDocument.updateOne(doc.id).set({ isDeleted: true })
    );

    should(status).equal(404);
    should(await TCaver.count({ name })).equal(0);
    should(await TDocument.findOne(doc.id)).match({
      type: 13,
      isDeleted: true,
    });
  });

  it('rejects a proposed type or panorama change on an annotated drawing', async () => {
    await place(plan, 0.2, 0.8).expect(200);
    sinon.stub(documentService, 'checkStoredFilePanorama').resolves(null);
    const update = () =>
      api()
        .put(`/api/v1/documents/${doc.id}`)
        .set('Authorization', token)
        .field('title', 'Revised drawing');

    const typeChange = await update().field('type', 'Map').expect(400);
    const panoramaChange = await update()
      .field('modifiedFiles[0][id]', String(plan.id))
      .field('modifiedFiles[0][isPanorama]', 'true')
      .expect(400);

    for (const { body } of [typeChange, panoramaChange]) {
      should(body.message).match(/Remove the positions or replace the drawing/);
    }
    should(await TDocument.findOne(doc.id)).match({
      type: 13,
      modifiedDocJson: null,
    });
    should((await TFile.findOne(plan.id)).isPanorama).be.false();
    should((await read(plan)).body.points).match([
      { pointId: point.id, u: 0.2, v: 0.8 },
    ]);
  });
  it('preserves the latest positions and removes only explicitly discarded ones', async () => {
    const a = await newFile('new-plan.jpg', false);
    const b = await newFile('new-section.jpg', false);
    await place(plan).expect(200);
    await place(section).expect(200);
    await submit({
      newFiles: [
        { ...b, replacesFileId: section.id, positionStrategy: 'remove' },
        { ...a, replacesFileId: plan.id, positionStrategy: 'preserve' },
      ],
      deletedFiles: [plan, section],
    });
    await place(plan, 0.3, 0.7).expect(200);
    await api().get(url(a)).expect(404);
    await review().expect(200);
    should((await read(a)).body.points[0]).match({
      pointId: point.id,
      u: 0.3,
      v: 0.7,
    });
    should((await read(b)).body.points).eql([]);
    should(fileService.document.deleteStorage.callCount).equal(2);
  });
  [true, false].forEach((accept) => {
    it(`keeps all 15 initial and 2 later positions on the ${accept ? 'replacement' : 'original'} after review`, async () => {
      const replacement = await newFile('revision.jpg', false);
      const points = await TPoint.createEach(
        Array.from({ length: 17 }, (_, i) => ({
          author: 1,
          cave: 1,
          label: `Station ${i}`,
          underground: true,
        }))
      ).fetch();
      const ids = points.map((p) => p.id);
      const addPositions = (batch) =>
        JPointFilePosition.createEach(
          batch.map((id) => ({
            point: id,
            file: plan.id,
            u: 0.1,
            v: 0.9,
            dateInscription: new Date(),
          }))
        );
      try {
        await place(section).expect(200);
        await addPositions(ids.slice(0, 15));
        await submit({
          newFiles: [
            {
              ...replacement,
              replacesFileId: plan.id,
              positionStrategy: 'preserve',
            },
          ],
          deletedFiles: [plan],
        });
        await addPositions(ids.slice(15));
        await review(accept).expect(200);
        const live = accept ? replacement : plan;
        const removed = accept ? plan : replacement;
        should((await read(live)).body.points.map((p) => p.pointId)).eql(
          [...ids].sort((a, b) => a - b)
        );
        should((await read(section)).body.points.length).equal(1);
        should(await TFile.findOne(removed.id)).be.undefined();
        should(fileService.document.deleteStorage.calledOnce).be.true();
        should(fileService.document.deleteStorage.firstCall.args[0].id).equal(
          removed.id
        );
      } finally {
        await JPointFilePosition.destroy({ point: ids });
        await TPoint.destroy({ id: ids });
      }
    }).timeout(15000);
  });
  it('cleans up a completed upload if a sibling fails', async () => {
    const upload = await newFile('temporary.jpg', false);
    const create = sinon.stub(fileService.document, 'create');
    create.onFirstCall().resolves(upload);
    create.onSecondCall().rejects(new Error('Upload failed'));
    await api()
      .put(`/api/v1/documents/${doc.id}`)
      .set('Authorization', token)
      .field('title', 'Revised survey')
      .attach('files', Buffer.from('x'), 'temporary.jpg')
      .attach('files', Buffer.from('y'), 'failed.jpg')
      .expect(500);
    should(await TFile.findOne(upload.id)).be.undefined();
    should((await TDocument.findOne(doc.id)).modifiedDocJson).be.null();
    await read(plan);
  });
  it('leaves a proposal pending if a late marker needs a decision, then safely rejects it', async () => {
    await submit({ deletedFiles: [plan] });
    await place(plan).expect(200);
    await api()
      .put(`/api/v1/documents/${doc.id}/validate`)
      .set('Authorization', moderator)
      .expect(409);
    await review().expect(207);
    should((await TDocument.findOne(doc.id)).modifiedDocJson).be.ok();
    await review(false).expect(200);
    should((await read(plan)).body.points.length).equal(1);
    should(fileService.document.deleteStorage.called).equal(false);
  });
  it('keeps positions on rename and rolls back a failed removal', async () => {
    await place(plan).expect(200);
    await submit({ modifiedFiles: [{ id: plan.id, fileName: 'renamed.jpg' }] });
    await review().expect(200);
    should((await TFile.findOne(plan.id)).fileName).equal('renamed.jpg');
    await submit({
      deletedFiles: [{ id: plan.id, positionStrategy: 'remove' }, section],
    });
    const stub = sinon.stub(fileService.document, 'deleteRecord').callThrough();
    stub.onSecondCall().rejects(new Error('Rollback test'));
    await review().expect(207);
    should((await read(plan)).body.points.length).equal(1);
    should(fileService.document.deleteStorage.called).equal(false);
  });
  it('pairs multipart uploads by index even when the second upload finishes first', async () => {
    await place(plan).expect(200);
    await place(section).expect(200);
    let release;
    const secondDone = new Promise((resolve) => {
      release = resolve;
    });
    sinon.stub(fileService.document, 'create').callsFake(async (file) => {
      if (file.originalname === 'a.svg') await secondDone;
      const row = await newFile(file.originalname, false, { fileFormat: 103 });
      release();
      return row;
    });
    await api()
      .put(`/api/v1/documents/${doc.id}`)
      .set('Authorization', token)
      .field('title', 'Revised drawing')
      .field('deletedFiles[0][id]', String(plan.id))
      .field('deletedFiles[1][id]', String(section.id))
      .field('newFilesMetadata[0][replacesFileId]', String(plan.id))
      .field('newFilesMetadata[1][replacesFileId]', String(section.id))
      .field('newFilesMetadata[0][positionStrategy]', 'preserve')
      .field('newFilesMetadata[1][positionStrategy]', 'remove')
      .attach('files', Buffer.from('<svg/>'), 'a.svg')
      .attach('files', Buffer.from('<svg/>'), 'b.svg')
      .expect(200);
    const pending = await api()
      .get(`/api/v1/documents/${doc.id}?requireUpdate=true`)
      .set('Authorization', moderator)
      .expect(200);
    should(pending.body.newFiles).match([
      {
        fileName: 'a.svg',
        replacesFileId: plan.id,
        positionStrategy: 'preserve',
      },
      {
        fileName: 'b.svg',
        replacesFileId: section.id,
        positionStrategy: 'remove',
      },
    ]);
    await review().expect(200);
    should((await read(pending.body.newFiles[0])).body.points.length).equal(1);
    should((await read(pending.body.newFiles[1])).body.points.length).equal(0);
  });
  it('accepts a replacement when PostgreSQL pads its registered extension', async () => {
    const format = await TFileFormat.findOne(103);
    await TFileFormat.updateOne(103).set({
      extension: format.extension.padEnd(12),
    });
    try {
      const replacement = await newFile('revision.svg', false, {
        fileFormat: 103,
      });
      sinon.stub(fileService.document, 'create').resolves(replacement);
      await api()
        .put(`/api/v1/documents/${doc.id}`)
        .set('Authorization', token)
        .field('title', 'Replacement')
        .field('deletedFiles[0][id]', String(section.id))
        .field('newFilesMetadata[0][replacesFileId]', String(section.id))
        .field('newFilesMetadata[0][positionStrategy]', 'preserve')
        .attach('files', Buffer.from('<svg/>'), 'revision.SVG')
        .expect(200);
    } finally {
      await TFileFormat.updateOne(103).set({ extension: format.extension });
    }
  });
  it('requires a decision for hidden positions and rejects duplicate or incompatible pairings', async () => {
    await place(plan).expect(200);
    await TPoint.updateOne(point.id).set({ isDeleted: true });
    const remove = () =>
      api()
        .put(`/api/v1/documents/${doc.id}`)
        .set('Authorization', token)
        .field('title', 'Remove plan')
        .field('deletedFiles[0][id]', String(plan.id));
    const refusal = await remove().expect(400);
    should(refusal.body).match({
      code: 'POSITION_STRATEGY_REQUIRED',
      metadata: { fileId: plan.id },
    });
    should(refusal.body.metadata).have.only.keys('fileId');
    await remove().field('deletedFiles[1][id]', String(plan.id)).expect(400);
    await remove()
      .field('newFilesMetadata[0][replacesFileId]', String(plan.id))
      .field('newFilesMetadata[0][positionStrategy]', 'preserve')
      .attach('files', Buffer.from('%PDF'), 'incompatible.pdf')
      .expect(400);
    await remove()
      .field('deletedFiles[0][positionStrategy]', 'remove')
      .expect(200);
    await review().expect(200);
    should(await JPointFilePosition.count({ point: point.id })).equal(0);
  });
  it('rechecks positions committed while approval waits for the file lock', async () => {
    await submit({ deletedFiles: [plan] });
    let approval;
    await sails.getDatastore().transaction(async (db) => {
      await sails
        .sendNativeQuery('SELECT id FROM t_file WHERE id=$1 FOR UPDATE', [
          plan.id,
        ])
        .usingConnection(db);
      approval = review().then((res) => res);
      await waitForLockWait();
      await JPointFilePosition.create({
        file: plan.id,
        point: point.id,
        u: 0.25,
        v: 0.75,
        dateInscription: new Date(),
      }).usingConnection(db);
    });
    const result = await approval;
    should(result.status).equal(207);
    should(result.body[0].reason).match(/preserve or remove/);
    should(result.body[0]).match({
      code: 'POSITION_STRATEGY_REQUIRED',
      metadata: { fileId: plan.id },
    });
    should((await read(plan)).body.points.length).equal(1);
  }).timeout(15000);
  it('rolls back both inserts when position storage fails', async () => {
    // eslint-disable-next-line global-require
    const drawing = require('../../../../api/services/DrawingService');
    sinon
      .stub(drawing, 'upsert')
      .rejects(new Error('Position insertion failed'));
    await api()
      .post('/api/v1/points')
      .set('Authorization', token)
      .send({
        label: 'Rollback P25',
        underground: true,
        networkId: 1,
        initialPosition: { fileId: plan.id, u: 0, v: 1 },
      })
      .expect(500);
    should(await TPoint.count({ label: 'Rollback P25' })).equal(0);
  });
});
