const fs = require('fs');
const path = require('path');

const UPDATE_SEQUENCES_QUERY = `
-- See this page to know how to get all the sequences updated: https://wiki.postgresql.org/wiki/Fixing_Sequences

-- t_ tables
SELECT SETVAL('public.t_cave_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_cave;
SELECT SETVAL('public.t_caver_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_caver;
SELECT SETVAL('public.t_comment_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_comment;
SELECT SETVAL('public.t_description_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_description;
SELECT SETVAL('public.t_document_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_document;
SELECT SETVAL('public.t_entrance_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_entrance;
SELECT SETVAL('public.t_file_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_file;
SELECT SETVAL('public.t_grotto_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_grotto;
SELECT SETVAL('public.t_group_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_group;
SELECT SETVAL('public.t_history_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_history;
SELECT SETVAL('public.t_location_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_location;
SELECT SETVAL('public.t_massif_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_massif;
SELECT SETVAL('public.t_name_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_name;
SELECT SETVAL('public.t_notification_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_notification;
SELECT SETVAL('public.t_option_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_option;
SELECT SETVAL('public.t_point_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_point;
SELECT SETVAL('public.t_region_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_region;
SELECT SETVAL('public.t_rigging_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_rigging;
SELECT SETVAL('public.t_conversation_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_conversation;
SELECT SETVAL('public.t_message_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_message;
SELECT SETVAL('public.t_conversation_archive_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_conversation_archive;
SELECT SETVAL('public.t_device_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_device;
SELECT SETVAL('public.t_sensor_configuration_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_sensor_configuration;
SELECT SETVAL('public.t_quantity_kind_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_quantity_kind;
SELECT SETVAL('public.t_unit_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_unit;
SELECT SETVAL('public.t_substance_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_substance;
SELECT SETVAL('public.t_guideline_id_seq', COALESCE(MAX(id), 1) ) FROM public.t_guideline;
`;

const ALTER_MASSIF_COLUMN_GEOG_POLYGON = `
ALTER TABLE public.t_massif ALTER COLUMN geog_polygon TYPE geography USING geog_polygon::geography;
`;

const ALTER_ENTRANCE_COLUMN_POINT_GEOM =
  'ALTER TABLE t_entrance ADD COLUMN point_geom geometry(Point, 4326);';

const CREATE_ENTRANCE_POINT_GEOM_INSERT_TRIGGER = `
CREATE OR REPLACE FUNCTION set_entrance_point_geom() RETURNS trigger AS $$
BEGIN
  IF NEW.longitude IS NOT NULL AND NEW.latitude IS NOT NULL THEN
    NEW.point_geom := ST_SetSRID(ST_MakePoint(NEW.longitude, NEW.latitude), 4326);
  ELSE
    NEW.point_geom := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE TRIGGER set_entrance_point_geom_trigger
  BEFORE INSERT OR UPDATE ON t_entrance
  FOR EACH ROW
  EXECUTE PROCEDURE set_entrance_point_geom();
`;

const POPULATE_ENTRANCE_POINT_GEOM = `
  UPDATE t_entrance
  SET point_geom = ST_SetSRID(ST_MakePoint(longitude, latitude), 4326)
  WHERE longitude IS NOT NULL AND latitude IS NOT NULL AND point_geom IS NULL;
`;

