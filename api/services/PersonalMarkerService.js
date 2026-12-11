const ACTIVE_MARKER_LIMIT = 1000;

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
      // Serialize this account's PUT and DELETE requests. Read the markers
      // after acquiring the lock so the count includes earlier writes.
      const { rows: accounts } = await CommonService.query(
        'SELECT id FROM t_caver WHERE id = $1 FOR NO KEY UPDATE',
        [owner],
        db
      );
      if (!accounts.length) return { unauthorized: true };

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
         WHERE (SELECT count(*) FROM t_personal_marker
                WHERE id_caver = $1 AND deleted_at IS NULL) < $5
         RETURNING id, latitude, longitude`,
        [owner, id, latitude, longitude, ACTIVE_MARKER_LIMIT],
        db
      );
      if (!marker) return { conflict: 'E_PERSONAL_MARKER_LIMIT' };
      return { marker, created: true };
    });
  },

  async remove(owner, id) {
    await CommonService.query(
      `INSERT INTO t_personal_marker (id_caver, id, deleted_at)
       SELECT id, $2, now() FROM t_caver WHERE id = $1 FOR NO KEY UPDATE
       ON CONFLICT (id_caver, id) DO UPDATE
       SET deleted_at = EXCLUDED.deleted_at, latitude = NULL, longitude = NULL
       WHERE t_personal_marker.deleted_at IS NULL`,
      [owner, id]
    );
  },
};
