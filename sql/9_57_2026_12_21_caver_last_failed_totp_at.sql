\c grottoce;

-- Admin login lockout: failed TOTP codes get their own timestamp, so that a
-- failed password no longer moves the timestamp the TOTP lockout and its
-- 24-hour window are measured from (and the reverse).
-- Additive, nullable, no default: apply before deploying the API. The running
-- API does not declare the column and ignores it. A TOTP count left by the
-- running API has no timestamp here and is treated as expired.

ALTER TABLE t_caver ADD COLUMN IF NOT EXISTS last_failed_totp_at TIMESTAMP;