const INDEX_OPTIMIZATION_MIGRATION = `
-- Drop dead indexes
DROP INDEX IF EXISTS idx_t_cave_is_deleted;
DROP INDEX IF EXISTS idx_t_file_validated;
DROP INDEX IF EXISTS idx_t_name_point;
ALTER TABLE t_caver DROP CONSTRAINT IF EXISTS t_caver_login_key;
DROP INDEX IF EXISTS t_caver_idx;
DROP INDEX IF EXISTS idx_j_caver_massif_subscription_caver;
DROP INDEX IF EXISTS idx_j_caver_country_subscription_caver;

-- Production indexes from sql/0_tables.sql
-- (Waterline migrate:drop does not run 0_tables.sql, so these must be
-- created explicitly for the test DB to match production performance.)
CREATE INDEX IF NOT EXISTS t_caver_activation_code_idx ON t_caver USING btree (activation_code);
CREATE INDEX IF NOT EXISTS t_caver_pending_mail_idx ON t_caver(pending_mail);
CREATE INDEX IF NOT EXISTS idx_j_caver_group_caver ON j_caver_group(id_caver);
CREATE INDEX IF NOT EXISTS idx_j_caver_group_group ON j_caver_group(id_group);
CREATE INDEX IF NOT EXISTS idx_j_grotto_caver_caver ON j_grotto_caver(id_caver);
CREATE INDEX IF NOT EXISTS idx_j_grotto_caver_grotto ON j_grotto_caver(id_grotto);
CREATE INDEX IF NOT EXISTS idx_t_cave_author ON t_cave(id_author);
CREATE INDEX IF NOT EXISTS idx_t_cave_redirect_to
  ON t_cave (redirect_to) WHERE redirect_to IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_entrance_geom_gist ON t_entrance USING gist (point_geom);
CREATE INDEX IF NOT EXISTS idx_t_entrance_cave ON t_entrance(id_cave) WHERE id_cave IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_t_entrance_country ON t_entrance(id_country);
CREATE INDEX IF NOT EXISTS idx_t_entrance_featured_file ON t_entrance(id_featured_file) WHERE id_featured_file IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_t_entrance_is_deleted ON t_entrance(is_deleted);
CREATE INDEX IF NOT EXISTS idx_t_location_entrance ON t_location(id_entrance);
CREATE INDEX IF NOT EXISTS idx_t_rigging_entrance ON t_rigging(id_entrance) WHERE id_entrance IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_t_rigging_cave ON t_rigging(id_cave) WHERE id_cave IS NOT NULL;
CREATE INDEX IF NOT EXISTS j_caver_cave_explorer_id_caver_idx ON j_caver_cave_explorer (id_caver);
CREATE INDEX IF NOT EXISTS j_caver_cave_explorer_id_cave_idx ON j_caver_cave_explorer (id_cave);
CREATE INDEX IF NOT EXISTS j_caver_entrance_explorer_id_caver_idx ON j_caver_entrance_explorer (id_caver);
CREATE INDEX IF NOT EXISTS j_caver_entrance_explorer_id_entrance_idx ON j_caver_entrance_explorer (id_entrance);
ALTER TABLE j_caver_entrance_explorer
  ALTER COLUMN status SET DEFAULT 'explored',
  ALTER COLUMN status SET NOT NULL,
  DROP CONSTRAINT IF EXISTS j_caver_entrance_explorer_status_check,
  ADD CONSTRAINT j_caver_entrance_explorer_status_check CHECK (status IN ('goal', 'explored'));
CREATE UNIQUE INDEX IF NOT EXISTS j_caver_entrance_explorer_unique ON j_caver_entrance_explorer (id_entrance, id_caver);
CREATE INDEX IF NOT EXISTS idx_document_id_parent ON t_document(id_parent) WHERE id_parent IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_document_hierarchy ON t_document(id, id_parent);
CREATE INDEX IF NOT EXISTS idx_t_document_type ON t_document(id_type);
CREATE INDEX IF NOT EXISTS idx_t_document_author ON t_document(id_author);
CREATE INDEX IF NOT EXISTS idx_t_document_is_deleted ON t_document(is_deleted);
CREATE INDEX IF NOT EXISTS idx_t_document_point ON t_document (id_point) WHERE id_point IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_j_point_document_position_point_document ON j_point_document_position (id_point, id_document);
CREATE INDEX IF NOT EXISTS idx_j_point_document_position_document ON j_point_document_position (id_document);
CREATE INDEX IF NOT EXISTS idx_t_point_id_country ON t_point (id_country) WHERE id_country IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_t_file_document ON t_file(id_document);
CREATE INDEX IF NOT EXISTS idx_t_history_cave ON t_history(id_cave) WHERE id_cave IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_t_history_entrance ON t_history(id_entrance) WHERE id_entrance IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_t_name_entity_main ON t_name(id_entrance, id_cave, id_massif, id_grotto, is_main) WHERE is_deleted = false;
CREATE INDEX IF NOT EXISTS idx_t_name_grotto ON t_name(id_grotto) WHERE id_grotto IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_t_name_massif ON t_name(id_massif) WHERE id_massif IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_t_name_cave ON t_name(id_cave) WHERE id_cave IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_t_name_entrance ON t_name(id_entrance) WHERE id_entrance IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_j_document_entrance_entrance ON j_document_entrance(id_entrance);
CREATE INDEX IF NOT EXISTS idx_j_document_entrance_document ON j_document_entrance(id_document);
CREATE UNIQUE INDEX IF NOT EXISTS j_document_entrance_unique ON j_document_entrance (id_document, id_entrance);
CREATE INDEX IF NOT EXISTS idx_t_description_document ON t_description(id_document) WHERE id_document IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_t_description_entrance ON t_description(id_entrance) WHERE id_entrance IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_t_description_cave ON t_description(id_cave) WHERE id_cave IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_j_organization_country_grotto ON j_organization_country(id_grotto);
CREATE INDEX IF NOT EXISTS idx_j_organization_country_country ON j_organization_country(id_country);
CREATE INDEX IF NOT EXISTS idx_j_organization_region_grotto ON j_organization_region(id_grotto);
CREATE INDEX IF NOT EXISTS idx_j_organization_region_region ON j_organization_region(id_region);
CREATE INDEX IF NOT EXISTS idx_j_organization_massif_grotto ON j_organization_massif(id_grotto);
CREATE INDEX IF NOT EXISTS idx_j_organization_massif_massif ON j_organization_massif(id_massif);

-- Additional test-specific indexes
CREATE INDEX IF NOT EXISTS idx_t_entrance_geom_public
  ON t_entrance USING gist(point_geom)
  WHERE is_sensitive = false AND is_deleted = false;

CREATE INDEX IF NOT EXISTS idx_t_entrance_iso3166
  ON t_entrance(iso_3166_2) WHERE iso_3166_2 IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_t_last_change_date
  ON t_last_change(date_change DESC);
CREATE INDEX IF NOT EXISTS idx_t_last_change_entity
  ON t_last_change(type_entity, id_entity, type_change, date_change);
CREATE INDEX IF NOT EXISTS idx_t_notification_notified_unread
  ON t_notification(id_notified) WHERE date_read_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_t_notification_date
  ON t_notification(date_inscription);
CREATE INDEX IF NOT EXISTS idx_t_massif_geog
  ON t_massif USING gist(geog_polygon) WHERE is_deleted = false;
CREATE INDEX IF NOT EXISTS idx_t_document_editor
  ON t_document(id_editor) WHERE id_editor IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_t_description_massif
  ON t_description(id_massif) WHERE id_massif IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_t_grotto_coords
  ON t_grotto(latitude, longitude) WHERE is_deleted = false;
CREATE INDEX IF NOT EXISTS idx_j_document_caver_author_caver
  ON j_document_caver_author(id_caver);
CREATE INDEX IF NOT EXISTS idx_j_document_grotto_author_grotto
  ON j_document_grotto_author(id_grotto);
CREATE INDEX IF NOT EXISTS idx_h_description_document
  ON h_description(id_document) WHERE id_document IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_j_participant_caver ON j_participant(id_caver);
CREATE INDEX IF NOT EXISTS idx_t_conversation_archive ON t_conversation_archive(id_conversation, id_caver);
CREATE INDEX IF NOT EXISTS idx_t_message_conversation ON t_message(id_conversation, date_sent DESC);

-- Materialized view indexes (tables in test DB)
CREATE INDEX IF NOT EXISTS idx_v_dq_country
  ON v_data_quality_compute_entrance(id_country);
CREATE INDEX IF NOT EXISTS idx_v_dq_entrance
  ON v_data_quality_compute_entrance(id_entrance);
CREATE INDEX IF NOT EXISTS idx_vdqce_entrance_massif
  ON v_data_quality_compute_entrance(id_entrance, id_massif);
CREATE INDEX IF NOT EXISTS idx_v_country_info_country
  ON v_country_info(id_country);
CREATE INDEX IF NOT EXISTS idx_v_region_info_region
  ON v_region_info(id_region);
CREATE UNIQUE INDEX IF NOT EXISTS idx_v_biblio_id
  ON v_bibliographic_metadata(id_document);
CREATE INDEX IF NOT EXISTS idx_v_biblio_status
  ON v_bibliographic_metadata(metadata_status);
CREATE INDEX IF NOT EXISTS idx_v_biblio_oai_id
  ON v_bibliographic_metadata(oai_identifier);
CREATE INDEX IF NOT EXISTS idx_v_biblio_last_update
  ON v_bibliographic_metadata(last_update);
CREATE INDEX IF NOT EXISTS idx_v_biblio_sets
  ON v_bibliographic_metadata USING gin(list_sets);

-- Substance reference table indexes
CREATE UNIQUE INDEX IF NOT EXISTS t_substance_name_lower_idx ON t_substance (LOWER(name));
CREATE INDEX IF NOT EXISTS t_substance_external_id_idx ON t_substance (external_id);

-- Unit symbol uniqueness (required for symbol-based joins in views)
ALTER TABLE t_unit DROP CONSTRAINT IF EXISTS t_unit_symbol_key;
ALTER TABLE t_unit ADD CONSTRAINT t_unit_symbol_key UNIQUE (symbol);

-- History table indexes
CREATE INDEX IF NOT EXISTS idx_h_document_id_massif ON h_document(id_massif);

-- Job batch indexes
CREATE INDEX IF NOT EXISTS idx_job_batch_initiator ON t_job_batch (id_initiator);
CREATE INDEX IF NOT EXISTS idx_job_batch_status ON t_job_batch (status);

-- Prevent a document from referencing itself as its own parent (mirrors migration
-- 9_20_2026_08_18_document_no_self_parent_constraint.sql).
-- The test DB is always fresh so VALIDATE is safe to run immediately here.
ALTER TABLE t_document
  DROP CONSTRAINT IF EXISTS t_document_no_self_parent;
ALTER TABLE t_document
  ADD CONSTRAINT t_document_no_self_parent CHECK (id <> id_parent) NOT VALID;
ALTER TABLE t_document VALIDATE CONSTRAINT t_document_no_self_parent;
`;

