-- =============================================================================
-- rev214 — Property & Real Estate ERP (prop schema)
-- บจก. ลิ่มวรวิวัฒน์ จำกัด: land deeds, Tabien Baan, meters, leases,
-- rent invoices/payments, KBANK statement lines, vacant holding expenses,
-- and annual land & building tax (ภ.ด.ส.) audit.
-- Additive / idempotent. Safe to re-run on Supabase Cloud.
-- NEVER DROP / rename / add NOT NULL columns on public schema tables.
-- =============================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS prop;
GRANT USAGE ON SCHEMA prop TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 1) land_estates — extend existing skeleton with deed / appraisal fields
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS prop.land_estates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  estate_code character varying(40) NOT NULL,
  estate_name_th text NOT NULL,
  usage_category character varying(30) NOT NULL,
  expense_target_workspace character varying(20) NOT NULL DEFAULT 'prop',
  province character varying(60),
  district character varying(60),
  subdistrict character varying(60),
  local_tax_authority text,
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT land_estates_estate_code_key UNIQUE (estate_code),
  CONSTRAINT land_estates_expense_target_workspace_check
    CHECK (expense_target_workspace IN ('prop', 'agri', 'fnb', 'supthavee')),
  CONSTRAINT land_estates_usage_category_check
    CHECK (usage_category IN ('RUBBER_PLANTATION', 'RENTAL_PROPERTY', 'COMMERCIAL_SHOP', 'VACANT_LAND', 'RESIDENTIAL'))
);

ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS title_deed_no character varying(80);
ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS land_no character varying(80);
ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS survey_page_no character varying(80);
ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS cadastral_sheet character varying(80);
ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS area_rai integer NOT NULL DEFAULT 0;
ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS area_ngan integer NOT NULL DEFAULT 0;
ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS area_sq_wah numeric NOT NULL DEFAULT 0;
ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS owner_holder_name text;
ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS lessor_legal_right_note text;
ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS appraised_value_baht numeric NOT NULL DEFAULT 0;
ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS is_individual_owner boolean NOT NULL DEFAULT false;
ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS vacant_consecutive_years integer NOT NULL DEFAULT 0;
ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS deed_front_vault_doc_id uuid;
ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS deed_front_storage_path text;
ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS deed_back_vault_doc_id uuid;
ALTER TABLE prop.land_estates ADD COLUMN IF NOT EXISTS deed_back_storage_path text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'land_estates_deed_front_vault_doc_id_fkey'
  ) THEN
    ALTER TABLE prop.land_estates
      ADD CONSTRAINT land_estates_deed_front_vault_doc_id_fkey
      FOREIGN KEY (deed_front_vault_doc_id) REFERENCES holding.corporate_documents(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'land_estates_deed_back_vault_doc_id_fkey'
  ) THEN
    ALTER TABLE prop.land_estates
      ADD CONSTRAINT land_estates_deed_back_vault_doc_id_fkey
      FOREIGN KEY (deed_back_vault_doc_id) REFERENCES holding.corporate_documents(id) ON DELETE SET NULL;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2) rental_units — houses / land plots, Tabien Baan, water & electric meters
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS prop.rental_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_code character varying(40) NOT NULL,
  house_no character varying(80) NOT NULL,
  unit_name_th text NOT NULL,
  unit_type character varying(30) NOT NULL DEFAULT 'HOUSE',
  estate_id uuid,
  zone_label character varying(80),
  address text,
  house_reg_code_11 character varying(30),
  house_reg_office text,
  house_head_name text,
  building_structure_type character varying(30) NOT NULL DEFAULT 'CONCRETE',
  usable_area_sqm numeric,
  built_year_be integer,
  house_book_front_vault_doc_id uuid,
  house_book_front_storage_path text,
  house_book_head_vault_doc_id uuid,
  house_book_head_storage_path text,
  standard_monthly_rent numeric NOT NULL DEFAULT 0,
  standard_deposit_months numeric NOT NULL DEFAULT 1.0,
  occupancy_status character varying(30) NOT NULL DEFAULT 'OCCUPIED',
  water_authority character varying(20) NOT NULL DEFAULT 'PWA',
  water_meter_no character varying(60),
  water_account_no character varying(60),
  last_water_reading numeric,
  electric_authority character varying(20) NOT NULL DEFAULT 'PEA',
  electric_meter_no character varying(60),
  electric_ca_no character varying(60),
  last_electric_reading numeric,
  meter_checked_at date,
  notes text,
  sort_order integer NOT NULL DEFAULT 10,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT rental_units_unit_code_key UNIQUE (unit_code),
  CONSTRAINT rental_units_unit_type_check
    CHECK (unit_type IN ('HOUSE', 'TOWNHOUSE', 'COMMERCIAL', 'LAND')),
  CONSTRAINT rental_units_building_structure_type_check
    CHECK (building_structure_type IN ('CONCRETE', 'HALF_WOOD', 'WOOD', 'WAREHOUSE', 'NONE')),
  CONSTRAINT rental_units_occupancy_status_check
    CHECK (occupancy_status IN ('OCCUPIED', 'VACANT', 'CARETAKER_FREE', 'MAINTENANCE')),
  CONSTRAINT rental_units_water_authority_check
    CHECK (water_authority IN ('PWA', 'MWA', 'MUNICIPAL', 'WELL', 'NONE')),
  CONSTRAINT rental_units_electric_authority_check
    CHECK (electric_authority IN ('PEA', 'MEA', 'NONE')),
  CONSTRAINT rental_units_estate_id_fkey
    FOREIGN KEY (estate_id) REFERENCES prop.land_estates(id) ON DELETE SET NULL,
  CONSTRAINT rental_units_house_book_front_vault_doc_id_fkey
    FOREIGN KEY (house_book_front_vault_doc_id) REFERENCES holding.corporate_documents(id) ON DELETE SET NULL,
  CONSTRAINT rental_units_house_book_head_vault_doc_id_fkey
    FOREIGN KEY (house_book_head_vault_doc_id) REFERENCES holding.corporate_documents(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_prop_rental_units_estate ON prop.rental_units (estate_id);
CREATE INDEX IF NOT EXISTS idx_prop_rental_units_house_no ON prop.rental_units (house_no);

-- -----------------------------------------------------------------------------
-- 3) land_tax_assessments — annual ภ.ด.ส.3 / ภ.ด.ส.6 audit
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS prop.land_tax_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tax_year_be integer NOT NULL,
  estate_id uuid NOT NULL,
  unit_id uuid,
  pds_doc_no character varying(80),
  assessed_usage_by_authority character varying(30),
  actual_usage_category character varying(30),
  notice_received_date date,
  appeal_deadline_date date,
  payment_due_date date,
  system_estimated_tax numeric NOT NULL DEFAULT 0,
  authority_billed_tax numeric NOT NULL DEFAULT 0,
  final_paid_tax numeric NOT NULL DEFAULT 0,
  tax_payer_party character varying(25) NOT NULL DEFAULT 'LANDLORD',
  audit_status character varying(30) NOT NULL DEFAULT 'PENDING_REVIEW',
  pds_notice_vault_doc_id uuid,
  pds_notice_storage_path text,
  tax_receipt_vault_doc_id uuid,
  tax_receipt_storage_path text,
  notes text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT land_tax_assessments_tax_payer_party_check
    CHECK (tax_payer_party IN ('LANDLORD', 'TENANT_REIMBURSE')),
  CONSTRAINT land_tax_assessments_audit_status_check
    CHECK (audit_status IN ('PENDING_REVIEW', 'VERIFIED_MATCH', 'DISCREPANCY_APPEALING', 'PAID_COMPLETED')),
  CONSTRAINT land_tax_assessments_estate_id_fkey
    FOREIGN KEY (estate_id) REFERENCES prop.land_estates(id) ON DELETE CASCADE,
  CONSTRAINT land_tax_assessments_unit_id_fkey
    FOREIGN KEY (unit_id) REFERENCES prop.rental_units(id) ON DELETE SET NULL,
  CONSTRAINT land_tax_assessments_pds_notice_vault_doc_id_fkey
    FOREIGN KEY (pds_notice_vault_doc_id) REFERENCES holding.corporate_documents(id) ON DELETE SET NULL,
  CONSTRAINT land_tax_assessments_tax_receipt_vault_doc_id_fkey
    FOREIGN KEY (tax_receipt_vault_doc_id) REFERENCES holding.corporate_documents(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_prop_land_tax_year ON prop.land_tax_assessments (tax_year_be DESC, estate_id);

-- -----------------------------------------------------------------------------
-- 4) tenants
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS prop.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_code character varying(40) NOT NULL,
  tenant_type character varying(20) NOT NULL DEFAULT 'INDIVIDUAL',
  display_name text NOT NULL,
  legal_full_name text,
  nickname character varying(80),
  tax_id_or_citizen_id character varying(20),
  vat_branch_code character varying(10) NOT NULL DEFAULT '00000',
  phone character varying(50),
  line_display_name character varying(150),
  line_user_id character varying(100),
  id_card_vault_path text,
  kyc_recovery_status character varying(30) NOT NULL DEFAULT 'PENDING_FLOOD_RECOVERY',
  payer_account_hints text[] NOT NULL DEFAULT '{}'::text[],
  payer_names text[] NOT NULL DEFAULT '{}'::text[],
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT tenants_tenant_code_key UNIQUE (tenant_code),
  CONSTRAINT tenants_tenant_type_check CHECK (tenant_type IN ('INDIVIDUAL', 'CORPORATE')),
  CONSTRAINT tenants_kyc_recovery_status_check
    CHECK (kyc_recovery_status IN ('PENDING_FLOOD_RECOVERY', 'PARTIAL_INFO', 'VERIFIED_COMPLETE'))
);

