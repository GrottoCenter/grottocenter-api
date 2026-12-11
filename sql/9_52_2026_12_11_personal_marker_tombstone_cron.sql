\c postgres;

-- Apply after 9_51 as the role that owns the existing cron jobs. Scheduling
-- under the same name in sql/1_cron.sql and here updates the same job.
SELECT cron.schedule_in_database(
    'Purge personal marker tombstones daily',
    '10 4 * * *', -- every day at 04:10 UTC
    $$ SELECT public.personal_marker_purge_tombstones(); $$,
    'grottoce'
);