// Convert t_measurement from a regular table (created by Waterline migrate:drop)
// to a partitioned table matching production DDL. Required because PostgreSQL
// PARTITION OF only works with a partitioned parent table, and the PartitionManager
// integration tests need to verify real DDL.
const CONVERT_MEASUREMENT_TO_PARTITIONED = `
DO $$
BEGIN
  -- Only convert if the table is NOT already partitioned
  IF NOT EXISTS (
    SELECT 1 FROM pg_partitioned_table
    WHERE partrelid = 'public.t_measurement'::regclass
  ) THEN
    -- Drop the plain table and recreate as partitioned
    DROP TABLE IF EXISTS t_measurement CASCADE;
    CREATE TABLE t_measurement (
      id SERIAL,
      id_time_series INTEGER NOT NULL,
      value DOUBLE PRECISION NOT NULL,
      value_si DOUBLE PRECISION NOT NULL,
      timestamp TIMESTAMPTZ,
      PRIMARY KEY (id, timestamp)
    ) PARTITION BY RANGE (timestamp);

    CREATE INDEX IF NOT EXISTS idx_measurement_time_series
      ON t_measurement (id_time_series, timestamp);
  END IF;
END $$;
`;

// PartitionManager creates partitions through this function rather than issuing
// PARTITION OF itself, because the API's database role does not own
// t_measurement. Mirrors sql/9_21_2026_09_29_measurement_partition_function.sql,
// minus its REVOKE/GRANT pair: the gc_* roles are cluster-level and the test
// container only ever loads 0_initDatabase.sql, so they do not exist here. The
// test suite therefore exercises the function but not the privilege boundary it
// exists for — that is the dev server's job.
const CREATE_MEASUREMENT_PARTITION_FUNCTION = `
CREATE OR REPLACE FUNCTION gc_ensure_measurement_partition(
  p_name  text,
  p_start date,
  p_end   date
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET timezone = 'UTC'
SET DateStyle = 'ISO, MDY'
AS $fn$
DECLARE
  v_start          timestamptz;
  v_end            timestamptz;
  v_expected_name  text;
  v_expected_bound text;
  v_existing       record;
BEGIN
  IF p_name IS NULL OR p_name !~ '^t_measurement_[0-9]{4}_q[1-4]$' THEN
    RAISE EXCEPTION
      'refusing to create partition %: name must match t_measurement_<year>_q<1-4>',
      p_name
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_start IS NULL OR p_end IS NULL THEN
    RAISE EXCEPTION 'refusing to create partition %: boundaries must not be null', p_name
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_start := p_start::timestamptz;
  v_end := p_end::timestamptz;

  IF v_start <> date_trunc('quarter', v_start) THEN
    RAISE EXCEPTION 'refusing to create partition %: % is not the start of a quarter', p_name, v_start
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_end <> v_start + interval '3 months' THEN
    RAISE EXCEPTION 'refusing to create partition %: [%, %) is not a whole quarter', p_name, v_start, v_end
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_expected_name := format(
    't_measurement_%s_q%s',
    extract(year from v_start)::int,
    extract(quarter from v_start)::int
  );

  IF p_name <> v_expected_name THEN
    RAISE EXCEPTION
      'refusing to create partition %: [%, %) is the range of %',
      p_name, v_start, v_end, v_expected_name
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_expected_bound := format('FOR VALUES FROM (%L) TO (%L)', v_start, v_end);

  SELECT c.relkind,
         c.relispartition,
         i.inhparent,
         pg_get_expr(c.relpartbound, c.oid) AS bound
    INTO v_existing
  FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_inherits i ON i.inhrelid = c.oid
  WHERE n.nspname = 'public'
    AND c.relname = p_name;

  IF FOUND THEN
    IF v_existing.relkind IN ('r', 'p')
      AND v_existing.relispartition
      AND v_existing.inhparent = 'public.t_measurement'::regclass
      AND v_existing.bound = v_expected_bound
    THEN
      RETURN;
    END IF;

    RAISE EXCEPTION
      'refusing to create partition %: public.% already exists and is not that partition (relkind %, bounds %)',
      p_name, p_name, v_existing.relkind, coalesce(v_existing.bound, '<not a partition>')
      USING ERRCODE = 'invalid_object_definition';
  END IF;

  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS public.%I PARTITION OF public.t_measurement '
    'FOR VALUES FROM (%L) TO (%L)',
    p_name, v_start, v_end
  );
EXCEPTION
  WHEN duplicate_table OR unique_violation THEN
    RETURN;
END
$fn$;
`;

const QUERY_PERFORMANCE_FIXES_MIGRATION = `
-- Fix 4: Add synthetic PK to t_last_change
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 't_last_change' AND column_name = 'id'
  ) THEN
    ALTER TABLE t_last_change ADD COLUMN id SERIAL PRIMARY KEY;
  END IF;
END $$;

-- Fix 3: Notification covering index
CREATE INDEX IF NOT EXISTS idx_t_notification_notified
  ON t_notification(id_notified, date_inscription DESC);

-- Fix 5: Replace partial comment indexes with non-partial
DROP INDEX IF EXISTS idx_t_comment_entrance;
DROP INDEX IF EXISTS idx_t_comment_cave;
CREATE INDEX IF NOT EXISTS idx_t_comment_entrance ON t_comment(id_entrance);
CREATE INDEX IF NOT EXISTS idx_t_comment_cave ON t_comment(id_cave);
`;

// The accent-insensitive searches call unaccent(). Production and the local
// containers get the extension from sql/0_initDatabase.sql; the CI database is
// a bare postgis/postgis image, which ships it but does not create it.
const CREATE_UNACCENT_EXTENSION = `
CREATE EXTENSION IF NOT EXISTS unaccent;
`;

