const { query } = require('./CommonService');
const NameService = require('./NameService');

const GOAL = 'goal';
const EXPLORED = 'explored';
const NOT_FOUND = 'notFound';
const CONFLICT = 'conflict';
const OK = 'ok';

// A caver merge and an entrance merge can move the same junction row.
// Serialize permanent lifecycle operations before taking any parent locks.
// Status mutations only lock the rows they reference.
const lockLifecycle = (db) =>
  query(
    "SELECT pg_advisory_xact_lock(hashtext('entrance_practice'), 0)",
    [],
    db
  );

const mutate = ({ entranceId, caverId, status, legacy = false }) =>
  sails.getDatastore().transaction(async (db) => {
    // Prevent soft deletion or redirect changes between eligibility and write.
    const { rows: entrances } = await query(
      `SELECT id FROM t_entrance
       WHERE id = $1 AND NOT is_deleted AND redirect_to IS NULL
       FOR SHARE`,
      [entranceId],
      db
    );
    if (!entrances.length) return { result: NOT_FOUND, entity: 'Entrance' };

    // Prevent permanent deletion or merge of the caver during the mutation.
    const { rows: cavers } = await query(
      'SELECT id FROM t_caver WHERE id = $1 FOR KEY SHARE',
      [caverId],
      db
    );
    if (!cavers.length) return { result: NOT_FOUND, entity: 'Caver' };

    if (status === null) {
      const { rowCount } = await query(
        `DELETE FROM j_caver_entrance_explorer
         WHERE id_caver = $1 AND id_entrance = $2${legacy ? " AND status = 'explored'" : ''}`,
        [caverId, entranceId],
        db
      );
      return { result: legacy && !rowCount ? NOT_FOUND : OK };
    }

    const { rowCount } = await query(
      `INSERT INTO j_caver_entrance_explorer AS practice (id_caver, id_entrance, status)
       VALUES ($1, $2, $3)
       ON CONFLICT (id_caver, id_entrance) DO UPDATE SET status = EXCLUDED.status
       WHERE practice.status <> EXCLUDED.status`,
      [caverId, entranceId, status],
      db
    );
    return { result: legacy && !rowCount ? CONFLICT : OK };
  });

const listForCaver = async (caverId) => {
  const { rows } = await query(
    `SELECT e.id, e.id_country AS country, e.region, e.county, e.city,
            e.iso_3166_2 AS iso3166, e.latitude, e.longitude,
            e.is_sensitive AS "isSensitive", e.is_deleted AS "isDeleted", p.status
     FROM j_caver_entrance_explorer p
     JOIN t_entrance e ON e.id = p.id_entrance
     WHERE p.id_caver = $1 AND NOT e.is_deleted AND e.redirect_to IS NULL
     ORDER BY e.id`,
    [caverId]
  );
  await NameService.setNames(rows, 'entrance');
  const goalEntrances = [];
  const exploredEntrances = [];
  rows.forEach(({ status, ...entrance }) => {
    (status === GOAL ? goalEntrances : exploredEntrances).push(entrance);
  });
  return { goalEntrances, exploredEntrances };
};

// Called under the lifecycle lock, on the permanent deletion's connection.
// Include links hidden from profiles so that they can survive a restore.
const removeOrTransfer = async (column, sourceId, targetId, db) => {
  if (targetId !== null) {
    const otherColumn = column === 'id_caver' ? 'id_entrance' : 'id_caver';
    await query(
      `INSERT INTO j_caver_entrance_explorer AS practice (${column}, ${otherColumn}, status)
       SELECT $2, ${otherColumn}, status FROM j_caver_entrance_explorer
       WHERE ${column} = $1
       ON CONFLICT (id_caver, id_entrance) DO UPDATE SET status = 'explored'
       WHERE practice.status = 'goal' AND EXCLUDED.status = 'explored'`,
      [sourceId, targetId],
      db
    );
  }
  await query(
    `DELETE FROM j_caver_entrance_explorer WHERE ${column} = $1`,
    [sourceId],
    db
  );
};

module.exports = {
  GOAL,
  EXPLORED,
  NOT_FOUND,
  CONFLICT,
  mutate,
  listForCaver,
  lockLifecycle,
  removeOrTransferCaver: (sourceId, targetId, db) =>
    removeOrTransfer('id_caver', sourceId, targetId, db),
  removeOrTransferEntrance: (sourceId, targetId, db) =>
    removeOrTransfer('id_entrance', sourceId, targetId, db),
};
