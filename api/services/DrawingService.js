const Association = require('./PointAssociationService');
const CommonService = require('./CommonService');
const isValidId = require('../utils/isValidId');
const DocumentValidationService = require('./DocumentValidationService');

const on = (q, db) => (db ? q.usingConnection(db) : q);
const formats = new Set(['image/svg+xml', 'image/png', 'image/jpeg']);
const compatible = (file) =>
  !file.isPanorama && formats.has(file.fileFormat?.mimeType?.trim());
const validPosition = ({ u, v, pageNumber = 1 }) =>
  pageNumber === 1 &&
  [u, v].every((n) => Number.isFinite(n) && n >= 0 && n <= 1);

// Only the published document fields define the scope. A pending modification
// keeps the last accepted drawing available, including legacy history rows.
async function scopes(ids, db) {
  const result = new Map();
  if (!ids.length) return result;
  const files = (
    await on(
      TFile.find({ id: ids, isValidated: true }).populate('fileFormat'),
      db
    )
  ).filter(compatible);
  if (!files.length) return result;
  const docs = await on(
    TDocument.find({
      where: {
        id: files.map((f) => f.document),
        type: 13,
        isDeleted: false,
        redirectTo: null,
      },
      select: [
        'id',
        'cave',
        'isValidated',
        'dateValidation',
        'modifiedDocJson',
      ],
    }),
    db
  );
  await DocumentValidationService.setStatuses(docs, db);
  const published = docs.filter((d) =>
    ['validated', 'modificationPending'].includes(d.validationStatus)
  );
  if (!published.length) return result;
  const members = new Map(
    published.map((d) => [d.id, new Set(d.cave ? [d.cave] : [])])
  );
  const { rows } = await CommonService.query(
    `SELECT l.id_document, e.id_cave FROM j_document_entrance l
 JOIN t_entrance e ON e.id=l.id_entrance
 WHERE l.id_document = ANY($1::int[]) AND NOT e.is_deleted AND e.redirect_to IS NULL`,
    [[...members.keys()]],
    db
  );
  for (const row of rows) members.get(row.id_document).add(row.id_cave);
  const targets = await Association.byCave(
    [...members.values()].flatMap((set) => [...set]),
    db
  );
  for (const file of files) {
    const caves = members.get(file.document);
    if (caves)
      result.set(file.id, {
        document: file.document,
        targets: new Map(
          [...caves]
            .filter((id) => targets.has(id))
            .map((id) => [id, targets.get(id)])
        ),
      });
  }
  return result;
}

async function visibleMarkers(files) {
  const scope = await scopes(files);
  if (!scope.size) return { scope, markers: [] };
  const { rows } = await CommonService.query(
    `SELECT pos.id_file AS file, pos.u,pos.v,p.id AS "pointId",p.id_cave AS cave,p.label
 FROM j_point_file_position pos JOIN t_point p ON p.id=pos.id_point
 WHERE pos.id_file = ANY($1::int[]) AND pos.page_number=1 AND p.is_underground AND NOT p.is_deleted
 ORDER BY p.id`,
    [[...scope.keys()]]
  );
  return {
    scope,
    markers: rows.filter((m) => scope.get(m.file).targets.has(m.cave)),
  };
}

async function setCounts(files) {
  const ids = [...new Set(files.map((f) => f?.id).filter(isValidId))];
  if (!ids.length) return;
  // Aggregate in PostgreSQL so a document list never loads every marker.
  const scope = await scopes(ids);
  const fileIds = [];
  const caveIds = [];
  for (const [id, drawing] of scope) {
    for (const cave of drawing.targets.keys()) {
      fileIds.push(id);
      caveIds.push(cave);
    }
  }
  if (!fileIds.length) return;
  const { rows } = await CommonService.query(
    `SELECT pos.id_file, count(*)::int AS total
    FROM unnest($1::int[], $2::int[]) AS eligible(file_id,cave_id)
    JOIN j_point_file_position pos ON pos.id_file=eligible.file_id AND pos.page_number=1
    JOIN t_point p ON p.id=pos.id_point AND p.id_cave=eligible.cave_id
    WHERE p.is_underground AND NOT p.is_deleted
    GROUP BY pos.id_file`,
    [fileIds, caveIds]
  );
  const counts = new Map(rows.map((row) => [row.id_file, row.total]));
  for (const f of files)
    if (f && typeof f === 'object')
      Object.assign(f, { pointCount: counts.get(f.id) ?? 0 });
}