// Create t_bibliographic_metadata table (no Waterline model exists for this
// table, so migrate:drop does not create it). Required for testing permanent
// document deletion which must clean up bibliographic metadata FK references.
const CREATE_BIBLIOGRAPHIC_METADATA_TABLE = `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 't_bibliographic_metadata'
  ) THEN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'e_metadata_status') THEN
      CREATE TYPE e_metadata_status AS ENUM ('registered', 'deleted');
    END IF;
    CREATE TABLE t_bibliographic_metadata (
      id_document int4 NOT NULL,
      oai_identifier varchar(50) NOT NULL,
      last_update timestamp NOT NULL DEFAULT now(),
      list_sets text[] NULL,
      dc_title text NULL,
      dc_creators text[] NULL,
      dc_contributor text NULL,
      dc_publisher text NULL,
      dc_date date NULL,
      dc_languages bpchar(3)[] NULL,
      dc_descriptions text[] NULL,
      dc_coverages text[] NULL,
      dc_subjects text[] NULL,
      dc_formats text[] NULL,
      dc_identifiers text[] NULL,
      dc_relations text[] NULL,
      dc_sources text[] NULL,
      dc_rights text[] NULL,
      dc_types text[] NULL,
      has_been_updated bool NOT NULL DEFAULT false,
      metadata_status e_metadata_status NOT NULL DEFAULT 'registered',
      children int4[] NULL,
      CONSTRAINT t_record_pk PRIMARY KEY (id_document),
      CONSTRAINT t_record_t_document_fk FOREIGN KEY (id_document) REFERENCES t_document(id)
    );
  END IF;
END $$;
`;

// Drop FK constraints on history tables that reference their parent t_ table.
// These are auto-created by Waterline's migrate:drop but do NOT exist in
// production (where the schema comes from SQL migrations). Dropping them
// aligns the test DB with production behavior and allows permanent deletes
// to preserve history rows for auditability.
const DROP_HISTORY_PARENT_FK_CONSTRAINTS = `
-- Parent FK constraints (h_.id -> t_.id)
ALTER TABLE h_entrance DROP CONSTRAINT IF EXISTS h_entrance_t_entrance;
ALTER TABLE h_description DROP CONSTRAINT IF EXISTS h_description_t_description;
ALTER TABLE h_location DROP CONSTRAINT IF EXISTS h_location_t_location;
ALTER TABLE h_rigging DROP CONSTRAINT IF EXISTS h_rigging_t_rigging;
ALTER TABLE h_history DROP CONSTRAINT IF EXISTS h_history_t_history;
ALTER TABLE h_comment DROP CONSTRAINT IF EXISTS h_comment_t_comment;
ALTER TABLE h_cave DROP CONSTRAINT IF EXISTS h_cave_t_cave;
ALTER TABLE h_name DROP CONSTRAINT IF EXISTS h_name_t_name;
-- Cross-entity FKs referencing t_entrance(id)
ALTER TABLE h_location DROP CONSTRAINT IF EXISTS h_location_t_entrance_fk;
ALTER TABLE h_name DROP CONSTRAINT IF EXISTS h_name_t_entrance_fk;
ALTER TABLE h_description DROP CONSTRAINT IF EXISTS h_description_t_entrance1_fk;
ALTER TABLE h_description DROP CONSTRAINT IF EXISTS h_description_t_entrance2_fk;
ALTER TABLE h_comment DROP CONSTRAINT IF EXISTS h_comment_t_entrance1_fk;
ALTER TABLE h_comment DROP CONSTRAINT IF EXISTS h_comment_t_entrance2_fk;
ALTER TABLE h_rigging DROP CONSTRAINT IF EXISTS h_rigging_t_entrance_fk;
ALTER TABLE h_rigging DROP CONSTRAINT IF EXISTS h_rigging_t_entrance1_fk;
ALTER TABLE h_history DROP CONSTRAINT IF EXISTS h_history_t_entrance_fk;
-- Cross-entity FKs referencing t_cave(id)
ALTER TABLE h_entrance DROP CONSTRAINT IF EXISTS h_entrance_t_cave_fk;
ALTER TABLE h_description DROP CONSTRAINT IF EXISTS h_description_t_cave_fk;
ALTER TABLE h_comment DROP CONSTRAINT IF EXISTS h_comment_t_cave_fk;
ALTER TABLE h_rigging DROP CONSTRAINT IF EXISTS h_rigging_t_cave_fk;
ALTER TABLE h_history DROP CONSTRAINT IF EXISTS h_history_t_cave_fk;
ALTER TABLE h_document DROP CONSTRAINT IF EXISTS h_document_t_cave_fk;
ALTER TABLE h_name DROP CONSTRAINT IF EXISTS h_name_t_cave0_fk;
-- Guideline history parent FK
ALTER TABLE h_guideline DROP CONSTRAINT IF EXISTS h_guideline_t_guideline_fk;
`;

