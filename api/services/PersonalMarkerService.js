const ACTIVE_MARKER_LIMIT = 1000;
const TOTAL_MARKER_LIMIT = 5000;

const lockAccount = async (owner, db) => {
  // Serialize PUT and DELETE for this account. Count markers in a separate
  // statement after locking so the count includes earlier writes.
  const { rows } = await CommonService.query(
    'SELECT id FROM t_caver WHERE id = $1 FOR NO KEY UPDATE',
    [owner],
    db
  );
  return rows.length > 0;
};

module.exports = {
  async list(owner) {
    const { rows } = await CommonService.query(
      `SELECT id, latitude, longitude
       FROM t_personal_marker
       WHERE id_caver = $1 AND deleted_at IS NULL
       ORDER BY created_at, id`,
      [owner]
    );
    return rows;
  },

  async put(owner, id, { latitude, longitude }) {
    return sails.getDatastore().transaction(async (db) => {
      if (!(await lockAccount(owner, db))) return { unauthorized: true };

      const {
        rows: [existing],
      } = await CommonService.query(
        `SELECT id, latitude, longitude, deleted_at
         FROM t_personal_marker WHERE id_caver = $1 AND id = $2`,
        [owner, id],
        db
      );
      if (existing) {
        if (existing.deleted_at)
          return { conflict: 'E_PERSONAL_MARKER_DELETED' };
        if (
          existing.latitude !== latitude ||
          existing.longitude !== longitude
        ) {
          return { conflict: 'E_PERSONAL_MARKER_UUID_CONFLICT' };
        }
        return {
          marker: { id: existing.id, latitude, longitude },
          created: false,
        };
      }

      const {
        rows: [marker],
      } = await CommonService.query(
        `INSERT INTO t_personal_marker (id_caver, id, latitude, longitude)
         SELECT $1, $2, $3, $4
         WHERE (SELECT count(*) FILTER (WHERE deleted_at IS NULL) < $5
                       AND count(*) < $6
                FROM t_personal_marker WHERE id_caver = $1)
         RETURNING id, latitude, longitude`,
        [
          owner,
          id,
          latitude,
          longitude,
          ACTIVE_MARKER_LIMIT,
          TOTAL_MARKER_LIMIT,
        ],
        db
      );
      if (!marker) return { conflict: 'E_PERSONAL_MARKER_LIMIT' };
      return { marker, created: true };
    });
  },

  async remove(owner, id) {
    return sails.getDatastore().transaction(async (db) => {
      if (!(await lockAccount(owner, db))) return { unauthorized: true };

      const {
        rows: [existing],
      } = await CommonService.query(
        'SELECT deleted_at FROM t_personal_marker WHERE id_caver = $1 AND id = $2',
        [owner, id],
        db
      );
      if (existing) {
        if (!existing.deleted_at) {
          await CommonService.query(
            `UPDATE t_personal_marker
             SET deleted_at = now(), latitude = NULL, longitude = NULL
             WHERE id_caver = $1 AND id = $2`,
            [owner, id],
            db
          );
        }
        return { recorded: true };
      }

      const { rowCount } = await CommonService.query(
        `INSERT INTO t_personal_marker (id_caver, id, deleted_at)
         SELECT $1, $2, now()
         WHERE (SELECT count(*) FROM t_personal_marker WHERE id_caver = $1) < $3`,
        [owner, id, TOTAL_MARKER_LIMIT],
        db
      );
      return { recorded: rowCount > 0 };
    });
  },
};
