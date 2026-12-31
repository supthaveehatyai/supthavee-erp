-- =============================================================================
-- rev202 — Chatorn pre-launch SOP menus, CREAM-CHZ, M150 alias
-- CHATORN ONLY. Additive / idempotent. Safe to re-run on Supabase Cloud.
-- NEVER add NOT NULL columns on existing fnb tables.
-- =============================================================================

BEGIN;

-- 1) Cream cheese powder used by pre-launch Biscoff cream-cheese frappe
INSERT INTO fnb.items (
  short_code, brand_scope, item_category, name_th, recipe_uom, base_uom_label,
  count_uom, recipe_per_count_uom, default_purchase_uom, recipe_per_purchase_uom,
  has_carton_uom, packs_per_carton, carton_uom_label,
  requires_expiry_tracking, shelf_life_months, shelf_life_value, shelf_life_unit, shelf_life_text,
  approval_status, is_provisional_hidden, is_active, sort_order, default_vat_mode,
  reference_purchase_price
)
SELECT
  'CREAM-CHZ', 'CHATORN', 'RAW_MATERIAL', 'ผงครีมชีส / ครีมชีสท็อปปิ้ง', 'g', 'g',
  'ถุง', 500, 'ถุง', 500,
  false, NULL, 'ลัง',
  true, 12, 12, 'MONTHS', '12 เดือน',
  'APPROVED', false, true, 155, 'INC_VAT',
  0
WHERE NOT EXISTS (
  SELECT 1 FROM fnb.items ex WHERE ex.brand_scope = 'CHATORN' AND ex.short_code = 'CREAM-CHZ'
);

UPDATE fnb.items
SET name_th = 'ผงครีมชีส / ครีมชีสท็อปปิ้ง',
    item_category = 'RAW_MATERIAL',
    recipe_uom = 'g',
    base_uom_label = 'g',
    count_uom = 'ถุง',
    recipe_per_count_uom = 500,
    default_purchase_uom = 'ถุง',
    recipe_per_purchase_uom = 500,
    is_active = true,
    is_provisional_hidden = false,
    approval_status = 'APPROVED',
    updated_at = now()
WHERE brand_scope = 'CHATORN' AND short_code = 'CREAM-CHZ';

INSERT INTO fnb.item_uom_conversions (
  item_id, uom_code, unit_short_name, uom_label, parent_unit_name, qty_per_parent,
  multiplier_to_count_uom, recipe_qty_per_unit, is_base_count_unit, sort_order, is_active, approval_status
)
SELECT i.id, 'BASE_COUNT', 'ถุง', 'ถุง', NULL, NULL, 1, 500, true, 10, true, 'APPROVED'
FROM fnb.items i
WHERE i.brand_scope = 'CHATORN' AND i.short_code = 'CREAM-CHZ'
  AND NOT EXISTS (
    SELECT 1 FROM fnb.item_uom_conversions ex WHERE ex.item_id = i.id AND ex.is_base_count_unit = true
  );

-- 2) Bind SOP Page 58 M150 aliases onto the existing active menu
UPDATE fnb.menus
SET pos_aliases = (
      SELECT ARRAY(
        SELECT DISTINCT alias
        FROM unnest(
          COALESCE(pos_aliases, '{}'::text[])
          || ARRAY['M150 ปีโป้ปั่น', 'M150ปีโป้ปั่น', 'M 150 ปีโป้ปั่น']::text[]
        ) AS alias
        WHERE alias IS NOT NULL AND btrim(alias) <> ''
      )
    ),
    updated_at = now()
WHERE brand_code = 'CHATORN' AND menu_code = 'CT-SM-10F';

