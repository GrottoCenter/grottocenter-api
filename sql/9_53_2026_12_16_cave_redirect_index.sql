\c grottoce;

-- Apply before deploying the recursive search counts and rebuilding Typesense.
-- CONCURRENTLY keeps writes available; run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_t_cave_redirect_to
  ON t_cave (redirect_to) WHERE redirect_to IS NOT NULL;
