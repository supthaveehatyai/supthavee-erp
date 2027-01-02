-- =============================================================================
-- rev216 — Property ERP KYC vault fields, lease workflow, tenant document folder
-- Additive / idempotent. Safe to re-run on Supabase Cloud.
-- NEVER DROP / rename / add NOT NULL columns on public schema tables.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1) tenants — PDPA KYC fields from Thai ID card OCR
-- -----------------------------------------------------------------------------
ALTER TABLE prop.tenants ADD COLUMN IF NOT EXISTS registered_address text;
ALTER TABLE prop.tenants ADD COLUMN IF NOT EXISTS birth_date date;
ALTER TABLE prop.tenants ADD COLUMN IF NOT EXISTS id_card_expiry_date date;
ALTER TABLE prop.tenants ADD COLUMN IF NOT EXISTS is_lifetime_id_card boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN prop.tenants.registered_address IS
  'ที่อยู่ตามบัตรประชาชนหรือหนังสือรับรองนิติบุคคล';
COMMENT ON COLUMN prop.tenants.birth_date IS
  'วันเกิดผู้เช่าบุคคลธรรมดา จากบัตรประชาชน';
COMMENT ON COLUMN prop.tenants.id_card_expiry_date IS
  'วันหมดอายุบัตรประชาชน ว่างได้ถ้าเป็นบัตรตลอดชีพ';
COMMENT ON COLUMN prop.tenants.is_lifetime_id_card IS
  'จริงเมื่อบัตรประชาชนเป็นแบบตลอดชีพ';

-- -----------------------------------------------------------------------------
-- 2) lease_contracts — contract workflow + handover note
-- -----------------------------------------------------------------------------
ALTER TABLE prop.lease_contracts
  ADD COLUMN IF NOT EXISTS contract_workflow_status character varying(30) NOT NULL DEFAULT 'NONE';
ALTER TABLE prop.lease_contracts
  ADD COLUMN IF NOT EXISTS handover_items_note text;

ALTER TABLE prop.lease_contracts DROP CONSTRAINT IF EXISTS lease_contracts_contract_workflow_status_check;
ALTER TABLE prop.lease_contracts
  ADD CONSTRAINT lease_contracts_contract_workflow_status_check
  CHECK (contract_workflow_status IN ('NONE', 'DRAFT_REVIEW', 'SENT_TO_TENANT', 'SIGNED_ARCHIVED'));

COMMENT ON COLUMN prop.lease_contracts.contract_workflow_status IS
  'NONE | DRAFT_REVIEW | SENT_TO_TENANT | SIGNED_ARCHIVED';
COMMENT ON COLUMN prop.lease_contracts.handover_items_note IS
  'รายการกุญแจ ทรัพย์สิน และเลขมิเตอร์วันส่งมอบ';

-- -----------------------------------------------------------------------------
-- 3) tenant_documents — multi-file folder per tenant / lease
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS prop.tenant_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES prop.tenants(id),
  lease_id uuid REFERENCES prop.lease_contracts(id),
  unit_id uuid REFERENCES prop.rental_units(id),
  vault_doc_id uuid,
  doc_kind character varying(40) NOT NULL DEFAULT 'SIGNED_CONTRACT',
  doc_status character varying(30) NOT NULL DEFAULT 'DRAFT_REVIEW',
  title text NOT NULL,
  file_storage_path text NOT NULL,
  file_mime_type character varying(120) NOT NULL DEFAULT 'application/pdf',
  file_size_bytes bigint,
  notes text,
  uploaded_by uuid,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT tenant_documents_doc_kind_check
    CHECK (doc_kind IN (
      'DRAFT_CONTRACT',
      'SIGNED_CONTRACT',
      'REPLACEMENT_ADDENDUM',
      'HANDOVER_CHECKLIST',
      'OTHER_ATTACHMENT'
    )),
  CONSTRAINT tenant_documents_doc_status_check
    CHECK (doc_status IN ('DRAFT_REVIEW', 'SENT_TO_TENANT', 'SIGNED_ARCHIVED'))
);

CREATE INDEX IF NOT EXISTS tenant_documents_tenant_id_idx
  ON prop.tenant_documents (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tenant_documents_lease_id_idx
  ON prop.tenant_documents (lease_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON prop.tenant_documents TO authenticated, service_role;

COMMENT ON TABLE prop.tenant_documents IS
  'คลังเอกสารประจำผู้เช่า: ร่างสัญญา สัญญาเซ็นแล้ว บันทึกทดแทน และเอกสารแนบ';

COMMIT;
