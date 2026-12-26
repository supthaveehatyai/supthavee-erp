-- =============================================================================
-- Phase 34.97 — Governed Shift Takeover & Dual-PIN Quorum
-- Evidence copy of the SQL already applied on Supabase Cloud.
-- Adds nullable takeover columns and records the RPC contract used by the
-- storefront Dual-PIN takeover flow. Function bodies stay on Cloud.
-- =============================================================================

ALTER TABLE fnb.wfm_shift_requests
  ADD COLUMN IF NOT EXISTS takeover_mode text,
  ADD COLUMN IF NOT EXISTS owner_pin_status text,
  ADD COLUMN IF NOT EXISTS owner_original_checkin_at timestamptz,
  ADD COLUMN IF NOT EXISTS takeover_cutoff_at timestamptz,
  ADD COLUMN IF NOT EXISTS onsite_approver_tier text,
  ADD COLUMN IF NOT EXISTS onsite_approver_user_id uuid,
  ADD COLUMN IF NOT EXISTS onsite_approver_name text;

COMMENT ON COLUMN fnb.wfm_shift_requests.takeover_mode IS
  'FULL_SHIFT_MISTAKE | MID_SHIFT_HANDOVER';
COMMENT ON COLUMN fnb.wfm_shift_requests.owner_pin_status IS
  'VERIFIED_BY_PIN | ABSENT_EMERGENCY_BYPASS';

-- Cloud upgrades already applied:
-- * fnb.leave_unused_shift_crew_seat clears ghost check-ins in
--   wfm_attendance_checkins and wfm_roster_assignments when a seat is withdrawn
--   before work is submitted.
-- * fnb.get_employee_daily_checkin_context returns currently_in_live_crew and
--   checked_in_time_th on each branch_rosters row.
-- * fnb.execute_governed_shift_takeover(
--     p_branch_code text,
--     p_work_date date,
--     p_shift_slot text,
--     p_user_id uuid,
--     p_staff_name text,
--     p_replaced_employee_id uuid,
--     p_takeover_mode text,
--     p_owner_absent_emergency boolean,
--     p_approver_user_id uuid,
--     p_approver_name text,
--     p_approver_tier text,
--     p_deviation_type text,
--     p_deviation_reason text,
--     p_swap_return_date date
--   ) posts the live seat change and a GOVERNED_TAKEOVER request.
-- * fnb.review_wfm_shift_request_v2 accepts origin_source = GOVERNED_TAKEOVER.
