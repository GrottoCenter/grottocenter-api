const { isDeepStrictEqual } = require('node:util');
const CommonService = require('./CommonService');
const DrawingService = require('./DrawingService');
const parseId = require('../utils/parseId');
const { DOCUMENT_TYPE_IDS } = require('../../config/constants/document');

const decision = 'Choose preserve or remove for this drawing before approval.';
const invalid = 'Invalid drawing replacement or position strategy.';
const fail = (message, fileId) => {
  throw Object.assign(new Error(message), {
    code: 'E_DRAWING_REVIEW',
    ...(fileId && {
      decision: { code: 'POSITION_STRATEGY_REQUIRED', metadata: { fileId } },
    }),
  });
};

function pairings(added, modified, deleted) {
  const changes = [...modified, ...deleted];
  const ids = new Set(changes.map((f) => f.id));
  if (ids.size !== changes.length) fail(invalid);
  const deletedIds = new Set(deleted.map((f) => f.id));
  const pairs = new Map();
  for (const file of added.filter(
    (f) => f.replacesFileId !== undefined || f.positionStrategy !== undefined
  )) {
    const { replacesFileId: id, positionStrategy: strategy } = file;
    if (
      !deletedIds.has(id) ||
      pairs.has(id) ||
      (strategy !== undefined && !['preserve', 'remove'].includes(strategy))
    )
      fail(invalid);
    pairs.set(id, file);
  }
  for (const f of deleted)
    if (
      f.positionStrategy !== undefined &&
      (f.positionStrategy !== 'remove' || pairs.has(f.id))
    )
      fail(invalid);
  return pairs;
}

async function check({ documentId, type, added, modified, deleted, db }) {
  const pairs = pairings(added, modified, deleted);
  const isDrawing = type === DOCUMENT_TYPE_IDS.TOPOGRAPHIC_DRAWING;
  if (isDrawing && !modified.length && !deleted.length && !added.length)
    return pairs;
  const on = (q) => (db ? q.usingConnection(db) : q);
  const files = await on(
    TFile.find({ document: documentId }).populate('fileFormat')
  );
  const byId = new Map(files.map((f) => [f.id, f]));
  if (db) {
    const newIds = new Set(added.map((f) => f.id));
    if (
      newIds.size !== added.length ||
      added.some((f) => byId.get(f.id)?.isValidated !== false)
    )
      fail(invalid);
  }
  if ([...modified, ...deleted].some((f) => !byId.get(f.id)?.isValidated))
    fail(invalid);
  // Check for existence only, including hidden positions. A drawing can
  // have thousands of them and none of their point data is needed here.
  const annotated = files.length
    ? (
        await CommonService.query(
          'SELECT DISTINCT id_file FROM j_point_file_position WHERE id_file = ANY($1::int[]) ORDER BY id_file',
          [files.map((f) => f.id)],
          db
        )
      ).rows.map((row) => row.id_file)
    : [];
  for (const [id, replacement] of pairs) {
    const target = db ? byId.get(replacement.id) : replacement;
    if (
      replacement.positionStrategy === 'preserve' &&
      (!isDrawing ||
        !DrawingService.compatible(byId.get(id)) ||
        !DrawingService.compatible(target))
    )
      fail(invalid);
  }
  const removed = new Map(deleted.map((f) => [f.id, f]));
  for (const id of annotated) {
    if (removed.has(id)) {
      if (!pairs.get(id)?.positionStrategy && !removed.get(id).positionStrategy)
        fail(decision, id);
    } else if (
      !isDrawing ||
      modified.some((f) => f.id === id && f.isPanorama === true)
    ) {
      fail(
        'Remove the positions or replace the drawing before changing its type or panorama flag.'
      );
    }
  }
  return pairs;
}

// Validate upload indexes before writing any file. The stored proposal keeps
// the decision and pairing only. Positions are read again under lock at review.
async function prepare(
  documentId,
  type,
  uploads,
  metadata,
  panoramas,
  modified,
  deleted
) {
  try {
    // Production pads t_file_format.extension to 12 characters (#1955).
    const preserve = uploads.some(
      (_, i) => metadata?.[i]?.positionStrategy === 'preserve'
    );
    const formats = preserve
      ? await TFileFormat.find().select(['extension', 'mimeType'])
      : [];
    const byExtension = new Map(
      formats.map((f) => [f.extension?.trim().toLowerCase(), f])
    );
    const added = uploads.map((file, i) => {
      const { replacesFileId, positionStrategy } = metadata?.[i] ?? {};
      return {
        fileFormat: byExtension.get(
          file.originalname.split('.').pop().toLowerCase()
        ),
        isPanorama: panoramas[i],
        ...(replacesFileId !== undefined && {
          replacesFileId: parseId(replacesFileId),
        }),
        ...(positionStrategy !== undefined && { positionStrategy }),
      };
    });
    await check({ documentId, type, added, modified, deleted });
    return {
      metadata: added.map(({ replacesFileId, positionStrategy }) => ({
        ...(replacesFileId !== undefined && { replacesFileId }),
        ...(positionStrategy !== undefined && { positionStrategy }),
      })),
    };
  } catch (err) {
    if (err.code === 'E_DRAWING_REVIEW')
      return { error: err.message, ...err.decision };
    throw err;
  }
}

async function lockProposal(document, db) {
  await CommonService.query(
    'SELECT id FROM t_document WHERE id=$1 FOR UPDATE',
    [document.id],
    db
  );
  const current = await TDocument.findOne(document.id).usingConnection(db);
  if (
    !current ||
    current.isDeleted ||
    !isDeepStrictEqual(current.modifiedDocJson, document.modifiedDocJson)
  )
    fail('Document changed during review. Reload the proposal.');
}

async function apply(document, type, db) {
  const {
    newFiles: added = [],
    modifiedFiles: modified = [],
    deletedFiles: deleted = [],
  } = document.modifiedDocJson;
  await CommonService.query(
    'SELECT id FROM t_file WHERE id_document=$1 ORDER BY id FOR UPDATE',
    [document.id],
    db
  );
  const pairs = await check({
    documentId: document.id,
    type,
    added,
    modified,
    deleted,
    db,
  });
  for (const [source, target] of pairs) {
    if (target.positionStrategy === 'preserve') {
      // eslint-disable-next-line no-await-in-loop
      await JPointFilePosition.update({ file: source })
        .set({ file: target.id })
        .usingConnection(db);
    }
  }
}
module.exports = { prepare, lockProposal, apply };