const CREATE_GUIDELINE_TRIGGERS = `
-- History key, as in production. Waterline builds h_guideline with
-- date_reviewed alone as primary key, so two guidelines registered in the same
-- millisecond collided in histo_insert_guideline.
ALTER TABLE h_guideline DROP CONSTRAINT IF EXISTS h_guideline_pkey;
ALTER TABLE h_guideline ADD CONSTRAINT h_guideline_pkey PRIMARY KEY (id, date_reviewed);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_t_guideline_is_deleted ON t_guideline(is_deleted);
CREATE INDEX IF NOT EXISTS idx_j_guideline_country_guideline ON j_guideline_country(id_guideline);
CREATE INDEX IF NOT EXISTS idx_j_guideline_country_country ON j_guideline_country(id_country);
CREATE INDEX IF NOT EXISTS idx_j_guideline_region_guideline ON j_guideline_region(id_guideline);
CREATE INDEX IF NOT EXISTS idx_j_guideline_region_region ON j_guideline_region(id_region);
CREATE INDEX IF NOT EXISTS idx_j_guideline_massif_guideline ON j_guideline_massif(id_guideline);
CREATE INDEX IF NOT EXISTS idx_j_guideline_massif_massif ON j_guideline_massif(id_massif);

-- Trigger functions & Triggers
CREATE OR REPLACE FUNCTION histo_delete() RETURNS trigger AS $$
DECLARE date_r timestamp;
BEGIN
if OLD.is_deleted = true then
RETURN OLD;
end if;
EXECUTE format(
    'UPDATE %I.%I SET is_deleted = true WHERE id = $1.id',
    TG_TABLE_SCHEMA,
    TG_TABLE_NAME
) USING OLD;
RETURN null;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION histo_insert_guideline() RETURNS trigger AS $$
DECLARE date_r timestamp;
BEGIN
if NEW.date_reviewed is null then date_r := NEW.date_inscription;
else date_r := NEW.date_reviewed;
end if;

INSERT INTO h_guideline (
        id,
        title,
        description,
        id_author,
        id_reviewer,
        id_language,
        date_inscription,
        date_reviewed,
        is_deleted
    )
VALUES (
        NEW.id,
        NEW.title,
        NEW.description,
        NEW.id_author,
        NEW.id_reviewer,
        NEW.id_language,
        NEW.date_inscription,
        date_r,
        NEW.is_deleted
    );

RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION histo_update_guideline() RETURNS trigger AS $$
DECLARE date_r timestamp;
BEGIN
if NEW.date_reviewed is null then date_r := NEW.date_inscription;
else date_r := NEW.date_reviewed;
end if;
-- Snapshot Creation Truth Table:
-- 1. Regular Update (OLD.is_deleted = false, NEW.is_deleted = false) -> CREATE SNAPSHOT
-- 2. Soft-Delete    (OLD.is_deleted = false, NEW.is_deleted = true)  -> CREATE SNAPSHOT
-- 3. Restore        (OLD.is_deleted = true,  NEW.is_deleted = false) -> SKIP (restore does not alter state worth capturing)
-- 4. No-Op Delete   (OLD.is_deleted = true,  NEW.is_deleted = true)  -> CREATE SNAPSHOT (though typically caught by app logic)
if NEW.is_deleted = OLD.is_deleted OR (OLD.is_deleted = false AND NEW.is_deleted = true) then
IF NOT EXISTS (SELECT 1 FROM h_guideline WHERE id = OLD.id AND date_reviewed = date_r) THEN
INSERT INTO h_guideline (
        id,
        title,
        description,
        id_author,
        id_reviewer,
        id_language,
        date_inscription,
        date_reviewed,
        is_deleted
    )
VALUES (
        OLD.id,
        OLD.title,
        OLD.description,
        OLD.id_author,
        OLD.id_reviewer,
        OLD.id_language,
        OLD.date_inscription,
        date_r,
        OLD.is_deleted
    );
END IF;
end if;
NEW.date_reviewed := now();
RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION change_guideline() RETURNS trigger AS $$
DECLARE type_change varchar(20);
DECLARE id_author int4;
BEGIN
type_change := '';
if TG_OP = 'INSERT' then
    type_change := 'create';
    id_author := NEW.id_author;
elsif NEW.is_deleted != OLD.is_deleted AND NEW.is_deleted = true then
    type_change := 'delete';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
elsif NEW.is_deleted != OLD.is_deleted AND NEW.is_deleted = false then
    type_change := 'restore';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
elsif NEW.is_deleted = false then
    type_change := 'update';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
end if;
if type_change != '' then
INSERT INTO t_last_change (
        type_entity,
        type_change,
        date_change,
        id_entity,
        id_author,
        name
    )
VALUES (
        'guideline',
        type_change,
        now(),
        NEW.id,
        id_author,
        NEW.title
    );
end if;
RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS histo_insert_guideline ON t_guideline;
CREATE TRIGGER histo_insert_guideline AFTER INSERT ON t_guideline FOR EACH ROW EXECUTE PROCEDURE histo_insert_guideline();

DROP TRIGGER IF EXISTS histo_update_guideline ON t_guideline;
CREATE TRIGGER histo_update_guideline BEFORE UPDATE ON t_guideline FOR EACH ROW EXECUTE PROCEDURE histo_update_guideline();

DROP TRIGGER IF EXISTS histo_delete_guideline ON t_guideline;
CREATE TRIGGER histo_delete_guideline BEFORE DELETE ON t_guideline FOR EACH ROW EXECUTE PROCEDURE histo_delete();

DROP TRIGGER IF EXISTS last_change_guideline ON t_guideline;
CREATE TRIGGER last_change_guideline BEFORE INSERT OR UPDATE ON t_guideline FOR EACH ROW EXECUTE PROCEDURE change_guideline();
`;

const CREATE_COMMENT_TRIGGERS = `
CREATE OR REPLACE FUNCTION change_comment() RETURNS trigger AS $$
DECLARE type_change varchar(20);
DECLARE id_author int4;
DECLARE entity_name text;
BEGIN
IF current_setting('app.relevance_swap_skip_log', true) = 'true' THEN RETURN NEW; END IF;
type_change := '';
if NEW.is_deleted != OLD.is_deleted AND NEW.is_deleted = true then
    type_change := 'delete';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
elsif NEW.is_deleted != OLD.is_deleted AND NEW.is_deleted = false then
    type_change := 'restore';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
elsif TG_OP = 'INSERT' then
    type_change := 'create';
    id_author := NEW.id_author;
elsif NEW.is_deleted = false then
    type_change := 'update';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
end if;
if type_change != '' then
SELECT tname.name INTO entity_name FROM t_name tname WHERE tname.is_main = true AND tname.id_entrance = NEW.id_entrance LIMIT 1;
INSERT INTO t_last_change (
        type_entity,
        type_change,
        date_change,
        id_entity,
        id_author,
        type_related_entity,
        id_related_entity,
        name
    )
VALUES (
        'comment',
        type_change,
        now(),
        NEW.id,
        id_author,
        'entrance',
        NEW.id_entrance,
        entity_name
    );
end if;
RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS last_change_comment ON t_comment;
CREATE TRIGGER last_change_comment BEFORE INSERT OR UPDATE ON t_comment FOR EACH ROW EXECUTE PROCEDURE change_comment();
`;