async function read(fileId) {
  const { scope, markers } = await visibleMarkers([fileId]);
  const drawing = scope.get(fileId);
  if (!drawing) return null;
  const counts = new Map();
  if (markers.length) {
    const { rows } = await CommonService.query(
      `SELECT id_point,count(*)::int AS total FROM t_document
 WHERE id_point=ANY($1::int[]) AND NOT is_deleted GROUP BY id_point`,
      [markers.map((m) => m.pointId)]
    );
    for (const row of rows) counts.set(row.id_point, row.total);
  }
  const targets = [...drawing.targets.values()];
  return {
    fileId,
    pageNumber: 1,
    entrances: targets
      .map((t) => t.entrance)
      .filter(Boolean)
      .sort((a, b) => a.id - b.id),
    networks: targets
      .map((t) => t.network)
      .filter(Boolean)
      .sort((a, b) => a.id - b.id),
    points: markers.map(({ pointId, cave, label, u, v }) => {
      const t = drawing.targets.get(cave);
      return {
        pointId,
        label,
        u,
        v,
        entranceId: t.entrance?.id ?? null,
        networkId: t.network?.id ?? null,
        documentCount: counts.get(pointId) ?? 0,
      };
    }),
  };
}

async function positions(pointId) {
  const point = await TPoint.findOne(pointId);
  if (!point?.underground || !point.cave) return [];
  const rows = await JPointFilePosition.find({ point: pointId });
  const scope = await scopes(rows.map((p) => p.file));
  return rows
    .filter((p) => scope.get(p.file)?.targets.has(point.cave))
    .map((p) => ({ ...p, document: scope.get(p.file).document }))
    .sort(
      (a, b) =>
        a.document - b.document ||
        a.file - b.file ||
        a.pageNumber - b.pageNumber
    );
}

// Lock the document before its files, just like validation. A replacement
// either sees this write or commits first and makes the old file ineligible.
async function check(point, fileId, db) {
  if (!isValidId(fileId)) return { error: 'Invalid fileId.' };
  if (!point.underground || !point.cave)
    return { error: 'A drawing requires an associated underground point.' };
  const file = await TFile.findOne(fileId).usingConnection(db);
  if (!file) return { notFound: true };
  await CommonService.query(
    'SELECT id FROM t_document WHERE id=$1 FOR SHARE',
    [file.document],
    db
  );
  await CommonService.query(
    'SELECT id FROM t_file WHERE id=$1 FOR UPDATE',
    [fileId],
    db
  );
  const drawing = (await scopes([fileId], db)).get(fileId);
  if (!drawing || drawing.document !== file.document) return { notFound: true };
  if (!drawing.targets.has(point.cave))
    return { error: 'Point outside the drawing scope.' };
  return { document: drawing.document };
}

async function upsert(pointId, fileId, { u, v }, db) {
  await CommonService.query(
    `INSERT INTO j_point_file_position(id_point,id_file,page_number,u,v,date_inscription)
 VALUES ($1,$2,1,$3,$4,now()) ON CONFLICT (id_point,id_file,page_number)
 DO UPDATE SET u=EXCLUDED.u,v=EXCLUDED.v,date_reviewed=now()
 WHERE (j_point_file_position.u,j_point_file_position.v) IS DISTINCT FROM (EXCLUDED.u,EXCLUDED.v)`,
    [pointId, fileId, u, v],
    db
  );
  return JPointFilePosition.findOne({
    point: pointId,
    file: fileId,
    pageNumber: 1,
  }).usingConnection(db);
}

async function write(pointId, fileId, position) {
  if (position !== null && !validPosition(position))
    return { error: 'Expected page 1 and finite u and v between 0 and 1.' };
  return sails.getDatastore().transaction(async (db) => {
    await CommonService.query(
      'SELECT id FROM t_point WHERE id=$1 FOR SHARE',
      [pointId],
      db
    );
    const point = await TPoint.findOne({
      id: pointId,
      isDeleted: false,
    }).usingConnection(db);
    if (!point) return { notFound: true };
    const checked = await check(point, fileId, db);
    if (!checked.document) return checked;
    if (position === null) {
      const removed = await JPointFilePosition.destroyOne({
        point: pointId,
        file: fileId,
        pageNumber: 1,
      }).usingConnection(db);
      return { notFound: !removed };
    }
    const row = await upsert(pointId, fileId, position, db);
    return { position: { ...row, document: checked.document } };
  });
}
module.exports = {
  validPosition,
  compatible,
  positions,
  setCounts,
  read,
  check,
  upsert,
  write,
};
