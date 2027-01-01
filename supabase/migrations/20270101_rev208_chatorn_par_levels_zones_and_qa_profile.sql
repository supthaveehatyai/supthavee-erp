-- ============================================================================
-- SURGICAL MIGRATION (rev208 — CHATORN PAR LEVELS, BAR ZONE LABELS & QA PROFILE)
-- CHATORN ONLY — ZERO IMPACT ON LUCKY CUP OR SUPTHAVEE
-- 1) Update FRONT_DISPLAY zone labels on CT-KLN, CT-BNP, CT-NMM from
--    'ชั้นโชว์หน้าร้าน / ตู้หน้า' to 'หน้าบาร์ชงเครื่องดื่ม / หน้าบาร์' (keeping location_code intact)
-- 2) Seed 19 core high-runner Par Levels (min_par_count_qty & lead_time_days)
--    across CT-KLN, CT-BNP, CT-NMM in fnb.branch_item_par_levels
-- 3) Seed default Chatorn QA Audit Profile ('QA_STANDARD') in fnb.audit_export_profiles
--    with beverage-focused sections (prep_base_wip_logs=true, bakery_display_waves=false)
-- ============================================================================

BEGIN;

-- 1. ปรับชื่อเรียกโซนที่ 1 (FRONT_DISPLAY) ของชาทรทั้ง 3 สาขาให้ตรงหน้างานจริง ('หน้าบาร์ชงเครื่องดื่ม' / 'หน้าบาร์')
--    โดยไม่เปลี่ยน location_code หรือ zone_type (Trigger จะซิงก์ชื่อไปที่ fnb.branch_storage_zones อัตโนมัติ)
UPDATE fnb.storage_locations
   SET location_name_th = CASE branch_code
         WHEN 'CT-KLN' THEN 'หน้าบาร์ชงเครื่องดื่ม (คลองแงะ)'
         WHEN 'CT-BNP' THEN 'หน้าบาร์ชงเครื่องดื่ม (บ้านพรุ)'
         WHEN 'CT-NMM' THEN 'หน้าบาร์ชงเครื่องดื่ม (นาหม่อม)'
         ELSE location_name_th
       END,
       short_label = 'หน้าบาร์'
 WHERE branch_code IN ('CT-KLN', 'CT-BNP', 'CT-NMM')
   AND zone_type = 'FRONT_DISPLAY';

-- 2. ตั้งจุดเตือนสต็อกขั้นต่ำเริ่มต้น (Par Levels) สำหรับวัตถุดิบหลักและบรรจุภัณฑ์ 19 รายการของชาทรทั้ง 3 สาขา
WITH par_src (short_code, min_qty, lead_days) AS (
  VALUES
    ('BT-LEAF',    2::numeric, 2),
    ('JT-LEAF',    2::numeric, 2),
    ('MT-LEAF',    1::numeric, 2),
    ('MP',         2::numeric, 3),
    ('CF-BEAN',    2::numeric, 2),
    ('COCOA',      2::numeric, 2),
    ('SCM',        4::numeric, 2),
    ('EVM',        6::numeric, 2),
    ('MK',         2::numeric, 1),
    ('BEAR-MK',   12::numeric, 2),
    ('SUGAR',      3::numeric, 2),
    ('CREAMER',    2::numeric, 2),
    ('PEARL-RAW',  2::numeric, 2),
    ('STR-FRZ',    2::numeric, 2),
    ('CUP-22',     4::numeric, 3),
    ('CUP-16',     2::numeric, 3),
    ('LID-95',     4::numeric, 3),
    ('STRAW',      3::numeric, 3),
    ('PBAG-SET',   2::numeric, 3)
),
chatorn_branches (branch_code) AS (
  VALUES ('CT-KLN'::varchar), ('CT-BNP'::varchar), ('CT-NMM'::varchar)
)
INSERT INTO fnb.branch_item_par_levels (
  branch_code,
  item_id,
  min_par_count_qty,
  lead_time_days,
  alert_enabled,
  is_below_par,
  updated_at
)
SELECT
  b.branch_code,
  i.id,
  p.min_qty,
  p.lead_days,
  true,
  false,
  now()
