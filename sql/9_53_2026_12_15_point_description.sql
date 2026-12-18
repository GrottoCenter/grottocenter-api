\c grottoce;

-- =============================================================================
-- #1961: one optional description per point
-- =============================================================================
--
-- A point carries a single free-text description, with no title, stored on
-- the point itself and edited with the point (POST and PATCH
-- /api/v1/points). It replaces the t_description rows that #2103 first
-- proposed for points: no point description exists, so nothing is migrated.
--
-- Additive: apply this file by hand BEFORE deploying the API that reads the
-- new column (Waterline selects every column a model declares). The API still
-- running ignores it. Nullable without a default, so the inserts of that API
-- keep working. Idempotent.
-- =============================================================================

ALTER TABLE t_point ADD COLUMN IF NOT EXISTS description text NULL;