-- -----------------------------------------------------------------------------
-- 5) lease_contracts
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS prop.lease_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_no character varying(40) NOT NULL,
  unit_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  legal_entity_id uuid,
  receiving_bank_account_id uuid,
  lease_origin character varying(25) NOT NULL DEFAULT 'LEGACY_PRE_2570',
  lease_usage_purpose character varying(25) NOT NULL DEFAULT 'RESIDENTIAL',
  land_tax_borne_by character varying(25) NOT NULL DEFAULT 'LANDLORD',
  contract_status character varying(30) NOT NULL DEFAULT 'ACTIVE',
  start_date date,
  end_date date,
  corporate_cutover_date date NOT NULL DEFAULT DATE '2027-01-01',
  monthly_rent numeric NOT NULL DEFAULT 0,
  billing_due_day integer NOT NULL DEFAULT 5,
  vat_mode character varying(20) NOT NULL DEFAULT 'EXEMPT',
  wht_rate_pct numeric NOT NULL DEFAULT 0,
  agreed_deposit_amount numeric,
  deposit_months numeric,
  deposit_holder_type character varying(30) NOT NULL DEFAULT 'LEGACY_INDIVIDUAL',
  deposit_verification_status character varying(35) NOT NULL DEFAULT 'UNVERIFIED_FLOOD_LOSS',
  deposit_receipt_doc_no character varying(40),
  deposit_received_date date,
  deposit_deducted_amount numeric NOT NULL DEFAULT 0,
  deposit_refunded_amount numeric NOT NULL DEFAULT 0,
  deposit_evidence_note text,
  move_in_water_reading numeric,
  move_in_electric_reading numeric,
  move_out_water_reading numeric,
  move_out_electric_reading numeric,
  stamp_duty_amount numeric NOT NULL DEFAULT 0,
  is_stamp_duty_affixed boolean NOT NULL DEFAULT false,
  contract_vault_doc_id uuid,
  contract_vault_path text,
  notes text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT lease_contracts_contract_no_key UNIQUE (contract_no),
  CONSTRAINT lease_contracts_billing_due_day_check CHECK (billing_due_day >= 1 AND billing_due_day <= 31),
  CONSTRAINT lease_contracts_lease_origin_check
    CHECK (lease_origin IN ('LEGACY_PRE_2570', 'NEW_CORP_2570')),
  CONSTRAINT lease_contracts_lease_usage_purpose_check
    CHECK (lease_usage_purpose IN ('RESIDENTIAL', 'COMMERCIAL', 'LAND_LEASE')),
  CONSTRAINT lease_contracts_land_tax_borne_by_check
    CHECK (land_tax_borne_by IN ('LANDLORD', 'TENANT')),
  CONSTRAINT lease_contracts_contract_status_check
    CHECK (contract_status IN ('ACTIVE', 'ENDED', 'TERMINATED_ABSCONDED', 'DRAFT')),
  CONSTRAINT lease_contracts_vat_mode_check
    CHECK (vat_mode IN ('EXEMPT', 'EXCLUSIVE', 'INCLUSIVE')),
  CONSTRAINT lease_contracts_deposit_holder_type_check
    CHECK (deposit_holder_type IN ('LEGACY_INDIVIDUAL', 'COMPANY_LIMWONWIWAT', 'NONE')),
  CONSTRAINT lease_contracts_deposit_verification_status_check
    CHECK (deposit_verification_status IN (
      'UNVERIFIED_FLOOD_LOSS', 'TENANT_DECLARED', 'MUTUALLY_CONFIRMED',
      'NEW_CONTRACT_COLLECTED', 'SETTLED_RETURNED'
    )),
  CONSTRAINT lease_contracts_unit_id_fkey
    FOREIGN KEY (unit_id) REFERENCES prop.rental_units(id) ON DELETE RESTRICT,
  CONSTRAINT lease_contracts_tenant_id_fkey
    FOREIGN KEY (tenant_id) REFERENCES prop.tenants(id) ON DELETE RESTRICT,
  CONSTRAINT lease_contracts_legal_entity_id_fkey
    FOREIGN KEY (legal_entity_id) REFERENCES holding.legal_entities(id) ON DELETE SET NULL,
  CONSTRAINT lease_contracts_receiving_bank_account_id_fkey
    FOREIGN KEY (receiving_bank_account_id) REFERENCES holding.bank_accounts(id) ON DELETE SET NULL,
  CONSTRAINT lease_contracts_contract_vault_doc_id_fkey
    FOREIGN KEY (contract_vault_doc_id) REFERENCES holding.corporate_documents(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_prop_lease_contracts_unit ON prop.lease_contracts (unit_id, contract_status);

-- -----------------------------------------------------------------------------
-- 6) rent_invoices
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS prop.rent_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_no character varying(40) NOT NULL,
  period_ym character varying(7) NOT NULL,
  lease_id uuid NOT NULL,
  unit_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  invoice_date date NOT NULL DEFAULT CURRENT_DATE,
  due_date date NOT NULL,
  base_rent_amount numeric NOT NULL DEFAULT 0,
  extra_charge_amount numeric NOT NULL DEFAULT 0,
  extra_charge_note text,
  discount_amount numeric NOT NULL DEFAULT 0,
  gross_amount numeric NOT NULL DEFAULT 0,
  vat_amount numeric NOT NULL DEFAULT 0,
  wht_rate_pct numeric NOT NULL DEFAULT 0,
  expected_wht_amount numeric NOT NULL DEFAULT 0,
  expected_net_transfer numeric NOT NULL DEFAULT 0,
  paid_amount numeric NOT NULL DEFAULT 0,
  payment_status character varying(25) NOT NULL DEFAULT 'UNPAID',
  wht_cert_status character varying(25) NOT NULL DEFAULT 'NOT_REQUIRED',
  receipt_no character varying(40),
  paid_at timestamp with time zone,
  notes text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT rent_invoices_invoice_no_key UNIQUE (invoice_no),
  CONSTRAINT rent_invoices_lease_id_period_ym_key UNIQUE (lease_id, period_ym),
  CONSTRAINT rent_invoices_payment_status_check
    CHECK (payment_status IN ('UNPAID', 'PARTIAL', 'PAID', 'WAIVED', 'VOID')),
  CONSTRAINT rent_invoices_wht_cert_status_check
    CHECK (wht_cert_status IN ('NOT_REQUIRED', 'PENDING_50TAWI', 'RECEIVED_50TAWI')),
  CONSTRAINT rent_invoices_lease_id_fkey
    FOREIGN KEY (lease_id) REFERENCES prop.lease_contracts(id) ON DELETE RESTRICT,
  CONSTRAINT rent_invoices_unit_id_fkey
    FOREIGN KEY (unit_id) REFERENCES prop.rental_units(id) ON DELETE RESTRICT,
  CONSTRAINT rent_invoices_tenant_id_fkey
    FOREIGN KEY (tenant_id) REFERENCES prop.tenants(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_prop_rent_invoices_period ON prop.rent_invoices (period_ym, payment_status);

-- -----------------------------------------------------------------------------
-- 7) rent_payments
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS prop.rent_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_no character varying(40) NOT NULL,
  payment_kind character varying(25) NOT NULL DEFAULT 'RENT',
  invoice_id uuid,
  lease_id uuid,
  unit_id uuid,
  tenant_id uuid,
  receiving_bank_account_id uuid,
  receiving_channel_bucket character varying(30) NOT NULL DEFAULT 'CORP_KBANK',
  transfer_date date NOT NULL DEFAULT CURRENT_DATE,
  transfer_time character varying(10),
  amount_received numeric NOT NULL DEFAULT 0,
  rent_allocated_amount numeric NOT NULL DEFAULT 0,
  deposit_allocated_amount numeric NOT NULL DEFAULT 0,
  wht_deducted_amount numeric NOT NULL DEFAULT 0,
  trans_ref character varying(120),
  slip_fingerprint text,
  sender_bank character varying(80),
  sender_name text,
  sender_account_hint character varying(80),
  payee_name text,
  payee_account character varying(80),
  slip_storage_bucket character varying(60) NOT NULL DEFAULT 'financial_slips',
  slip_storage_path text,
  statement_line_id uuid,
  recorded_by uuid,
  notes text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT rent_payments_payment_no_key UNIQUE (payment_no),
  CONSTRAINT rent_payments_payment_kind_check
    CHECK (payment_kind IN ('RENT', 'SECURITY_DEPOSIT', 'MIXED_MOVE_IN')),
  CONSTRAINT rent_payments_receiving_channel_bucket_check
    CHECK (receiving_channel_bucket IN ('CORP_KBANK', 'LEGACY_TRANSITION_ACCOUNT', 'CASH')),
  CONSTRAINT rent_payments_invoice_id_fkey
    FOREIGN KEY (invoice_id) REFERENCES prop.rent_invoices(id) ON DELETE SET NULL,
  CONSTRAINT rent_payments_lease_id_fkey
    FOREIGN KEY (lease_id) REFERENCES prop.lease_contracts(id) ON DELETE SET NULL,
  CONSTRAINT rent_payments_unit_id_fkey
    FOREIGN KEY (unit_id) REFERENCES prop.rental_units(id) ON DELETE SET NULL,
  CONSTRAINT rent_payments_tenant_id_fkey
    FOREIGN KEY (tenant_id) REFERENCES prop.tenants(id) ON DELETE SET NULL,
  CONSTRAINT rent_payments_receiving_bank_account_id_fkey
    FOREIGN KEY (receiving_bank_account_id) REFERENCES holding.bank_accounts(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_prop_rent_payments_date ON prop.rent_payments (transfer_date DESC);

-- -----------------------------------------------------------------------------
-- 8) bank_statement_lines — KBANK reconcile
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS prop.bank_statement_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bank_account_id uuid,
  bank_code character varying(20) NOT NULL DEFAULT 'KBANK',
  account_no character varying(50),
  tx_date date NOT NULL,
  tx_time character varying(10),
  description text,
  channel character varying(100),
  deposit_amount numeric NOT NULL DEFAULT 0,
  withdrawal_amount numeric NOT NULL DEFAULT 0,
  balance_amount numeric,
  payer_hint text,
  row_hash text NOT NULL,
  match_status character varying(25) NOT NULL DEFAULT 'UNMATCHED',
  matched_payment_id uuid,
  matched_invoice_id uuid,
  notes text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT bank_statement_lines_row_hash_key UNIQUE (row_hash),
  CONSTRAINT bank_statement_lines_match_status_check
    CHECK (match_status IN ('UNMATCHED', 'MATCHED', 'IGNORED')),
  CONSTRAINT bank_statement_lines_bank_account_id_fkey
    FOREIGN KEY (bank_account_id) REFERENCES holding.bank_accounts(id) ON DELETE SET NULL,
  CONSTRAINT bank_statement_lines_matched_payment_id_fkey
    FOREIGN KEY (matched_payment_id) REFERENCES prop.rent_payments(id) ON DELETE SET NULL,
  CONSTRAINT bank_statement_lines_matched_invoice_id_fkey
    FOREIGN KEY (matched_invoice_id) REFERENCES prop.rent_invoices(id) ON DELETE SET NULL
);