const CREATE_SUB_ENTITY_TRIGGERS = `
CREATE OR REPLACE FUNCTION change_history() RETURNS trigger AS $$
DECLARE type_change varchar(20);
DECLARE id_author int4;
DECLARE entity_name text;
BEGIN
IF current_setting('app.relevance_swap_skip_log', true) = 'true' THEN RETURN NEW; END IF;
type_change := '';
if NEW.is_deleted != OLD.is_deleted AND NEW.is_deleted = true then
    type_change := 'delete';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
elsif NEW.is_deleted != OLD.is_deleted AND NEW.is_deleted = false then
    type_change := 'restore';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
elsif TG_OP = 'INSERT' then
    type_change := 'create';
    id_author := NEW.id_author;
elsif NEW.is_deleted = false then
    type_change := 'update';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
end if;
if type_change != '' then
SELECT tname.name INTO entity_name FROM t_name tname WHERE tname.is_main = true AND tname.id_entrance = NEW.id_entrance LIMIT 1;
INSERT INTO t_last_change (
        type_entity,
        type_change,
        date_change,
        id_entity,
        id_author,
        type_related_entity,
        id_related_entity,
        name
    )
VALUES (
        'history',
        type_change,
        now(),
        NEW.id,
        id_author,
        'entrance',
        NEW.id_entrance,
        entity_name
    );
end if;
RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS last_change_history ON t_history;
CREATE TRIGGER last_change_history BEFORE INSERT OR UPDATE ON t_history FOR EACH ROW EXECUTE PROCEDURE change_history();

CREATE OR REPLACE FUNCTION change_location() RETURNS trigger AS $$
DECLARE type_change varchar(20);
DECLARE id_author int4;
DECLARE entity_name text;
BEGIN
IF current_setting('app.relevance_swap_skip_log', true) = 'true' THEN RETURN NEW; END IF;
type_change := '';
if NEW.is_deleted != OLD.is_deleted AND NEW.is_deleted = true then
    type_change := 'delete';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
elsif NEW.is_deleted != OLD.is_deleted AND NEW.is_deleted = false then
    type_change := 'restore';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
elsif TG_OP = 'INSERT' then
    type_change := 'create';
    id_author := NEW.id_author;
elsif NEW.is_deleted = false then
    type_change := 'update';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
end if;
if type_change != '' then
SELECT tname.name INTO entity_name FROM t_name tname WHERE tname.is_main = true AND tname.id_entrance = NEW.id_entrance LIMIT 1;
INSERT INTO t_last_change (
        type_entity,
        type_change,
        date_change,
        id_entity,
        id_author,
        type_related_entity,
        id_related_entity,
        name
    )
VALUES (
        'location',
        type_change,
        now(),
        NEW.id,
        id_author,
        'entrance',
        NEW.id_entrance,
        entity_name
    );
end if;
RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS last_change_location ON t_location;
CREATE TRIGGER last_change_location BEFORE INSERT OR UPDATE ON t_location FOR EACH ROW EXECUTE PROCEDURE change_location();

CREATE OR REPLACE FUNCTION change_description() RETURNS trigger AS $$
DECLARE type_change varchar(20);
DECLARE id_author int4;
DECLARE type_related_entity varchar(20);
DECLARE id_related_entity int4;
DECLARE entity_name text;
BEGIN
IF current_setting('app.relevance_swap_skip_log', true) = 'true' THEN RETURN NEW; END IF;
type_change := '';
if NEW.is_deleted != OLD.is_deleted AND NEW.is_deleted = true then
    type_change := 'delete';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
elsif NEW.is_deleted != OLD.is_deleted AND NEW.is_deleted = false then
    type_change := 'restore';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
elsif TG_OP = 'INSERT' then
    type_change := 'create';
    id_author := NEW.id_author;
elsif NEW.is_deleted = false then
    type_change := 'update';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
end if;
if type_change != '' AND NEW.id_document is null then
if NEW.id_cave is not null then
type_related_entity := 'cave';
id_related_entity := NEW.id_cave;
elsif NEW.id_entrance is not null then
type_related_entity := 'entrance';
id_related_entity := NEW.id_entrance;
elsif NEW.id_massif is not null then
type_related_entity := 'massif';
id_related_entity := NEW.id_massif;
end if;
SELECT tname.name INTO entity_name FROM t_name tname WHERE tname.is_main = true AND (tname.id_cave = NEW.id_cave OR tname.id_entrance = NEW.id_entrance OR tname.id_massif = NEW.id_massif) LIMIT 1;
INSERT INTO t_last_change (
        type_entity,
        type_change,
        date_change,
        id_entity,
        id_author,
        type_related_entity,
        id_related_entity,
        name
    )
VALUES (
        'description',
        type_change,
        now(),
        NEW.id,
        id_author,
        type_related_entity,
        id_related_entity,
        entity_name
    );
end if;
RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS last_change_description ON t_description;
CREATE TRIGGER last_change_description BEFORE INSERT OR UPDATE ON t_description FOR EACH ROW EXECUTE PROCEDURE change_description();

CREATE OR REPLACE FUNCTION change_rigging() RETURNS trigger AS $$
DECLARE type_change varchar(20);
DECLARE id_author int4;
DECLARE entity_name text;
BEGIN
IF current_setting('app.relevance_swap_skip_log', true) = 'true' THEN RETURN NEW; END IF;
type_change := '';
if NEW.is_deleted != OLD.is_deleted AND NEW.is_deleted = true then
    type_change := 'delete';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
elsif NEW.is_deleted != OLD.is_deleted AND NEW.is_deleted = false then
    type_change := 'restore';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
elsif TG_OP = 'INSERT' then
    type_change := 'create';
    id_author := NEW.id_author;
elsif NEW.is_deleted = false then
    type_change := 'update';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
end if;
if type_change != '' then
SELECT tname.name INTO entity_name FROM t_name tname WHERE tname.is_main = true AND tname.id_entrance = NEW.id_entrance LIMIT 1;
INSERT INTO t_last_change (
        type_entity,
        type_change,
        date_change,
        id_entity,
        id_author,
        type_related_entity,
        id_related_entity,
        name
    )
VALUES (
        'rigging',
        type_change,
        now(),
        NEW.id,
        id_author,
        'entrance',
        NEW.id_entrance,
        entity_name
    );
end if;
RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS last_change_rigging ON t_rigging;
CREATE TRIGGER last_change_rigging BEFORE INSERT OR UPDATE ON t_rigging FOR EACH ROW EXECUTE PROCEDURE change_rigging();
`;

// Mirrors sql/9_22_2026_10_12_fix_change_document_trigger.sql (#1781). The
// document history trigger is handled separately, by
// CREATE_DOCUMENT_HISTO_FUNCTION.
const CREATE_DOCUMENT_CHANGE_TRIGGER = `
CREATE OR REPLACE FUNCTION change_document() RETURNS trigger AS $$
DECLARE type_change varchar(20);
DECLARE id_author int4;
DECLARE entity_name text;
BEGIN
IF current_setting('app.document_skip_log', true) = 'true' THEN RETURN NEW; END IF;
type_change := '';
if TG_OP = 'INSERT' then
    type_change := 'create';
    id_author := NEW.id_author;
elsif NEW.is_deleted != OLD.is_deleted AND NEW.is_deleted = true then
    type_change := 'delete';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
elsif NEW.is_deleted != OLD.is_deleted AND NEW.is_deleted = false then
    type_change := 'restore';
    id_author := COALESCE(NEW.id_reviewer, NEW.id_author);
elsif NEW.is_deleted = false AND OLD.is_validated IS DISTINCT FROM true AND NEW.is_validated = true then
    if NEW.id_reviewer is null then
        type_change := 'create';
        id_author := NEW.id_author;
    else
        type_change := 'update';
        id_author := NEW.id_reviewer;
    end if;
end if;
-- Only validated documents are public
if type_change != '' AND NEW.is_validated = true then
SELECT tdesc.title INTO entity_name FROM t_description tdesc WHERE tdesc.id_document = NEW.id LIMIT 1;
INSERT INTO t_last_change (
        type_entity,
        type_change,
        date_change,
        id_entity,
        id_author,
        name
    )
VALUES (
        'document',
        type_change,
        now(),
        NEW.id,
        id_author,
        entity_name
    );
end if;
RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS last_change_document ON t_document;
CREATE TRIGGER last_change_document BEFORE INSERT OR UPDATE ON t_document FOR EACH ROW EXECUTE PROCEDURE change_document();
`;

