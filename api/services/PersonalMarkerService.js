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
        rows: [limits],
      } = await CommonService.query(
        `SELECT count(*) >= $2 AS record_limit_reached,
                count(*) FILTER (WHERE deleted_at IS NULL) >= $3 AS active_limit_reached
         FROM t_personal_marker WHERE id_caver = $1`,
        [owner, TOTAL_MARKER_LIMIT, ACTIVE_MARKER_LIMIT],
        db
      );
      if (limits.record_limit_reached)
        return { conflict: 'E_PERSONAL_MARKER_RECORD_LIMIT' };
      if (limits.active_limit_reached)
        return { conflict: 'E_PERSONAL_MARKER_LIMIT' };

      const {
        rows: [marker],
      } = await CommonService.query(
        `INSERT INTO t_personal_marker (id_caver, id, latitude, longitude)
         VALUES ($1, $2, $3, $4)
         RETURNING id, latitude, longitude`,
        [owner, id, latitude, longitude],
        db
      );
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
