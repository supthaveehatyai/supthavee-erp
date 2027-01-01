-- =============================================================================
-- rev211 — Chatorn UOM polish (SJ/PL in grams) + overdue backfill pause/dismiss
-- Additive / idempotent. Safe to re-run on Supabase Cloud.
-- NEVER add NOT NULL columns on existing fnb tables. Zero impact on public schema.
-- =============================================================================

BEGIN;

ALTER TABLE fnb.store_ops_policies
  ADD COLUMN IF NOT EXISTS pause_overdue_backfill_alert boolean DEFAULT false;

CREATE TABLE IF NOT EXISTS fnb.overdue_backfill_dismissals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_code character varying NOT NULL,
  branch_code character varying NOT NULL,
  work_date date NOT NULL,
  task_key text NOT NULL,
  dismissed_by_user_id uuid,
  dismissed_by_name character varying(150),
  reason text,
  dismissed_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT uq_fnb_overdue_backfill_dismissals_task_key UNIQUE (task_key)
);

CREATE INDEX IF NOT EXISTS idx_fnb_overdue_backfill_dismissals_brand_date
  ON fnb.overdue_backfill_dismissals (brand_code, work_date DESC);

ALTER TABLE fnb.overdue_backfill_dismissals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS service_role_full_access_overdue_backfill_dismissals ON fnb.overdue_backfill_dismissals;
CREATE POLICY service_role_full_access_overdue_backfill_dismissals
  ON fnb.overdue_backfill_dismissals
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON fnb.overdue_backfill_dismissals TO service_role;

CREATE OR REPLACE FUNCTION fnb.normalize_chatorn_weight_base_uom()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.batch_kind = 'PREP_BASE' AND NEW.prep_base_code IN ('SJ', 'PL') THEN
    NEW.recipe_uom := 'g';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS normalize_chatorn_weight_base_uom_trg ON fnb.bar_wip_batches;
CREATE TRIGGER normalize_chatorn_weight_base_uom_trg
  BEFORE INSERT OR UPDATE OF batch_kind, prep_base_code, recipe_uom
  ON fnb.bar_wip_batches
  FOR EACH ROW
  EXECUTE FUNCTION fnb.normalize_chatorn_weight_base_uom();

UPDATE fnb.bar_wip_batches
SET recipe_uom = 'g'
WHERE batch_kind = 'PREP_BASE'
  AND prep_base_code IN ('SJ', 'PL')
  AND COALESCE(recipe_uom, '') <> 'g';

UPDATE fnb.prep_bases
SET is_daily_overnight_carry = false
WHERE brand_code = 'CHATORN'
  AND base_code IN ('SJ', 'PL');

COMMIT;