// The histo_delete() function (defined in CREATE_GUIDELINE_TRIGGERS) converts
// a DELETE on is_deleted=false rows into an UPDATE SET is_deleted=true,
// matching the soft-delete semantics of the production schema. This trigger
// must be installed on t_grotto so that TGrotto.destroyOne() soft-deletes
// rather than hard-deletes, exactly as sql/0_triggers.sql does in production.
const CREATE_GROTTO_SOFT_DELETE_TRIGGER = `
DROP TRIGGER IF EXISTS histo_delete_grotto ON t_grotto;
CREATE TRIGGER histo_delete_grotto BEFORE DELETE ON t_grotto FOR EACH ROW EXECUTE PROCEDURE histo_delete();
`;

const ADMIN_MFA_MIGRATION = `
ALTER TABLE t_caver ADD COLUMN IF NOT EXISTS totp_secret VARCHAR(255) DEFAULT NULL;
ALTER TABLE t_caver ADD COLUMN IF NOT EXISTS mfa_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE t_caver ADD COLUMN IF NOT EXISTS totp_failed_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE t_caver ADD COLUMN IF NOT EXISTS login_failed_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE t_caver ADD COLUMN IF NOT EXISTS last_used_totp VARCHAR(6) DEFAULT NULL;
ALTER TABLE t_caver ADD COLUMN IF NOT EXISTS last_used_totp_at TIMESTAMP DEFAULT NULL;
ALTER TABLE t_caver ADD COLUMN IF NOT EXISTS last_failed_login_at TIMESTAMP DEFAULT NULL;
ALTER TABLE t_caver ADD COLUMN IF NOT EXISTS last_failed_totp_at TIMESTAMP;
ALTER TABLE t_caver ADD COLUMN IF NOT EXISTS last_suspicious_email_at TIMESTAMP DEFAULT NULL;
`;

// Read from the migration itself rather than copied, so the triggers the tests
// exercise are the ones production runs. The test DB has no gc_owner role and
// no pg_cron: drop the \c and OWNER TO lines, and stop at the cron section.
// Line endings are normalized first: a CRLF checkout would defeat the `$`.
const forTestDatabase = (sql) =>
  sql
    .replace(/\r\n/g, '\n')
    .split(/^\\c postgres;$/m)[0]
    .split('\n')
    .filter((line) => !/^\\c |OWNER TO gc_owner;$/.test(line))
    .join('\n');

const SEARCH_OUTBOX_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_22_2026_10_12_search_outbox.sql'),
    'utf8'
  )
);

// Runs after SEARCH_OUTBOX_MIGRATION, whose trigger function it reuses
const SEARCH_OUTBOX_FILE_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_37_2026_11_06_search_outbox_file.sql'),
    'utf8'
  )
);

// Runs after SEARCH_OUTBOX_MIGRATION, whose t_grotto triggers it replaces
const ORGANIZATION_TYPE_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_23_2026_10_15_organization_type.sql'),
    'utf8'
  )
);

// Runs after ORGANIZATION_TYPE_MIGRATION, whose CHECK constraint it extends
const ORGANIZATION_TYPE_OTHER_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_26_2026_10_22_organization_type_other.sql'),
    'utf8'
  )
);

const BOT_CASCADE_CHECK_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_27_2026_10_26_bot_cascade_check.sql'),
    'utf8'
  )
);

const BOT_FOUNDATION_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_28_2026_10_28_bot_foundation.sql'),
    'utf8'
  )
);

// Runs after BOT_FOUNDATION_MIGRATION, whose t_bot_config it extends
const BOT_ADMIT_PAGES_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_29_2026_10_29_bot_admit_pages.sql'),
    'utf8'
  )
);

// Runs after BOT_FOUNDATION_MIGRATION, whose tables it reads
const BOT_PAGE_VIEW_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_30_2026_10_29_v_bot_page.sql'),
    'utf8'
  )
);

// Runs after BOT_PAGE_VIEW_MIGRATION, whose v_bot_page it redefines
const BOT_PAGE_VIEW_MASSIFS_ORGANIZATIONS_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(
      __dirname,
      '../sql/9_31_2026_10_30_v_bot_page_massifs_organizations.sql'
    ),
    'utf8'
  )
);

// Runs after BOT_PAGE_VIEW_MASSIFS_ORGANIZATIONS_MIGRATION, whose v_bot_page it
// redefines (#2022)
const BOT_PAGE_VIEW_MASSIF_INDEX_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_43_2026_11_24_v_bot_page_massif_index.sql'),
    'utf8'
  )
);

// Independent of the other bot tables
const BOT_PAGE_MANIFEST_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_32_2026_11_02_bot_page_manifest.sql'),
    'utf8'
  )
);

const BOT_PAGE_MANIFEST_REDIRECT_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(
      __dirname,
      '../sql/9_33_2026_11_03_bot_page_manifest_redirect.sql'
    ),
    'utf8'
  )
);

// Runs after BOT_PAGE_VIEW_MIGRATION (it reads v_bot_page) and the manifest ones
const BOT_HUB_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_34_2026_11_04_v_bot_hub.sql'),
    'utf8'
  )
);

// Runs after SEARCH_OUTBOX_MIGRATION, whose two trigger functions it replaces
const BOT_OUTBOX_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_37_2026_11_06_bot_outbox.sql'),
    'utf8'
  )
);

const BOT_PIPELINE_RUN_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_38_2026_11_06_bot_pipeline_run.sql'),
    'utf8'
  )
);

const BOT_SURFACE_STATE_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_40_2026_11_09_bot_surface_state.sql'),
    'utf8'
  )
);

// t_avatar_pending_deletion (the t_caver and t_grotto columns of the same file
// already come from the models). The test DB has no gc_app role either.
const PROFILE_PERSONALIZATION_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_40_2026_11_10_profile_personalization.sql'),
    'utf8'
  )
)
  .split('\n')
  .filter((line) => !/^GRANT .* TO gc_app;$/.test(line))
  .join('\n');

const PERSONAL_MARKERS_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_51_2026_12_11_personal_markers.sql'),
    'utf8'
  )
)
  .split('\n')
  .filter((line) => !/^GRANT .* TO gc_app;$/.test(line))
  .join('\n');

// t_point.point_geom kept in sync with latitude/longitude by a trigger
const POINT_GEOM_MIGRATION = forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_36_2026_11_04_point_geom.sql'),
    'utf8'
  )
);

// Organization history, as production runs it: every t_grotto update copies
// the old row into h_grotto. Waterline builds h_grotto with id alone as
// primary key, so a second update of the same organization would collide:
// only the tests that need the history attach the trigger, for one update per
// organization (ATTACH/DETACH_GROTTO_HISTO_TRIGGER). The function itself is
// installed by ORGANIZATION_TYPE_MIGRATION.
const ATTACH_GROTTO_HISTO_TRIGGER = `
DROP TRIGGER IF EXISTS histo_update_grotto ON t_grotto;
CREATE TRIGGER histo_update_grotto BEFORE UPDATE ON t_grotto FOR EACH ROW EXECUTE PROCEDURE histo_update_grotto();
`;

