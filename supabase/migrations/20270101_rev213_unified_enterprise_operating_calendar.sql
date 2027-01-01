-- =============================================================================
-- rev213 — Unified enterprise operating & holiday calendar
-- Additive / idempotent. Safe to re-run on Supabase Cloud.
-- NEVER add NOT NULL columns on existing fnb/public tables. Zero impact on public schema.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS holding.enterprise_calendar_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_code character varying(20) NOT NULL,
  calendar_date date NOT NULL,
  title_th character varying(200) NOT NULL,
  operating_mode character varying(30) NOT NULL,
  branch_codes text[] NOT NULL DEFAULT '{}'::text[],
  custom_open_time character varying(8),
  custom_close_time character varying(8),
  daily_wage_paid_when_closed boolean NOT NULL DEFAULT false,
  compensation_policy character varying(30) NOT NULL DEFAULT 'EXTRA_PAY',
  ft_extra_pay_multiplier numeric NOT NULL DEFAULT 1,
  pt_pay_multiplier numeric NOT NULL DEFAULT 2,
  pt_flat_bonus_thb numeric NOT NULL DEFAULT 0,
  notes text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT uq_holding_enterprise_calendar_days_scope_date UNIQUE (scope_code, calendar_date),
  CONSTRAINT ck_holding_enterprise_calendar_days_scope CHECK (scope_code IN ('SUPTHAVEE', 'LUCKY_CUP', 'CHATORN')),
  CONSTRAINT ck_holding_enterprise_calendar_days_mode CHECK (operating_mode IN ('STORE_CLOSED', 'CUSTOM_HOURS', 'OPEN_HOLIDAY_RATE')),
  CONSTRAINT ck_holding_enterprise_calendar_days_policy CHECK (compensation_policy IN ('EXTRA_PAY', 'COMP_OFF_ONLY', 'EXTRA_PAY_OR_COMP_OFF'))
);

CREATE INDEX IF NOT EXISTS idx_holding_enterprise_calendar_days_scope_date
  ON holding.enterprise_calendar_days (scope_code, calendar_date);

ALTER TABLE holding.enterprise_calendar_days ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS service_role_full_access_enterprise_calendar_days ON holding.enterprise_calendar_days;
CREATE POLICY service_role_full_access_enterprise_calendar_days
  ON holding.enterprise_calendar_days
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON holding.enterprise_calendar_days TO service_role;

INSERT INTO holding.enterprise_calendar_days (
  scope_code, calendar_date, title_th, operating_mode, branch_codes,
  daily_wage_paid_when_closed, compensation_policy, ft_extra_pay_multiplier,
  pt_pay_multiplier, pt_flat_bonus_thb, notes, is_active
)
SELECT
  holiday.brand_code,
  holiday.holiday_date,
  COALESCE(NULLIF(holiday.holiday_name_th, ''), 'วันนักขัตฤกษ์'),
  'OPEN_HOLIDAY_RATE',
  '{}'::text[],
  false,
  CASE
    WHEN holiday.compensation_policy IN ('COMP_OFF', 'COMP_OFF_ONLY') THEN 'COMP_OFF_ONLY'
    WHEN holiday.compensation_policy = 'EXTRA_PAY_OR_COMP_OFF' THEN 'EXTRA_PAY_OR_COMP_OFF'
    ELSE 'EXTRA_PAY'
  END,
  COALESCE(holiday.ft_extra_pay_multiplier, 1),
  COALESCE(holiday.pt_pay_multiplier, 2),
  COALESCE(holiday.pt_flat_bonus_thb, 0),
  COALESCE(holiday.notes, ''),
  COALESCE(holiday.is_active, true)
FROM fnb.wfm_brand_holidays holiday
WHERE holiday.brand_code IN ('LUCKY_CUP', 'CHATORN')
  AND holiday.holiday_date IS NOT NULL
ON CONFLICT (scope_code, calendar_date) DO NOTHING;

INSERT INTO holding.enterprise_calendar_days (
  scope_code, calendar_date, title_th, operating_mode, branch_codes,
  daily_wage_paid_when_closed, compensation_policy, notes, is_active
) VALUES (
  'CHATORN',
  DATE '2027-01-01',
  'วันขึ้นปีใหม่',
  'STORE_CLOSED',
  '{}'::text[],
  false,
  'EXTRA_PAY',
  'ชาทรตะโหมดปิดร้านวันขึ้นปีใหม่',
  true
)
ON CONFLICT (scope_code, calendar_date) DO NOTHING;

COMMIT;
