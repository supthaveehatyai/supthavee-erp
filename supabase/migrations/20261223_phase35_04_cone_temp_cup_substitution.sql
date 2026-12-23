-- =============================================================================
-- Phase 35.04 / FnBSystem rev148
-- Cone temporary cup substitution on fnb.branch_daily_shortages.
-- shortage_reason must be 'OUT_OF_BRANCH_STOCK' to satisfy
-- branch_daily_shortages_shortage_reason_check.
-- Allowed CHECK values: OUT_OF_BRANCH_STOCK | WAITING_BRANCH_TRANSFER | QUALITY_SPOILED
-- App writes note '[SUBSTITUTE_TEMP_CUP] ...' and does not pause ice-cream menus.
-- Evidence copy for Supabase Cloud SQL Editor. Does not ALTER public, holding,
-- media, prop, or agri. No schema change is required if the CHECK already exists.
-- =============================================================================

-- Confirm the live CHECK before writing cone substitution rows.
SELECT conname, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conname = 'branch_daily_shortages_shortage_reason_check';

-- Example upsert used by toggleConeTempCupSubstitutionAction (replace bind values).
-- INSERT INTO fnb.branch_daily_shortages (
--   brand_code, branch_code, business_date, source_section, target_key,
--   item_id, target_code, target_name_th, shortage_reason, note, status
-- ) VALUES (
--   'LUCKY_CUP', 'LC-HDY', CURRENT_DATE, 'CAT1_FRESH_FRUIT', 'IC',
--   NULL, 'IC', 'โคนกรอบไอศกรีม', 'OUT_OF_BRANCH_STOCK',
--   '[SUBSTITUTE_TEMP_CUP] โคนหมดคลังชั่วคราว — ขายไอศกรีมต่อโดยตักใส่แก้วสำรอง (งดตัดสต็อกโคนชั่วคราว)',
--   'SHORTAGE_ACTIVE'
-- )
-- ON CONFLICT (branch_code, business_date, target_key) DO UPDATE
-- SET shortage_reason = 'OUT_OF_BRANCH_STOCK',
--     note = EXCLUDED.note,
--     status = 'SHORTAGE_ACTIVE',
--     resolved_at = NULL,
--     resolved_by_name = NULL;
