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
    const { rows: inserted } = await CommonService.query(
      `INSERT INTO t_personal_marker (id_caver, id, latitude, longitude)
       SELECT id, $2, $3, $4 FROM t_caver WHERE id = $1 FOR KEY SHARE
       ON CONFLICT (id_caver, id) DO NOTHING
       RETURNING id, latitude, longitude`,
      [owner, id, latitude, longitude]
    );
    if (inserted.length) return { marker: inserted[0], created: true };

    // At Read Committed, an INSERT that lost the race can only see the
    // winning row in a new statement.
    const {
      rows: [existing],
    } = await CommonService.query(
      `SELECT id, latitude, longitude, deleted_at
       FROM t_personal_marker WHERE id_caver = $1 AND id = $2`,
      [owner, id]
    );
    if (!existing) return { unauthorized: true };
    if (existing.deleted_at) return { conflict: 'E_PERSONAL_MARKER_DELETED' };
    if (existing.latitude !== latitude || existing.longitude !== longitude) {
      return { conflict: 'E_PERSONAL_MARKER_UUID_CONFLICT' };
    }
    return { marker: { id: existing.id, latitude, longitude }, created: false };
  },

  async remove(owner, id) {
    await CommonService.query(
      `UPDATE t_personal_marker
       SET deleted_at = now(), latitude = NULL, longitude = NULL
       WHERE id_caver = $1 AND id = $2 AND deleted_at IS NULL`,
      [owner, id]
    );
  },
};