-- 3) Upsert 5 pre-launch / R&D menus (paused until POS launch)
INSERT INTO fnb.menus (
  brand_code, menu_code, menu_name_th, menu_category, pos_cat_code,
  cup_size, temperature, retail_price, is_active, archive_reason, archived_at,
  is_bom_pending, bom_approval_status, pos_aliases, line_search_keywords, brewing_steps_th
) VALUES
  ('CHATORN', 'CT-EX-10I', 'ชาเขียวเงาะ', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA',
   'L', 'ICE', 40, false, 'เมนูเตรียมเปิดขาย (ผูกสไลด์ SOP และสูตรไว้ล่วงหน้า รอขึ้นเครื่อง POS)', now(),
   false, 'APPROVED',
   ARRAY['ชาเขียวเงาะเย็น', 'ชาเขียวมะลิเงาะ']::text[],
   ARRAY['ชาเขียวเงาะ', 'เงาะ']::text[],
   'แก้ว 22 ออนซ์:' || chr(10) || '1. ชั้นล่าง: น้ำเงาะในกระป๋อง 70 ml + น้ำหวานสูตรชาทร (CS) 20 ml + เกลือปลายช้อนชา ตักน้ำแข็งใส่แก้ว' || chr(10) || '2. ชั้นบน: สกัดใบชาเขียวมะลิ 10 g รินท็อปแยกชั้น ตกแต่งเนื้อเงาะ 4 ลูก (~120 g)'),
  ('CHATORN', 'CT-EX-11F', 'นมสดปั่นบิสคอฟ+วิป', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE',
   'L', 'FRAPPE', 55, false, 'เมนูเตรียมเปิดขาย (ผูกสไลด์ SOP และสูตรไว้ล่วงหน้า รอขึ้นเครื่อง POS)', now(),
   false, 'APPROVED',
   ARRAY['นมสดปนบีสคอฟ+วิป', 'นมสดปั่นบีสคอฟ+วิป', 'นมสดปั่นบิสคอฟวิป', 'นมสดปั่นบิสคอฟวิปครีม']::text[],
   ARRAY['นมสดปั่นบิสคอฟ', 'บิสคอฟวิป']::text[],
   'แก้ว 22 ออนซ์ (ปั่น):' || chr(10) || '1. ปั่นนมสดสูตรชาทร (CM) 180 ml + นมข้นจืด 50 ml + นมข้นหวาน 40 ml + แยมบิสคอฟ 20 g กับน้ำแข็งจนเนียน' || chr(10) || '2. ท็อปวิปครีมด้านบน ตกแต่งซอสบิสคอฟตามมาตรฐาน SOP'),
  ('CHATORN', 'CT-EX-12F', 'นมสดปั่นบิสคอฟ+ครีมชีส', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE',
   'L', 'FRAPPE', 59, false, 'เมนูเตรียมเปิดขาย (ผูกสไลด์ SOP และสูตรไว้ล่วงหน้า รอขึ้นเครื่อง POS)', now(),
   false, 'APPROVED',
   ARRAY['นมสดปนบีสคอฟ+ครีมชีส', 'นมสดปั่นบีสคอฟ+ครีมชีส', 'นมสดปั่นบิสคอฟครีมชีส']::text[],
   ARRAY['นมสดปั่นบิสคอฟครีมชีส', 'บิสคอฟครีมชีส']::text[],
   'แก้ว 22 ออนซ์ (ปั่น):' || chr(10) || '1. ปั่นนมสดสูตรชาทร (CM) 180 ml + นมข้นจืด 50 ml + นมข้นหวาน 40 ml + แยมบิสคอฟ 20 g กับน้ำแข็งจนเนียน' || chr(10) || '2. ราดท็อปโฟมครีมชีสด้านบนตามมาตรฐาน SOP'),
  ('CHATORN', 'CT-EX-13I', 'มัทฉะ บิสคอฟ', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA',
   'R', 'ICE', 79, false, 'เมนูเตรียมเปิดขาย (ผูกสไลด์ SOP และสูตรไว้ล่วงหน้า รอขึ้นเครื่อง POS)', now(),
   false, 'APPROVED',
   ARRAY['มัทฉะบิสคอฟ', 'มัทฉะบีสคอฟ', 'มัทฉะลาเต้บิสคอฟ']::text[],
   ARRAY['มัทฉะบิสคอฟ', 'มัทฉะ บิสคอฟ']::text[],
   'แก้ว 16 ออนซ์:' || chr(10) || '1. ร่อนผงมัทฉะ 5 g ตีกับน้ำอุ่น 60 ml (แบ่งเติม 2 รอบ ตีเป็นตัว M จนเนียนไม่เป็นก้อน)' || chr(10) || '2. ปาดแยมบิสคอฟ 20 g รอบด้านในแก้ว เติมน้ำแข็ง เทนมสดเมจิ 80 ml แล้วรินมัทฉะท็อปแยกชั้นด้านบน'),
  ('CHATORN', 'CT-EX-14F', 'โกโก้ปั่นบานอฟฟี่', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA',
   'L', 'FRAPPE', 49, false, 'เมนูเตรียมเปิดขาย (ผูกสไลด์ SOP และสูตรไว้ล่วงหน้า รอขึ้นเครื่อง POS)', now(),
   false, 'APPROVED',
   ARRAY['โกโก้ปนบานอฟฟ', 'โกโก้ปั่นบานอฟฟ', 'โกโก้บานอฟฟี่']::text[],
   ARRAY['โกโก้ปั่นบานอฟฟี่', 'โกโก้บานอฟฟี่']::text[],
   'แก้ว 22 ออนซ์ (ปั่น):' || chr(10) || '1. ละลายผงโกโก้ 3 ช้อนปาด (30 g) + ครีมเทียม 1 ช้อน (10 g) + น้ำตาลทราย 1 ช้อน (10 g) กับน้ำร้อน 70 ml เติมนมข้นหวาน 30 ml + นมข้นจืด 40 ml' || chr(10) || '2. เทลงโถปั่นพร้อมน้ำแข็งพูนแก้ว และใส่แยมบิสคอฟ 2 ช้อน (20 g) ปั่นให้เข้ากันจนเนียน')
