\c grottoce;

-- Apply before deploying the status-aware API.
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.j_caver_entrance_explorer
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'explored';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.j_caver_entrance_explorer'::regclass
          AND conname = 'j_caver_entrance_explorer_status_check'
    ) THEN
        ALTER TABLE public.j_caver_entrance_explorer
            ADD CONSTRAINT j_caver_entrance_explorer_status_check
            CHECK (status IN ('goal', 'explored')) NOT VALID;
    END IF;
END
$$;
COMMIT;

-- Scan existing rows after releasing the exclusive lock from ADD COLUMN.
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.j_caver_entrance_explorer
    VALIDATE CONSTRAINT j_caver_entrance_explorer_status_check;
COMMIT;