const DETACH_GROTTO_HISTO_TRIGGER =
  'DROP TRIGGER IF EXISTS histo_update_grotto ON t_grotto;';

// Document history, as production runs it: every t_document update copies the
// old row into h_document, keyed by (id, date_reviewed). Waterline builds
// h_document with date_reviewed alone as primary key and without the issue
// column the trigger writes, so both are aligned on production first. Only the
// function is installed here: many fixtures have no date_inscription, which
// the trigger would turn into a NULL history key, so the tests that need the
// history attach the trigger themselves (ATTACH/DETACH_DOCUMENT_HISTO_TRIGGER).
const CREATE_DOCUMENT_HISTO_FUNCTION = `
ALTER TABLE h_document ADD COLUMN IF NOT EXISTS issue VARCHAR(100);
ALTER TABLE h_document DROP CONSTRAINT IF EXISTS h_document_pkey;
ALTER TABLE h_document ADD CONSTRAINT h_document_pkey PRIMARY KEY (id, date_reviewed);
${forTestDatabase(
  fs.readFileSync(
    path.join(__dirname, '../sql/9_27_2026_10_26_pdf_page_offset.sql'),
    'utf8'
  )
)}
${forTestDatabase(
  fs.readFileSync(
    path.join(
      __dirname,
      '../sql/9_55_2026_12_18_document_history_key_collision.sql'
    ),
    'utf8'
  )
)}
`;

const ATTACH_DOCUMENT_HISTO_TRIGGER = `
DROP TRIGGER IF EXISTS histo_update_document ON t_document;
CREATE TRIGGER histo_update_document BEFORE UPDATE ON t_document FOR EACH ROW EXECUTE PROCEDURE histo_update_document();
`;

const DETACH_DOCUMENT_HISTO_TRIGGER =
  'DROP TRIGGER IF EXISTS histo_update_document ON t_document;';

// Entrance history, as production runs it: every t_entrance update copies the
// old row into h_entrance, keyed by (id, date_reviewed). Waterline builds
// h_entrance with date_reviewed alone as primary key and without the type
// column the trigger copies, so both are aligned on production first. Only the
// function is installed here, so that the many tests updating entrances do not
// fill h_entrance: the tests that need the history attach the trigger
// themselves (ATTACH/DETACH_ENTRANCE_HISTO_TRIGGER).
const CREATE_ENTRANCE_HISTO_FUNCTION = `
ALTER TABLE t_entrance ADD COLUMN IF NOT EXISTS "type" bpchar(8) NOT NULL DEFAULT 'entrance';
ALTER TABLE h_entrance ADD COLUMN IF NOT EXISTS "type" bpchar(8) NOT NULL DEFAULT 'entrance';
ALTER TABLE h_entrance DROP CONSTRAINT IF EXISTS h_entrance_pkey;
ALTER TABLE h_entrance ADD CONSTRAINT h_entrance_pkey PRIMARY KEY (id, date_reviewed);
${forTestDatabase(
  fs.readFileSync(
    path.join(
      __dirname,
      '../sql/9_39_2026_11_08_entrance_history_key_collision.sql'
    ),
    'utf8'
  )
)}
`;

const ATTACH_ENTRANCE_HISTO_TRIGGER = `
DROP TRIGGER IF EXISTS histo_update_entrance ON t_entrance;
CREATE TRIGGER histo_update_entrance BEFORE UPDATE ON t_entrance FOR EACH ROW EXECUTE PROCEDURE histo_update_entrance();
`;

const DETACH_ENTRANCE_HISTO_TRIGGER =
  'DROP TRIGGER IF EXISTS histo_update_entrance ON t_entrance;';

module.exports = {
  forTestDatabase,
  CREATE_UNACCENT_EXTENSION,
  UPDATE_SEQUENCES_QUERY,
  ALTER_MASSIF_COLUMN_GEOG_POLYGON,
  ALTER_ENTRANCE_COLUMN_POINT_GEOM,
  CREATE_ENTRANCE_POINT_GEOM_INSERT_TRIGGER,
  POPULATE_ENTRANCE_POINT_GEOM,
  INDEX_OPTIMIZATION_MIGRATION,
  QUERY_PERFORMANCE_FIXES_MIGRATION,
  CREATE_BIBLIOGRAPHIC_METADATA_TABLE,
  DROP_HISTORY_PARENT_FK_CONSTRAINTS,
  ADMIN_MFA_MIGRATION,
  CONVERT_MEASUREMENT_TO_PARTITIONED,
  CREATE_MEASUREMENT_PARTITION_FUNCTION,
  CREATE_GUIDELINE_TRIGGERS,
  CREATE_COMMENT_TRIGGERS,
  CREATE_SUB_ENTITY_TRIGGERS,
  CREATE_DOCUMENT_CHANGE_TRIGGER,
  CREATE_DOCUMENT_HISTO_FUNCTION,
  ATTACH_DOCUMENT_HISTO_TRIGGER,
  DETACH_DOCUMENT_HISTO_TRIGGER,
  CREATE_ENTRANCE_HISTO_FUNCTION,
  ATTACH_ENTRANCE_HISTO_TRIGGER,
  DETACH_ENTRANCE_HISTO_TRIGGER,
  CREATE_GROTTO_SOFT_DELETE_TRIGGER,
  SEARCH_OUTBOX_MIGRATION,
  SEARCH_OUTBOX_FILE_MIGRATION,
  ORGANIZATION_TYPE_MIGRATION,
  ORGANIZATION_TYPE_OTHER_MIGRATION,
  BOT_CASCADE_CHECK_MIGRATION,
  BOT_FOUNDATION_MIGRATION,
  BOT_ADMIT_PAGES_MIGRATION,
  BOT_PAGE_VIEW_MIGRATION,
  BOT_PAGE_VIEW_MASSIFS_ORGANIZATIONS_MIGRATION,
  BOT_PAGE_VIEW_MASSIF_INDEX_MIGRATION,
  BOT_PAGE_MANIFEST_MIGRATION,
  BOT_PAGE_MANIFEST_REDIRECT_MIGRATION,
  BOT_HUB_MIGRATION,
  BOT_OUTBOX_MIGRATION,
  BOT_PIPELINE_RUN_MIGRATION,
  BOT_SURFACE_STATE_MIGRATION,
  PROFILE_PERSONALIZATION_MIGRATION,
  PERSONAL_MARKERS_MIGRATION,
  POINT_GEOM_MIGRATION,
  ATTACH_GROTTO_HISTO_TRIGGER,
  DETACH_GROTTO_HISTO_TRIGGER,
};
