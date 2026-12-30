-- =============================================================================
-- rev200 — Prep-base SOP album columns (nullable / default empty arrays)
-- NEVER add NOT NULL columns on existing fnb tables.
-- =============================================================================

BEGIN;

ALTER TABLE fnb.prep_bases
  ADD COLUMN IF NOT EXISTS sop_image_urls text[] DEFAULT '{}'::text[];

ALTER TABLE fnb.prep_bases
  ADD COLUMN IF NOT EXISTS sop_image_captions text[] DEFAULT '{}'::text[];

COMMIT;