ON CONFLICT (brand_code, menu_code) DO UPDATE SET
  menu_name_th = EXCLUDED.menu_name_th,
  menu_category = EXCLUDED.menu_category,
  pos_cat_code = EXCLUDED.pos_cat_code,
  cup_size = EXCLUDED.cup_size,
  temperature = EXCLUDED.temperature,
  retail_price = EXCLUDED.retail_price,
  is_active = false,
  archive_reason = EXCLUDED.archive_reason,
  archived_at = COALESCE(fnb.menus.archived_at, EXCLUDED.archived_at),
  is_bom_pending = false,
  bom_approval_status = 'APPROVED',
  pos_aliases = EXCLUDED.pos_aliases,
  line_search_keywords = EXCLUDED.line_search_keywords,
  brewing_steps_th = EXCLUDED.brewing_steps_th,
  updated_at = now();

DELETE FROM fnb.menu_bom_lines bl
USING fnb.menus m
WHERE bl.menu_id = m.id
  AND m.brand_code = 'CHATORN'
  AND m.menu_code IN ('CT-EX-10I', 'CT-EX-11F', 'CT-EX-12F', 'CT-EX-13I', 'CT-EX-14F');

WITH bom_src (menu_code, component_type, item_short_code, prep_base_code, utility_code, usage_qty, usage_uom, is_packaging, sort_order) AS (
  VALUES
    ('CT-EX-10I', 'RAW_ITEM', 'RAMB-CAN', NULL, NULL, 190::numeric, 'g', false, 10),
    ('CT-EX-10I', 'RAW_ITEM', 'JT-LEAF', NULL, NULL, 10::numeric, 'g', false, 20),
    ('CT-EX-10I', 'PREP_BASE', NULL, 'CS', NULL, 20::numeric, 'ml', false, 30),
    ('CT-EX-10I', 'UTILITY', NULL, NULL, 'WATER', 80::numeric, 'ml', false, 40),
    ('CT-EX-10I', 'RAW_ITEM', 'SALT', NULL, NULL, 0.5::numeric, 'g', false, 50),
    ('CT-EX-10I', 'RAW_ITEM', 'CUP-22', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-EX-10I', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-EX-10I', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 80),
    ('CT-EX-11F', 'PREP_BASE', NULL, 'CM', NULL, 180::numeric, 'ml', false, 10),
    ('CT-EX-11F', 'RAW_ITEM', 'EVM', NULL, NULL, 50::numeric, 'ml', false, 20),
    ('CT-EX-11F', 'RAW_ITEM', 'SCM', NULL, NULL, 40::numeric, 'ml', false, 30),
    ('CT-EX-11F', 'RAW_ITEM', 'BISCOFF', NULL, NULL, 20::numeric, 'g', false, 40),
    ('CT-EX-11F', 'RAW_ITEM', 'WHIP-PWD', NULL, NULL, 15::numeric, 'g', false, 50),
    ('CT-EX-11F', 'RAW_ITEM', 'CUP-22', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-EX-11F', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-EX-11F', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 80),
    ('CT-EX-12F', 'PREP_BASE', NULL, 'CM', NULL, 180::numeric, 'ml', false, 10),
    ('CT-EX-12F', 'RAW_ITEM', 'EVM', NULL, NULL, 50::numeric, 'ml', false, 20),
    ('CT-EX-12F', 'RAW_ITEM', 'SCM', NULL, NULL, 40::numeric, 'ml', false, 30),
    ('CT-EX-12F', 'RAW_ITEM', 'BISCOFF', NULL, NULL, 20::numeric, 'g', false, 40),
    ('CT-EX-12F', 'RAW_ITEM', 'CREAM-CHZ', NULL, NULL, 15::numeric, 'g', false, 50),
    ('CT-EX-12F', 'RAW_ITEM', 'CUP-22', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-EX-12F', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-EX-12F', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 80),
    ('CT-EX-13I', 'RAW_ITEM', 'MP', NULL, NULL, 5::numeric, 'g', false, 10),
    ('CT-EX-13I', 'UTILITY', NULL, NULL, 'HOT_WATER', 60::numeric, 'ml', false, 20),
    ('CT-EX-13I', 'RAW_ITEM', 'MK', NULL, NULL, 80::numeric, 'ml', false, 30),
    ('CT-EX-13I', 'RAW_ITEM', 'BISCOFF', NULL, NULL, 20::numeric, 'g', false, 40),
    ('CT-EX-13I', 'RAW_ITEM', 'CUP-16', NULL, NULL, 1::numeric, 'pcs', true, 50),
    ('CT-EX-13I', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 60),
    ('CT-EX-13I', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 70),
    ('CT-EX-14F', 'RAW_ITEM', 'COCOA', NULL, NULL, 30::numeric, 'g', false, 10),
    ('CT-EX-14F', 'UTILITY', NULL, NULL, 'HOT_WATER', 70::numeric, 'ml', false, 20),
    ('CT-EX-14F', 'RAW_ITEM', 'CREAMER', NULL, NULL, 10::numeric, 'g', false, 30),
    ('CT-EX-14F', 'RAW_ITEM', 'SUGAR', NULL, NULL, 10::numeric, 'g', false, 40),
    ('CT-EX-14F', 'RAW_ITEM', 'SCM', NULL, NULL, 30::numeric, 'ml', false, 50),
    ('CT-EX-14F', 'RAW_ITEM', 'EVM', NULL, NULL, 40::numeric, 'ml', false, 60),
    ('CT-EX-14F', 'RAW_ITEM', 'BISCOFF', NULL, NULL, 20::numeric, 'g', false, 70),
    ('CT-EX-14F', 'RAW_ITEM', 'CUP-22', NULL, NULL, 1::numeric, 'pcs', true, 80),
    ('CT-EX-14F', 'RAW_ITEM', 'LID-95', NULL, NULL, 1::numeric, 'pcs', true, 90),
    ('CT-EX-14F', 'RAW_ITEM', 'STRAW', NULL, NULL, 1::numeric, 'pcs', true, 100)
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

COMMIT;