-- -----------------------------------------------------------------------------
-- 9) unit_holding_expenses — vacant-unit meter maintenance
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS prop.unit_holding_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id uuid NOT NULL,
  expense_date date NOT NULL DEFAULT CURRENT_DATE,
  period_ym character varying(7) NOT NULL,
  expense_category character varying(35) NOT NULL DEFAULT 'WATER_ELECTRIC_MIN',
  water_amount numeric NOT NULL DEFAULT 0,
  electric_amount numeric NOT NULL DEFAULT 0,
  other_amount numeric NOT NULL DEFAULT 0,
  total_amount numeric NOT NULL DEFAULT 0,
  paid_from_bank_account_id uuid,
  bill_ref_no character varying(80),
  receipt_storage_path text,
  notes text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT unit_holding_expenses_expense_category_check
    CHECK (expense_category IN (
      'WATER_METER_MAINT', 'ELECTRIC_METER_MAINT', 'WATER_ELECTRIC_MIN',
      'UNPAID_TENANT_UTILITY', 'REPAIR_RENOVATION', 'LAND_CLEARING_TAX', 'OTHER'
    )),
  CONSTRAINT unit_holding_expenses_unit_id_fkey
    FOREIGN KEY (unit_id) REFERENCES prop.rental_units(id) ON DELETE CASCADE,
  CONSTRAINT unit_holding_expenses_paid_from_bank_account_id_fkey
    FOREIGN KEY (paid_from_bank_account_id) REFERENCES holding.bank_accounts(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_prop_holding_expenses_period ON prop.unit_holding_expenses (period_ym, unit_id);

-- -----------------------------------------------------------------------------
-- RLS + service_role full access
-- -----------------------------------------------------------------------------
ALTER TABLE prop.land_estates ENABLE ROW LEVEL SECURITY;
ALTER TABLE prop.rental_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE prop.land_tax_assessments ENABLE ROW LEVEL SECURITY;
ALTER TABLE prop.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE prop.lease_contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE prop.rent_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE prop.rent_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE prop.bank_statement_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE prop.unit_holding_expenses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS service_role_all ON prop.land_estates;
CREATE POLICY service_role_all ON prop.land_estates FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS service_role_all ON prop.rental_units;
CREATE POLICY service_role_all ON prop.rental_units FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS service_role_all ON prop.land_tax_assessments;
CREATE POLICY service_role_all ON prop.land_tax_assessments FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS service_role_all ON prop.tenants;
CREATE POLICY service_role_all ON prop.tenants FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS service_role_all ON prop.lease_contracts;
CREATE POLICY service_role_all ON prop.lease_contracts FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS service_role_all ON prop.rent_invoices;
CREATE POLICY service_role_all ON prop.rent_invoices FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS service_role_all ON prop.rent_payments;
CREATE POLICY service_role_all ON prop.rent_payments FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS service_role_all ON prop.bank_statement_lines;
CREATE POLICY service_role_all ON prop.bank_statement_lines FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS service_role_all ON prop.unit_holding_expenses;
CREATE POLICY service_role_all ON prop.unit_holding_expenses FOR ALL TO service_role USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON prop.land_estates TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON prop.rental_units TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON prop.land_tax_assessments TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON prop.tenants TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON prop.lease_contracts TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON prop.rent_invoices TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON prop.rent_payments TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON prop.bank_statement_lines TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON prop.unit_holding_expenses TO service_role;

COMMIT;
