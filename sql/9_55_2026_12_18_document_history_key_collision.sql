\c grottoce;

-- #2046: repeated updates in one transaction used the same date_reviewed.
-- Older writers could also leave the live row and a snapshot with the same
-- date. Keep existing snapshots and append the replaced state at a later
-- date when the candidate falls within the saved history.
-- Apply before deploying the API. Existing documents recover on the next write.

CREATE OR REPLACE FUNCTION histo_update_document() RETURNS trigger AS $$
DECLARE
    date_r timestamp;
    latest_snapshot timestamp;
BEGIN
    -- Handle first modification case
    IF new.date_reviewed IS NULL THEN
        date_r := NEW.date_inscription;
    ELSE
        date_r := NEW.date_reviewed;
    END IF;

    -- Only historize if is_deleted state hasn't changed
    IF NEW.is_deleted = OLD.is_deleted THEN
        -- The UPDATE locks the document row, serializing snapshots for this ID.
        SELECT max(date_reviewed) INTO latest_snapshot
        FROM h_document WHERE id = OLD.id;

        date_r := GREATEST(date_r, latest_snapshot + interval '1 millisecond');

        INSERT INTO h_document (
            id,
            id_author,
            id_reviewer,
            id_validator,
            date_inscription,
            date_validation,
            date_publication,
            is_validated,
            validation_comment,
            pages,
            identifier,
            identifier_pdf_page_offset,
            issue,
            id_identifier_type,
            ref_bbs,
            id_massif,
            id_cave,
            id_editor,
            id_library,
            id_type,
            id_parent,
            id_license,
            pages_bbs_old,
            comments_bbs_old,
            publication_other_bbs_old,
            publication_fascicule_bbs_old,
            author_comment,
            date_reviewed
        )
        VALUES (
            OLD.id,
            OLD.id_author,
            OLD.id_reviewer,
            OLD.id_validator,
            OLD.date_inscription,
            OLD.date_validation,
            OLD.date_publication,
            OLD.is_validated,
            OLD.validation_comment,
            OLD.pages,
            OLD.identifier,
            OLD.identifier_pdf_page_offset,
            OLD.issue,
            OLD.id_identifier_type,
            OLD.ref_bbs,
            OLD.id_massif,
            OLD.id_cave,
            OLD.id_editor,
            OLD.id_library,
            OLD.id_type,
            OLD.id_parent,
            OLD.id_license,
            OLD.pages_bbs_old,
            OLD.comments_bbs_old,
            OLD.publication_other_bbs_old,
            OLD.publication_fascicule_bbs_old,
            OLD.author_comment,
            date_r
        );
    END IF;

    -- Keep consecutive versions distinct even within a single transaction.
    -- The API reads timestamps at millisecond precision.
    NEW.date_reviewed := GREATEST(
        LOCALTIMESTAMP,
        OLD.date_reviewed + interval '1 millisecond',
        date_r + interval '1 millisecond'
    );
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
ALTER FUNCTION histo_update_document() OWNER TO gc_owner;
