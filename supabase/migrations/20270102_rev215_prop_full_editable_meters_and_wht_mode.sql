-- =============================================================================
-- rev215 — Property ERP master-data self-edit, meter holders, WHT borne mode
-- Additive / idempotent. Safe to re-run on Supabase Cloud.
-- NEVER DROP / rename / add NOT NULL columns on public schema tables.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1) rental_units — meter account holder names for PEA/PWA matching
-- -----------------------------------------------------------------------------
ALTER TABLE prop.rental_units ADD COLUMN IF NOT EXISTS electric_holder_name text;
ALTER TABLE prop.rental_units ADD COLUMN IF NOT EXISTS water_holder_name text;

COMMENT ON COLUMN prop.rental_units.electric_holder_name IS
  'ชื่อผู้ถือมิเตอร์ไฟฟ้าตามบิล กฟภ./กฟน. ใช้ตรวจสลิปและบัญชีผู้ใช้ไฟ';
COMMENT ON COLUMN prop.rental_units.water_holder_name IS
  'ชื่อผู้ถือมิเตอร์น้ำตามบิล กปภ./กปน./เทศบาล ใช้ตรวจสลิปและบัญชีผู้ใช้น้ำ';

-- -----------------------------------------------------------------------------
-- 2) lease_contracts — WHT borne mode + late fee
--    NONE            = no withholding
--    DEDUCTED        = tenant withholds 5% from rent, transfers net 95%
--    TENANT_BEAR_ALL = tenant bears WHT on behalf of landlord, transfers 100%
-- -----------------------------------------------------------------------------
ALTER TABLE prop.lease_contracts
  ADD COLUMN IF NOT EXISTS wht_borne_mode character varying(25) NOT NULL DEFAULT 'DEDUCTED';
ALTER TABLE prop.lease_contracts
  ADD COLUMN IF NOT EXISTS late_fee_per_month numeric NOT NULL DEFAULT 0;

ALTER TABLE prop.lease_contracts DROP CONSTRAINT IF EXISTS lease_contracts_wht_borne_mode_check;
ALTER TABLE prop.lease_contracts
  ADD CONSTRAINT lease_contracts_wht_borne_mode_check
  CHECK (wht_borne_mode IN ('NONE', 'DEDUCTED', 'TENANT_BEAR_ALL'));

COMMENT ON COLUMN prop.lease_contracts.wht_borne_mode IS
  'NONE | DEDUCTED | TENANT_BEAR_ALL — โหมดหัก ณ ที่จ่ายตามสัญญาเช่านิติบุคคล';
COMMENT ON COLUMN prop.lease_contracts.late_fee_per_month IS
  'ค่าปรับชำระล่าช้ารายเดือนตามสัญญา (บาท)';

-- -----------------------------------------------------------------------------
-- 3) land_estates.usage_category — allow seeded ภ.ด.ส. categories
--    Live baseline uses AGRICULTURAL / RESIDENTIAL_OTHER / COMMERCIAL_OR_RENTAL
--    while rev214 also stored RUBBER_PLANTATION / RENTAL_PROPERTY / etc.
-- -----------------------------------------------------------------------------
ALTER TABLE prop.land_estates DROP CONSTRAINT IF EXISTS land_estates_usage_category_check;
ALTER TABLE prop.land_estates
  ADD CONSTRAINT land_estates_usage_category_check
  CHECK (usage_category IN (
    'RUBBER_PLANTATION',
    'RENTAL_PROPERTY',
    'COMMERCIAL_SHOP',
    'VACANT_LAND',
    'RESIDENTIAL',
    'AGRICULTURAL',
    'RESIDENTIAL_MAIN',
    'RESIDENTIAL_OTHER',
    'COMMERCIAL_OR_RENTAL'
  ));

COMMIT;
