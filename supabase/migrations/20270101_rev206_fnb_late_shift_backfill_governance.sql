-- =============================================================================
-- rev206 — Controlled 3-day overdue shift backfill governance
-- Additive / idempotent. Safe to re-run on Supabase Cloud.
-- NEVER add NOT NULL columns on existing fnb tables.
-- =============================================================================

BEGIN;

ALTER TABLE fnb.shift_closings
  ADD COLUMN IF NOT EXISTS is_late_backfill boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS late_backfill_hours numeric,
  ADD COLUMN IF NOT EXISTS late_reason_category character varying(40),
  ADD COLUMN IF NOT EXISTS late_reason_text text,
  ADD COLUMN IF NOT EXISTS late_exec_ack_status character varying(30),
  ADD COLUMN IF NOT EXISTS late_exec_ack_by_user_id uuid,
  ADD COLUMN IF NOT EXISTS late_exec_ack_by_name character varying(150),
  ADD COLUMN IF NOT EXISTS late_exec_ack_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS late_exec_ack_note text;

COMMIT;
