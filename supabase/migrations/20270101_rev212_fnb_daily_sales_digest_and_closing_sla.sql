-- =============================================================================
-- rev212 — Jasmine Plus daily sales LINE digest + branch closing SLA alerts
-- Additive / idempotent. Safe to re-run on Supabase Cloud.
-- NEVER add NOT NULL columns on existing fnb tables. Zero impact on public schema.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS fnb.daily_sales_digest_dispatches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_date date NOT NULL,
  dispatch_kind character varying(40) NOT NULL DEFAULT 'ALL_VERIFIED',
  delivery_status character varying(30) NOT NULL DEFAULT 'PENDING',
  trigger_source character varying(60),
  verified_branch_codes text[] NOT NULL DEFAULT '{}'::text[],
  total_net_sales numeric NOT NULL DEFAULT 0,
  payload_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  sent_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT uq_fnb_daily_sales_digest_dispatches_date_kind UNIQUE (work_date, dispatch_kind)
);

CREATE TABLE IF NOT EXISTS fnb.branch_closing_sla_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_date date NOT NULL,
  branch_code character varying NOT NULL,
  brand_code character varying NOT NULL,
  alert_kind character varying(40) NOT NULL DEFAULT 'CLOSING_PLUS_30M',
  missing_stage character varying(40),
  delivery_status character varying(30) NOT NULL DEFAULT 'PENDING',
  target_group_id text,
  error_message text,
  sent_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT uq_fnb_branch_closing_sla_alerts_date_branch_kind UNIQUE (work_date, branch_code, alert_kind)
);

ALTER TABLE fnb.daily_sales_digest_dispatches ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS service_role_full_access_daily_sales_digest_dispatches ON fnb.daily_sales_digest_dispatches;
CREATE POLICY service_role_full_access_daily_sales_digest_dispatches
  ON fnb.daily_sales_digest_dispatches
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON fnb.daily_sales_digest_dispatches TO service_role;

ALTER TABLE fnb.branch_closing_sla_alerts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS service_role_full_access_branch_closing_sla_alerts ON fnb.branch_closing_sla_alerts;
CREATE POLICY service_role_full_access_branch_closing_sla_alerts
  ON fnb.branch_closing_sla_alerts
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON fnb.branch_closing_sla_alerts TO service_role;

INSERT INTO holding.system_integrations (integration_key, is_enabled, config_json, updated_at)
VALUES (
  'FNB_DAILY_SALES_LINE_DIGEST',
  true,
  '{
    "channel_code": "SUPTHAVEE_MAIN",
    "target_group_id": "Cc599ced56932fa8e8a56b61febcbd38e",
    "target_group_label": "จัสมินพลัส-ระบบภายใน",
    "sla_minutes_after_close": 30
  }'::jsonb,
  now()
)
ON CONFLICT (integration_key) DO UPDATE SET
  is_enabled = COALESCE(holding.system_integrations.is_enabled, true),
  config_json = COALESCE(holding.system_integrations.config_json, '{}'::jsonb) || EXCLUDED.config_json,
  updated_at = now();

INSERT INTO holding.line_oa_commands (
  channel_code, workspace_key, command_key, aliases, display_syntax, badge_label, badge_tone,
  audience_scope, handler_type, system_handler_code, description_th, example_chips, reply_mode, sort_order, is_active
)
SELECT v.channel_code, v.workspace_key, v.command_key, v.aliases, v.display_syntax, v.badge_label, v.badge_tone,
       v.audience_scope, v.handler_type, v.system_handler_code, v.description_th, v.example_chips, v.reply_mode, v.sort_order, v.is_active
FROM (VALUES
  ('SUPTHAVEE_MAIN', 'holding', 'สรุปยอด', ARRAY['สรุปยอดขาย','ยอดขายร้านน้ำ','ยอดขายวันนี้']::text[], '#สรุปยอด [วันนี้|เมื่อวาน|วันที่]', 'ผู้บริหาร', 'slate', 'INTERNAL_ONLY', 'SYSTEM_BUILTIN', 'FNB_DAILY_SALES_SUMMARY', 'สรุปยอดขายร้านเครื่องดื่มรายวันของจัสมิน พลัส (เฉพาะกลุ่มภายในและผู้บริหาร)', ARRAY['#สรุปยอด','#สรุปยอด เมื่อวาน','#สรุปยอด lucky']::text[], 'FLEX', 18, true),
  ('FNB_LUCKY_CUP', 'fnb', 'สรุปยอด', ARRAY['สรุปยอดขาย','ยอดขายร้านน้ำ','ยอดขายวันนี้']::text[], '#สรุปยอด [วันนี้|เมื่อวาน|วันที่]', 'ผู้บริหาร', 'slate', 'INTERNAL_ONLY', 'SYSTEM_BUILTIN', 'FNB_DAILY_SALES_SUMMARY', 'สรุปยอดขายร้านเครื่องดื่มรายวันของจัสมิน พลัส (เฉพาะกลุ่มภายในและผู้บริหาร)', ARRAY['#สรุปยอด','#สรุปยอด เมื่อวาน']::text[], 'FLEX', 18, true),
  ('FNB_CHATORN', 'fnb', 'สรุปยอด', ARRAY['สรุปยอดขาย','ยอดขายร้านน้ำ','ยอดขายวันนี้']::text[], '#สรุปยอด [วันนี้|เมื่อวาน|วันที่]', 'ผู้บริหาร', 'slate', 'INTERNAL_ONLY', 'SYSTEM_BUILTIN', 'FNB_DAILY_SALES_SUMMARY', 'สรุปยอดขายร้านเครื่องดื่มรายวันของจัสมิน พลัส (เฉพาะกลุ่มภายในและผู้บริหาร)', ARRAY['#สรุปยอด','#สรุปยอด เมื่อวาน']::text[], 'FLEX', 18, true)
) AS v(channel_code, workspace_key, command_key, aliases, display_syntax, badge_label, badge_tone, audience_scope, handler_type, system_handler_code, description_th, example_chips, reply_mode, sort_order, is_active)
WHERE NOT EXISTS (
  SELECT 1 FROM holding.line_oa_commands existing
  WHERE existing.channel_code = v.channel_code AND existing.command_key = v.command_key
);

COMMIT;
