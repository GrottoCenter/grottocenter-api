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
