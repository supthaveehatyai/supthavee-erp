-- =============================================================================
-- Phase 34.99 / HoldingLine rev150
-- Evidence copy of the SQL already applied on Supabase Cloud.
-- 1) Bind approved 1-on-1 chat rights for executives on SUPTHAVEE_MAIN
--    in holding.liff_user_registrations (approval_status = APPROVED, is_active = true).
--    LINE user ids are not stored in this repo file.
-- 2) Add aliases ชำระค่าสินค้า and ชำระค่าบริการ to the โอนจ่าย
--    SLIP_TO_DRAFT command in holding.line_oa_commands.
-- Idempotent. Does not ALTER public, fnb store operations, media, prop, or agri.
-- =============================================================================

-- 1) Keep already-approved executive 1-on-1 rows active on SUPTHAVEE_MAIN
UPDATE holding.liff_user_registrations
SET
  is_active = true,
  assigned_workspace = COALESCE(assigned_workspace, 'supthavee'),
  approved_at = COALESCE(approved_at, now()),
  updated_at = now()
WHERE channel_code = 'SUPTHAVEE_MAIN'
  AND approval_status = 'APPROVED'
  AND is_active IS DISTINCT FROM false;

-- 2) Payment-command aliases for every SLIP_TO_DRAFT row named โอนจ่าย
UPDATE holding.line_oa_commands
SET
  aliases = (
    SELECT ARRAY(
      SELECT DISTINCT alias
      FROM unnest(
        COALESCE(aliases, ARRAY[]::text[])
        || ARRAY['ชำระค่าสินค้า', '#ชำระค่าสินค้า', 'ชำระค่าบริการ', '#ชำระค่าบริการ']
      ) AS alias
      WHERE btrim(alias) <> ''
    )
  ),
  updated_at = now()
WHERE system_handler_code = 'SLIP_TO_DRAFT'
  AND (
    replace(command_key, '#', '') = 'โอนจ่าย'
    OR command_key ILIKE '%โอนจ่าย%'
  );