FROM chatorn_branches b
CROSS JOIN par_src p
JOIN fnb.items i
  ON i.brand_scope = 'CHATORN'
 AND i.short_code = p.short_code
 AND i.is_active = true
WHERE NOT EXISTS (
  SELECT 1
  FROM fnb.branch_item_par_levels existing
  WHERE existing.branch_code = b.branch_code
    AND existing.item_id = i.id
);

-- ซิงก์ค่า reorder_point_count_qty บนทะเบียนวัตถุดิบหลักของชาทรให้สอดคล้องกับ Par Level มาตรฐานสาขา
WITH par_src (short_code, min_qty) AS (
  VALUES
    ('BT-LEAF',    2::numeric),
    ('JT-LEAF',    2::numeric),
    ('MT-LEAF',    1::numeric),
    ('MP',         2::numeric),
    ('CF-BEAN',    2::numeric),
    ('COCOA',      2::numeric),
    ('SCM',        4::numeric),
    ('EVM',        6::numeric),
    ('MK',         2::numeric),
    ('BEAR-MK',   12::numeric),
    ('SUGAR',      3::numeric),
    ('CREAMER',    2::numeric),
    ('PEARL-RAW',  2::numeric),
    ('STR-FRZ',    2::numeric),
    ('CUP-22',     4::numeric),
    ('CUP-16',     2::numeric),
    ('LID-95',     4::numeric),
    ('STRAW',      3::numeric),
    ('PBAG-SET',   2::numeric)
)
UPDATE fnb.items i
   SET reorder_point_count_qty = p.min_qty,
       updated_at = now()
  FROM par_src p
 WHERE i.brand_scope = 'CHATORN'
   AND i.short_code = p.short_code
   AND COALESCE(i.reorder_point_count_qty, 0) = 0;

-- 3. สร้างแม่แบบรายงานตรวจมาตรฐานสาขา ('QA_STANDARD') ของชาทรตะโหมด (เปิดหมวดต้มเบส/ความสะอาด/ซอส/ล็อตFEFO/เครื่องชง 1 หัวชง และปิดหมวดตู้เบเกอรี่)
INSERT INTO fnb.audit_export_profiles (
  brand_code,
  profile_code,
  profile_name_th,
  included_sections,
  selected_cleaning_spot_ids,
  custom_extra_topics,
  report_header_title,
  signoff_titles,
  is_default,
  is_active,
  updated_at
)
SELECT
  'CHATORN',
  'QA_STANDARD',
  'ชุดมาตรฐานตรวจคุณภาพสาขา ชาทรตะโหมด',
  '{"prep_base_wip_logs": true, "bakery_display_waves": false, "cleaning_spot_photos": true, "open_sauce_bar_expiry": true, "backroom_fefo_expiry_lots": true, "espresso_shot_calibration": true, "expired_destruction_photos": true, "grinder_and_syrup_calibration": false}'::jsonb,
  '{}'::uuid[],
  '[]'::jsonb,
  'รายงานตรวจสอบมาตรฐานคุณภาพและสุขอนามัยหน้าร้าน · ชาทรตะโหมด (บจก. จัสมิน พลัส จำกัด)',
  ARRAY['ผู้รับผิดชอบประจำสาขา'::text, 'ผู้บริหารตรวจสอบมาตรฐาน (บจก. จัสมิน พลัส จำกัด)'::text],
  true,
  true,
  now()
WHERE NOT EXISTS (
  SELECT 1
  FROM fnb.audit_export_profiles ap
  WHERE ap.brand_code = 'CHATORN'
    AND ap.profile_code = 'QA_STANDARD'
);

COMMIT;
