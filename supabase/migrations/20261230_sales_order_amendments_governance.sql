-- Phase rev192: Controlled Sales Order amendments under Policy B (Risk-Based Maker-Checker).
-- Additive only. Safe to re-run on Supabase Cloud SQL Editor.
-- Does not drop, rename, or add NOT NULL columns to existing public tables.

ALTER TABLE public.documents
  ADD COLUMN IF NOT EXISTS revision_count integer DEFAULT 0;

COMMENT ON COLUMN public.documents.revision_count IS
  'Issued SO amendment revision counter. Starts at 0; increments when an amendment is applied.';

CREATE TABLE IF NOT EXISTS public.sales_order_amendment_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  amendment_no character varying(30) NOT NULL,
  document_id uuid NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
  doc_no character varying(50) NOT NULL,
  revision_no integer NOT NULL DEFAULT 1,
  status character varying(20) NOT NULL DEFAULT 'PENDING',
  risk_level character varying(10) NOT NULL DEFAULT 'LOW',
  risk_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  reason_category character varying(40) NOT NULL,
  reason_detail text NOT NULL,
  evidence_image_url text,
  before_snapshot_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  proposed_payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  diff_summary_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  before_grand_total numeric NOT NULL DEFAULT 0,
  proposed_grand_total numeric NOT NULL DEFAULT 0,
  deposit_deducted_snapshot numeric NOT NULL DEFAULT 0,
  requested_by uuid,
  requested_by_name text NOT NULL DEFAULT '',
  reviewed_by uuid,
  reviewed_by_name text,
  reviewed_at timestamptz,
  review_comment text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_sales_order_amendment_requests_no UNIQUE (amendment_no),
  CONSTRAINT sales_order_amendment_requests_status_chk
    CHECK (status IN ('PENDING', 'AUTO_APPLIED', 'APPROVED', 'REJECTED', 'CANCELLED')),
  CONSTRAINT sales_order_amendment_requests_risk_chk
    CHECK (risk_level IN ('LOW', 'HIGH'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_so_amendment_pending_per_document
  ON public.sales_order_amendment_requests (document_id)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_so_amendment_document_created
  ON public.sales_order_amendment_requests (document_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_so_amendment_status_created
  ON public.sales_order_amendment_requests (status, created_at DESC);

ALTER TABLE public.sales_order_amendment_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.sales_order_amendment_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.sales_order_amendment_requests TO service_role;

DROP POLICY IF EXISTS service_role_full_access_sales_order_amendment_requests
  ON public.sales_order_amendment_requests;
CREATE POLICY service_role_full_access_sales_order_amendment_requests
  ON public.sales_order_amendment_requests
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
