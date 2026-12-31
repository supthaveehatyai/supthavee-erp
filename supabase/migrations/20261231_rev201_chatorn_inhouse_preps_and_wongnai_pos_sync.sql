-- =============================================================================
-- rev201 — Chatorn in-house preps SJ/PL, Wongnai POS catalog/price sync
-- CHATORN ONLY. Additive / idempotent. Safe to re-run on Supabase Cloud.
-- NEVER add NOT NULL columns on existing fnb tables.
-- =============================================================================

BEGIN;

ALTER TABLE fnb.prep_bases
  ADD COLUMN IF NOT EXISTS is_daily_overnight_carry boolean DEFAULT true;

-- 1) Seed frozen strawberry and Milo powder used by in-house sauce / Milo drinks
INSERT INTO fnb.items (
  short_code, brand_scope, item_category, name_th, recipe_uom, base_uom_label,
  count_uom, recipe_per_count_uom, default_purchase_uom, recipe_per_purchase_uom,
  has_carton_uom, packs_per_carton, carton_uom_label,
  requires_expiry_tracking, shelf_life_months, shelf_life_value, shelf_life_unit, shelf_life_text,
  approval_status, is_provisional_hidden, is_active, sort_order, default_vat_mode
)
SELECT s.short_code, 'CHATORN', 'RAW_MATERIAL', s.name_th, 'g', 'g',
  'ถุง', 1000, 'ถุง', 1000,
  false, NULL, 'ลัง',
  true, 12, 12, 'MONTHS', '12 เดือน',
  'APPROVED', false, true, s.sort_order, 'INC_VAT'
FROM (VALUES
  ('STR-FRZ', 'สตรอว์เบอร์รี่แช่แข็ง (กวนซอสชาทร)', 408),
  ('MILO', 'ผงไมโลเข้มข้น', 105)
) AS s(short_code, name_th, sort_order)
WHERE NOT EXISTS (
  SELECT 1 FROM fnb.items ex WHERE ex.brand_scope = 'CHATORN' AND ex.short_code = s.short_code
);

UPDATE fnb.items
SET name_th = CASE short_code
      WHEN 'STR-FRZ' THEN 'สตรอว์เบอร์รี่แช่แข็ง (กวนซอสชาทร)'
      WHEN 'MILO' THEN 'ผงไมโลเข้มข้น'
      ELSE name_th
    END,
    is_active = true,
    is_provisional_hidden = false,
    approval_status = 'APPROVED',
    updated_at = now()
WHERE brand_scope = 'CHATORN' AND short_code IN ('STR-FRZ', 'MILO');

INSERT INTO fnb.item_uom_conversions (
  item_id, uom_code, unit_short_name, uom_label, parent_unit_name, qty_per_parent,
  multiplier_to_count_uom, recipe_qty_per_unit, is_base_count_unit, sort_order, is_active, approval_status
)
SELECT i.id, 'BASE_COUNT', 'ถุง', 'ถุง', NULL, NULL, 1, 1000, true, 10, true, 'APPROVED'
FROM fnb.items i
WHERE i.brand_scope = 'CHATORN' AND i.short_code IN ('STR-FRZ', 'MILO')
  AND NOT EXISTS (
    SELECT 1 FROM fnb.item_uom_conversions ex WHERE ex.item_id = i.id AND ex.is_base_count_unit = true
  );

-- 2) Archive unused purchased strawberry jam SKU after drinks switch to SJ
UPDATE fnb.items
SET is_active = false,
    archive_reason = 'เลิกใช้ซอสซื้อสำเร็จ เปลี่ยนเป็นกวนซอสสตรอว์เบอร์รี่หน้าบาร์ (เบส SJ)',
    archived_at = COALESCE(archived_at, now()),
    updated_at = now()
WHERE brand_scope = 'CHATORN' AND short_code = 'STR-JAM';

-- 3) Upsert in-house preps SJ / PL (not daily overnight liquid carry)
INSERT INTO fnb.prep_bases (
  brand_code, base_code, base_name_th, yield_qty_ml,
  open_shelf_life_mode, open_shelf_life_value, shelf_life_hours,
  sort_order, is_active, availability_mode, notes, is_daily_overnight_carry
) VALUES
  ('CHATORN', 'SJ', 'ซอสสตรอว์เบอร์รี่กวนสูตรชาทร (สตรอว์เบอร์รี่ 1 กก. = ~1,450 g · เก็บ 7-10 วัน)', 1450.00, 'DAYS_AFTER_OPEN', 10, 240, 50, true, 'AVAILABLE',
   '1. พักสตรอว์เบอร์รี่แช่แข็ง 1 กก. คลายตัว 1-2 ชม. บีบให้แตกเทลงหม้อ + น้ำเปล่า 150 ml เปิดเตา 1,600 องศา' || chr(10) ||
   '2. ตวงน้ำตาลทราย 500 g + เกลือ 7.5 g เมื่อเดือดแล้วเทลงหม้อ เคี่ยวไฟเดือดประมาณ 15 นาที ปิดไฟพักให้เย็นสนิท' || chr(10) ||
   '3. เมื่อซอสเย็นสนิทเติมน้ำมะนาว 15 ml คนให้เข้ากัน บรรจุขวดปิดสนิทแช่ตู้เย็น/ลังน้ำแข็งเก็บได้ 7-10 วัน (กวน 2 กก. คูณสูตรตามสัดส่วน)',
   false),
  ('CHATORN', 'PL', 'ต้มไข่มุกหน้าบาร์ (ไข่มุกดิบ 1 กก. · ต้ม 30 นาที + อบ 30 นาที)', 2000.00, 'DAILY_EOD', 1, 8, 60, true, 'AVAILABLE',
   '1. ต้มน้ำเปล่า 4 ลิตร (4,000 ml) เปิดเตา 2,000 องศา ระหว่างรอน้ำเดือดนำไข่มุกดิบ 1 ถุง (1,000 g) มาร่อนในตะแกรง' || chr(10) ||
   '2. เมื่อน้ำเดือดเทไข่มุกลงหม้อ คนต่อเนื่องประมาณ 3 นาที แล้วเบาไฟกลางต้มต่อ 30 นาที (คอยคนเป็นระยะไม่ให้ติดก้นหม้อ)' || chr(10) ||
   '3. ครบเวลาปิดเตาและปิดฝาอบต่ออีก 30 นาที ล้างน้ำเชื่อมพร้อมตักเสิร์ฟ (เคลียร์วันต่อวัน)',
   false)
ON CONFLICT (brand_code, base_code) DO UPDATE SET
  base_name_th = EXCLUDED.base_name_th,
  yield_qty_ml = EXCLUDED.yield_qty_ml,
  open_shelf_life_mode = EXCLUDED.open_shelf_life_mode,
  open_shelf_life_value = EXCLUDED.open_shelf_life_value,
  shelf_life_hours = EXCLUDED.shelf_life_hours,
  sort_order = EXCLUDED.sort_order,
  is_active = true,
  archived_at = NULL,
  archive_reason = NULL,
  notes = EXCLUDED.notes,
  is_daily_overnight_carry = false;

UPDATE fnb.prep_bases
SET is_daily_overnight_carry = true
WHERE brand_code = 'CHATORN' AND base_code IN ('BT', 'MT', 'CM', 'CS');

DELETE FROM fnb.prep_base_lines WHERE brand_code = 'CHATORN' AND base_code IN ('SJ', 'PL');

INSERT INTO fnb.prep_base_lines (brand_code, base_code, item_id, input_recipe_qty, is_active, availability_mode)
SELECT 'CHATORN', x.base_code, i.id, x.qty, true, 'AVAILABLE'
FROM (VALUES
  ('SJ', 'STR-FRZ', 1000.00),
  ('SJ', 'SUGAR', 500.00),
  ('SJ', 'SALT', 7.50),
  ('SJ', 'LIME-J', 15.00),
  ('PL', 'PEARL-RAW', 1000.00)
) AS x(base_code, item_short_code, qty)
JOIN fnb.items i ON i.brand_scope = 'CHATORN' AND i.short_code = x.item_short_code;

-- 4) Switch strawberry drink BOM lines from STR-JAM grams to PREP_BASE SJ
UPDATE fnb.menu_bom_lines bl
SET component_type = 'PREP_BASE',
    item_id = NULL,
    prep_base_code = 'SJ',
    usage_uom = 'ml',
    updated_at = now()
FROM fnb.items i, fnb.menus m
WHERE bl.item_id = i.id
  AND bl.menu_id = m.id
  AND m.brand_code = 'CHATORN'
  AND i.brand_scope = 'CHATORN'
  AND i.short_code = 'STR-JAM';

