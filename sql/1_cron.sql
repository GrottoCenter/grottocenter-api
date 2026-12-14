\c postgres;
CREATE EXTENSION pg_cron;

-- The view refresh jobs use REFRESH MATERIALIZED VIEW CONCURRENTLY, which runs
-- as the matview's owner and builds its diff in a TEMP table. Each view owner
-- needs TEMPORARY on grottoce — granted to gc_owner in
-- sql/zz_ownership_and_grants.sql. Without it the job fails with 42501 and
-- pg_cron only records it in cron.job_run_details. See issue #1839.
--
-- Adding, renaming or removing a job here also means updating CRON_JOBS in
-- api/utils/cronHeartbeat.js (a test checks it) and the status page wording in
-- the infrastructure repository: docs/agents/scheduled-jobs.md, "Adding a
-- scheduled job". The job reports to the shared `cron-jobs` heartbeat monitor.

SELECT cron.schedule_in_database(
    'Refresh data quality view daily',
    '20 4 * * *', -- every day at 4h20
    $$
        REFRESH MATERIALIZED VIEW CONCURRENTLY v_data_quality_compute_entrance;
        SELECT search_outbox_enqueue_data_quality(); -- sql/9_22_2026_10_12_search_outbox.sql
    $$,
    'grottoce'
);


-- Three separate jobs so that a failure in one view never rolls back or blocks the others.
SELECT cron.schedule_in_database(
    'Refresh massif info view every 3 days',
    '40 4 */3 * *', -- every 3 days at 4h40
    $$
        REFRESH MATERIALIZED VIEW CONCURRENTLY v_massif_info;
    $$,
    'grottoce'
);

SELECT cron.schedule_in_database(
    'Refresh country info view every 3 days',
    '45 4 */3 * *', -- every 3 days at 4h45 (staggered 5 min after massif)
    $$
        REFRESH MATERIALIZED VIEW CONCURRENTLY v_country_info;
    $$,
    'grottoce'
);

SELECT cron.schedule_in_database(
    'Refresh region info view every 3 days',
    '50 4 */3 * *', -- every 3 days at 4h50 (staggered 10 min after massif)
    $$
        REFRESH MATERIALIZED VIEW CONCURRENTLY v_region_info;
    $$,
    'grottoce'
);

-- The withdrawal worker (#1886) trims its own outbox every run; this keeps the
-- table bounded when the worker is off. The job's user needs DELETE on
-- t_bot_outbox (see sql/9_37_2026_11_06_bot_outbox.sql).
SELECT cron.schedule_in_database(
    'Trim bot outbox daily',
    '30 4 * * *', -- every day at 4h30
    $$ SELECT bot_outbox_trim(); $$, -- sql/9_37_2026_11_06_bot_outbox.sql
    'grottoce'
);

-- v_bibliographic_metadata backs the OAI-PMH and Z39.50 export. Before this job
-- nothing refreshed it, so partners harvested a catalogue frozen at the last
-- migration (#2061). Outside the 04:20-05:10 window and Azure's Saturday 03:00
-- maintenance (about 11 min). Uses the unique index idx_v_biblio_id.
SELECT cron.schedule_in_database(
    'Refresh bibliographic metadata view daily',
    '40 3 * * *', -- every day at 3h40
    $$
        REFRESH MATERIALIZED VIEW CONCURRENTLY v_bibliographic_metadata;
    $$,
    'grottoce'
);

SELECT cron.schedule_in_database(
    'Purge personal marker tombstones daily',
    '10 4 * * *', -- every day at 04:10 UTC
    $$ SELECT public.personal_marker_purge_tombstones(); $$,
    'grottoce'
);

-- To view all jobs: select * from cron.job;
-- To remove a job: SELECT cron.unschedule('Refresh massif info view every 3 days');
