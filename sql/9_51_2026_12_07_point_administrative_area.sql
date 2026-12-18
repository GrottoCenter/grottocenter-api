\c grottoce;

-- =============================================================================
-- #1961: administrative area of a point, and permanent deletion of a point
-- =============================================================================
--
-- 1. The country, region, department/county and municipality/city of a point,
--    resolved from its own coordinates by the reverse-geocoding enrichment
--    queue, as for entrances (t_entrance.id_country/region/county/city/
--    iso_3166_2). All nullable: a point without coordinates, or whose
--    coordinates were just changed and not geocoded again yet, has none.
--
-- 2. The history tables keep their rows when a point is permanently deleted,
--    as they do for caves and entrances
--    (sql/1_2026_05_05_drop_history_parent_fk.sql): their foreign keys to
--    t_point would otherwise block the deletion of a point that ever had a
--    description, a name, a rigging or a history.
--
-- Additive: apply this file by hand BEFORE deploying the API that reads the
-- new columns (Waterline selects every column a model declares). The API still
-- running ignores them. Idempotent.
--
-- The existing points start without an area. Once the API is deployed, run
--   node scripts/backfill-point-administrative-area.js --dry-run   (count)
--   node scripts/backfill-point-administrative-area.js             (enqueue)
-- where the production environment variables are set: it queues one
-- reverse-geocoding job per point with coordinates and no area, which the
-- API's worker takes one at a time. Idempotent; run it again to retry the
-- points Nominatim did not answer.
-- =============================================================================

ALTER TABLE t_point ADD COLUMN IF NOT EXISTS id_country bpchar(2) NULL;
ALTER TABLE t_point ADD COLUMN IF NOT EXISTS region varchar(100) NULL;
ALTER TABLE t_point ADD COLUMN IF NOT EXISTS county varchar(100) NULL;
ALTER TABLE t_point ADD COLUMN IF NOT EXISTS city varchar(100) NULL;
ALTER TABLE t_point ADD COLUMN IF NOT EXISTS iso_3166_2 varchar(10) NULL;

ALTER TABLE t_point DROP CONSTRAINT IF EXISTS t_point_t_country_fk;
ALTER TABLE t_point ADD CONSTRAINT t_point_t_country_fk
  FOREIGN KEY (id_country) REFERENCES t_country(iso);

-- The country filter of GET /api/v1/points. The other levels are compared
-- case-insensitively on a table small enough not to need an index.
CREATE INDEX IF NOT EXISTS idx_t_point_id_country
  ON t_point (id_country)
  WHERE id_country IS NOT NULL;

ALTER TABLE h_description DROP CONSTRAINT IF EXISTS h_description_t_point_fk;
ALTER TABLE h_name DROP CONSTRAINT IF EXISTS h_name_t_point_fk;
ALTER TABLE h_rigging DROP CONSTRAINT IF EXISTS h_rigging_t_point_fk;
ALTER TABLE h_history DROP CONSTRAINT IF EXISTS h_history_t_point_fk;
