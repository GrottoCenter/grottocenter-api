\c grottoce;

CREATE TABLE IF NOT EXISTS t_personal_marker (
  id_caver INTEGER NOT NULL REFERENCES t_caver(id) ON DELETE CASCADE,
  id UUID NOT NULL,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  PRIMARY KEY (id_caver, id),
  CHECK (
    (deleted_at IS NULL AND latitude IS NOT NULL AND longitude IS NOT NULL
      AND latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
    OR (deleted_at IS NOT NULL AND latitude IS NULL AND longitude IS NULL)
  )
);

ALTER TABLE t_personal_marker OWNER TO gc_owner;
GRANT SELECT, INSERT, UPDATE ON t_personal_marker TO gc_app;

CREATE INDEX IF NOT EXISTS t_personal_marker_active_idx
  ON t_personal_marker (id_caver, created_at, id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS t_personal_marker_deleted_idx
  ON t_personal_marker (deleted_at) WHERE deleted_at IS NOT NULL;

CREATE OR REPLACE FUNCTION personal_marker_purge_tombstones() RETURNS void
LANGUAGE sql AS $$
  DELETE FROM public.t_personal_marker
  WHERE deleted_at < now() - interval '30 days';
$$;
ALTER FUNCTION personal_marker_purge_tombstones() OWNER TO gc_owner;
REVOKE ALL ON FUNCTION personal_marker_purge_tombstones() FROM PUBLIC;