-- 5) Upsert missing Wongnai POS menus + topping
INSERT INTO fnb.menus (
  brand_code, menu_code, menu_name_th, menu_category, pos_cat_code,
  cup_size, temperature, retail_price, is_active, archive_reason,
  is_bom_pending, bom_approval_status, pos_aliases, line_search_keywords, brewing_steps_th
) VALUES
  ('CHATORN', 'CT-TEA-06I', 'ชาโก้', '1. ชาไทย & ชาต้นตำรับ', 'CT_SIGNATURE_TEA', 'L', 'ICE', 40, true, NULL, false, 'APPROVED', ARRAY['ชาโก้เย็น', 'ชาไทยโกโก้']::text[], ARRAY['ชาโก้', 'ชาไทยโกโก้']::text[], 'แก้ว 22 ออนซ์: ชงเบสชาไทย (BT) 80 ml + นมข้นหวาน 40 ml + นมข้นจืด 30 ml เทใส่น้ำแข็ง แล้วละลายผงโกโก้ 15 g กับน้ำร้อน 40 ml ราดท็อปแยกชั้นด้านบน'),
  ('CHATORN', 'CT-TEA-06F', 'ชาโก้', '1. ชาไทย & ชาต้นตำรับ', 'CT_SIGNATURE_TEA', 'L', 'FRAPPE', 45, true, NULL, false, 'APPROVED', ARRAY['ชาโก้ปั่น', 'ชาไทยโกโก้ปั่น']::text[], ARRAY['ชาโก้ปั่น']::text[], 'แก้ว 22 ออนซ์ (ปั่น): ปั่นส่วนเบสชาไทย (BT) 80 ml + นมข้นหวาน 40 ml + นมข้นจืด 30 ml + น้ำหวาน (CS) 20 ml เทลงแก้ว แล้วราดซอสโกโก้เข้มข้น 15 g ด้านบน'),
  ('CHATORN', 'CT-GM-11I', 'มัทฉะส้ม', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA', 'R', 'ICE', 40, true, NULL, false, 'APPROVED', ARRAY['มัทฉะน้ำส้ม', 'เพียวมัทฉะส้ม']::text[], ARRAY['มัทฉะส้ม', 'ชาเขียวส้ม']::text[], 'แก้ว 16 ออนซ์: เทน้ำส้มคั้น 1 ขวด (120 ml) + น้ำเชื่อมมิตรผล 10 ml ลงก้นแก้ว ใส่น้ำแข็ง แล้วตีผงมัทฉะแท้ 3 g กับน้ำอุ่น 40 ml รินแยกชั้นด้านบน'),
  ('CHATORN', 'CT-CF-09I', 'มอคค่า', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'R', 'ICE', 45, true, NULL, false, 'APPROVED', ARRAY['มอคค่าเย็น', 'Mocha', 'กาแฟมอคค่า']::text[], ARRAY['มอคค่า', 'mocha']::text[], 'แก้ว 16 ออนซ์: สกัดกาแฟสด 19 g ได้น้ำกาแฟ 60 ml ละลายผงโกโก้ 10 g + นมข้นหวาน 30 ml + นมข้นจืด 30 ml + นมสด 60 ml คนให้เข้ากันเทใส่น้ำแข็ง'),
  ('CHATORN', 'CT-CF-09F', 'มอคค่า', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'R', 'FRAPPE', 50, true, NULL, false, 'APPROVED', ARRAY['มอคค่าปั่น', 'กาแฟมอคค่าปั่น']::text[], ARRAY['มอคค่าปั่น']::text[], 'แก้ว 16 ออนซ์ (ปั่น): สกัดกาแฟสด 19 g (60 ml) + ผงโกโก้ 15 g + นมข้นหวาน 40 ml + นมข้นจืด 30 ml + นมสด 60 ml ปั่นกับน้ำแข็งจนเนียน'),
  ('CHATORN', 'CT-CF-10I', 'อเมริกาโน่มะพร้าว', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'R', 'ICE', 50, true, NULL, false, 'APPROVED', ARRAY['กาแฟมะพร้าว', 'อเมริกาโน่น้ำมะพร้าว', 'อเมริกาโน่+น้ำมะพร้าว']::text[], ARRAY['อเมริกาโน่มะพร้าว', 'กาแฟมะพร้าว']::text[], 'แก้ว 16 ออนซ์: เทน้ำมะพร้าว 120 ml ใส่น้ำแข็งเต็มแก้ว แล้วสกัดช็อตกาแฟสด 19 g (60 ml) รินท็อปแยกชั้นด้านบน'),
  ('CHATORN', 'CT-MK-09I', 'ไมโล', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'ICE', 30, true, NULL, false, 'APPROVED', ARRAY['ไมโลเย็น', 'ไมโลโรงเรียน']::text[], ARRAY['ไมโล']::text[], 'แก้ว 22 ออนซ์: ละลายผงไมโล 30 g กับน้ำร้อน 60 ml เติมนมข้นหวาน 40 ml + นมข้นจืด 40 ml ตีให้เข้ากัน เทใส่น้ำแข็งเต็มแก้ว'),
  ('CHATORN', 'CT-MK-09F', 'ไมโล', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'FRAPPE', 35, true, NULL, false, 'APPROVED', ARRAY['ไมโลปั่น', 'ไมโลภูเขาไฟ']::text[], ARRAY['ไมโลปั่น']::text[], 'แก้ว 22 ออนซ์ (ปั่น): ละลายผงไมโล 35 g กับน้ำร้อน 50 ml เติมนมข้นหวาน 45 ml + นมข้นจืด 40 ml + น้ำหวานชาทร (CS) 15 ml ปั่นกับน้ำแข็งจนเนียน'),
  ('CHATORN', 'CT-SD-20I', 'แดงมะนาว', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', 30, true, NULL, false, 'APPROVED', ARRAY['น้ำแดงมะนาว', 'แดงมะนาวเย็น']::text[], ARRAY['แดงมะนาว', 'น้ำแดงมะนาว']::text[], 'แก้ว 22 ออนซ์ (ไม่ใส่โซดา): เฮลซ์บลูบอยแดง 60 ml + น้ำมะนาวสด 30 ml + น้ำหวานชาทร (CS) 20 ml + น้ำเปล่า 120 ml คนให้เข้ากันเทใส่น้ำแข็ง'),
  ('CHATORN', 'CT-SD-20F', 'แดงมะนาว', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', 35, true, NULL, false, 'APPROVED', ARRAY['แดงมะนาวปั่น', 'น้ำแดงมะนาวปั่น']::text[], ARRAY['แดงมะนาวปั่น']::text[], 'แก้ว 22 ออนซ์ (ปั่น): เฮลซ์บลูบอยแดง 60 ml + น้ำมะนาวสด 30 ml + น้ำหวานชาทร (CS) 40 ml + น้ำเปล่า 80 ml ปั่นกับน้ำแข็งจนเนียน'),
  ('CHATORN', 'CT-SD-21I', 'น้ำมะพร้าว', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', 30, true, NULL, false, 'APPROVED', ARRAY['น้ำมะพร้าวสด', 'มะพร้าวเย็น']::text[], ARRAY['น้ำมะพร้าว']::text[], 'แก้ว 22 ออนซ์: น้ำมะพร้าว 180 ml + น้ำหวานชาทร (CS) 20 ml คนให้เข้ากันเทใส่น้ำแข็ง'),
  ('CHATORN', 'CT-SD-21F', 'น้ำมะพร้าว', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', 35, true, NULL, false, 'APPROVED', ARRAY['น้ำมะพร้าวปั่น', 'มะพร้าวปั่น', 'มะพร้าวนมสดปั่น']::text[], ARRAY['น้ำมะพร้าวปั่น']::text[], 'แก้ว 22 ออนซ์ (ปั่น): น้ำมะพร้าว 180 ml + นมข้นหวาน 20 ml + น้ำหวานชาทร (CS) 20 ml ปั่นกับน้ำแข็งพูนแก้ว'),
  ('CHATORN', 'CT-SD-22I', 'น้ำส้มคั้น', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'R', 'ICE', 30, true, NULL, false, 'APPROVED', ARRAY['น้ำส้มคั้นสด']::text[], ARRAY['น้ำส้มคั้น']::text[], 'แก้ว 16 ออนซ์: น้ำส้มคั้น 1 ขวด (120 ml) + น้ำหวานชาทร (CS) 20 ml + น้ำเปล่า 40 ml เทใส่น้ำแข็ง'),
  ('CHATORN', 'CT-BM-04I', 'นมหมีสตรอว์เบอร์รี่', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'ICE', 35, true, NULL, false, 'APPROVED', ARRAY['นมหมีสตอเบอรี่', 'นมหมีสตรอว์เบอร์รี่เย็น']::text[], ARRAY['นมหมีสตรอว์เบอร์รี่']::text[], 'แก้ว 22 ออนซ์: ปาดซอสสตรอว์เบอร์รี่กวน (SJ) 50 g รอบก้นแก้ว ใส่น้ำแข็ง แล้วผสมนมตราหมี 1 กระป๋อง + นมข้นหวาน 15 ml + น้ำหวานชาทร (CS) 15 ml เทลงแก้ว'),
  ('CHATORN', 'CT-BM-07I', 'นมหมีภูเขาไฟ', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'ICE', 35, true, NULL, false, 'APPROVED', ARRAY['นมหมีภูเขาไฟเย็น']::text[], ARRAY['นมหมีภูเขาไฟ']::text[], 'แก้ว 22 ออนซ์: ชงนมตราหมี 1 กระป๋อง + นมข้นหวาน 20 ml + น้ำหวานชาทร (CS) 20 ml เทใส่น้ำแข็ง โรยผงโอวัลตินภูเขาไฟ 25 g พูนด้านบน'),
  ('CHATORN', 'CT-EX-01F', 'ชานมไต้หวัน', '1. ชาไทย & ชาต้นตำรับ', 'CT_SIGNATURE_TEA', 'L', 'FRAPPE', 40, true, NULL, false, 'APPROVED', ARRAY['ชานมไต้หวันปั่น', 'ชานมปั่น']::text[], ARRAY['ชานมไต้หวัน', 'ชานมปั่น']::text[], 'แก้ว 22 ออนซ์ (ปั่น): เบสชานมไต้หวัน (MT) 120 ml + นมข้นหวาน 40 ml + นมข้นจืด 40 ml + น้ำหวานชาทร (CS) 20 ml ปั่นกับน้ำแข็งพูนแก้ว'),
  ('CHATORN', 'CT-TOP-01', 'เพิ่มไข่มุก', '8. ท็อปปิ้ง & อื่นๆ', 'CT_TOPPING_ADDON', 'SINGLE', 'READY', 10, true, NULL, false, 'APPROVED', ARRAY['ไข่มุก', 'ท็อปปิ้งไข่มุก', 'เพิ่มมุก']::text[], ARRAY['ไข่มุก', 'เพิ่มไข่มุก']::text[], 'ตักไข่มุกต้มสุกหน้าบาร์ (เบส PL) ~80 กรัม (เทียบเท่าไข่มุกดิบ ~40 กรัม) ลงก้นแก้วก่อนใส่น้ำแข็ง')
ON CONFLICT (brand_code, menu_code) DO UPDATE SET
  menu_name_th = EXCLUDED.menu_name_th,
  menu_category = EXCLUDED.menu_category,
  pos_cat_code = EXCLUDED.pos_cat_code,
  cup_size = EXCLUDED.cup_size,
  temperature = EXCLUDED.temperature,
  retail_price = EXCLUDED.retail_price,
  is_active = true,
  archive_reason = NULL,
  archived_at = NULL,
  is_bom_pending = false,
  bom_approval_status = 'APPROVED',
  pos_aliases = EXCLUDED.pos_aliases,
  line_search_keywords = EXCLUDED.line_search_keywords,
  brewing_steps_th = EXCLUDED.brewing_steps_th,
  updated_at = now();

-- 6) Reactivate ชานมไต้หวัน ICE and น้ำผึ้งมะนาวโซดา, sync Wongnai retail prices
UPDATE fnb.menus
SET is_active = true,
    archive_reason = NULL,
    archived_at = NULL,
    retail_price = CASE menu_code
      WHEN 'CT-EX-01I' THEN 35
      WHEN 'CT-EX-04I' THEN 35
      ELSE retail_price
    END,
    updated_at = now()
WHERE brand_code = 'CHATORN' AND menu_code IN ('CT-EX-01I', 'CT-EX-04I');

UPDATE fnb.menus m
SET retail_price = s.retail_price,
    updated_at = now()
FROM (VALUES
  ('CT-TEA-06I', 40::numeric), ('CT-TEA-06F', 45::numeric),
  ('CT-GM-11I', 40::numeric),
  ('CT-CF-09I', 45::numeric), ('CT-CF-09F', 50::numeric), ('CT-CF-10I', 50::numeric),
  ('CT-MK-09I', 30::numeric), ('CT-MK-09F', 35::numeric),
  ('CT-SD-20I', 30::numeric), ('CT-SD-20F', 35::numeric),
  ('CT-SD-21I', 30::numeric), ('CT-SD-21F', 35::numeric),
  ('CT-SD-22I', 30::numeric),
  ('CT-BM-04I', 35::numeric), ('CT-BM-07I', 35::numeric),
  ('CT-EX-01I', 35::numeric), ('CT-EX-01F', 40::numeric),
  ('CT-EX-04I', 35::numeric),
  ('CT-TOP-01', 10::numeric)
) AS s(menu_code, retail_price)
WHERE m.brand_code = 'CHATORN' AND m.menu_code = s.menu_code;

-- 7) Refresh BOM for newly added Wongnai menus
DELETE FROM fnb.menu_bom_lines bl
USING fnb.menus m
WHERE bl.menu_id = m.id
  AND m.brand_code = 'CHATORN'
  AND m.menu_code IN (
    'CT-TEA-06I','CT-TEA-06F','CT-GM-11I','CT-CF-09I','CT-CF-09F','CT-CF-10I',
    'CT-MK-09I','CT-MK-09F','CT-SD-20I','CT-SD-20F','CT-SD-21I','CT-SD-21F',
    'CT-SD-22I','CT-BM-04I','CT-BM-07I','CT-EX-01F','CT-TOP-01'
  );

WITH bom_src (menu_code, component_type, item_short_code, prep_base_code, utility_code, usage_qty, usage_uom, is_packaging, sort_order) AS (
  VALUES
    ('CT-TEA-06I', 'PREP_BASE', NULL, 'BT', NULL, 80::numeric, 'ml', false, 10),
    ('CT-TEA-06I', 'RAW_ITEM', 'COCOA', NULL, NULL, 15::numeric, 'g', false, 20),
    ('CT-TEA-06I', 'UTILITY', NULL, NULL, 'HOT_WATER', 40::numeric, 'ml', false, 30),
    ('CT-TEA-06I', 'RAW_ITEM', 'SCM', NULL, NULL, 40::numeric, 'ml', false, 40),
    ('CT-TEA-06I', 'RAW_ITEM', 'EVM', NULL, NULL, 30::numeric, 'ml', false, 50),
    ('CT-TEA-06I', 'RAW_ITEM', 'CUP-22', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-TEA-06I', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-TEA-06I', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 80),
    ('CT-TEA-06F', 'PREP_BASE', NULL, 'BT', NULL, 80::numeric, 'ml', false, 10),
    ('CT-TEA-06F', 'RAW_ITEM', 'COCOA', NULL, NULL, 15::numeric, 'g', false, 20),
    ('CT-TEA-06F', 'PREP_BASE', NULL, 'CS', NULL, 20::numeric, 'ml', false, 30),
    ('CT-TEA-06F', 'RAW_ITEM', 'SCM', NULL, NULL, 40::numeric, 'ml', false, 40),
    ('CT-TEA-06F', 'RAW_ITEM', 'EVM', NULL, NULL, 30::numeric, 'ml', false, 50),
    ('CT-TEA-06F', 'RAW_ITEM', 'CUP-22', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-TEA-06F', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-TEA-06F', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 80),
    ('CT-GM-11I', 'RAW_ITEM', 'MP', NULL, NULL, 3::numeric, 'g', false, 10),
    ('CT-GM-11I', 'UTILITY', NULL, NULL, 'HOT_WATER', 40::numeric, 'ml', false, 20),
    ('CT-GM-11I', 'RAW_ITEM', 'ORANGE-B', NULL, NULL, 1::numeric, 'pcs', false, 30),
    ('CT-GM-11I', 'RAW_ITEM', 'MITR-SYR', NULL, NULL, 10::numeric, 'ml', false, 40),
    ('CT-GM-11I', 'RAW_ITEM', 'CUP-16', NULL, NULL, 1::numeric, 'pcs', true, 50),
    ('CT-GM-11I', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-GM-11I', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-CF-09I', 'RAW_ITEM', 'CF-BEAN', NULL, NULL, 19::numeric, 'g', false, 10),
    ('CT-CF-09I', 'RAW_ITEM', 'COCOA', NULL, NULL, 10::numeric, 'g', false, 20),
    ('CT-CF-09I', 'RAW_ITEM', 'SCM', NULL, NULL, 30::numeric, 'ml', false, 30),
    ('CT-CF-09I', 'RAW_ITEM', 'EVM', NULL, NULL, 30::numeric, 'ml', false, 40),
    ('CT-CF-09I', 'RAW_ITEM', 'MK', NULL, NULL, 60::numeric, 'ml', false, 50),
    ('CT-CF-09I', 'RAW_ITEM', 'CUP-16', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-CF-09I', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-CF-09I', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 80),
    ('CT-CF-09F', 'RAW_ITEM', 'CF-BEAN', NULL, NULL, 19::numeric, 'g', false, 10),
    ('CT-CF-09F', 'RAW_ITEM', 'COCOA', NULL, NULL, 15::numeric, 'g', false, 20),
    ('CT-CF-09F', 'RAW_ITEM', 'SCM', NULL, NULL, 40::numeric, 'ml', false, 30),
    ('CT-CF-09F', 'RAW_ITEM', 'EVM', NULL, NULL, 30::numeric, 'ml', false, 40),
    ('CT-CF-09F', 'RAW_ITEM', 'MK', NULL, NULL, 60::numeric, 'ml', false, 50),
    ('CT-CF-09F', 'RAW_ITEM', 'CUP-16', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-CF-09F', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-CF-09F', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 80),
    ('CT-CF-10I', 'RAW_ITEM', 'CF-BEAN', NULL, NULL, 19::numeric, 'g', false, 10),
    ('CT-CF-10I', 'RAW_ITEM', 'COCO-W', NULL, NULL, 120::numeric, 'ml', false, 20),
    ('CT-CF-10I', 'RAW_ITEM', 'CUP-16', NULL, NULL, 1::numeric, 'pcs', true, 30),
    ('CT-CF-10I', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 40),
    ('CT-CF-10I', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 50),
    ('CT-MK-09I', 'RAW_ITEM', 'MILO', NULL, NULL, 30::numeric, 'g', false, 10),
    ('CT-MK-09I', 'UTILITY', NULL, NULL, 'HOT_WATER', 60::numeric, 'ml', false, 20),
    ('CT-MK-09I', 'RAW_ITEM', 'SCM', NULL, NULL, 40::numeric, 'ml', false, 30),
    ('CT-MK-09I', 'RAW_ITEM', 'EVM', NULL, NULL, 40::numeric, 'ml', false, 40),
    ('CT-MK-09I', 'RAW_ITEM', 'CUP-22', NULL, NULL, 1::numeric, 'pcs', true, 50),
    ('CT-MK-09I', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-MK-09I', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-MK-09F', 'RAW_ITEM', 'MILO', NULL, NULL, 35::numeric, 'g', false, 10),
    ('CT-MK-09F', 'UTILITY', NULL, NULL, 'HOT_WATER', 50::numeric, 'ml', false, 20),
    ('CT-MK-09F', 'RAW_ITEM', 'SCM', NULL, NULL, 45::numeric, 'ml', false, 30),
    ('CT-MK-09F', 'RAW_ITEM', 'EVM', NULL, NULL, 40::numeric, 'ml', false, 40),
    ('CT-MK-09F', 'PREP_BASE', NULL, 'CS', NULL, 15::numeric, 'ml', false, 50),
    ('CT-MK-09F', 'RAW_ITEM', 'CUP-22', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-MK-09F', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-MK-09F', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 80),
    ('CT-SD-20I', 'RAW_ITEM', 'HB-RED', NULL, NULL, 60::numeric, 'ml', false, 10),
    ('CT-SD-20I', 'RAW_ITEM', 'LIME-J', NULL, NULL, 30::numeric, 'ml', false, 20),
    ('CT-SD-20I', 'PREP_BASE', NULL, 'CS', NULL, 20::numeric, 'ml', false, 30),
    ('CT-SD-20I', 'UTILITY', NULL, NULL, 'WATER', 120::numeric, 'ml', false, 40),
    ('CT-SD-20I', 'RAW_ITEM', 'CUP-22', NULL, NULL, 1::numeric, 'pcs', true, 50),
    ('CT-SD-20I', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-SD-20I', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-SD-20F', 'RAW_ITEM', 'HB-RED', NULL, NULL, 60::numeric, 'ml', false, 10),
    ('CT-SD-20F', 'RAW_ITEM', 'LIME-J', NULL, NULL, 30::numeric, 'ml', false, 20),
    ('CT-SD-20F', 'PREP_BASE', NULL, 'CS', NULL, 40::numeric, 'ml', false, 30),
    ('CT-SD-20F', 'UTILITY', NULL, NULL, 'WATER', 80::numeric, 'ml', false, 40),
    ('CT-SD-20F', 'RAW_ITEM', 'CUP-22', NULL, NULL, 1::numeric, 'pcs', true, 50),
    ('CT-SD-20F', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-SD-20F', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-SD-21I', 'RAW_ITEM', 'COCO-W', NULL, NULL, 180::numeric, 'ml', false, 10),
    ('CT-SD-21I', 'PREP_BASE', NULL, 'CS', NULL, 20::numeric, 'ml', false, 20),
    ('CT-SD-21I', 'RAW_ITEM', 'CUP-22', NULL, NULL, 1::numeric, 'pcs', true, 30),
    ('CT-SD-21I', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 40),
    ('CT-SD-21I', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 50),
    ('CT-SD-21F', 'RAW_ITEM', 'COCO-W', NULL, NULL, 180::numeric, 'ml', false, 10),
    ('CT-SD-21F', 'RAW_ITEM', 'SCM', NULL, NULL, 20::numeric, 'ml', false, 20),
    ('CT-SD-21F', 'PREP_BASE', NULL, 'CS', NULL, 20::numeric, 'ml', false, 30),
    ('CT-SD-21F', 'RAW_ITEM', 'CUP-22', NULL, NULL, 1::numeric, 'pcs', true, 40),
    ('CT-SD-21F', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 50),
    ('CT-SD-21F', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-SD-22I', 'RAW_ITEM', 'ORANGE-B', NULL, NULL, 1::numeric, 'pcs', false, 10),
    ('CT-SD-22I', 'PREP_BASE', NULL, 'CS', NULL, 20::numeric, 'ml', false, 20),
    ('CT-SD-22I', 'UTILITY', NULL, NULL, 'WATER', 40::numeric, 'ml', false, 30),
    ('CT-SD-22I', 'RAW_ITEM', 'CUP-16', NULL, NULL, 1::numeric, 'pcs', true, 40),
    ('CT-SD-22I', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 50),
    ('CT-SD-22I', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-BM-04I', 'RAW_ITEM', 'BEAR-MK', NULL, NULL, 1::numeric, 'pcs', false, 10),
    ('CT-BM-04I', 'PREP_BASE', NULL, 'CS', NULL, 15::numeric, 'ml', false, 20),
    ('CT-BM-04I', 'RAW_ITEM', 'SCM', NULL, NULL, 15::numeric, 'ml', false, 30),
    ('CT-BM-04I', 'PREP_BASE', NULL, 'SJ', NULL, 50::numeric, 'ml', false, 40),
    ('CT-BM-04I', 'RAW_ITEM', 'CUP-22', NULL, NULL, 1::numeric, 'pcs', true, 50),
    ('CT-BM-04I', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-BM-04I', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-BM-07I', 'RAW_ITEM', 'BEAR-MK', NULL, NULL, 1::numeric, 'pcs', false, 10),
    ('CT-BM-07I', 'PREP_BASE', NULL, 'CS', NULL, 20::numeric, 'ml', false, 20),
    ('CT-BM-07I', 'RAW_ITEM', 'SCM', NULL, NULL, 20::numeric, 'ml', false, 30),
    ('CT-BM-07I', 'RAW_ITEM', 'OVALTINE', NULL, NULL, 25::numeric, 'g', false, 40),
    ('CT-BM-07I', 'RAW_ITEM', 'CUP-22', NULL, NULL, 1::numeric, 'pcs', true, 50),
    ('CT-BM-07I', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-BM-07I', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-EX-01F', 'PREP_BASE', NULL, 'MT', NULL, 120::numeric, 'ml', false, 10),
    ('CT-EX-01F', 'RAW_ITEM', 'SCM', NULL, NULL, 40::numeric, 'ml', false, 20),
    ('CT-EX-01F', 'RAW_ITEM', 'EVM', NULL, NULL, 40::numeric, 'ml', false, 30),
    ('CT-EX-01F', 'PREP_BASE', NULL, 'CS', NULL, 20::numeric, 'ml', false, 40),
    ('CT-EX-01F', 'RAW_ITEM', 'CUP-22', NULL, NULL, 1::numeric, 'pcs', true, 50),
    ('CT-EX-01F', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-EX-01F', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-TOP-01', 'PREP_BASE', NULL, 'PL', NULL, 80::numeric, 'ml', false, 10)
),
chatorn_menus AS (
  SELECT DISTINCT ON (menu_code) id, menu_code
  FROM fnb.menus
  WHERE brand_code = 'CHATORN'
  ORDER BY menu_code, created_at ASC
),
chatorn_items AS (
  SELECT DISTINCT ON (short_code) id, short_code
  FROM fnb.items
  WHERE brand_scope = 'CHATORN'
  ORDER BY short_code, created_at ASC
)
INSERT INTO fnb.menu_bom_lines (
  menu_id, brand_code, component_type, item_id, prep_base_code, utility_code,
  usage_qty, usage_uom, line_tolerance_pct, is_packaging, is_user_customized, sort_order
)
SELECT
  cm.id, 'CHATORN', s.component_type,
  CASE WHEN s.component_type = 'RAW_ITEM' THEN ci.id ELSE NULL END,
  s.prep_base_code, s.utility_code, s.usage_qty, s.usage_uom, 5, s.is_packaging, false, s.sort_order
FROM bom_src s
JOIN chatorn_menus cm ON cm.menu_code = s.menu_code
LEFT JOIN chatorn_items ci ON s.component_type = 'RAW_ITEM' AND ci.short_code = s.item_short_code
WHERE s.component_type <> 'RAW_ITEM' OR ci.id IS NOT NULL;

-- 8) Upsert all live Wongnai POS aliases, then sync paid-menu alias prices
WITH alias_src (menu_code, slip_raw_text, normalized_key, cup_size, pos_cat_code, default_unit_price) AS (
  VALUES
    ('CT-BM-01F', 'นมหมีปั่น', 'นมหมีปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-BM-01F', 'นมหมีออริจินอลปั่น', 'นมหมีออริจินอลปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-BM-01I', 'นมหมีเย็น', 'นมหมีเย็น', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-BM-01I', 'นมหมีออริจินอล', 'นมหมีออริจินอล', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-BM-01I', 'นมหมีออริจินอลเย็น', 'นมหมีออริจินอลเย็น', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-BM-02F', 'นมหมีคาราเมลปั่น', 'นมหมีคาราเมลปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-02F', 'นมหมีปั่นคาราเมล', 'นมหมีปั่นคาราเมล', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-02I', 'นมหมีคาราเมล', 'นมหมีคาราเมล', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-BM-02I', 'นมหมีคาราเมลเย็น', 'นมหมีคาราเมลเย็น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-BM-03F', 'นมหมีโกโก้ปั่น', 'นมหมีโกโก้ปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-03F', 'นมหมีปั่นโกโก้', 'นมหมีปั่นโกโก้', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-03I', 'นมหมีโกโก้', 'นมหมีโกโก้', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-BM-03I', 'นมหมีโกโก้เย็น', 'นมหมีโกโก้เย็น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-BM-03I', 'นมหมีโกโก้แยกชั้น', 'นมหมีโกโก้แยกชั้น', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-04F', 'นมหมีปั่นสตอเบอรี่', 'นมหมีปั่นสตอเบอรี่', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-04F', 'นมหมีสตรอว์เบอร์รี่ปั่น', 'นมหมีสตรอเบอร์รี่ปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-04I', 'นมหมีสตรอว์เบอร์รี่', 'นมหมีสตรอเบอร์รี่', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-BM-04I', 'นมหมีสตอเบอรี่', 'นมหมีสตอเบอรี่', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-BM-05F', 'นมหมีปีโป้', 'นมหมีปีโป้', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-05F', 'นมหมีปีโป้ปั่น', 'นมหมีปีโป้ปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-06F', 'นมหมีโอริโอ้', 'นมหมีโอริโอ้', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-06F', 'นมหมีโอริโอ้ปั่น', 'นมหมีโอริโอ้ปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-06F', 'นมหมีโอรีโอ้', 'นมหมีโอรีโอ้', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-07F', 'นมหมีปั่นภูเขาไฟ', 'นมหมีปั่นภูเขาไฟ', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-07F', 'นมหมีภูเขาไฟปั่น', 'นมหมีภูเขาไฟปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-07I', 'นมหมีภูเขาไฟ', 'นมหมีภูเขาไฟ', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-CF-01I', 'Americano', 'americano', '', 'CT_COFFEE', (40.00)::numeric),
    ('CT-CF-01I', 'อเมริกาโน่', 'อเมริกาโน่', '', 'CT_COFFEE', (40.00)::numeric),
    ('CT-CF-01I', 'อเมริกาโน่เย็น', 'อเมริกาโน่เย็น', '', 'CT_COFFEE', (40.00)::numeric),
    ('CT-CF-02F', 'ลาเต้ปั่น', 'ลาเต้ปั่น', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-02I', 'Latte', 'latte', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-02I', 'ลาเต้', 'ลาเต้', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-02I', 'ลาเต้เย็น', 'ลาเต้เย็น', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-03F', 'เอสเปรสโซปั่น', 'เอสเปรสโซปั่น', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-03F', 'เอสเพรสโซ่ปั่น', 'เอสเพรสโซ่ปั่น', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-03F', 'เอสเพสโซ่ปั่น', 'เอสเพสโซ่ปั่น', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-03I', 'Espresso', 'espresso', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-03I', 'เอสเปรสโซ', 'เอสเปรสโซ', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-03I', 'เอสเพรสโซ่', 'เอสเพรสโซ่', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-03I', 'เอสเพรสโซ่เย็น', 'เอสเพรสโซ่เย็น', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-03I', 'เอสเพสโซ่', 'เอสเพสโซ่', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-04F', 'คาปูชิโน่ปั่น', 'คาปูชิโน่ปั่น', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-04I', 'Cappuccino', 'cappuccino', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-04I', 'คาปูชิโน่', 'คาปูชิโน่', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-04I', 'คาปูชิโน่เย็น', 'คาปูชิโน่เย็น', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-05I', 'กาแฟส้ม', 'กาแฟส้ม', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-05I', 'อเมริกาโน่+น้ำส้ม', 'อเมริกาโน่+น้ําส้ม', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-05I', 'อเมริกาโน่ส้ม', 'อเมริกาโน่ส้ม', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-05I', 'อเมริกาโน่ส้มเย็น', 'อเมริกาโน่ส้มเย็น', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-06I', 'กาแฟน้ำผึ้งมะนาว', 'กาแฟน้ําผึ้งมะนาว', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-06I', 'อเมริกาโน่+น้ำผึ้งมะนาว', 'อเมริกาโน่+น้ําผึ้งมะนาว', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-06I', 'อเมริกาโน่น้ำผึ้งมะนาว', 'อเมริกาโน่น้ําผึ้งมะนาว', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-06I', 'อเมริกาโน่น้ำผึ้งมะนาวเย็น', 'อเมริกาโน่น้ําผึ้งมะนาวเย็น', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-07F', 'กาแฟชาทรปั่น', 'กาแฟชาทรปั่น', '', 'CT_COFFEE', (40.00)::numeric),
    ('CT-CF-07F', 'กาแฟ (ลาเต้สูตรชาทร)ปั่น', 'กาแฟลาเต้สูตรชาทรปั่น', '', 'CT_COFFEE', (40.00)::numeric),
    ('CT-CF-07F', 'ลาเต้สูตรชาทรปั่น', 'ลาเต้สูตรชาทรปั่น', '', 'CT_COFFEE', (40.00)::numeric),
    ('CT-CF-07I', 'กาแฟชาทร', 'กาแฟชาทร', '', 'CT_COFFEE', (35.00)::numeric),
    ('CT-CF-07I', 'กาแฟโบราณชาทร', 'กาแฟโบราณชาทร', '', 'CT_COFFEE', (35.00)::numeric),
    ('CT-CF-07I', 'กาแฟ (ลาเต้สูตร ชาทร)', 'กาแฟลาเต้สูตรชาทร', '', 'CT_COFFEE', (35.00)::numeric),
    ('CT-CF-07I', 'กาแฟ (ลาเต้สูตรชาทร)เย็น', 'กาแฟลาเต้สูตรชาทรเย็น', '', 'CT_COFFEE', (35.00)::numeric),
    ('CT-CF-08F', 'โอเลี้ยงปั่น', 'โอเลี้ยงปั่น', '', 'CT_COFFEE', (35.00)::numeric),
    ('CT-CF-08I', 'โอเลี้ยง', 'โอเลี้ยง', '', 'CT_COFFEE', (30.00)::numeric),
    ('CT-CF-08I', 'โอเลี้ยงยกล้อ', 'โอเลี้ยงยกล้อ', '', 'CT_COFFEE', (30.00)::numeric),
    ('CT-CF-08I', 'โอเลี้ยงเย็น', 'โอเลี้ยงเย็น', '', 'CT_COFFEE', (30.00)::numeric),
    ('CT-CF-09F', 'มอคค่าปั่น', 'มอคค่าปั่น', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-09I', 'มอคค่า', 'มอคค่า', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-09I', 'มอคค่าเย็น', 'มอคค่าเย็น', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-10I', 'กาแฟมะพร้าว', 'กาแฟมะพร้าว', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-10I', 'อเมริกาโน่มะพร้าว', 'อเมริกาโน่มะพร้าว', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-EX-01F', 'ชานมไต้หวันปั่น', 'ชานมไต้หวันปั่น', '', 'CT_SIGNATURE_TEA', (40.00)::numeric),
    ('CT-EX-01I', 'ชานมไต้หวัน', 'ชานมไต้หวัน', '', 'CT_SIGNATURE_TEA', (35.00)::numeric),
    ('CT-EX-01I', 'ชานมไต้หวันเย็น', 'ชานมไต้หวันเย็น', '', 'CT_SIGNATURE_TEA', (35.00)::numeric),
    ('CT-EX-04I', 'น้ำผึ้งมะนาว', 'น้ําผึ้งมะนาว', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-EX-04I', 'น้ำผึ้งมะนาวโซดา', 'น้ําผึ้งมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-GM-01F', 'ชาเขียวนมปั่น', 'ชาเขียวนมปั่น', '', 'CT_GREEN_MATCHA', (35.00)::numeric),
    ('CT-GM-01F', 'ชาเขียวปั่น', 'ชาเขียวปั่น', '', 'CT_GREEN_MATCHA', (35.00)::numeric),
    ('CT-GM-01I', 'ชาเขียว', 'ชาเขียว', '', 'CT_GREEN_MATCHA', (30.00)::numeric),
    ('CT-GM-01I', 'ชาเขียวนม', 'ชาเขียวนม', '', 'CT_GREEN_MATCHA', (30.00)::numeric),
    ('CT-GM-01I', 'ชาเขียวเย็น', 'ชาเขียวเย็น', '', 'CT_GREEN_MATCHA', (30.00)::numeric),
    ('CT-GM-02F', 'ชาเขียวใสปั่น', 'ชาเขียวใสปั่น', '', 'CT_GREEN_MATCHA', (35.00)::numeric),
    ('CT-GM-02I', 'ชาเขียวมะลิใส', 'ชาเขียวมะลิใส', '', 'CT_GREEN_MATCHA', (30.00)::numeric),
    ('CT-GM-02I', 'ชาเขียวใส', 'ชาเขียวใส', '', 'CT_GREEN_MATCHA', (30.00)::numeric),
    ('CT-GM-02I', 'ชาเขียวใสเย็น', 'ชาเขียวใสเย็น', '', 'CT_GREEN_MATCHA', (30.00)::numeric),
    ('CT-GM-03F', 'ชาเขียวมะนาวปั่น', 'ชาเขียวมะนาวปั่น', '', 'CT_GREEN_MATCHA', (40.00)::numeric),
    ('CT-GM-03I', 'ชาเขียวมะนาว', 'ชาเขียวมะนาว', '', 'CT_GREEN_MATCHA', (35.00)::numeric),
    ('CT-GM-03I', 'ชาเขียวมะนาวเย็น', 'ชาเขียวมะนาวเย็น', '', 'CT_GREEN_MATCHA', (35.00)::numeric),
    ('CT-GM-04I', 'Pure Matcha', 'purematcha', '', 'CT_GREEN_MATCHA', (49.00)::numeric),
    ('CT-GM-04I', 'เพียวมัทฉะ', 'เพียวมัทฉะ', '', 'CT_GREEN_MATCHA', (49.00)::numeric),
    ('CT-GM-04I', 'เพียวมัทฉะเย็น', 'เพียวมัทฉะเย็น', '', 'CT_GREEN_MATCHA', (49.00)::numeric),
    ('CT-GM-04I', 'มัทฉะเพียว', 'มัทฉะเพียว', '', 'CT_GREEN_MATCHA', (49.00)::numeric),
    ('CT-GM-05I', 'มัทฉะน้ำมะพร้าว', 'มัทฉะน้ํามะพร้าว', '', 'CT_GREEN_MATCHA', (59.00)::numeric),
    ('CT-GM-05I', 'มัทฉะมะพร้าว', 'มัทฉะมะพร้าว', '', 'CT_GREEN_MATCHA', (59.00)::numeric),
    ('CT-GM-05I', 'มัทฉะมะพร้าวเย็น', 'มัทฉะมะพร้าวเย็น', '', 'CT_GREEN_MATCHA', (59.00)::numeric),
    ('CT-GM-06I', 'Matcha Latte', 'matchalatte', '', 'CT_GREEN_MATCHA', (59.00)::numeric),
    ('CT-GM-06I', 'มัทฉะลาเต้', 'มัทฉะลาเต้', '', 'CT_GREEN_MATCHA', (59.00)::numeric),
    ('CT-GM-06I', 'มัทฉะลาเต้เย็น', 'มัทฉะลาเต้เย็น', '', 'CT_GREEN_MATCHA', (59.00)::numeric),
    ('CT-GM-07I', 'มัทฉะโตนด', 'มัทฉะโตนด', '', 'CT_GREEN_MATCHA', (69.00)::numeric),
    ('CT-GM-07I', 'มัทฉะลาเต้ + น้ำตาลโตนด', 'มัทฉะลาเต้+น้ําตาลโตนด', '', 'CT_GREEN_MATCHA', (69.00)::numeric),
    ('CT-GM-07I', 'มัทฉะล้าเต้น้ำตาลตโตลด', 'มัทฉะล้าเต้น้ําตาลตโตลด', '', 'CT_GREEN_MATCHA', (69.00)::numeric),
    ('CT-GM-07I', 'มัทฉะลาเต้น้ำตาลโตนด', 'มัทฉะลาเต้น้ําตาลโตนด', '', 'CT_GREEN_MATCHA', (69.00)::numeric),
    ('CT-GM-07I', 'มัทฉะลาเต้น้ำตาลโตนดเย็น', 'มัทฉะลาเต้น้ําตาลโตนดเย็น', '', 'CT_GREEN_MATCHA', (69.00)::numeric),
    ('CT-GM-08I', 'มัทฉะน้ำมะพร้าว + โฟม', 'มัทฉะน้ํามะพร้าว+โฟม', '', 'CT_GREEN_MATCHA', (79.00)::numeric),
    ('CT-GM-08I', 'มัทฉะโฟมมะพร้าว', 'มัทฉะโฟมมะพร้าว', '', 'CT_GREEN_MATCHA', (79.00)::numeric),
    ('CT-GM-08I', 'มัทฉะโฟมมะพร้าวเย็น', 'มัทฉะโฟมมะพร้าวเย็น', '', 'CT_GREEN_MATCHA', (79.00)::numeric),
    ('CT-GM-08I', 'มัทฉะมะพร้าวโฟม', 'มัทฉะมะพร้าวโฟม', '', 'CT_GREEN_MATCHA', (79.00)::numeric),
    ('CT-GM-09I', 'มัทฉะลาเต้ + สตรอเบอร์รี่', 'มัทฉะลาเต้+สตรอเบอร์รี่', '', 'CT_GREEN_MATCHA', (69.00)::numeric),
    ('CT-GM-09I', 'มัทฉะสตรอเบอรี่', 'มัทฉะสตรอเบอร์รี่', '', 'CT_GREEN_MATCHA', (69.00)::numeric),
    ('CT-GM-09I', 'มัทฉะสตอเบอรี่', 'มัทฉะสตอเบอรี่', '', 'CT_GREEN_MATCHA', (69.00)::numeric),
    ('CT-GM-09I', 'มัทฉะสตอเบอรี่เย็น', 'มัทฉะสตอเบอรี่เย็น', '', 'CT_GREEN_MATCHA', (69.00)::numeric),
    ('CT-GM-10I', 'มัทฉะนูเทลล่า', 'มัทฉะนูเทลล่า', '', 'CT_GREEN_MATCHA', (79.00)::numeric),
    ('CT-GM-10I', 'มัทฉะนูเทล่า', 'มัทฉะนูเทล่า', '', 'CT_GREEN_MATCHA', (79.00)::numeric),
    ('CT-GM-10I', 'มัทฉะนูเทล่าเย็น', 'มัทฉะนูเทล่าเย็น', '', 'CT_GREEN_MATCHA', (79.00)::numeric),
    ('CT-GM-11I', 'มัทฉะน้ำส้ม', 'มัทฉะน้ําส้ม', '', 'CT_GREEN_MATCHA', (40.00)::numeric),
    ('CT-GM-11I', 'มัทฉะส้ม', 'มัทฉะส้ม', '', 'CT_GREEN_MATCHA', (40.00)::numeric),
    ('CT-MK-01F', 'โกโก้ปั่น', 'โกโก้ปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-01I', 'โกโก้', 'โกโก้', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-01I', 'โกโก้เย็น', 'โกโก้เย็น', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-02I', 'ช็อกมิ้น', 'ช็อกมิ้น', '', 'CT_MILK_COCOA', (45.00)::numeric),
    ('CT-MK-02I', 'ช็อกมิ้นต์เย็น', 'ช็อกมิ้นต์เย็น', '', 'CT_MILK_COCOA', (45.00)::numeric),
    ('CT-MK-02I', 'ช็อกมิ้นเย็น', 'ช็อกมิ้นเย็น', '', 'CT_MILK_COCOA', (45.00)::numeric),
    ('CT-MK-02I', 'ช็อคมิ้น', 'ช็อคมิ้น', '', 'CT_MILK_COCOA', (45.00)::numeric),
    ('CT-MK-02I', 'ช็อคมิ้นต์', 'ช็อคมิ้นต์', '', 'CT_MILK_COCOA', (45.00)::numeric),
    ('CT-MK-03F', 'โอวันตินปั่น', 'โอวันตินปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-03F', 'โอวัลตินปั่น', 'โอวัลตินปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-03I', 'โอวันติน', 'โอวันติน', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-03I', 'โอวัลติน', 'โอวัลติน', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-03I', 'โอวัลตินเย็น', 'โอวัลตินเย็น', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-04F', 'นมเผือกปั่น', 'นมเผือกปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-04F', 'เผือกหอมปั่น', 'เผือกหอมปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-04I', 'นมเผือก', 'นมเผือก', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-04I', 'นมเผือกเย็น', 'นมเผือกเย็น', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-04I', 'เผือกหอม', 'เผือกหอม', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-05F', 'นมชมพูปั่น', 'นมชมพูปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-05F', 'นมเย็นปั่น', 'นมเย็นปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-05I', 'นมชมพู', 'นมชมพู', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-05I', 'นมชมพูเย็น', 'นมชมพูเย็น', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-05I', 'นมเย็น', 'นมเย็น', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-06F', 'นมเขียวปั่น', 'นมเขียวปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-MK-06I', 'นมเขียว', 'นมเขียว', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-06I', 'นมเขียวเย็น', 'นมเขียวเย็น', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-07F', 'นมสดปั่น', 'นมสดปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-07F', 'นมสดเย็นปั่น', 'นมสดเย็นปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-07I', 'นมสด', 'นมสด', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-07I', 'นมสดเย็น', 'นมสดเย็น', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-08F', 'นมสดคาราเมลปั่น', 'นมสดคาราเมลปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-MK-08I', 'นมสดคาราเมล', 'นมสดคาราเมล', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-08I', 'นมสดคาราเมลเย็น', 'นมสดคาราเมลเย็น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-08I', 'นมสดคาราเมลล', 'นมสดคาราเมลล', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-09F', 'ไมโลปั่น', 'ไมโลปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-09I', 'ไมโล', 'ไมโล', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-09I', 'ไมโลเย็น', 'ไมโลเย็น', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-SD-01F', 'สตรอว์เบอร์รี่โซดาปั่น', 'สตรอเบอร์รี่โซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-01I', 'สตรอว์เบอร์รี่โซดา', 'สตรอเบอร์รี่โซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-01I', 'สตรอว์เบอร์รี่โซดาเย็น', 'สตรอเบอร์รี่โซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-01I', 'สตอเบอรี่โซดา', 'สตอเบอรี่โซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-02F', 'ลิ้นจี่โซดาปั่น', 'ลิ้นจี่โซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-02I', 'ลิ้นจี่โซดา', 'ลิ้นจี่โซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-02I', 'ลิ้นจี่โซดาเย็น', 'ลิ้นจี่โซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-03F', 'บลูเบอร์รี่โซดาปั่น', 'บลูเบอร์รี่โซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-03I', 'บลูเบอร์รี่โซดา', 'บลูเบอร์รี่โซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-03I', 'บลูเบอร์รี่โซดาเย็น', 'บลูเบอร์รี่โซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-03I', 'บลูเบอรี่โซดา', 'บลูเบอรี่โซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-04F', 'องุ่นโซดาปั่น', 'องุ่นโซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-04I', 'องุ่นโซดา', 'องุ่นโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-04I', 'องุ่นโซดาเย็น', 'องุ่นโซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-05F', 'กีวี่โซดาปั่น', 'กีวี่โซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-05I', 'กีวี่โซดา', 'กีวี่โซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-05I', 'กีวี่โซดาเย็น', 'กีวี่โซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-06F', 'แอปเปิ้ลเขียวโซดาปั่น', 'แอปเปิลเขียวโซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-06I', 'แอปเปิ้ลเขียวโซดา', 'แอปเปิลเขียวโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-06I', 'แอปเปิ้ลเขียวโซดาเย็น', 'แอปเปิลเขียวโซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-06I', 'แอปเปิ้ลโซดา', 'แอปเปิลโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-07F', 'แคนตาลูปโซดาปั่น', 'แคนตาลูปโซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-07I', 'แคนตาลูปโซดา', 'แคนตาลูปโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-07I', 'แคนตาลูปโซดาเย็น', 'แคนตาลูปโซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-08F', 'บลูฮาวายโซดาปั่น', 'บลูฮาวายโซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-08I', 'บลูฮาวายโซดา', 'บลูฮาวายโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-08I', 'บลูฮาวายโซดาเย็น', 'บลูฮาวายโซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-09F', 'แดงโซดาปั่น', 'แดงโซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-09I', 'แดงโซดา', 'แดงโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-09I', 'แดงโซดาเย็น', 'แดงโซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-09I', 'น้ำแดงโซดา', 'น้ําแดงโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-10F', 'เขียวโซดาปั่น', 'เขียวโซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-10I', 'เขียวโซดา', 'เขียวโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-10I', 'เขียวโซดาเย็น', 'เขียวโซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-10I', 'น้ำเขียวโซดา', 'น้ําเขียวโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-11F', 'มะนาวโซดาปั่น', 'มะนาวโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric),
    ('CT-SD-11I', 'น้ำมะนาวโซดา', 'น้ํามะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-11I', 'น้ำมะนาวเย็น', 'น้ํามะนาวเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-11I', 'มะนาวโซดา', 'มะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-11I', 'มะนาวโซดาเย็น', 'มะนาวโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-12F', 'แดงมะนาวโซดาปั่น', 'แดงมะนาวโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric),
    ('CT-SD-12I', 'แดงมะนาวโซดา', 'แดงมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-12I', 'แดงมะนาวโซดาเย็น', 'แดงมะนาวโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-12I', 'น้ำแดงมะนาวโซดา', 'น้ําแดงมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-13F', 'เขียวมะนาวโซดาปั่น', 'เขียวมะนาวโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric),
    ('CT-SD-13I', 'เขียวมะนาวโซดา', 'เขียวมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-13I', 'เขียวมะนาวโซดาเย็น', 'เขียวมะนาวโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-13I', 'น้ำเขียวมะนาวโซดา', 'น้ําเขียวมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-14F', 'บ๊วยโซดาปั่น', 'บ๊วยโซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-14I', 'น้ำบ๊วยโซดา', 'น้ําบ๊วยโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-14I', 'บ๊วยโซดา', 'บ๊วยโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-14I', 'บ๋วยโซดา', 'บ๋วยโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-14I', 'บ๊วยโซดาเย็น', 'บ๊วยโซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-15F', 'บ๊วยมะนาวโซดาปั่น', 'บ๊วยมะนาวโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric),
    ('CT-SD-15I', 'น้ำบ๊วยมะนาวโซดา', 'น้ําบ๊วยมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-15I', 'บ๊วยมะนาวโซดา', 'บ๊วยมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-15I', 'บ๋วยมะนาวโซดา', 'บ๋วยมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-15I', 'บ๊วยมะนาวโซดาเย็น', 'บ๊วยมะนาวโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-16F', 'แดงบ๊วยโซดาปั่น', 'แดงบ๊วยโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric),
    ('CT-SD-16I', 'แดงบ๊วยโซดา', 'แดงบ๊วยโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-16I', 'แดงบ๊วยโซดาเย็น', 'แดงบ๊วยโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-16I', 'น้ำแดงบ๊วยโซดา', 'น้ําแดงบ๊วยโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-17F', 'เขียวบ๊วยโซดาปั่น', 'เขียวบ๊วยโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric),
    ('CT-SD-17I', 'เขียวบ๊วยโซดา', 'เขียวบ๊วยโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-17I', 'เขียวบ๊วยโซดาเย็น', 'เขียวบ๊วยโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-17I', 'น้ำเขียวบ๊วยโซดา', 'น้ําเขียวบ๊วยโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-18F', 'แดงบ๊วยมะนาวโซดาปั่น', 'แดงบ๊วยมะนาวโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric),
    ('CT-SD-18I', 'แดงบ๊วยมะนาวโซดา', 'แดงบ๊วยมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-18I', 'แดงบ๋วยมะนาวโซดา', 'แดงบ๋วยมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-18I', 'แดงบ๊วยมะนาวโซดาเย็น', 'แดงบ๊วยมะนาวโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-18I', 'น้ำแดงบ๊วยมะนาวโซดา', 'น้ําแดงบ๊วยมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-19F', 'เขียวบ๊วยมะนาวโซดาปั่น', 'เขียวบ๊วยมะนาวโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric),
    ('CT-SD-19I', 'เขียวบ๊วยมะนาวโซดา', 'เขียวบ๊วยมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-19I', 'เขียวบ๋วยมะนาวโซดา', 'เขียวบ๋วยมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-19I', 'เขียวบ๊วยมะนาวโซดาเย็น', 'เขียวบ๊วยมะนาวโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-19I', 'น้ำเขียวบ๊วยมะนาวโซดา', 'น้ําเขียวบ๊วยมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-20F', 'แดงมะนาวปั่น', 'แดงมะนาวปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-20I', 'แดงมะนาว', 'แดงมะนาว', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-20I', 'น้ำแดงมะนาว', 'น้ําแดงมะนาว', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-21F', 'น้ำมะพร้าวปั่น', 'น้ํามะพร้าวปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-21F', 'มะพร้าวปั่น', 'มะพร้าวปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-21I', 'น้ำมะพร้าว', 'น้ํามะพร้าว', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-22I', 'น้ำส้มคั้น', 'น้ําส้มคั้น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SM-01F', 'แตงโม', 'แตงโม', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-01F', 'แตงโมปั่น', 'แตงโมปั่น', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-01F', 'แตงโมสมูทตี้', 'แตงโมสมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-01F', 'น้ำแตงโมปั่น', 'น้ําแตงโมปั่น', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-02F', 'น้ำส้มปั่น', 'น้ําส้มปั่น', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-02F', 'ส้มปั่น', 'ส้มปั่น', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-02F', 'ส้มสมูทตี้', 'ส้มสมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-02I', 'น้ำส้ม', 'น้ําส้ม', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-02I', 'น้ำส้มสด', 'น้ําส้มสด', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-02I', 'ส้ม', 'ส้ม', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-02I', 'ส้มเย็น', 'ส้มเย็น', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-03F', 'น้ำมะนาวปั่น', 'น้ํามะนาวปั่น', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-03F', 'มะนาว', 'มะนาว', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-03F', 'มะนาวปั่น', 'มะนาวปั่น', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-03F', 'มะนาวสมูทตี้', 'มะนาวสมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-04F', 'สตรอว์เบอร์รี่สมูตตี้', 'สตรอเบอร์รี่สมูตตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-04F', 'สตรอว์เบอร์รี่สมูทตี้', 'สตรอเบอร์รี่สมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-04F', 'สตรอว์เบอร์รี่สมูทตี้ปั่น', 'สตรอเบอร์รี่สมูทตี้ปั่น', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-04F', 'สตอเบอร์รี่สมูทตี้', 'สตอเบอร์รี่สมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-04F', 'สตอรอว์เบอรี่สมูทตี้', 'สตอรอว์เบอรี่สมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-05F', 'บลูเบอร์รี่สมูตตี้', 'บลูเบอร์รี่สมูตตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-05F', 'บลูเบอร์รี่สมูทตี้', 'บลูเบอร์รี่สมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-05F', 'บลูเบอร์รี่สมูทตี้ปั่น', 'บลูเบอร์รี่สมูทตี้ปั่น', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-05F', 'บลูเบอรี่สมูทตี้', 'บลูเบอรี่สมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-05F', 'บูลเบอรรี่สมูทตี้', 'บูลเบอรรี่สมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-06F', 'สตรอว์เบอร์รี่โยเกิร์ต', 'สตรอเบอร์รี่โยเกิร์ต', '', 'CT_FRAPPE_SMOOTHIE', (45.00)::numeric),
    ('CT-SM-06F', 'สตอเบอรี่โยเกิร์ต', 'สตอเบอรี่โยเกิร์ต', '', 'CT_FRAPPE_SMOOTHIE', (45.00)::numeric),
    ('CT-SM-06F', 'สตอเบอรี่โยเกิร์ตปั่น', 'สตอเบอรี่โยเกิร์ตปั่น', '', 'CT_FRAPPE_SMOOTHIE', (45.00)::numeric),
    ('CT-SM-06F', 'สตอรอว์เบอรี่โยเกิร์ต', 'สตอรอว์เบอรี่โยเกิร์ต', '', 'CT_FRAPPE_SMOOTHIE', (45.00)::numeric),
    ('CT-SM-07F', 'บลูเบอร์รี่โยเกิร์ต', 'บลูเบอร์รี่โยเกิร์ต', '', 'CT_FRAPPE_SMOOTHIE', (45.00)::numeric),
    ('CT-SM-07F', 'บลูเบอรี่โยเกิร์ต', 'บลูเบอรี่โยเกิร์ต', '', 'CT_FRAPPE_SMOOTHIE', (45.00)::numeric),
    ('CT-SM-07F', 'บลูเบอรี่โยเกิร์ตปั่น', 'บลูเบอรี่โยเกิร์ตปั่น', '', 'CT_FRAPPE_SMOOTHIE', (45.00)::numeric),
    ('CT-SM-07F', 'บูลเบอร์รี่โยเกิร์ต', 'บูลเบอร์รี่โยเกิร์ต', '', 'CT_FRAPPE_SMOOTHIE', (45.00)::numeric),
    ('CT-SM-08F', 'โอริโอ้ปั่น', 'โอริโอ้ปั่น', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-08F', 'โอริโอ้ปั่นนมสด', 'โอริโอ้ปั่นนมสด', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-08F', 'โอรีโอ้ปั่น', 'โอรีโอ้ปั่น', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-09F', 'นมเปรี้ยวปีโป้', 'นมเปรี้ยวปีโป้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-09F', 'นมเปรี้ยวปีโป้ปั่น', 'นมเปรี้ยวปีโป้ปั่น', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-10F', 'M150ปีโป้', 'm150ปีโป้', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-10F', 'M 150 ปีโป้ปั่น', 'm150ปีโป้ปั่น', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-10F', 'น้ำ M150 ปั่นปีโป้', 'น้ําm150ปั่นปีโป้', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-10F', 'เอ็มร้อยปีโป้', 'เอ็มร้อยปีโป้', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-TEA-01F', 'ชาไทยปั่น', 'ชาไทยปั่น', '', 'CT_SIGNATURE_TEA', (35.00)::numeric),
    ('CT-TEA-01F', 'ชาเย็นปั่น', 'ชาเย็นปั่น', '', 'CT_SIGNATURE_TEA', (35.00)::numeric),
    ('CT-TEA-01I', 'ชาไทย', 'ชาไทย', '', 'CT_SIGNATURE_TEA', (30.00)::numeric),
    ('CT-TEA-01I', 'ชาไทยเย็น', 'ชาไทยเย็น', '', 'CT_SIGNATURE_TEA', (30.00)::numeric),
    ('CT-TEA-01I', 'ชาเย็น', 'ชาเย็น', '', 'CT_SIGNATURE_TEA', (30.00)::numeric),
    ('CT-TEA-01I', 'ชาเย็นชาทร', 'ชาเย็นชาทร', '', 'CT_SIGNATURE_TEA', (30.00)::numeric),
    ('CT-TEA-01I', 'ฟรีชาเย็น', 'ฟรีชาเย็น', '', 'CT_SIGNATURE_TEA', (0.00)::numeric),
    ('CT-TEA-02F', 'ชาดำปั่น', 'ชาดําปั่น', '', 'CT_SIGNATURE_TEA', (35.00)::numeric),
    ('CT-TEA-02I', 'ชาดำ', 'ชาดํา', '', 'CT_SIGNATURE_TEA', (30.00)::numeric),
    ('CT-TEA-02I', 'ชาดำเย็น', 'ชาดําเย็น', '', 'CT_SIGNATURE_TEA', (30.00)::numeric),
    ('CT-TEA-03F', 'ชามะนาวปั่น', 'ชามะนาวปั่น', '', 'CT_SIGNATURE_TEA', (40.00)::numeric),
    ('CT-TEA-03I', 'ชามะนาว', 'ชามะนาว', '', 'CT_SIGNATURE_TEA', (35.00)::numeric),
    ('CT-TEA-03I', 'ชามะนาวเย็น', 'ชามะนาวเย็น', '', 'CT_SIGNATURE_TEA', (35.00)::numeric),
    ('CT-TEA-04F', 'ชาส้มปั่น', 'ชาส้มปั่น', '', 'CT_SIGNATURE_TEA', (45.00)::numeric),
    ('CT-TEA-04I', 'ชาไทยส้ม', 'ชาไทยส้ม', '', 'CT_SIGNATURE_TEA', (40.00)::numeric),
    ('CT-TEA-04I', 'ชาส้ม', 'ชาส้ม', '', 'CT_SIGNATURE_TEA', (40.00)::numeric),
    ('CT-TEA-04I', 'ชาส้มเย็น', 'ชาส้มเย็น', '', 'CT_SIGNATURE_TEA', (40.00)::numeric),
    ('CT-TEA-05F', 'ชาบ๊วยปั่น', 'ชาบ๊วยปั่น', '', 'CT_SIGNATURE_TEA', (35.00)::numeric),
    ('CT-TEA-05F', 'ชาบ๋วยปั่น', 'ชาบ๋วยปั่น', '', 'CT_SIGNATURE_TEA', (35.00)::numeric),
    ('CT-TEA-05I', 'ชาบ๊วย', 'ชาบ๊วย', '', 'CT_SIGNATURE_TEA', (30.00)::numeric),
    ('CT-TEA-05I', 'ชาบ๋วย', 'ชาบ๋วย', '', 'CT_SIGNATURE_TEA', (30.00)::numeric),
    ('CT-TEA-05I', 'ชาบ๊วยเย็น', 'ชาบ๊วยเย็น', '', 'CT_SIGNATURE_TEA', (30.00)::numeric),
    ('CT-TEA-06F', 'ชาโก้ปั่น', 'ชาโก้ปั่น', '', 'CT_SIGNATURE_TEA', (45.00)::numeric),
    ('CT-TEA-06I', 'ชาโก้', 'ชาโก้', '', 'CT_SIGNATURE_TEA', (40.00)::numeric),
    ('CT-TEA-06I', 'ชาโก้เย็น', 'ชาโก้เย็น', '', 'CT_SIGNATURE_TEA', (40.00)::numeric),
    ('CT-TOP-01', 'ไข่มุก', 'ไข่มุก', '', 'CT_TOPPING_ADDON', (10.00)::numeric),
    ('CT-TOP-01', 'ท็อปปิ้งไข่มุก', 'ท็อปปิ้งไข่มุก', '', 'CT_TOPPING_ADDON', (10.00)::numeric),
    ('CT-TOP-01', 'เพิ่มไข่มุก', 'เพิ่มไข่มุก', '', 'CT_TOPPING_ADDON', (10.00)::numeric),
    ('CT-TOP-01', 'เพิ่มมุก', 'เพิ่มมุก', '', 'CT_TOPPING_ADDON', (10.00)::numeric)
),
chatorn_menus AS (
  SELECT DISTINCT ON (menu_code) id, menu_code
  FROM fnb.menus
  WHERE brand_code = 'CHATORN'
  ORDER BY menu_code, created_at ASC
)
INSERT INTO fnb.pos_menu_aliases (
  brand_code, learned_from_branch, slip_raw_text, normalized_key, cup_size, pos_cat_code,
  target_type, menu_id, item_id, default_unit_price, updated_at
)
SELECT
  'CHATORN', NULL, s.slip_raw_text, s.normalized_key, s.cup_size, s.pos_cat_code,
  'MENU', cm.id, NULL, s.default_unit_price, now()
FROM alias_src s
JOIN chatorn_menus cm ON cm.menu_code = s.menu_code
ON CONFLICT (brand_code, normalized_key, cup_size) DO UPDATE
SET
  slip_raw_text = EXCLUDED.slip_raw_text,
  pos_cat_code = EXCLUDED.pos_cat_code,
  target_type = 'MENU',
  menu_id = EXCLUDED.menu_id,
  default_unit_price = EXCLUDED.default_unit_price,
  updated_at = now();

UPDATE fnb.pos_menu_aliases a
SET default_unit_price = m.retail_price,
    updated_at = now()
FROM fnb.menus m
WHERE a.menu_id = m.id
  AND a.brand_code = 'CHATORN'
  AND m.brand_code = 'CHATORN'
  AND a.normalized_key <> 'ฟรีชาเย็น'
  AND a.default_unit_price IS DISTINCT FROM m.retail_price;

COMMIT;
