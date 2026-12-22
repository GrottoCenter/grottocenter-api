\c grottoce;

-- Apply before deploying the API. Keep the legacy table through cutover.
-- Check it is empty after stopping old writes. No unambiguous file mapping exists.
CREATE TABLE IF NOT EXISTS j_point_file_position (
  id serial PRIMARY KEY,
  id_point integer NOT NULL REFERENCES t_point(id),
  id_file integer NOT NULL REFERENCES t_file(id),
  page_number integer NOT NULL DEFAULT 1 CHECK (page_number = 1),
  u double precision NOT NULL CHECK (u BETWEEN 0 AND 1),
  v double precision NOT NULL CHECK (v BETWEEN 0 AND 1),
  date_inscription timestamp NOT NULL DEFAULT now(),
  date_reviewed timestamp
);
ALTER TABLE j_point_file_position OWNER TO gc_owner;
CREATE UNIQUE INDEX IF NOT EXISTS uq_point_file_page ON j_point_file_position (id_point, id_file, page_number);
CREATE INDEX IF NOT EXISTS idx_file_page_points ON j_point_file_position (id_file, page_number);
GRANT SELECT, INSERT, UPDATE, DELETE ON j_point_file_position TO gc_app;
GRANT USAGE, SELECT ON SEQUENCE j_point_file_position_id_seq TO gc_app;
GRANT SELECT ON j_point_file_position TO gc_readonly;
