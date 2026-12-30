-- ============================================================================
-- SURGICAL SEED & MIGRATION (rev194 — PURE SET-BASED SQL, ZERO DOLLAR-QUOTES)
-- CHATORN ONLY — ZERO IMPACT ON LUCKY CUP
-- 1) Ensure menu album, brewing steps & brand poster columns exist
-- 2) Upsert 8 POS Slip Categories + 58 Chatorn Raw Materials & Packaging Items + 87 UOM Conversions
-- 3) Upsert 4 Chatorn Prep Bases (BT, MT, CM, CS) + 7 Prep Base BOM Lines + 9 Bar Sauce Configs
-- 4) Upsert 110 Active Storefront Menus (exact prices) + 14 Off-Board Book Recipes (124 menus total)
-- 5) Populate 895 Multi-Level Menu BOM Lines + Wongnai POS Menu Aliases
-- ============================================================================

BEGIN;

-- 0. Ensure rev193/rev194 columns exist safely
ALTER TABLE fnb.menus
  ADD COLUMN IF NOT EXISTS image_urls TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS image_captions TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS image_visibilities TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS brewing_steps_th TEXT,
  ADD COLUMN IF NOT EXISTS line_search_keywords TEXT[] NOT NULL DEFAULT '{}'::text[];

ALTER TABLE fnb.pos_slip_categories
  ADD COLUMN IF NOT EXISTS poster_image_urls TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS poster_captions TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS line_search_keywords TEXT[] NOT NULL DEFAULT '{}'::text[];

ALTER TABLE fnb.store_ops_policies
  ADD COLUMN IF NOT EXISTS brand_menu_poster_urls TEXT[] NOT NULL DEFAULT '{}'::text[];

INSERT INTO fnb.store_ops_policies (brand_code, mgmt_line_channel_code)
SELECT 'CHATORN', 'FNB_CHATORN'
WHERE NOT EXISTS (SELECT 1 FROM fnb.store_ops_policies WHERE brand_code = 'CHATORN');

-- 1. Upsert 8 Chatorn POS Slip Categories & LINE Search Keywords
WITH cat_src (pos_cat_code, slip_header_text, display_name_th, category_group_type, sort_order, kw) AS (
  VALUES
    ('CT_SIGNATURE_TEA', 'ชาไทย', '1. ชาไทย & ชาต้นตำรับ', 'BEVERAGE', 10, ARRAY['ชาไทย', 'ชาเย็น', 'ชาใต้', 'ชานม', 'ชาดำ', 'ชามะนาว', 'ชาส้ม', 'ชาบ๊วย', 'ชาต้นตำรับ', 'thai tea']::text[]),
    ('CT_GREEN_MATCHA', 'ชาเขียวและมัทฉะ', '2. ชาเขียว & มัทฉะ', 'BEVERAGE', 20, ARRAY['ชาเขียว', 'มัทฉะ', 'เขียวใส', 'ชาเขียวใส', 'ชาเขียวมะนาว', 'เพียวมัทฉะ', 'มัทฉะลาเต้', 'มัทฉะมะพร้าว', 'มัทฉะโตนด', 'มัทฉะนูเทล่า', 'matcha', 'green tea']::text[]),
    ('CT_COFFEE', 'กาแฟสด', '3. กาแฟสด & กาแฟโบราณ', 'BEVERAGE', 30, ARRAY['กาแฟ', 'กาแฟสด', 'กาแฟโบราณ', 'กาแฟชาทร', 'โอเลี้ยง', 'อเมริกาโน่', 'เอสเพรสโซ่', 'เอสเปรสโซ', 'ลาเต้', 'คาปูชิโน่', 'อเมริกาโน่ส้ม', 'อเมริกาโน่น้ำผึ้งมะนาว', 'มอคค่า', 'coffee']::text[]),
    ('CT_MILK_COCOA', 'นมสดและโกโก้', '4. นมสด โกโก้ & ช็อกโกแลต', 'BEVERAGE', 40, ARRAY['นม', 'นมสด', 'นมสดเย็น', 'นมสดคาราเมล', 'นมชมพู', 'นมเขียว', 'นมเย็น', 'นมเผือก', 'เผือก', 'นมหมี', 'โกโก้', 'ช็อกโกแลต', 'ช็อกมิ้น', 'ช็อคมิ้นต์', 'โอวัลติน', 'milk', 'cocoa']::text[]),
    ('CT_FRUIT_SODA', 'อิตาเลียนโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'BEVERAGE', 50, ARRAY['โซดา', 'อิตาเลียนโซดา', 'อิตาเลี่ยนโซดา', 'ชาผลไม้', 'แดงโซดา', 'เขียวโซดา', 'มะนาวโซดา', 'บ๊วยโซดา', 'แดงบ๊วย', 'เขียวบ๊วย', 'บ๊วยมะนาว', 'บลูฮาวาย', 'soda']::text[]),
    ('CT_FRAPPE_SMOOTHIE', 'สมูทตี้', '6. เมนูปั่น & สมูทตี้', 'BEVERAGE', 60, ARRAY['สมูทตี้', 'สมูตตี้', 'เมนูปั่น', 'ผลไม้ปั่น', 'แตงโม', 'แตงโมปั่น', 'ส้ม', 'น้ำส้มสด', 'น้ำส้มปั่น', 'มะนาวปั่น', 'โยเกิร์ต', 'โอริโอ้ปั่น', 'นมเปรี้ยวปีโป้', 'M150', 'M 150 ปีโป้', 'smoothie']::text[]),
    ('CT_BAKERY_SNACK', 'ขนม', '7. ขนม & เบเกอรี่', 'BAKERY_ICE_CREAM', 70, ARRAY['ขนม', 'เบเกอรี่', 'ของทานเล่น', 'bakery']::text[]),
    ('CT_TOPPING_ADDON', 'ท็อปปิ้ง', '8. ท็อปปิ้ง & อื่นๆ', 'ADDON_PACKAGING', 80, ARRAY['ท็อปปิ้ง', 'ไข่มุก', 'วิปครีม', 'ครีมชีส', 'ปีโป้', 'โอริโอ้', 'topping']::text[])
),
updated_cats AS (
  UPDATE fnb.pos_slip_categories t
  SET display_name_th = s.display_name_th,
      category_group_type = s.category_group_type,
      sort_order = s.sort_order,
      is_active = true,
      line_search_keywords = CASE WHEN COALESCE(array_length(t.line_search_keywords, 1), 0) = 0 THEN s.kw ELSE t.line_search_keywords END
  FROM cat_src s
  WHERE t.brand_code = 'CHATORN' AND t.pos_cat_code = s.pos_cat_code
  RETURNING t.pos_cat_code
)
INSERT INTO fnb.pos_slip_categories (
  brand_code, pos_cat_code, slip_header_text, display_name_th, category_group_type, sort_order, is_active, line_search_keywords
)
SELECT 'CHATORN', s.pos_cat_code, s.slip_header_text, s.display_name_th, s.category_group_type, s.sort_order, true, s.kw
FROM cat_src s
WHERE NOT EXISTS (
  SELECT 1 FROM fnb.pos_slip_categories ex WHERE ex.brand_code = 'CHATORN' AND ex.pos_cat_code = s.pos_cat_code
);

-- 2A. Upsert 58 Chatorn Master Items (Raw Materials & Packaging — strictly brand_scope = 'CHATORN')
WITH item_src (
  short_code, item_category, name_th, recipe_uom, base_uom_label,
  count_uom, recipe_per_count_uom, default_purchase_uom, recipe_per_purchase_uom,
  has_carton_uom, packs_per_carton, carton_uom_label, requires_expiry_tracking,
  shelf_life_months, shelf_life_value, shelf_life_unit, shelf_life_text, sort_order
) AS (
  VALUES
    ('BT-LEAF', 'RAW_MATERIAL', 'ใบชาไทยต้นตำรับ (ชาทรตะโหมด)', 'g', 'g', 'ถุง', (1000)::numeric, 'ถุง', (1000)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 10),
    ('JT-LEAF', 'RAW_MATERIAL', 'ผงชาเขียว / ใบชาเขียวมะลิ (ชาทรตะโหมด)', 'g', 'g', 'ถุง', (500)::numeric, 'ถุง', (500)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 20),
    ('MT-LEAF', 'RAW_MATERIAL', 'ใบชาชานมไต้หวัน (ชาทรตะโหมด)', 'g', 'g', 'ถุง', (500)::numeric, 'ถุง', (500)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 30),
    ('MP', 'RAW_MATERIAL', 'ผงมัทฉะแท้ (ชาทรตะโหมด)', 'g', 'g', 'ถุง', (100)::numeric, 'ถุง', (100)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 40),
    ('CF-BEAN', 'RAW_MATERIAL', 'เมล็ดกาแฟสดคั่ว (ชาทรตะโหมด)', 'g', 'g', 'ถุง', (500)::numeric, 'ถุง', (500)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 50),
    ('CF-TRAD', 'RAW_MATERIAL', 'ผงกาแฟโบราณ / โอเลี้ยง', 'g', 'g', 'ถุง', (1000)::numeric, 'ถุง', (1000)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 60),
    ('CF-SACHET', 'RAW_MATERIAL', 'กาแฟชาทร (ซอง/ถุงพร้อมชง)', 'pcs', 'ถุงชง', 'ถุง', (1)::numeric, 'แพ็ค', (20)::numeric, true, (20)::numeric, 'แพ็ค', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 70),
    ('CF-INST', 'RAW_MATERIAL', 'ผงกาแฟดำสำเร็จรูป (ชงมอคค่า)', 'g', 'g', 'ถุง', (200)::numeric, 'ถุง', (200)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 80),
    ('COCOA', 'RAW_MATERIAL', 'ผงโกโก้เข้มข้น', 'g', 'g', 'ถุง', (500)::numeric, 'ถุง', (500)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 90),
    ('OVALTINE', 'RAW_MATERIAL', 'ผงโอวัลติน', 'g', 'g', 'ถุง', (1000)::numeric, 'ถุง', (1000)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 100),
    ('TARO', 'RAW_MATERIAL', 'ผงเผือกหอม', 'g', 'g', 'ถุง', (500)::numeric, 'ถุง', (500)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 110),
    ('CREAMER', 'RAW_MATERIAL', 'ครีมเทียม', 'g', 'g', 'ถุง', (1000)::numeric, 'ถุง', (1000)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 120),
    ('SUGAR', 'RAW_MATERIAL', 'น้ำตาลทรายขาว', 'g', 'g', 'ถุง', (1000)::numeric, 'ถุง', (1000)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 130),
    ('SALT', 'RAW_MATERIAL', 'เกลือป่นปรุงรส', 'g', 'g', 'ถุง', (500)::numeric, 'ถุง', (500)::numeric, false, NULL::numeric, 'ลัง', true, (24)::integer, (24)::integer, 'MONTHS', '24 เดือน', 140),
    ('WHIP-PWD', 'RAW_MATERIAL', 'ผงวิปครีม (ดรีมมี่)', 'g', 'g', 'ถุง', (500)::numeric, 'ถุง', (500)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 150),
    ('SCM', 'RAW_MATERIAL', 'นมข้นหวาน (ทีพอท)', 'ml', 'ml', 'ถุง', (1560)::numeric, 'ลัง', (12480)::numeric, true, (8)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 160),
    ('EVM', 'RAW_MATERIAL', 'นมข้นจืด (ทีพอท / คาร์เนชั่น)', 'ml', 'ml', 'กระป๋อง', (380)::numeric, 'ลัง', (18240)::numeric, true, (48)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 170),
    ('MK', 'RAW_MATERIAL', 'นมสดพาสเจอร์ไรส์ (เมจิ)', 'ml', 'ml', 'แกลลอน', (2000)::numeric, 'แกลลอน', (2000)::numeric, false, NULL::numeric, 'ลัง', true, (1)::integer, (1)::integer, 'MONTHS', '1 เดือน', 180),
    ('BEAR-MK', 'RAW_MATERIAL', 'นมตราหมี (กระป๋อง 140 ml)', 'pcs', 'กระป๋อง', 'กระป๋อง', (1)::numeric, 'ลัง', (96)::numeric, true, (96)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 190),
    ('YOGURT', 'RAW_MATERIAL', 'โยเกิร์ตธรรมชาติ (ถ้วย)', 'pcs', 'ถ้วย', 'ถ้วย', (1)::numeric, 'แพ็ค', (4)::numeric, true, (4)::numeric, 'แพ็ค', true, (1)::integer, (1)::integer, 'MONTHS', '1 เดือน', 200),
    ('MITR-SYR', 'RAW_MATERIAL', 'น้ำเชื่อมสำเร็จรูป (มิตรผล)', 'ml', 'ml', 'ถุง', (800)::numeric, 'ลัง', (9600)::numeric, true, (12)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 210),
    ('PALM-SYR', 'RAW_MATERIAL', 'น้ำตาลโตนดเคี่ยวเข้มข้น', 'ml', 'ml', 'ขวด', (1000)::numeric, 'ขวด', (1000)::numeric, false, NULL::numeric, 'ลัง', true, (6)::integer, (6)::integer, 'MONTHS', '6 เดือน', 220),
    ('HONEY', 'RAW_MATERIAL', 'น้ำผึ้งแท้ (ดอยคำ)', 'ml', 'ml', 'ขวด', (770)::numeric, 'ขวด', (770)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 230),
    ('LIME-J', 'RAW_MATERIAL', 'น้ำมะนาวคั้นสด', 'ml', 'ml', 'ขวด', (1000)::numeric, 'ขวด', (1000)::numeric, false, NULL::numeric, 'ลัง', true, (1)::integer, (1)::integer, 'MONTHS', '1 เดือน', 240),
    ('ORANGE-B', 'RAW_MATERIAL', 'น้ำส้มคั้น (ขวด 120 ml)', 'pcs', 'ขวด', 'ขวด', (1)::numeric, 'แพ็ค', (10)::numeric, true, (10)::numeric, 'แพ็ค', true, (1)::integer, (1)::integer, 'MONTHS', '1 เดือน', 250),
    ('COCO-W', 'RAW_MATERIAL', 'น้ำมะพร้าว (ชงมัทฉะมะพร้าว)', 'ml', 'ml', 'กล่อง', (1000)::numeric, 'ลัง', (12000)::numeric, true, (12)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 260),
    ('SODA', 'RAW_MATERIAL', 'โซดาแช่เย็น (ขวด 325 ml)', 'ml', 'ml', 'ขวด', (325)::numeric, 'ลัง', (7800)::numeric, true, (24)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 270),
    ('M150', 'RAW_MATERIAL', 'เครื่องดื่ม M-150 (ขวด)', 'pcs', 'ขวด', 'ขวด', (1)::numeric, 'แพ็ค', (10)::numeric, true, (10)::numeric, 'แพ็ค', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 280),
    ('HB-RED', 'RAW_MATERIAL', 'น้ำหวานเฮลซ์บลูบอย กลิ่นสละ (น้ำแดง)', 'ml', 'ml', 'ขวด', (710)::numeric, 'ลัง', (8520)::numeric, true, (12)::numeric, 'ลัง', true, (24)::integer, (24)::integer, 'MONTHS', '24 เดือน', 290),
    ('HB-GRN', 'RAW_MATERIAL', 'น้ำหวานเฮลซ์บลูบอย กลิ่นครีมโซดา (น้ำเขียว)', 'ml', 'ml', 'ขวด', (710)::numeric, 'ลัง', (8520)::numeric, true, (12)::numeric, 'ลัง', true, (24)::integer, (24)::integer, 'MONTHS', '24 เดือน', 300),
    ('SYR-CAR', 'RAW_MATERIAL', 'ไซรัปคาราเมล / ซอสคาราเมล', 'ml', 'ml', 'ขวด', (750)::numeric, 'ขวด', (750)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 310),
    ('SYR-MINT', 'RAW_MATERIAL', 'ไซรัปมิ้นต์', 'ml', 'ml', 'ขวด', (750)::numeric, 'ขวด', (750)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 320),
    ('SYR-STR', 'RAW_MATERIAL', 'ไซรัปสตรอว์เบอร์รี่ (ติ่งฟง)', 'ml', 'ml', 'ขวด', (760)::numeric, 'ลัง', (9120)::numeric, true, (12)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 330),
    ('SYR-BLU', 'RAW_MATERIAL', 'ไซรัปบลูเบอร์รี่ (ติ่งฟง)', 'ml', 'ml', 'ขวด', (760)::numeric, 'ลัง', (9120)::numeric, true, (12)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 340),
    ('SYR-LYC', 'RAW_MATERIAL', 'ไซรัปลิ้นจี่ (ติ่งฟง)', 'ml', 'ml', 'ขวด', (760)::numeric, 'ลัง', (9120)::numeric, true, (12)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 350),
    ('SYR-GRP', 'RAW_MATERIAL', 'ไซรัปองุ่น (ติ่งฟง)', 'ml', 'ml', 'ขวด', (760)::numeric, 'ลัง', (9120)::numeric, true, (12)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 360),
    ('SYR-KIW', 'RAW_MATERIAL', 'ไซรัปกีวี่ (ติ่งฟง)', 'ml', 'ml', 'ขวด', (760)::numeric, 'ลัง', (9120)::numeric, true, (12)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 370),
    ('SYR-APL', 'RAW_MATERIAL', 'ไซรัปแอปเปิ้ลเขียว (ติ่งฟง)', 'ml', 'ml', 'ขวด', (760)::numeric, 'ลัง', (9120)::numeric, true, (12)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 380),
    ('SYR-CNT', 'RAW_MATERIAL', 'ไซรัปแคนตาลูป (ติ่งฟง)', 'ml', 'ml', 'ขวด', (760)::numeric, 'ลัง', (9120)::numeric, true, (12)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 390),
    ('SYR-BHW', 'RAW_MATERIAL', 'ไซรัปบลูฮาวาย (ติ่งฟง)', 'ml', 'ml', 'ขวด', (760)::numeric, 'ลัง', (9120)::numeric, true, (12)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 400),
    ('STR-JAM', 'RAW_MATERIAL', 'ซอสสตรอว์เบอร์รี่กวนสูตรชาทร', 'g', 'g', 'ขวด', (1000)::numeric, 'ขวด', (1000)::numeric, false, NULL::numeric, 'ลัง', true, (1)::integer, (1)::integer, 'MONTHS', '1 เดือน', 410),
    ('NUTELLA', 'RAW_MATERIAL', 'นูเทลล่า (ช็อกโกแลตเฮเซลนัท)', 'g', 'g', 'กระปุก', (680)::numeric, 'กระปุก', (680)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 420),
    ('BISCOFF', 'RAW_MATERIAL', 'สเปรดบิสคอฟ / เนยถั่ว', 'g', 'g', 'กระปุก', (400)::numeric, 'กระปุก', (400)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 430),
    ('PLUM-PC', 'RAW_MATERIAL', 'บ๊วยดอง (ลูก)', 'pcs', 'ลูก', 'กระปุก', (100)::numeric, 'กระปุก', (100)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 440),
    ('PLUM-J', 'RAW_MATERIAL', 'น้ำบ๊วยดองเข้มข้น', 'ml', 'ml', 'กระปุก', (500)::numeric, 'กระปุก', (500)::numeric, false, NULL::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 450),
    ('PEPO', 'RAW_MATERIAL', 'เยลลี่ปีโป้ (ชิ้น)', 'pcs', 'ชิ้น', 'ห่อ', (30)::numeric, 'ลัง', (360)::numeric, true, (12)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 460),
    ('OREO-PK', 'RAW_MATERIAL', 'คุกกี้โอริโอ้ (ห่อเล็ก 3 ชิ้น)', 'pcs', 'ห่อ', 'ห่อ', (1)::numeric, 'กล่อง', (12)::numeric, true, (12)::numeric, 'กล่อง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 470),
    ('WTR-MLN', 'RAW_MATERIAL', 'เนื้อแตงโมสดหั่นพร้อมปั่น', 'g', 'g', 'กล่อง', (1000)::numeric, 'กล่อง', (1000)::numeric, false, NULL::numeric, 'ลัง', true, (1)::integer, (1)::integer, 'MONTHS', '1 เดือน', 480),
    ('FR-APL', 'RAW_MATERIAL', 'เนื้อแอปเปิ้ลสด', 'g', 'g', 'ถุง', (1000)::numeric, 'ถุง', (1000)::numeric, false, NULL::numeric, 'ลัง', true, (1)::integer, (1)::integer, 'MONTHS', '1 เดือน', 490),
    ('FR-PAS', 'RAW_MATERIAL', 'เนื้อเสาวรสสด', 'g', 'g', 'ถุง', (1000)::numeric, 'ถุง', (1000)::numeric, false, NULL::numeric, 'ลัง', true, (1)::integer, (1)::integer, 'MONTHS', '1 เดือน', 500),
    ('FR-KIW', 'RAW_MATERIAL', 'เนื้อกีวี่สด', 'g', 'g', 'แพ็ค', (500)::numeric, 'แพ็ค', (500)::numeric, false, NULL::numeric, 'ลัง', true, (1)::integer, (1)::integer, 'MONTHS', '1 เดือน', 510),
    ('RAMB-CAN', 'RAW_MATERIAL', 'เงาะในน้ำเชื่อม (กระป๋อง)', 'g', 'g', 'กระป๋อง', (565)::numeric, 'ลัง', (6780)::numeric, true, (12)::numeric, 'ลัง', true, (24)::integer, (24)::integer, 'MONTHS', '24 เดือน', 520),
    ('PEARL-RAW', 'RAW_MATERIAL', 'เม็ดไข่มุกดิบ', 'g', 'g', 'ถุง', (1000)::numeric, 'ลัง', (18000)::numeric, true, (18)::numeric, 'ลัง', true, (12)::integer, (12)::integer, 'MONTHS', '12 เดือน', 530),
    ('CUP-22', 'PACKAGING', 'แก้วพลาสติกชาทร 22 ออนซ์', 'pcs', 'ใบ', 'แถว', (50)::numeric, 'ลัง', (1000)::numeric, true, (20)::numeric, 'ลัง', false, NULL::integer, NULL::integer, 'MONTHS', NULL::varchar, 540),
    ('CUP-16', 'PACKAGING', 'แก้วพลาสติกชาทร 16 ออนซ์', 'pcs', 'ใบ', 'แถว', (50)::numeric, 'ลัง', (1000)::numeric, true, (20)::numeric, 'ลัง', false, NULL::integer, NULL::integer, 'MONTHS', NULL::varchar, 550),
    ('LID-95', 'PACKAGING', 'ฝาแก้วเครื่องดื่ม (ฝาเรียบ/ฝาโดม)', 'pcs', 'ฝา', 'แถว', (50)::numeric, 'ลัง', (2000)::numeric, true, (40)::numeric, 'ลัง', false, NULL::integer, NULL::integer, 'MONTHS', NULL::varchar, 560),
    ('STRAW', 'PACKAGING', 'หลอดเครื่องดื่มหุ้มซอง', 'pcs', 'หลอด', 'แพ็ค', (100)::numeric, 'ลัง', (5000)::numeric, true, (50)::numeric, 'ลัง', false, NULL::integer, NULL::integer, 'MONTHS', NULL::varchar, 570),
    ('PBAG-SET', 'PACKAGING', 'ชุดถุงกระดาษเก็บความเย็น + ถุงซิป', 'pcs', 'ชุด', 'แพ็ค', (50)::numeric, 'มัด', (500)::numeric, true, (10)::numeric, 'มัด', false, NULL::integer, NULL::integer, 'MONTHS', NULL::varchar, 580)
),
existing_targets AS (
  SELECT DISTINCT ON (short_code) id, short_code
  FROM fnb.items
  WHERE brand_scope = 'CHATORN'
  ORDER BY short_code, created_at ASC
),
updated_items AS (
  UPDATE fnb.items t
  SET item_category = s.item_category,
      name_th = s.name_th,
      recipe_uom = s.recipe_uom,
      base_uom_label = s.base_uom_label,
      count_uom = CASE WHEN t.is_uom_locked THEN t.count_uom ELSE s.count_uom END,
      recipe_per_count_uom = CASE WHEN t.is_uom_locked THEN t.recipe_per_count_uom ELSE s.recipe_per_count_uom END,
      default_purchase_uom = CASE WHEN t.is_uom_locked THEN t.default_purchase_uom ELSE s.default_purchase_uom END,
      recipe_per_purchase_uom = CASE WHEN t.is_uom_locked THEN t.recipe_per_purchase_uom ELSE s.recipe_per_purchase_uom END,
      has_carton_uom = CASE WHEN t.is_uom_locked THEN t.has_carton_uom ELSE s.has_carton_uom END,
      packs_per_carton = CASE WHEN t.is_uom_locked THEN t.packs_per_carton ELSE s.packs_per_carton END,
      carton_uom_label = CASE WHEN t.is_uom_locked THEN t.carton_uom_label ELSE s.carton_uom_label END,
      requires_expiry_tracking = s.requires_expiry_tracking,
      shelf_life_months = COALESCE(t.shelf_life_months, s.shelf_life_months),
      shelf_life_value = COALESCE(t.shelf_life_value, s.shelf_life_value),
      approval_status = 'APPROVED',
      is_provisional_hidden = false,
      is_active = true,
      updated_at = now()
  FROM item_src s
  JOIN existing_targets et ON et.short_code = s.short_code
  WHERE t.id = et.id
  RETURNING t.short_code
)
INSERT INTO fnb.items (
  short_code, brand_scope, item_category, name_th, recipe_uom, base_uom_label,
  count_uom, recipe_per_count_uom, default_purchase_uom, recipe_per_purchase_uom,
  has_carton_uom, packs_per_carton, carton_uom_label,
  requires_expiry_tracking, shelf_life_months, shelf_life_value, shelf_life_unit, shelf_life_text,
  approval_status, is_provisional_hidden, is_active, sort_order
)
SELECT
  s.short_code, 'CHATORN', s.item_category, s.name_th, s.recipe_uom, s.base_uom_label,
  s.count_uom, s.recipe_per_count_uom, s.default_purchase_uom, s.recipe_per_purchase_uom,
  s.has_carton_uom, s.packs_per_carton, s.carton_uom_label,
  s.requires_expiry_tracking, s.shelf_life_months, s.shelf_life_value, s.shelf_life_unit, s.shelf_life_text,
  'APPROVED', false, true, s.sort_order
FROM item_src s
WHERE NOT EXISTS (
  SELECT 1 FROM fnb.items ex WHERE ex.brand_scope = 'CHATORN' AND ex.short_code = s.short_code
);

-- 2B. Seed 87 Chatorn Item UOM Conversions (58 BASE_COUNT + 29 MASTER_CARTON)
WITH uom_src (
  item_short_code, uom_code, unit_short_name, uom_label, parent_unit_name, qty_per_parent,
  multiplier_to_count_uom, recipe_qty_per_unit, is_base_count_unit, sort_order
) AS (
  VALUES
    ('BT-LEAF', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (1000)::numeric, true, 10),
    ('JT-LEAF', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (500)::numeric, true, 10),
    ('MT-LEAF', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (500)::numeric, true, 10),
    ('MP', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (100)::numeric, true, 10),
    ('CF-BEAN', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (500)::numeric, true, 10),
    ('CF-TRAD', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (1000)::numeric, true, 10),
    ('CF-SACHET', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (1)::numeric, true, 10),
    ('CF-SACHET', 'MASTER_CARTON', 'แพ็ค', 'แพ็ค (20 ถุง)', 'ถุง', (20)::numeric, (20)::numeric, (20)::numeric, false, 20),
    ('CF-INST', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (200)::numeric, true, 10),
    ('COCOA', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (500)::numeric, true, 10),
    ('OVALTINE', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (1000)::numeric, true, 10),
    ('TARO', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (500)::numeric, true, 10),
    ('CREAMER', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (1000)::numeric, true, 10),
    ('SUGAR', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (1000)::numeric, true, 10),
    ('SALT', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (500)::numeric, true, 10),
    ('WHIP-PWD', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (500)::numeric, true, 10),
    ('SCM', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (1560)::numeric, true, 10),
    ('SCM', 'MASTER_CARTON', 'ลัง', 'ลัง (8 ถุง)', 'ถุง', (8)::numeric, (8)::numeric, (12480)::numeric, false, 20),
    ('EVM', 'BASE_COUNT', 'กระป๋อง', 'กระป๋อง', NULL::varchar, NULL::numeric, (1)::numeric, (380)::numeric, true, 10),
    ('EVM', 'MASTER_CARTON', 'ลัง', 'ลัง (48 กระป๋อง)', 'กระป๋อง', (48)::numeric, (48)::numeric, (18240)::numeric, false, 20),
    ('MK', 'BASE_COUNT', 'แกลลอน', 'แกลลอน', NULL::varchar, NULL::numeric, (1)::numeric, (2000)::numeric, true, 10),
    ('BEAR-MK', 'BASE_COUNT', 'กระป๋อง', 'กระป๋อง', NULL::varchar, NULL::numeric, (1)::numeric, (1)::numeric, true, 10),
    ('BEAR-MK', 'MASTER_CARTON', 'ลัง', 'ลัง (96 กระป๋อง)', 'กระป๋อง', (96)::numeric, (96)::numeric, (96)::numeric, false, 20),
    ('YOGURT', 'BASE_COUNT', 'ถ้วย', 'ถ้วย', NULL::varchar, NULL::numeric, (1)::numeric, (1)::numeric, true, 10),
    ('YOGURT', 'MASTER_CARTON', 'แพ็ค', 'แพ็ค (4 ถ้วย)', 'ถ้วย', (4)::numeric, (4)::numeric, (4)::numeric, false, 20),
    ('MITR-SYR', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (800)::numeric, true, 10),
    ('MITR-SYR', 'MASTER_CARTON', 'ลัง', 'ลัง (12 ถุง)', 'ถุง', (12)::numeric, (12)::numeric, (9600)::numeric, false, 20),
    ('PALM-SYR', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (1000)::numeric, true, 10),
    ('HONEY', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (770)::numeric, true, 10),
    ('LIME-J', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (1000)::numeric, true, 10),
    ('ORANGE-B', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (1)::numeric, true, 10),
    ('ORANGE-B', 'MASTER_CARTON', 'แพ็ค', 'แพ็ค (10 ขวด)', 'ขวด', (10)::numeric, (10)::numeric, (10)::numeric, false, 20),
    ('COCO-W', 'BASE_COUNT', 'กล่อง', 'กล่อง', NULL::varchar, NULL::numeric, (1)::numeric, (1000)::numeric, true, 10),
    ('COCO-W', 'MASTER_CARTON', 'ลัง', 'ลัง (12 กล่อง)', 'กล่อง', (12)::numeric, (12)::numeric, (12000)::numeric, false, 20),
    ('SODA', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (325)::numeric, true, 10),
    ('SODA', 'MASTER_CARTON', 'ลัง', 'ลัง (24 ขวด)', 'ขวด', (24)::numeric, (24)::numeric, (7800)::numeric, false, 20),
    ('M150', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (1)::numeric, true, 10),
    ('M150', 'MASTER_CARTON', 'แพ็ค', 'แพ็ค (10 ขวด)', 'ขวด', (10)::numeric, (10)::numeric, (10)::numeric, false, 20),
    ('HB-RED', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (710)::numeric, true, 10),
    ('HB-RED', 'MASTER_CARTON', 'ลัง', 'ลัง (12 ขวด)', 'ขวด', (12)::numeric, (12)::numeric, (8520)::numeric, false, 20),
    ('HB-GRN', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (710)::numeric, true, 10),
    ('HB-GRN', 'MASTER_CARTON', 'ลัง', 'ลัง (12 ขวด)', 'ขวด', (12)::numeric, (12)::numeric, (8520)::numeric, false, 20),
    ('SYR-CAR', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (750)::numeric, true, 10),
    ('SYR-MINT', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (750)::numeric, true, 10),
    ('SYR-STR', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (760)::numeric, true, 10),
    ('SYR-STR', 'MASTER_CARTON', 'ลัง', 'ลัง (12 ขวด)', 'ขวด', (12)::numeric, (12)::numeric, (9120)::numeric, false, 20),
    ('SYR-BLU', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (760)::numeric, true, 10),
    ('SYR-BLU', 'MASTER_CARTON', 'ลัง', 'ลัง (12 ขวด)', 'ขวด', (12)::numeric, (12)::numeric, (9120)::numeric, false, 20),
    ('SYR-LYC', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (760)::numeric, true, 10),
    ('SYR-LYC', 'MASTER_CARTON', 'ลัง', 'ลัง (12 ขวด)', 'ขวด', (12)::numeric, (12)::numeric, (9120)::numeric, false, 20),
    ('SYR-GRP', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (760)::numeric, true, 10),
    ('SYR-GRP', 'MASTER_CARTON', 'ลัง', 'ลัง (12 ขวด)', 'ขวด', (12)::numeric, (12)::numeric, (9120)::numeric, false, 20),
    ('SYR-KIW', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (760)::numeric, true, 10),
    ('SYR-KIW', 'MASTER_CARTON', 'ลัง', 'ลัง (12 ขวด)', 'ขวด', (12)::numeric, (12)::numeric, (9120)::numeric, false, 20),
    ('SYR-APL', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (760)::numeric, true, 10),
    ('SYR-APL', 'MASTER_CARTON', 'ลัง', 'ลัง (12 ขวด)', 'ขวด', (12)::numeric, (12)::numeric, (9120)::numeric, false, 20),
    ('SYR-CNT', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (760)::numeric, true, 10),
    ('SYR-CNT', 'MASTER_CARTON', 'ลัง', 'ลัง (12 ขวด)', 'ขวด', (12)::numeric, (12)::numeric, (9120)::numeric, false, 20),
    ('SYR-BHW', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (760)::numeric, true, 10),
    ('SYR-BHW', 'MASTER_CARTON', 'ลัง', 'ลัง (12 ขวด)', 'ขวด', (12)::numeric, (12)::numeric, (9120)::numeric, false, 20),
    ('STR-JAM', 'BASE_COUNT', 'ขวด', 'ขวด', NULL::varchar, NULL::numeric, (1)::numeric, (1000)::numeric, true, 10),
    ('NUTELLA', 'BASE_COUNT', 'กระปุก', 'กระปุก', NULL::varchar, NULL::numeric, (1)::numeric, (680)::numeric, true, 10),
    ('BISCOFF', 'BASE_COUNT', 'กระปุก', 'กระปุก', NULL::varchar, NULL::numeric, (1)::numeric, (400)::numeric, true, 10),
    ('PLUM-PC', 'BASE_COUNT', 'กระปุก', 'กระปุก', NULL::varchar, NULL::numeric, (1)::numeric, (100)::numeric, true, 10),
    ('PLUM-J', 'BASE_COUNT', 'กระปุก', 'กระปุก', NULL::varchar, NULL::numeric, (1)::numeric, (500)::numeric, true, 10),
    ('PEPO', 'BASE_COUNT', 'ห่อ', 'ห่อ', NULL::varchar, NULL::numeric, (1)::numeric, (30)::numeric, true, 10),
    ('PEPO', 'MASTER_CARTON', 'ลัง', 'ลัง (12 ห่อ)', 'ห่อ', (12)::numeric, (12)::numeric, (360)::numeric, false, 20),
    ('OREO-PK', 'BASE_COUNT', 'ห่อ', 'ห่อ', NULL::varchar, NULL::numeric, (1)::numeric, (1)::numeric, true, 10),
    ('OREO-PK', 'MASTER_CARTON', 'กล่อง', 'กล่อง (12 ห่อ)', 'ห่อ', (12)::numeric, (12)::numeric, (12)::numeric, false, 20),
    ('WTR-MLN', 'BASE_COUNT', 'กล่อง', 'กล่อง', NULL::varchar, NULL::numeric, (1)::numeric, (1000)::numeric, true, 10),
    ('FR-APL', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (1000)::numeric, true, 10),
    ('FR-PAS', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (1000)::numeric, true, 10),
    ('FR-KIW', 'BASE_COUNT', 'แพ็ค', 'แพ็ค', NULL::varchar, NULL::numeric, (1)::numeric, (500)::numeric, true, 10),
    ('RAMB-CAN', 'BASE_COUNT', 'กระป๋อง', 'กระป๋อง', NULL::varchar, NULL::numeric, (1)::numeric, (565)::numeric, true, 10),
    ('RAMB-CAN', 'MASTER_CARTON', 'ลัง', 'ลัง (12 กระป๋อง)', 'กระป๋อง', (12)::numeric, (12)::numeric, (6780)::numeric, false, 20),
    ('PEARL-RAW', 'BASE_COUNT', 'ถุง', 'ถุง', NULL::varchar, NULL::numeric, (1)::numeric, (1000)::numeric, true, 10),
    ('PEARL-RAW', 'MASTER_CARTON', 'ลัง', 'ลัง (18 ถุง)', 'ถุง', (18)::numeric, (18)::numeric, (18000)::numeric, false, 20),
    ('CUP-22', 'BASE_COUNT', 'แถว', 'แถว', NULL::varchar, NULL::numeric, (1)::numeric, (50)::numeric, true, 10),
    ('CUP-22', 'MASTER_CARTON', 'ลัง', 'ลัง (20 แถว)', 'แถว', (20)::numeric, (20)::numeric, (1000)::numeric, false, 20),
    ('CUP-16', 'BASE_COUNT', 'แถว', 'แถว', NULL::varchar, NULL::numeric, (1)::numeric, (50)::numeric, true, 10),
    ('CUP-16', 'MASTER_CARTON', 'ลัง', 'ลัง (20 แถว)', 'แถว', (20)::numeric, (20)::numeric, (1000)::numeric, false, 20),
    ('LID-95', 'BASE_COUNT', 'แถว', 'แถว', NULL::varchar, NULL::numeric, (1)::numeric, (50)::numeric, true, 10),
    ('LID-95', 'MASTER_CARTON', 'ลัง', 'ลัง (40 แถว)', 'แถว', (40)::numeric, (40)::numeric, (2000)::numeric, false, 20),
    ('STRAW', 'BASE_COUNT', 'แพ็ค', 'แพ็ค', NULL::varchar, NULL::numeric, (1)::numeric, (100)::numeric, true, 10),
    ('STRAW', 'MASTER_CARTON', 'ลัง', 'ลัง (50 แพ็ค)', 'แพ็ค', (50)::numeric, (50)::numeric, (5000)::numeric, false, 20),
    ('PBAG-SET', 'BASE_COUNT', 'แพ็ค', 'แพ็ค', NULL::varchar, NULL::numeric, (1)::numeric, (50)::numeric, true, 10),
    ('PBAG-SET', 'MASTER_CARTON', 'มัด', 'มัด (10 แพ็ค)', 'แพ็ค', (10)::numeric, (10)::numeric, (500)::numeric, false, 20)
),
chatorn_items AS (
  SELECT DISTINCT ON (short_code) id, short_code
  FROM fnb.items
  WHERE brand_scope = 'CHATORN'
  ORDER BY short_code, created_at ASC
)
INSERT INTO fnb.item_uom_conversions (
  item_id, uom_code, unit_short_name, uom_label, parent_unit_name, qty_per_parent,
  multiplier_to_count_uom, recipe_qty_per_unit, is_base_count_unit, sort_order, is_active, approval_status
)
SELECT
  ci.id, s.uom_code, s.unit_short_name, s.uom_label, s.parent_unit_name, s.qty_per_parent,
  s.multiplier_to_count_uom, s.recipe_qty_per_unit, s.is_base_count_unit, s.sort_order, true, 'APPROVED'
FROM uom_src s
JOIN chatorn_items ci ON ci.short_code = s.item_short_code
WHERE (
  s.is_base_count_unit = true
  AND NOT EXISTS (SELECT 1 FROM fnb.item_uom_conversions ex WHERE ex.item_id = ci.id AND ex.is_base_count_unit = true)
) OR (
  s.is_base_count_unit = false
  AND NOT EXISTS (SELECT 1 FROM fnb.item_uom_conversions ex WHERE ex.item_id = ci.id AND ex.uom_code = s.uom_code)
);

-- 3. Upsert Chatorn 4 Official Prep Bases & Prep Base BOM Lines
INSERT INTO fnb.prep_bases (
  brand_code, base_code, base_name_th, yield_qty_ml,
  open_shelf_life_mode, open_shelf_life_value, shelf_life_hours,
  sort_order, is_active, availability_mode, notes
) VALUES
  ('CHATORN', 'BT', 'เบสชาไทย (หม้อใหญ่ 6,000 ml / กระป๋อง 1,000 ml)', 6000.00, 'DAYS_AFTER_OPEN', 3, 72, 10, true, 'AVAILABLE', 'ใบชาไทย 1,000 g + น้ำร้อน 7,500 ml บ่มไฟอ่อน 10 นาที กรองชักชา แช่เย็นบ่มข้ามคืน ได้เบส ~6,000 ml (1 กระป๋อง 10 แก้ว = ใบชา 200g ได้ 1,000 ml)'),
  ('CHATORN', 'MT', 'เบสชานมไต้หวัน (1 กระป๋อง = 1,000 ml)', 1000.00, 'DAYS_AFTER_OPEN', 3, 72, 20, true, 'AVAILABLE', 'ใบชาชานม 100 g + น้ำร้อนเดือดจัด 1,200 ml บ่ม 10 นาที ชักชา แช่เย็นบ่มข้ามคืน ได้เบส 1,000 ml'),
  ('CHATORN', 'CM', 'นมสดสูตรชาทร (1 สูตร = 3,000 ml · แช่เย็นเก็บ 7 วัน)', 3000.00, 'DAYS_AFTER_OPEN', 7, 168, 30, true, 'AVAILABLE', 'นมข้นหวาน 600 g (~470 ml) + ครีมเทียม 200 g + น้ำตาลทราย 200 g + เฮลซ์บลูบอยแดง 1 ฝา (10 ml) + น้ำร้อน 2,400 ml พักเย็นเก็บตู้เย็นได้ 7 วัน'),
  ('CHATORN', 'CS', 'น้ำหวานสูตรชาทร (น้ำตาล 2 กก. = 2,800 ml · เก็บ 7-10 วัน)', 2800.00, 'DAYS_AFTER_OPEN', 10, 240, 40, true, 'AVAILABLE', 'น้ำตาลทรายขาว 2,000 g + น้ำร้อน 1,500 ml คนละลายพักเย็น เก็บอุณหภูมิห้องได้ 7-10 วัน (ครึ่งสูตร 1 กก. = 1,400 ml)')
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
  notes = EXCLUDED.notes;

DELETE FROM fnb.prep_base_lines WHERE brand_code = 'CHATORN' AND base_code IN ('BT', 'MT', 'CM', 'CS');

INSERT INTO fnb.prep_base_lines (brand_code, base_code, item_id, input_recipe_qty, is_active, availability_mode)
SELECT 'CHATORN', x.base_code, i.id, x.qty, true, 'AVAILABLE'
FROM (VALUES
  ('BT', 'BT-LEAF', 1000.00),
  ('MT', 'MT-LEAF', 100.00),
  ('CM', 'SCM',     470.00),
  ('CM', 'CREAMER', 200.00),
  ('CM', 'SUGAR',   200.00),
  ('CM', 'HB-RED',  10.00),
  ('CS', 'SUGAR',   2000.00)
) AS x(base_code, item_short_code, qty)
JOIN fnb.items i ON i.brand_scope = 'CHATORN' AND i.short_code = x.item_short_code;

-- 3B. Configure Chatorn Bar Open Sauce Watchlist (for Opening Section 3)
INSERT INTO fnb.bar_sauce_configs (brand_code, item_id, container_unit_label, qty_base_per_container, opened_shelf_life_days, unopened_shelf_life_days, sort_order, is_active)
SELECT 'CHATORN', i.id, 'ขวด', 1000, 10, 30, 10, true
FROM fnb.items i
WHERE i.brand_scope = 'CHATORN' AND i.short_code = 'STR-JAM'
  AND NOT EXISTS (SELECT 1 FROM fnb.bar_sauce_configs b WHERE b.brand_code = 'CHATORN' AND b.item_id = i.id);
INSERT INTO fnb.bar_sauce_configs (brand_code, item_id, container_unit_label, qty_base_per_container, opened_shelf_life_days, unopened_shelf_life_days, sort_order, is_active)
SELECT 'CHATORN', i.id, 'ขวด', 1000, 30, 180, 20, true
FROM fnb.items i
WHERE i.brand_scope = 'CHATORN' AND i.short_code = 'PALM-SYR'
  AND NOT EXISTS (SELECT 1 FROM fnb.bar_sauce_configs b WHERE b.brand_code = 'CHATORN' AND b.item_id = i.id);
INSERT INTO fnb.bar_sauce_configs (brand_code, item_id, container_unit_label, qty_base_per_container, opened_shelf_life_days, unopened_shelf_life_days, sort_order, is_active)
SELECT 'CHATORN', i.id, 'ขวด', 750, 30, 365, 30, true
FROM fnb.items i
WHERE i.brand_scope = 'CHATORN' AND i.short_code = 'SYR-CAR'
  AND NOT EXISTS (SELECT 1 FROM fnb.bar_sauce_configs b WHERE b.brand_code = 'CHATORN' AND b.item_id = i.id);
INSERT INTO fnb.bar_sauce_configs (brand_code, item_id, container_unit_label, qty_base_per_container, opened_shelf_life_days, unopened_shelf_life_days, sort_order, is_active)
SELECT 'CHATORN', i.id, 'ขวด', 750, 30, 365, 40, true
FROM fnb.items i
WHERE i.brand_scope = 'CHATORN' AND i.short_code = 'SYR-MINT'
  AND NOT EXISTS (SELECT 1 FROM fnb.bar_sauce_configs b WHERE b.brand_code = 'CHATORN' AND b.item_id = i.id);
INSERT INTO fnb.bar_sauce_configs (brand_code, item_id, container_unit_label, qty_base_per_container, opened_shelf_life_days, unopened_shelf_life_days, sort_order, is_active)
SELECT 'CHATORN', i.id, 'ขวด', 710, 30, 365, 50, true
FROM fnb.items i
WHERE i.brand_scope = 'CHATORN' AND i.short_code = 'HB-RED'
  AND NOT EXISTS (SELECT 1 FROM fnb.bar_sauce_configs b WHERE b.brand_code = 'CHATORN' AND b.item_id = i.id);
INSERT INTO fnb.bar_sauce_configs (brand_code, item_id, container_unit_label, qty_base_per_container, opened_shelf_life_days, unopened_shelf_life_days, sort_order, is_active)
SELECT 'CHATORN', i.id, 'ขวด', 710, 30, 365, 60, true
FROM fnb.items i
WHERE i.brand_scope = 'CHATORN' AND i.short_code = 'HB-GRN'
  AND NOT EXISTS (SELECT 1 FROM fnb.bar_sauce_configs b WHERE b.brand_code = 'CHATORN' AND b.item_id = i.id);
INSERT INTO fnb.bar_sauce_configs (brand_code, item_id, container_unit_label, qty_base_per_container, opened_shelf_life_days, unopened_shelf_life_days, sort_order, is_active)
SELECT 'CHATORN', i.id, 'ขวด', 760, 30, 365, 70, true
FROM fnb.items i
WHERE i.brand_scope = 'CHATORN' AND i.short_code = 'SYR-STR'
  AND NOT EXISTS (SELECT 1 FROM fnb.bar_sauce_configs b WHERE b.brand_code = 'CHATORN' AND b.item_id = i.id);
INSERT INTO fnb.bar_sauce_configs (brand_code, item_id, container_unit_label, qty_base_per_container, opened_shelf_life_days, unopened_shelf_life_days, sort_order, is_active)
SELECT 'CHATORN', i.id, 'ขวด', 760, 30, 365, 80, true
FROM fnb.items i
WHERE i.brand_scope = 'CHATORN' AND i.short_code = 'SYR-BLU'
  AND NOT EXISTS (SELECT 1 FROM fnb.bar_sauce_configs b WHERE b.brand_code = 'CHATORN' AND b.item_id = i.id);
INSERT INTO fnb.bar_sauce_configs (brand_code, item_id, container_unit_label, qty_base_per_container, opened_shelf_life_days, unopened_shelf_life_days, sort_order, is_active)
SELECT 'CHATORN', i.id, 'กระปุก', 680, 30, 365, 90, true
FROM fnb.items i
WHERE i.brand_scope = 'CHATORN' AND i.short_code = 'NUTELLA'
  AND NOT EXISTS (SELECT 1 FROM fnb.bar_sauce_configs b WHERE b.brand_code = 'CHATORN' AND b.item_id = i.id);


-- 4A. Upsert 124 Chatorn Menus (110 Active Storefront + 14 Off-Board Book Recipes)
WITH menu_src (
  menu_code, menu_name_th, menu_category, pos_cat_code,
  cup_size, temperature, retail_price, is_active,
  archive_reason, pos_aliases, line_search_keywords, brewing_steps_th
) AS (
  VALUES
    ('CT-TEA-01I', 'ชาเย็น', '1. ชาไทย & ชาต้นตำรับ', 'CT_SIGNATURE_TEA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['ชาไทย', 'ชาเย็นชาทร', 'ชาไทยเย็น']::text[], ARRAY['ชาเย็น', 'ชาไทย', 'ชาใต้', 'แนะนำให้ลอง']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. ตวงเบสชาไทยบ่มข้ามคืน (BT) 120 ml ใส่แก้วชง' || chr(10) || '2. ใส่ครีมเทียม 1 ช้อน (10g) และน้ำตาลทราย 1 ช้อน (10g) ตีให้ละลายรอบที่ 1 (หวานน้อย 50% ตัดน้ำตาลออก)' || chr(10) || '3. เติมนมข้นหวาน 40 ml และนมข้นจืด 30 ml ตีให้เข้ากันรอบที่ 2 (หวานมาก 125% เพิ่มนมข้นหวานอีก 20 ml)' || chr(10) || '4. เทใส่น้ำแข็งเต็มแก้ว 22 ออนซ์ พร้อมเสิร์ฟ'),
    ('CT-TEA-01F', 'ชาเย็น', '1. ชาไทย & ชาต้นตำรับ', 'CT_SIGNATURE_TEA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['ชาไทยปั่น', 'ชาเย็นปั่น']::text[], ARRAY['ชาเย็น', 'ชาไทย', 'ชาไทยปั่น', 'ชาเย็นปั่น']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่นใส่นม +นมข้นหวาน 20 ml):' || chr(10) || '1. ตวงเบสชาไทย (BT) 120 ml + ครีมเทียม 1 ช้อน (10g) + น้ำตาล 1 ช้อน (10g) คนละลาย' || chr(10) || '2. เติมนมข้นหวาน 60 ml (40+20) และนมข้นจืด 30 ml' || chr(10) || '3. ปั่นกับน้ำแข็งพูนแก้ว 22 ออนซ์จนเนียนละเอียด'),
    ('CT-TEA-02I', 'ชาดำ', '1. ชาไทย & ชาต้นตำรับ', 'CT_SIGNATURE_TEA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['ชาดำเย็น']::text[], ARRAY['ชาดำ', 'ชาดำเย็น']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. ตวงเบสชาไทย (BT) 50 ml (ชักชาไปมา 4-5 ครั้ง)' || chr(10) || '2. ผสมน้ำเปล่าอุณหภูมิห้อง 100 ml และน้ำหวานสูตรชาทร (CS) 40 ml คนให้เข้ากัน เทใส่น้ำแข็ง'),
    ('CT-TEA-02F', 'ชาดำ', '1. ชาไทย & ชาต้นตำรับ', 'CT_SIGNATURE_TEA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['ชาดำปั่น']::text[], ARRAY['ชาดำ', 'ชาดำปั่น']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่นไม่ใส่นม +น้ำหวานชาทร 20 ml):' || chr(10) || '1. เบสชาไทย (BT) 50 ml + น้ำเปล่า 100 ml + น้ำหวานสูตรชาทร (CS) 60 ml' || chr(10) || '2. ปั่นกับน้ำแข็งพูนแก้ว 22 ออนซ์จนเนียน'),
    ('CT-TEA-03I', 'ชามะนาว', '1. ชาไทย & ชาต้นตำรับ', 'CT_SIGNATURE_TEA', 'L', 'ICE', (35)::numeric, true, NULL::text, ARRAY['ชามะนาวเย็น']::text[], ARRAY['ชามะนาว', 'ชาไทยมะนาว']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. ตวงเบสชาไทย (BT) 50 ml + น้ำเปล่า 100 ml' || chr(10) || '2. เติมน้ำหวานสูตรชาทร (CS) 50 ml + น้ำมะนาว 30 ml + เกลือปลายช้อนชา คนให้เข้ากัน เทใส่น้ำแข็ง'),
    ('CT-TEA-03F', 'ชามะนาว', '1. ชาไทย & ชาต้นตำรับ', 'CT_SIGNATURE_TEA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['ชามะนาวปั่น']::text[], ARRAY['ชามะนาว', 'ชามะนาวปั่น']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่น +น้ำหวานชาทร 20 ml):' || chr(10) || '1. เบสชาไทย (BT) 50 ml + น้ำเปล่า 100 ml + น้ำหวานชาทร (CS) 70 ml + น้ำมะนาว 30 ml + เกลือปลายช้อนชา' || chr(10) || '2. ปั่นรวมกับน้ำแข็งจนเนียน'),
    ('CT-TEA-04I', 'ชาส้ม', '1. ชาไทย & ชาต้นตำรับ', 'CT_SIGNATURE_TEA', 'L', 'ICE', (40)::numeric, true, NULL::text, ARRAY['ชาไทยส้ม', 'ชาส้มเย็น']::text[], ARRAY['ชาส้ม', 'ชาไทยน้ำส้ม']::text[], 'แก้ว 22 ออนซ์ (แยกชั้น):' || chr(10) || '1. ชั้นล่าง: เทน้ำส้มคั้น 1 ขวด (120 ml) ลงก้นแก้วแล้วตักน้ำแข็งใส่เต็มแก้ว' || chr(10) || '2. ชั้นบน: ผสมเบสชาไทย (BT) 50 ml กับน้ำเปล่า 50 ml ค่อยๆ รินท็อปด้านบนให้แยกชั้นสวยงาม'),
    ('CT-TEA-04F', 'ชาส้ม', '1. ชาไทย & ชาต้นตำรับ', 'CT_SIGNATURE_TEA', 'L', 'FRAPPE', (45)::numeric, true, NULL::text, ARRAY['ชาส้มปั่น']::text[], ARRAY['ชาส้ม', 'ชาส้มปั่น']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. ปั่นน้ำส้ม 1 ขวด (120 ml) + น้ำหวานชาทร (CS) 20 ml กับน้ำแข็งเทลงชั้นล่าง' || chr(10) || '2. ผสมเบสชาไทย (BT) 50 ml + น้ำเปล่า 50 ml รินท็อปด้านบน'),
    ('CT-TEA-05I', 'ชาบ๊วย', '1. ชาไทย & ชาต้นตำรับ', 'CT_SIGNATURE_TEA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['ชาบ๊วยเย็น']::text[], ARRAY['ชาบ๊วย', 'ชาไทยบ๊วย']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. บีบบ๊วยดอง 2 ลูกให้แหลกในแก้วชง เติมน้ำบ๊วย 3 ช้อนชา (15 ml)' || chr(10) || '2. เติมเบสชาไทย (BT) 50 ml และน้ำเปล่า 100 ml คนให้เข้ากัน เทใส่น้ำแข็ง'),
    ('CT-TEA-05F', 'ชาบ๊วย', '1. ชาไทย & ชาต้นตำรับ', 'CT_SIGNATURE_TEA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['ชาบ๊วยปั่น']::text[], ARRAY['ชาบ๊วย', 'ชาบ๊วยปั่น']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่น +น้ำหวานชาทร 20 ml):' || chr(10) || '1. บีบบ๊วย 2 ลูก + น้ำบ๊วย 3 ช้อนชา (15 ml) + เบสชาไทย (BT) 50 ml + น้ำเปล่า 100 ml + น้ำหวานชาทร (CS) 20 ml' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว'),
    ('CT-GM-01I', 'ชาเขียว', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['ชาเขียวนม', 'ชาเขียวเย็น']::text[], ARRAY['ชาเขียว', 'ชาเขียวนม']::text[], 'แก้ว 22 ออนซ์ (สกัดเครื่องสด):' || chr(10) || '1. ตวงผงชาเขียว 19 กรัม ใส่ก้านชง สกัดรอบแรก 30 ml พัก 30 วินาที แล้วสกัดต่อให้ครบ 100 ml' || chr(10) || '2. ใส่ครีมเทียม 1 ช้อน (10g) + น้ำตาล 1 ช้อน (10g) + นมข้นหวาน 40 ml + นมข้นจืด 30 ml (ชักชาไปมา 4-5 ครั้ง หรือตีฟองให้เข้ากัน)' || chr(10) || '3. เทใส่น้ำแข็งเต็มแก้ว 22 ออนซ์'),
    ('CT-GM-01F', 'ชาเขียว', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['ชาเขียวปั่น', 'ชาเขียวนมปั่น']::text[], ARRAY['ชาเขียว', 'ชาเขียวปั่น']::text[], 'แก้ว 22 ออนซ์ (สกัดเครื่องสด + ปั่นใส่นมเพิ่มนมข้นหวาน 20 ml):' || chr(10) || '1. สกัดผงชาเขียว 19 กรัม ได้น้ำชา 100 ml' || chr(10) || '2. ผสมครีมเทียม 1 ช้อน (10g) + น้ำตาล 1 ช้อน (10g) + นมข้นหวาน 60 ml + นมข้นจืด 30 ml ปั่นกับน้ำแข็งพูนแก้ว'),
    ('CT-GM-02I', 'ชาเขียวใส', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['ชาเขียวมะลิใส']::text[], ARRAY['ชาเขียวใส', 'ชาเขียว']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. ตวงใบชาเขียว 10 กรัม สกัดได้น้ำชา 50 ml (ชักชา 4-5 ครั้ง)' || chr(10) || '2. เติมน้ำเปล่า 100 ml และน้ำหวานสูตรชาทร (CS) 40 ml คนให้เข้ากัน เทใส่น้ำแข็ง'),
    ('CT-GM-02F', 'ชาเขียวใส', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['ชาเขียวใสปั่น']::text[], ARRAY['ชาเขียวใส', 'ชาเขียวใสปั่น']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. สกัดใบชาเขียว 10 กรัม ได้น้ำชา 50 ml + น้ำเปล่า 100 ml + น้ำหวานชาทร (CS) 60 ml' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว'),
    ('CT-GM-03I', 'ชาเขียวมะนาว', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA', 'L', 'ICE', (35)::numeric, true, NULL::text, ARRAY['ชาเขียวมะนาวเย็น']::text[], ARRAY['ชาเขียวมะนาว', 'เขียวมะนาว']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. สกัดใบชาเขียว 10 กรัม ได้น้ำชา 50 ml (ชักชา 4-5 ครั้ง)' || chr(10) || '2. ผสมน้ำเปล่า 100 ml + น้ำหวานชาทร (CS) 50 ml + น้ำมะนาว 30 ml + เกลือปลายช้อนชา เทใส่น้ำแข็ง'),
    ('CT-GM-03F', 'ชาเขียวมะนาว', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['ชาเขียวมะนาวปั่น']::text[], ARRAY['ชาเขียวมะนาว', 'ชาเขียวมะนาวปั่น']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. สกัดใบชาเขียว 10 กรัม ได้น้ำชา 50 ml + น้ำเปล่า 100 ml + น้ำหวานชาทร (CS) 70 ml + น้ำมะนาว 30 ml + เกลือปลายช้อนชา' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว'),
    ('CT-GM-04I', 'เพียวมัทฉะ', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA', 'R', 'ICE', (49)::numeric, true, NULL::text, ARRAY['มัทฉะเพียว', 'Pure Matcha']::text[], ARRAY['เพียวมัทฉะ', 'มัทฉะ', 'matcha']::text[], 'แก้ว 16 ออนซ์ (เมนูมัทฉะไม่ต้องใส่น้ำแข็งเต็มแก้ว):' || chr(10) || '1. ร่อนผงมัทฉะ 3 กรัม ลงถ้วยตีมัทฉะ เติมน้ำอุ่น 60 ml ใช้แปรงไม้ไผ่ตีจนละลายเนียนไม่จับก้อน' || chr(10) || '2. เติมน้ำเย็นครึ่งแก้ว (~100 ml) ใส่น้ำแข็งในแก้ว 16 ออนซ์ แล้วรินมัทฉะท็อปด้านบน'),
    ('CT-GM-05I', 'มัทฉะมะพร้าว', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA', 'R', 'ICE', (59)::numeric, true, NULL::text, ARRAY['มัทฉะน้ำมะพร้าว']::text[], ARRAY['มัทฉะมะพร้าว', 'มัทฉะน้ำมะพร้าว', 'มัทฉะ']::text[], 'แก้ว 16 ออนซ์ (แยกชั้น):' || chr(10) || '1. เทน้ำมะพร้าว 140 ml ลงแก้ว 16 ออนซ์พร้อมน้ำแข็ง' || chr(10) || '2. ร่อนผงมัทฉะ 5 กรัม ตีกับน้ำอุ่น 60 ml จนเนียน แล้วค่อยๆ รินท็อปแยกชั้นบนน้ำมะพร้าว'),
    ('CT-GM-06I', 'มัทฉะลาเต้', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA', 'R', 'ICE', (59)::numeric, true, NULL::text, ARRAY['Matcha Latte']::text[], ARRAY['มัทฉะลาเต้', 'มัทฉะ']::text[], 'แก้ว 16 ออนซ์:' || chr(10) || '1. ร่อนผงมัทฉะ 5 กรัม ตีกับน้ำอุ่น 60 ml ด้วยแปรงไม้ไผ่จนขึ้นเนื้อเนียน' || chr(10) || '2. ผสมนมสดเมจิ 80 ml กับน้ำเชื่อมมิตรผล 2 ช้อนชา (10 ml · หวานน้อยใช้ 1 ช้อนชา) เทใส่น้ำแข็งในแก้ว 16 ออนซ์ แล้วรินมัทฉะด้านบน'),
    ('CT-GM-07I', 'มัทฉะลาเต้น้ำตาลโตนด', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA', 'R', 'ICE', (69)::numeric, true, NULL::text, ARRAY['มัทฉะลาเต้ + น้ำตาลโตนด', 'มัทฉะโตนด']::text[], ARRAY['มัทฉะลาเต้น้ำตาลโตนด', 'มัทฉะโตนด', 'มัทฉะ', 'แนะนำให้ลอง']::text[], 'แก้ว 16 ออนซ์ (เมนูแนะนำ):' || chr(10) || '1. วนน้ำตาลโตนดเคี่ยว 1 รอบแก้ว (~15 ml) ด้านในแก้ว 16 ออนซ์' || chr(10) || '2. ใส่น้ำแข็งและรินนมสดเมจิ 80 ml' || chr(10) || '3. ร่อนผงมัทฉะ 5 กรัม ตีกับน้ำอุ่น 60 ml จนเนียน แล้วรินท็อปแยกชั้นด้านบน'),
    ('CT-GM-08I', 'มัทฉะโฟมมะพร้าว', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA', 'R', 'ICE', (79)::numeric, true, NULL::text, ARRAY['มัทฉะน้ำมะพร้าว + โฟม', 'มัทฉะมะพร้าวโฟม']::text[], ARRAY['มัทฉะโฟมมะพร้าว', 'มัทฉะมะพร้าว', 'มัทฉะ']::text[], 'แก้ว 16 ออนซ์:' || chr(10) || '1. ชั้นล่าง: เทน้ำมะพร้าว 140 ml พร้อมน้ำแข็งในแก้ว 16 ออนซ์' || chr(10) || '2. ชั้นโฟมมัทฉะ: ตีผสมผงมัทฉะ 5 กรัม + นมสดเมจิ 60 ml + ผงวิปครีม 1 ช้อนชา (5g) จนขึ้นโฟมเนียนนุ่ม แล้วตัก/รินท็อปด้านบนน้ำมะพร้าว'),
    ('CT-GM-09I', 'มัทฉะสตอเบอรี่', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA', 'R', 'ICE', (69)::numeric, true, NULL::text, ARRAY['มัทฉะลาเต้ + สตรอเบอร์รี่', 'มัทฉะสตรอว์เบอร์รี่']::text[], ARRAY['มัทฉะสตอเบอรี่', 'มัทฉะสตรอว์เบอร์รี่', 'มัทฉะ']::text[], 'แก้ว 16 ออนซ์ (แยก 3 ชั้น):' || chr(10) || '1. ชั้นล่างสุด: ตวงซอสสตรอว์เบอร์รี่กวน 100 กรัม ใส่ก้นแก้ว 16 ออนซ์ ตักน้ำแข็งทับ' || chr(10) || '2. ชั้นกลาง: ผสมนมสดเมจิ 80 ml กับน้ำเชื่อมมิตรผล 2 ช้อนชา (10 ml · หวานน้อย 1 ช้อนชา) รินลงบนน้ำแข็ง' || chr(10) || '3. ชั้นบนสุด: ร่อนผงมัทฉะ 5 กรัม ตีกับน้ำอุ่น 60 ml รินท็อปด้านบน'),
    ('CT-GM-10I', 'มัทฉะนูเทล่า', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA', 'R', 'ICE', (79)::numeric, true, NULL::text, ARRAY['มัทฉะนูเทลล่า']::text[], ARRAY['มัทฉะนูเทล่า', 'มัทฉะนูเทลล่า', 'มัทฉะ']::text[], 'แก้ว 16 ออนซ์:' || chr(10) || '1. ปาดนูเทลล่า 20 กรัม รอบขอบด้านในแก้ว 16 ออนซ์ แล้วตักน้ำแข็งใส่' || chr(10) || '2. ผสมนมสดเมจิ 80 ml กับน้ำเชื่อมมิตรผล 2 ช้อนชา (10 ml · หวานน้อย 1 ช้อนชา) รินลงแก้ว' || chr(10) || '3. ร่อนผงมัทฉะ 5 กรัม ตีกับน้ำอุ่น 60 ml จนเนียน รินท็อปด้านบน'),
    ('CT-CF-01I', 'อเมริกาโน่', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'R', 'ICE', (40)::numeric, true, NULL::text, ARRAY['อเมริกาโน่เย็น', 'Americano']::text[], ARRAY['อเมริกาโน่', 'กาแฟ', 'กาแฟสด', 'coffee']::text[], 'แก้ว 16 ออนซ์:' || chr(10) || '1. บดเมล็ดกาแฟสด 19 กรัม กดแทมเปอร์ให้เสมอ สกัดน้ำกาแฟ 60 ml' || chr(10) || '2. เติมน้ำเปล่าครึ่งแก้ว (~100 ml) ใส่น้ำแข็งในแก้ว 16 ออนซ์ แล้วรินช็อตกาแฟท็อปด้านบน'),
    ('CT-CF-02I', 'ลาเต้', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'R', 'ICE', (45)::numeric, true, NULL::text, ARRAY['ลาเต้เย็น', 'Latte']::text[], ARRAY['ลาเต้', 'กาแฟ', 'กาแฟสด', 'coffee']::text[], 'แก้ว 16 ออนซ์ (แยกชั้น กาแฟกับนม):' || chr(10) || '1. ชั้นนม: ผสมนมสดเมจิ 40 ml + นมข้นจืด 30 ml + นมข้นหวาน 30 ml เทใส่น้ำแข็งในแก้ว 16 ออนซ์' || chr(10) || '2. ชั้นกาแฟ: บดกาแฟสด 19 กรัม สกัดน้ำกาแฟ 60 ml ใส่ครีมเทียม 1 ช้อน (10g) คนละลาย แล้วรินท็อปแยกชั้นด้านบน'),
    ('CT-CF-02F', 'ลาเต้', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'R', 'FRAPPE', (50)::numeric, true, NULL::text, ARRAY['ลาเต้ปั่น']::text[], ARRAY['ลาเต้', 'ลาเต้ปั่น', 'กาแฟ', 'กาแฟปั่น']::text[], 'แก้ว 16 ออนซ์ (เมนูปั่นใส่นม +นมข้นหวาน 20 ml):' || chr(10) || '1. สกัดกาแฟสด 19 กรัม ได้น้ำกาแฟ 60 ml ละลายครีมเทียม 1 ช้อน (10g)' || chr(10) || '2. ผสมนมเมจิ 40 ml + นมข้นจืด 30 ml + นมข้นหวาน 50 ml ปั่นกับน้ำแข็งพูนแก้ว 16 ออนซ์'),
    ('CT-CF-03I', 'เอสเพรสโซ่', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'R', 'ICE', (45)::numeric, true, NULL::text, ARRAY['เอสเปรสโซ', 'เอสเพรสโซ่เย็น', 'Espresso']::text[], ARRAY['เอสเพรสโซ่', 'เอสเปรสโซ', 'กาแฟ', 'กาแฟสด']::text[], 'แก้ว 16 ออนซ์:' || chr(10) || '1. บดกาแฟสด 19 กรัม สกัดน้ำกาแฟ 60 ml' || chr(10) || '2. ผสมนมสดเมจิ 20 ml + นมข้นจืด 20 ml + นมข้นหวาน 20 ml เข้ากับช็อตกาแฟ เทใส่น้ำแข็งเต็มแก้ว 16 ออนซ์'),
    ('CT-CF-03F', 'เอสเพรสโซ่', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'R', 'FRAPPE', (50)::numeric, true, NULL::text, ARRAY['เอสเพรสโซ่ปั่น', 'เอสเปรสโซปั่น']::text[], ARRAY['เอสเพรสโซ่', 'เอสเพรสโซ่ปั่น', 'กาแฟ', 'กาแฟปั่น']::text[], 'แก้ว 16 ออนซ์ (เมนูปั่นใส่นม +นมข้นหวาน 20 ml):' || chr(10) || '1. สกัดกาแฟสด 19 กรัม ได้น้ำกาแฟ 60 ml' || chr(10) || '2. ผสมนมเมจิ 20 ml + นมข้นจืด 20 ml + นมข้นหวาน 40 ml ปั่นกับน้ำแข็งพูนแก้ว 16 ออนซ์'),
    ('CT-CF-04I', 'คาปูชิโน่', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'R', 'ICE', (45)::numeric, true, NULL::text, ARRAY['คาปูชิโน่เย็น', 'Cappuccino']::text[], ARRAY['คาปูชิโน่', 'กาแฟ', 'กาแฟสด']::text[], 'แก้ว 16 ออนซ์:' || chr(10) || '1. บดกาแฟสด 19 กรัม สกัดน้ำกาแฟ 60 ml ผสมนมเมจิ 30 ml + นมข้นจืด 20 ml + นมข้นหวาน 30 ml เทใส่น้ำแข็ง' || chr(10) || '2. ตีฟองนมสดเมจิ 60 ml ท็อปด้านบนสุด (โรยผงโกโก้เล็กน้อยตามมาตรฐานร้าน)'),
    ('CT-CF-04F', 'คาปูชิโน่', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'R', 'FRAPPE', (50)::numeric, true, NULL::text, ARRAY['คาปูชิโน่ปั่น']::text[], ARRAY['คาปูชิโน่', 'คาปูชิโน่ปั่น', 'กาแฟ', 'กาแฟปั่น']::text[], 'แก้ว 16 ออนซ์ (เมนูปั่นใส่นม +นมข้นหวาน 20 ml):' || chr(10) || '1. สกัดกาแฟสด 19 กรัม ได้น้ำกาแฟ 60 ml ผสมนมเมจิ 30 ml + นมข้นจืด 20 ml + นมข้นหวาน 50 ml ปั่นกับน้ำแข็ง' || chr(10) || '2. ตีฟองนมสดเมจิ 60 ml ท็อปด้านบนสุด'),
    ('CT-CF-05I', 'อเมริกาโน่ส้ม', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'R', 'ICE', (50)::numeric, true, NULL::text, ARRAY['อเมริกาโน่+น้ำส้ม', 'กาแฟส้ม']::text[], ARRAY['อเมริกาโน่ส้ม', 'กาแฟส้ม', 'อเมริกาโน่', 'กาแฟ', 'กาแฟสด']::text[], 'แก้ว 16 ออนซ์ (แยกชั้น):' || chr(10) || '1. ชั้นล่าง: เทน้ำส้มคั้น 1 ขวด (120 ml) ลงแก้ว 16 ออนซ์ ตักน้ำแข็งใส่' || chr(10) || '2. ชั้นบน: บดกาแฟสด 19 กรัม สกัดน้ำกาแฟ 60 ml ค่อยๆ รินท็อปแยกชั้นบนน้ำส้ม'),
    ('CT-CF-06I', 'อเมริกาโน่น้ำผึ้งมะนาว', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'R', 'ICE', (50)::numeric, true, NULL::text, ARRAY['อเมริกาโน่+น้ำผึ้งมะนาว', 'กาแฟน้ำผึ้งมะนาว']::text[], ARRAY['อเมริกาโน่น้ำผึ้งมะนาว', 'กาแฟน้ำผึ้งมะนาว', 'อเมริกาโน่', 'กาแฟ']::text[], 'แก้ว 16 ออนซ์ (แยกชั้น):' || chr(10) || '1. ชั้นล่าง: ละลายน้ำผึ้งดอยคำ 2 ช้อนชา (10 ml) กับน้ำร้อน 20 ml เติมน้ำหวานชาทร (CS) 40 ml + น้ำมะนาว 15 ml + เกลือปลายช้อนชา เทใส่น้ำแข็ง' || chr(10) || '2. ชั้นบน: บดกาแฟสด 19 กรัม สกัดน้ำกาแฟ 60 ml รินท็อปแยกชั้นด้านบน'),
    ('CT-CF-07I', 'กาแฟ (ลาเต้สูตรชาทร)', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'L', 'ICE', (35)::numeric, true, NULL::text, ARRAY['กาแฟชาทร', 'กาแฟ (ลาเต้สูตร ชาทร)', 'กาแฟโบราณชาทร']::text[], ARRAY['กาแฟชาทร', 'ลาเต้สูตรชาทร', 'กาแฟ', 'แนะนำให้ลอง']::text[], 'แก้ว 22 ออนซ์ (เมนูแนะนำ):' || chr(10) || '1. นำกาแฟชาทร 1 ถุง แช่/สกัดในน้ำร้อน 70 ml' || chr(10) || '2. เติมนมข้นหวาน 30 ml และนมข้นจืด 30 ml คนให้เข้ากัน เทใส่น้ำแข็งเต็มแก้ว 22 ออนซ์'),
    ('CT-CF-07F', 'กาแฟ (ลาเต้สูตรชาทร)', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['กาแฟชาทรปั่น', 'ลาเต้สูตรชาทรปั่น']::text[], ARRAY['กาแฟชาทร', 'กาแฟชาทรปั่น', 'กาแฟ']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่นใส่นม +นมข้นหวาน 20 ml):' || chr(10) || '1. กาแฟชาทร 1 ถุง สกัดน้ำร้อน 70 ml' || chr(10) || '2. เติมนมข้นหวาน 50 ml + นมข้นจืด 30 ml ปั่นรวมกับน้ำแข็งพูนแก้ว 22 ออนซ์'),
    ('CT-CF-08I', 'โอเลี้ยง', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['โอเลี้ยงเย็น', 'โอเลี้ยงยกล้อ']::text[], ARRAY['โอเลี้ยง', 'กาแฟโบราณ', 'กาแฟ']::text[], 'แก้ว 22 ออนซ์ (ถุงกรอง):' || chr(10) || '1. ตวงผงกาแฟโบราณ 2 ช้อนโต๊ะ (~25g) ใส่น้ำร้อน 200 ml คนให้เข้ากัน พักไว้ 3-5 นาที กรองสกัดได้น้ำโอเลี้ยง 150 ml' || chr(10) || '2. เติมน้ำตาลทรายขาว 5 ช้อนชา (~25g) คนให้ละลาย เทใส่น้ำแข็ง (หากลูกค้าสั่งยกล้อ ราดนมข้นจืดด้านบน 30 ml)'),
    ('CT-CF-08F', 'โอเลี้ยง', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['โอเลี้ยงปั่น']::text[], ARRAY['โอเลี้ยง', 'โอเลี้ยงปั่น', 'กาแฟโบราณ']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. สกัดผงกาแฟโบราณ 2 ช้อนโต๊ะ (~25g) ในน้ำร้อน 200 ml ได้น้ำ 150 ml + น้ำตาลทราย 5 ช้อนชา (25g) + น้ำหวานชาทร (CS) 20 ml' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว'),
    ('CT-MK-01I', 'โกโก้', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['โกโก้เย็น']::text[], ARRAY['โกโก้', 'ช็อกโกแลต']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. ตวงผงโกโก้ 3 ช้อนปาด (30g) + ครีมเทียม 2 ช้อนชา (15g) + น้ำตาลทราย 2 ช้อนชา (15g) ละลายในน้ำร้อน 70 ml' || chr(10) || '2. เติมนมข้นหวาน 40 ml และนมข้นจืด 30 ml ตีให้เข้ากัน เทใส่น้ำแข็ง'),
    ('CT-MK-01F', 'โกโก้', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['โกโก้ปั่น']::text[], ARRAY['โกโก้', 'โกโก้ปั่น', 'ช็อกโกแลต']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่นใส่นม +นมข้นหวาน 20 ml):' || chr(10) || '1. ผงโกโก้ 3 ช้อน (30g) + ครีมเทียม 2 ช้อนชา (15g) + น้ำตาล 2 ช้อนชา (15g) ละลายน้ำร้อน 70 ml' || chr(10) || '2. เติมนมข้นหวาน 60 ml + นมข้นจืด 30 ml ปั่นกับน้ำแข็งพูนแก้ว'),
    ('CT-MK-02I', 'ช็อกมิ้น', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'R', 'ICE', (45)::numeric, true, NULL::text, ARRAY['ช็อคมิ้นต์', 'ช็อกมิ้นต์เย็น']::text[], ARRAY['ช็อกมิ้น', 'ช็อคมิ้นต์', 'โกโก้มิ้นต์']::text[], 'แก้ว 16 ออนซ์ (แยกชั้น):' || chr(10) || '1. ชั้นล่าง: ผสมนมสดสูตรชาทร (CM) 100 ml กับไซรัปมิ้นต์ 20 ml เทลงแก้วพร้อมน้ำแข็ง' || chr(10) || '2. ชั้นบน: ละลายผงโกโก้ 2 ช้อน (20g) กับน้ำร้อน 40 ml คนจนข้นเนียน แล้วราดท็อปแยกชั้นด้านบน'),
    ('CT-MK-03I', 'โอวัลติน', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['โอวันติน', 'โอวัลตินเย็น']::text[], ARRAY['โอวัลติน', 'โอวันติน']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. ผงโอวัลติน 3 ช้อน (30g) + ผงโกโก้ครึ่งช้อน (5g) + ครีมเทียม 2 ช้อนชา (15g) ละลายในน้ำร้อน 70 ml' || chr(10) || '2. เติมนมข้นหวาน 40 ml และนมข้นจืด 30 ml คนให้เข้ากัน เทใส่น้ำแข็ง'),
    ('CT-MK-03F', 'โอวัลติน', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['โอวัลตินปั่น', 'โอวันตินปั่น']::text[], ARRAY['โอวัลติน', 'โอวัลตินปั่น']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่นใส่นม +นมข้นหวาน 20 ml):' || chr(10) || '1. ผงโอวัลติน 3 ช้อน (30g) + ผงโกโก้ครึ่งช้อน (5g) + ครีมเทียม 2 ช้อนชา (15g) ละลายน้ำร้อน 70 ml' || chr(10) || '2. เติมนมข้นหวาน 60 ml + นมข้นจืด 30 ml ปั่นกับน้ำแข็งพูนแก้ว'),
    ('CT-MK-04I', 'นมเผือก', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['เผือกหอม', 'นมเผือกเย็น']::text[], ARRAY['นมเผือก', 'เผือกหอม', 'เผือก']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. ตวงผงเผือก 3 ช้อน (30g) + ครีมเทียม 2 ช้อนชา (15g) ละลายในน้ำร้อน 70 ml' || chr(10) || '2. เติมนมข้นหวาน 40 ml และนมข้นจืด 40 ml คนให้เข้ากัน เทใส่น้ำแข็ง'),
    ('CT-MK-04F', 'นมเผือก', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['นมเผือกปั่น', 'เผือกหอมปั่น']::text[], ARRAY['นมเผือก', 'นมเผือกปั่น', 'เผือก']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่นใส่นม +นมข้นหวาน 20 ml):' || chr(10) || '1. ผงเผือก 3 ช้อน (30g) + ครีมเทียม 2 ช้อนชา (15g) ละลายน้ำร้อน 70 ml' || chr(10) || '2. เติมนมข้นหวาน 60 ml + นมข้นจืด 40 ml ปั่นกับน้ำแข็งพูนแก้ว'),
    ('CT-MK-05I', 'นมชมพู', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['นมเย็น', 'นมชมพูเย็น']::text[], ARRAY['นมชมพู', 'นมเย็น', 'นมสด']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. ตวงนมสดสูตรชาทร (CM) 180 ml + น้ำแดงเฮลซ์บลูบอย 30 ml + นมข้นจืด 30 ml' || chr(10) || '2. คนให้เข้ากัน เทใส่น้ำแข็งเต็มแก้ว 22 ออนซ์'),
    ('CT-MK-05F', 'นมชมพู', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['นมชมพูปั่น', 'นมเย็นปั่น']::text[], ARRAY['นมชมพู', 'นมชมพูปั่น', 'นมเย็น']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่นใส่นม +นมข้นหวาน 20 ml):' || chr(10) || '1. นมสดสูตรชาทร (CM) 180 ml + น้ำแดงเฮลซ์บลูบอย 30 ml + นมข้นจืด 30 ml + นมข้นหวาน 20 ml' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว'),
    ('CT-MK-06I', 'นมเขียว', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['นมเขียวเย็น']::text[], ARRAY['นมเขียว', 'นมสด']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. ตวงนมสดสูตรชาทร (CM) 180 ml + น้ำเขียวเฮลซ์บลูบอย 30 ml + นมข้นจืด 30 ml' || chr(10) || '2. คนให้เข้ากัน เทใส่น้ำแข็งเต็มแก้ว 22 ออนซ์'),
    ('CT-MK-06F', 'นมเขียว', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['นมเขียวปั่น']::text[], ARRAY['นมเขียว', 'นมเขียวปั่น']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่นใส่นม +นมข้นหวาน 20 ml · ราคาตามป้ายตารางหลัก 40฿ / ป้ายรูปแก้ว 35฿):' || chr(10) || '1. นมสดสูตรชาทร (CM) 180 ml + น้ำเขียวเฮลซ์บลูบอย 30 ml + นมข้นจืด 30 ml + นมข้นหวาน 20 ml' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว'),
    ('CT-MK-07I', 'นมสดเย็น', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['นมสด']::text[], ARRAY['นมสดเย็น', 'นมสด']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. ตวงนมสดสูตรชาทร (CM) 180 ml ผสมนมข้นจืด 30 ml' || chr(10) || '2. คนให้เข้ากัน เทใส่น้ำแข็งเต็มแก้ว 22 ออนซ์'),
    ('CT-MK-07F', 'นมสดเย็น', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['นมสดปั่น']::text[], ARRAY['นมสดเย็น', 'นมสดปั่น', 'นมสด']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่นใส่นม +นมข้นหวาน 20 ml):' || chr(10) || '1. นมสดสูตรชาทร (CM) 180 ml + นมข้นจืด 30 ml + นมข้นหวาน 20 ml' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว'),
    ('CT-MK-08I', 'นมสดคาราเมล', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'ICE', (35)::numeric, true, NULL::text, ARRAY['นมสดคาราเมลเย็น']::text[], ARRAY['นมสดคาราเมล', 'นมคาราเมล', 'นมสด']::text[], 'แก้ว 22 ออนซ์:' || chr(10) || '1. ราดซอส/ไซรัปคาราเมลตกแต่งข้างแก้ว 1 วน' || chr(10) || '2. ผสมนมสดสูตรชาทร (CM) 180 ml + ไซรัปคาราเมล 3 ปั๊ม (30 ml) + นมข้นจืด 30 ml เทใส่น้ำแข็ง'),
    ('CT-MK-08F', 'นมสดคาราเมล', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['นมสดคาราเมลปั่น']::text[], ARRAY['นมสดคาราเมล', 'นมสดคาราเมลปั่น']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่นใส่นม +นมข้นหวาน 20 ml):' || chr(10) || '1. ราดคาราเมลข้างแก้ว 1 วน' || chr(10) || '2. ปั่นนมสดสูตรชาทร (CM) 180 ml + ไซรัปคาราเมล 30 ml + นมข้นจืด 30 ml + นมข้นหวาน 20 ml กับน้ำแข็ง'),
    ('CT-BM-01I', 'นมหมีออริจินอล', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'ICE', (35)::numeric, true, NULL::text, ARRAY['นมหมีเย็น', 'นมหมีออริจินอลเย็น']::text[], ARRAY['นมหมี', 'นมหมีออริจินอล', 'นมหมีเย็น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 40 นมหมีเย็น):' || chr(10) || '1. เทนนมตราหมี 1 กระป๋อง ผสมน้ำหวานสูตรชาทร (CS) 20 ml และนมข้นหวาน 20 ml' || chr(10) || '2. คนให้เข้ากัน เทใส่น้ำแข็งเต็มแก้ว 22 ออนซ์'),
    ('CT-BM-01F', 'นมหมีออริจินอล', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['นมหมีปั่น', 'นมหมีออริจินอลปั่น']::text[], ARRAY['นมหมี', 'นมหมีออริจินอล', 'นมหมีปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 41 นมหมีปั่น):' || chr(10) || '1. นมตราหมี 1 กระป๋อง + น้ำหวานสูตรชาทร (CS) 30 ml + นมข้นหวาน 40 ml' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว 22 ออนซ์จนเนียนสมูท'),
    ('CT-BM-02I', 'นมหมีคาราเมล', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'ICE', (40)::numeric, true, NULL::text, ARRAY['นมหมีคาราเมลเย็น']::text[], ARRAY['นมหมี', 'นมหมีคาราเมล']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 48):' || chr(10) || '1. ราดคาราเมลตกแต่งขอบแก้ว' || chr(10) || '2. ผสมนมหมี 1 กระป๋อง + น้ำหวานสูตรชาทร (CS) 20 ml + นมข้นหวาน 20 ml + ไซรัปคาราเมล 30 ml เทใส่น้ำแข็ง'),
    ('CT-BM-02F', 'นมหมีคาราเมล', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['นมหมีปั่นคาราเมล', 'นมหมีคาราเมลปั่น']::text[], ARRAY['นมหมี', 'นมหมีคาราเมล', 'นมหมีปั่นคาราเมล']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 49):' || chr(10) || '1. ราดคาราเมลตกแต่งขอบแก้ว' || chr(10) || '2. ปั่นนมหมี 1 กระป๋อง + น้ำหวานสูตรชาทร (CS) 30 ml + นมข้นหวาน 30 ml + ไซรัปคาราเมล 30 ml กับน้ำแข็งพูนแก้ว'),
    ('CT-BM-03I', 'นมหมีโกโก้', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'ICE', (40)::numeric, true, NULL::text, ARRAY['นมหมีโกโก้เย็น', 'นมหมีโกโก้แยกชั้น']::text[], ARRAY['นมหมี', 'นมหมีโกโก้']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 42 แยกชั้น):' || chr(10) || '1. ชั้นล่าง: ผสมนมหมี 1 กระป๋อง + น้ำหวานสูตรชาทร (CS) 20 ml + นมข้นหวาน 20 ml เทใส่น้ำแข็ง' || chr(10) || '2. ชั้นบน: ละลายผงโกโก้ 2 ช้อนชา (15g) กับน้ำร้อน 40 ml ราดท็อปแยกชั้นด้านบน'),
    ('CT-BM-03F', 'นมหมีโกโก้', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['นมหมีปั่นโกโก้', 'นมหมีโกโก้ปั่น']::text[], ARRAY['นมหมี', 'นมหมีโกโก้', 'นมหมีปั่นโกโก้']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 43 ปั่นรวม):' || chr(10) || '1. นมหมี 1 กระป๋อง + ผงโกโก้ 3 ช้อน (30g) + น้ำหวานสูตรชาทร (CS) 30 ml + นมข้นหวาน 40 ml' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้วจนเนียน'),
    ('CT-BM-04F', 'นมหมีสตรอว์เบอร์รี่', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['นมหมีปั่นสตอเบอรี่', 'นมหมีสตอเบอรี่']::text[], ARRAY['นมหมี', 'นมหมีสตรอว์เบอร์รี่', 'นมหมีสตอเบอรี่']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 44):' || chr(10) || '1. ตวงซอสสตรอว์เบอร์รี่กวน 50 กรัม ใส่ก้นแก้ว (หรือราดขอบ/ด้านบนตามมาตรฐานร้าน)' || chr(10) || '2. ปั่นนมหมี 1 กระป๋อง + น้ำหวานสูตรชาทร (CS) 20 ml + นมข้นหวาน 20 ml กับน้ำแข็งจนเนียนแล้วเทลงแก้ว'),
    ('CT-BM-05F', 'นมหมีปีโป้', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['นมหมีปีโป้ปั่น']::text[], ARRAY['นมหมี', 'นมหมีปีโป้']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 45):' || chr(10) || '1. ปั่นนมหมี 1 กระป๋อง + น้ำหวานสูตรชาทร (CS) 30 ml + นมข้นหวาน 30 ml กับน้ำแข็งให้เนียนก่อน' || chr(10) || '2. ใส่ปีโป้ 2 ชิ้น กดปั่นสั้นๆ พอให้เนื้อปีโป้กระจายสวยแล้วเทเสิร์ฟ'),
    ('CT-BM-06F', 'นมหมีโอริโอ้', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['นมหมีโอริโอ้ปั่น']::text[], ARRAY['นมหมี', 'นมหมีโอริโอ้']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 46):' || chr(10) || '1. ปั่นนมหมี 1 กระป๋อง + น้ำหวานสูตรชาทร (CS) 30 ml + นมข้นหวาน 30 ml กับน้ำแข็งให้เนียนก่อน' || chr(10) || '2. เติมโอริโอ้ 1 ห่อ (3 ชิ้น) กดปั่นรวมสั้นๆ แล้วเทเสิร์ฟ'),
    ('CT-BM-07F', 'นมหมีภูเขาไฟ', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['นมหมีปั่นภูเขาไฟ']::text[], ARRAY['นมหมี', 'นมหมีภูเขาไฟ']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 47):' || chr(10) || '1. ปั่นนมหมี 1 กระป๋อง + น้ำหวานสูตรชาทร (CS) 20 ml + นมข้นหวาน 20 ml กับน้ำแข็งแล้วเทใส่แก้ว' || chr(10) || '2. โรยผงโอวัลติน 2 ช้อน (20g) พูนด้านบนเป็นภูเขาไฟ'),
    ('CT-SD-01I', 'สตรอว์เบอร์รี่โซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['สตอเบอรี่โซดา']::text[], ARRAY['สตรอว์เบอร์รี่โซดา', 'อิตาเลียนโซดา', 'โซดา']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 39 อิตาเลียนโซดา — ใช้โซดาแช่เย็นจัด):' || chr(10) || '1. ตวงไซรัป 50 ml + เกลือปลายช้อนชา ใส่แก้ว 22 ออนซ์' || chr(10) || '2. ตักน้ำแข็งใส่แก้ว แล้วรินโซดาเย็นจัด 150 ml คนเบาๆ พอเข้ากัน'),
    ('CT-SD-01F', 'สตรอว์เบอร์รี่โซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['สตรอว์เบอร์รี่โซดาปั่น']::text[], ARRAY['สตรอว์เบอร์รี่โซดา', 'สตรอว์เบอร์รี่โซดาปั่น', 'อิตาเลียนโซดา']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่น +น้ำหวานชาทร 20 ml):' || chr(10) || '1. ไซรัป 50 ml + น้ำหวานชาทร (CS) 20 ml + น้ำเปล่า/โซดา 80 ml + เกลือปลายช้อนชา' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว 22 ออนซ์'),
    ('CT-SD-02I', 'ลิ้นจี่โซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (30)::numeric, true, NULL::text, '{}'::text[], ARRAY['ลิ้นจี่โซดา', 'อิตาเลียนโซดา', 'โซดา']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 39 อิตาเลียนโซดา — ใช้โซดาแช่เย็นจัด):' || chr(10) || '1. ตวงไซรัป 50 ml + เกลือปลายช้อนชา ใส่แก้ว 22 ออนซ์' || chr(10) || '2. ตักน้ำแข็งใส่แก้ว แล้วรินโซดาเย็นจัด 150 ml คนเบาๆ พอเข้ากัน'),
    ('CT-SD-02F', 'ลิ้นจี่โซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['ลิ้นจี่โซดาปั่น']::text[], ARRAY['ลิ้นจี่โซดา', 'ลิ้นจี่โซดาปั่น', 'อิตาเลียนโซดา']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่น +น้ำหวานชาทร 20 ml):' || chr(10) || '1. ไซรัป 50 ml + น้ำหวานชาทร (CS) 20 ml + น้ำเปล่า/โซดา 80 ml + เกลือปลายช้อนชา' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว 22 ออนซ์'),
    ('CT-SD-03I', 'บลูเบอร์รี่โซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['บลูเบอรี่โซดา']::text[], ARRAY['บลูเบอร์รี่โซดา', 'อิตาเลียนโซดา', 'โซดา']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 39 อิตาเลียนโซดา — ใช้โซดาแช่เย็นจัด):' || chr(10) || '1. ตวงไซรัป 50 ml + เกลือปลายช้อนชา ใส่แก้ว 22 ออนซ์' || chr(10) || '2. ตักน้ำแข็งใส่แก้ว แล้วรินโซดาเย็นจัด 150 ml คนเบาๆ พอเข้ากัน'),
    ('CT-SD-03F', 'บลูเบอร์รี่โซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['บลูเบอร์รี่โซดาปั่น']::text[], ARRAY['บลูเบอร์รี่โซดา', 'บลูเบอร์รี่โซดาปั่น', 'อิตาเลียนโซดา']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่น +น้ำหวานชาทร 20 ml):' || chr(10) || '1. ไซรัป 50 ml + น้ำหวานชาทร (CS) 20 ml + น้ำเปล่า/โซดา 80 ml + เกลือปลายช้อนชา' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว 22 ออนซ์'),
    ('CT-SD-04I', 'องุ่นโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (30)::numeric, true, NULL::text, '{}'::text[], ARRAY['องุ่นโซดา', 'อิตาเลียนโซดา', 'โซดา']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 39 อิตาเลียนโซดา — ใช้โซดาแช่เย็นจัด):' || chr(10) || '1. ตวงไซรัป 50 ml + เกลือปลายช้อนชา ใส่แก้ว 22 ออนซ์' || chr(10) || '2. ตักน้ำแข็งใส่แก้ว แล้วรินโซดาเย็นจัด 150 ml คนเบาๆ พอเข้ากัน'),
    ('CT-SD-04F', 'องุ่นโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['องุ่นโซดาปั่น']::text[], ARRAY['องุ่นโซดา', 'องุ่นโซดาปั่น', 'อิตาเลียนโซดา']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่น +น้ำหวานชาทร 20 ml):' || chr(10) || '1. ไซรัป 50 ml + น้ำหวานชาทร (CS) 20 ml + น้ำเปล่า/โซดา 80 ml + เกลือปลายช้อนชา' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว 22 ออนซ์'),
    ('CT-SD-05I', 'กีวี่โซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (30)::numeric, true, NULL::text, '{}'::text[], ARRAY['กีวี่โซดา', 'อิตาเลียนโซดา', 'โซดา']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 39 อิตาเลียนโซดา — ใช้โซดาแช่เย็นจัด):' || chr(10) || '1. ตวงไซรัป 50 ml + เกลือปลายช้อนชา ใส่แก้ว 22 ออนซ์' || chr(10) || '2. ตักน้ำแข็งใส่แก้ว แล้วรินโซดาเย็นจัด 150 ml คนเบาๆ พอเข้ากัน'),
    ('CT-SD-05F', 'กีวี่โซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['กีวี่โซดาปั่น']::text[], ARRAY['กีวี่โซดา', 'กีวี่โซดาปั่น', 'อิตาเลียนโซดา']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่น +น้ำหวานชาทร 20 ml):' || chr(10) || '1. ไซรัป 50 ml + น้ำหวานชาทร (CS) 20 ml + น้ำเปล่า/โซดา 80 ml + เกลือปลายช้อนชา' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว 22 ออนซ์'),
    ('CT-SD-06I', 'แอปเปิ้ลเขียวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['แอปเปิ้ลโซดา']::text[], ARRAY['แอปเปิ้ลเขียวโซดา', 'อิตาเลียนโซดา', 'โซดา']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 39 อิตาเลียนโซดา — ใช้โซดาแช่เย็นจัด):' || chr(10) || '1. ตวงไซรัป 50 ml + เกลือปลายช้อนชา ใส่แก้ว 22 ออนซ์' || chr(10) || '2. ตักน้ำแข็งใส่แก้ว แล้วรินโซดาเย็นจัด 150 ml คนเบาๆ พอเข้ากัน'),
    ('CT-SD-06F', 'แอปเปิ้ลเขียวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['แอปเปิ้ลเขียวโซดาปั่น']::text[], ARRAY['แอปเปิ้ลเขียวโซดา', 'แอปเปิ้ลเขียวโซดาปั่น', 'อิตาเลียนโซดา']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่น +น้ำหวานชาทร 20 ml):' || chr(10) || '1. ไซรัป 50 ml + น้ำหวานชาทร (CS) 20 ml + น้ำเปล่า/โซดา 80 ml + เกลือปลายช้อนชา' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว 22 ออนซ์'),
    ('CT-SD-07I', 'แคนตาลูปโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (30)::numeric, true, NULL::text, '{}'::text[], ARRAY['แคนตาลูปโซดา', 'อิตาเลียนโซดา', 'โซดา']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 39 อิตาเลียนโซดา — ใช้โซดาแช่เย็นจัด):' || chr(10) || '1. ตวงไซรัป 50 ml + เกลือปลายช้อนชา ใส่แก้ว 22 ออนซ์' || chr(10) || '2. ตักน้ำแข็งใส่แก้ว แล้วรินโซดาเย็นจัด 150 ml คนเบาๆ พอเข้ากัน'),
    ('CT-SD-07F', 'แคนตาลูปโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['แคนตาลูปโซดาปั่น']::text[], ARRAY['แคนตาลูปโซดา', 'แคนตาลูปโซดาปั่น', 'อิตาเลียนโซดา']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่น +น้ำหวานชาทร 20 ml):' || chr(10) || '1. ไซรัป 50 ml + น้ำหวานชาทร (CS) 20 ml + น้ำเปล่า/โซดา 80 ml + เกลือปลายช้อนชา' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว 22 ออนซ์'),
    ('CT-SD-08I', 'บลูฮาวายโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (30)::numeric, true, NULL::text, '{}'::text[], ARRAY['บลูฮาวายโซดา', 'อิตาเลียนโซดา', 'โซดา']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 39 อิตาเลียนโซดา — ใช้โซดาแช่เย็นจัด):' || chr(10) || '1. ตวงไซรัป 50 ml + เกลือปลายช้อนชา ใส่แก้ว 22 ออนซ์' || chr(10) || '2. ตักน้ำแข็งใส่แก้ว แล้วรินโซดาเย็นจัด 150 ml คนเบาๆ พอเข้ากัน'),
    ('CT-SD-08F', 'บลูฮาวายโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['บลูฮาวายโซดาปั่น']::text[], ARRAY['บลูฮาวายโซดา', 'บลูฮาวายโซดาปั่น', 'อิตาเลียนโซดา']::text[], 'แก้ว 22 ออนซ์ (เมนูปั่น +น้ำหวานชาทร 20 ml):' || chr(10) || '1. ไซรัป 50 ml + น้ำหวานชาทร (CS) 20 ml + น้ำเปล่า/โซดา 80 ml + เกลือปลายช้อนชา' || chr(10) || '2. ปั่นรวมกับน้ำแข็งพูนแก้ว 22 ออนซ์'),
    ('CT-SD-09I', 'แดงโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['น้ำแดงโซดา']::text[], ARRAY['แดงโซดา', 'โซดา', 'มะนาวโซดา']::text[], 'แก้ว 22 ออนซ์: น้ำแดงเฮลซ์บลูบอย 60 ml + โซดาแช่เย็น 150 ml คนเบาๆ เทใส่น้ำแข็ง'),
    ('CT-SD-09F', 'แดงโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['แดงโซดาปั่น']::text[], ARRAY['แดงโซดา', 'แดงโซดาปั่น', 'โซดาปั่น']::text[], 'แก้ว 22 ออนซ์: น้ำแดงเฮลซ์บลูบอย 60 ml + โซดาแช่เย็น 150 ml คนเบาๆ เทใส่น้ำแข็ง (สูตรปั่น)'),
    ('CT-SD-10I', 'เขียวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['น้ำเขียวโซดา']::text[], ARRAY['เขียวโซดา', 'โซดา', 'มะนาวโซดา']::text[], 'แก้ว 22 ออนซ์: น้ำเขียวเฮลซ์บลูบอย 60 ml + โซดาแช่เย็น 150 ml คนเบาๆ เทใส่น้ำแข็ง'),
    ('CT-SD-10F', 'เขียวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['เขียวโซดาปั่น']::text[], ARRAY['เขียวโซดา', 'เขียวโซดาปั่น', 'โซดาปั่น']::text[], 'แก้ว 22 ออนซ์: น้ำเขียวเฮลซ์บลูบอย 60 ml + โซดาแช่เย็น 150 ml คนเบาๆ เทใส่น้ำแข็ง (สูตรปั่น)'),
    ('CT-SD-11I', 'มะนาวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (35)::numeric, true, NULL::text, ARRAY['น้ำมะนาวโซดา', 'น้ำมะนาวเย็น']::text[], ARRAY['มะนาวโซดา', 'โซดา', 'มะนาวโซดา']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 36): น้ำมะนาว 30 ml + น้ำหวานชาทร (CS) 60 ml + โซดาเย็น 120 ml + เกลือปลายช้อนชา'),
    ('CT-SD-11F', 'มะนาวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['มะนาวโซดาปั่น']::text[], ARRAY['มะนาวโซดา', 'มะนาวโซดาปั่น', 'โซดาปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 36): น้ำมะนาว 30 ml + น้ำหวานชาทร (CS) 60 ml + โซดาเย็น 120 ml + เกลือปลายช้อนชา (สูตรปั่น)'),
    ('CT-SD-12I', 'แดงมะนาวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (35)::numeric, true, NULL::text, ARRAY['น้ำแดงมะนาวโซดา']::text[], ARRAY['แดงมะนาวโซดา', 'โซดา', 'มะนาวโซดา']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 30): น้ำแดงเฮลซ์บลูบอย 60 ml + โซดาเย็น 150 ml + น้ำมะนาว 30 ml + เกลือปลายช้อนชา'),
    ('CT-SD-12F', 'แดงมะนาวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['แดงมะนาวโซดาปั่น']::text[], ARRAY['แดงมะนาวโซดา', 'แดงมะนาวโซดาปั่น', 'โซดาปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 30): น้ำแดงเฮลซ์บลูบอย 60 ml + โซดาเย็น 150 ml + น้ำมะนาว 30 ml + เกลือปลายช้อนชา (สูตรปั่น)'),
    ('CT-SD-13I', 'เขียวมะนาวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (35)::numeric, true, NULL::text, ARRAY['น้ำเขียวมะนาวโซดา']::text[], ARRAY['เขียวมะนาวโซดา', 'โซดา', 'มะนาวโซดา']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 30): น้ำเขียวเฮลซ์บลูบอย 60 ml + โซดาเย็น 150 ml + น้ำมะนาว 30 ml + เกลือปลายช้อนชา'),
    ('CT-SD-13F', 'เขียวมะนาวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['เขียวมะนาวโซดาปั่น']::text[], ARRAY['เขียวมะนาวโซดา', 'เขียวมะนาวโซดาปั่น', 'โซดาปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 30): น้ำเขียวเฮลซ์บลูบอย 60 ml + โซดาเย็น 150 ml + น้ำมะนาว 30 ml + เกลือปลายช้อนชา (สูตรปั่น)'),
    ('CT-SD-14I', 'บ๊วยโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (30)::numeric, true, NULL::text, ARRAY['น้ำบ๊วยโซดา']::text[], ARRAY['บ๊วยโซดา', 'โซดา', 'บ๊วย']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 34): บ๊วย 2 ลูก (บีบให้เละ) + น้ำบ๊วย 3 ช้อนชา (15 ml) + น้ำหวานชาทร (CS) 40 ml + โซดาเย็น 150 ml'),
    ('CT-SD-14F', 'บ๊วยโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['บ๊วยโซดาปั่น']::text[], ARRAY['บ๊วยโซดา', 'บ๊วยโซดาปั่น', 'โซดาปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 34): บ๊วย 2 ลูก (บีบให้เละ) + น้ำบ๊วย 3 ช้อนชา (15 ml) + น้ำหวานชาทร (CS) 40 ml + โซดาเย็น 150 ml (สูตรปั่น)'),
    ('CT-SD-15I', 'บ๊วยมะนาวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (35)::numeric, true, NULL::text, ARRAY['น้ำบ๊วยมะนาวโซดา']::text[], ARRAY['บ๊วยมะนาวโซดา', 'โซดา', 'บ๊วย']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 35): บ๊วย 2 ลูก (บีบให้เละ) + น้ำบ๊วย 3 ช้อนชา (15 ml) + น้ำหวานชาทร (CS) 40 ml + น้ำมะนาว 20 ml + โซดาเย็น 140 ml'),
    ('CT-SD-15F', 'บ๊วยมะนาวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['บ๊วยมะนาวโซดาปั่น']::text[], ARRAY['บ๊วยมะนาวโซดา', 'บ๊วยมะนาวโซดาปั่น', 'โซดาปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 35): บ๊วย 2 ลูก (บีบให้เละ) + น้ำบ๊วย 3 ช้อนชา (15 ml) + น้ำหวานชาทร (CS) 40 ml + น้ำมะนาว 20 ml + โซดาเย็น 140 ml (สูตรปั่น)'),
    ('CT-SD-16I', 'แดงบ๊วยโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (35)::numeric, true, NULL::text, ARRAY['น้ำแดงบ๊วยโซดา']::text[], ARRAY['แดงบ๊วยโซดา', 'โซดา', 'บ๊วย']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 31): บ๊วย 2 ลูก (บีบให้เละ) + น้ำบ๊วย 3 ช้อนชา (15 ml) + น้ำแดงเฮลซ์บลูบอย 50 ml + โซดาเย็น 120 ml'),
    ('CT-SD-16F', 'แดงบ๊วยโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['แดงบ๊วยโซดาปั่น']::text[], ARRAY['แดงบ๊วยโซดา', 'แดงบ๊วยโซดาปั่น', 'โซดาปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 31): บ๊วย 2 ลูก (บีบให้เละ) + น้ำบ๊วย 3 ช้อนชา (15 ml) + น้ำแดงเฮลซ์บลูบอย 50 ml + โซดาเย็น 120 ml (สูตรปั่น)'),
    ('CT-SD-17I', 'เขียวบ๊วยโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (35)::numeric, true, NULL::text, ARRAY['น้ำเขียวบ๊วยโซดา']::text[], ARRAY['เขียวบ๊วยโซดา', 'โซดา', 'บ๊วย']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 31): บ๊วย 2 ลูก (บีบให้เละ) + น้ำบ๊วย 3 ช้อนชา (15 ml) + น้ำเขียวเฮลซ์บลูบอย 50 ml + โซดาเย็น 120 ml'),
    ('CT-SD-17F', 'เขียวบ๊วยโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['เขียวบ๊วยโซดาปั่น']::text[], ARRAY['เขียวบ๊วยโซดา', 'เขียวบ๊วยโซดาปั่น', 'โซดาปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 31): บ๊วย 2 ลูก (บีบให้เละ) + น้ำบ๊วย 3 ช้อนชา (15 ml) + น้ำเขียวเฮลซ์บลูบอย 50 ml + โซดาเย็น 120 ml (สูตรปั่น)'),
    ('CT-SD-18I', 'แดงบ๊วยมะนาวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (35)::numeric, true, NULL::text, ARRAY['น้ำแดงบ๊วยมะนาวโซดา']::text[], ARRAY['แดงบ๊วยมะนาวโซดา', 'โซดา', 'บ๊วย']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 32): บ๊วย 2 ลูก (บีบให้เละ) + น้ำบ๊วย 3 ช้อนชา (15 ml) + น้ำแดง 50 ml + น้ำหวานชาทร (CS) 40 ml + น้ำมะนาว 20 ml + โซดาเย็น 120 ml'),
    ('CT-SD-18F', 'แดงบ๊วยมะนาวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['แดงบ๊วยมะนาวโซดาปั่น']::text[], ARRAY['แดงบ๊วยมะนาวโซดา', 'แดงบ๊วยมะนาวโซดาปั่น', 'โซดาปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 32): บ๊วย 2 ลูก (บีบให้เละ) + น้ำบ๊วย 3 ช้อนชา (15 ml) + น้ำแดง 50 ml + น้ำหวานชาทร (CS) 40 ml + น้ำมะนาว 20 ml + โซดาเย็น 120 ml (สูตรปั่น)'),
    ('CT-SD-19I', 'เขียวบ๊วยมะนาวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (35)::numeric, true, NULL::text, ARRAY['น้ำเขียวบ๊วยมะนาวโซดา']::text[], ARRAY['เขียวบ๊วยมะนาวโซดา', 'โซดา', 'บ๊วย']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 32): บ๊วย 2 ลูก (บีบให้เละ) + น้ำบ๊วย 3 ช้อนชา (15 ml) + น้ำเขียว 50 ml + น้ำหวานชาทร (CS) 40 ml + น้ำมะนาว 20 ml + โซดาเย็น 120 ml'),
    ('CT-SD-19F', 'เขียวบ๊วยมะนาวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['เขียวบ๊วยมะนาวโซดาปั่น']::text[], ARRAY['เขียวบ๊วยมะนาวโซดา', 'เขียวบ๊วยมะนาวโซดาปั่น', 'โซดาปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 32): บ๊วย 2 ลูก (บีบให้เละ) + น้ำบ๊วย 3 ช้อนชา (15 ml) + น้ำเขียว 50 ml + น้ำหวานชาทร (CS) 40 ml + น้ำมะนาว 20 ml + โซดาเย็น 120 ml (สูตรปั่น)'),
    ('CT-SM-01F', 'แตงโม', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['แตงโมปั่น', 'น้ำแตงโมปั่น', 'แตงโมสมูทตี้']::text[], ARRAY['แตงโม', 'แตงโมปั่น', 'สมูทตี้', 'ผลไม้ปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 63/75):' || chr(10) || '1. ชั่งเนื้อแตงโมสด 280 กรัม ใส่โถปั่น' || chr(10) || '2. เติมน้ำหวานสูตรชาทร (CS) 70 ml + เกลือปลายช้อนชา + น้ำแข็งพูนแก้ว ปั่นจนละเอียดเนียน'),
    ('CT-SM-02I', 'ส้ม', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE', 'L', 'ICE', (35)::numeric, true, NULL::text, ARRAY['น้ำส้มสด', 'ส้มเย็น', 'น้ำส้ม']::text[], ARRAY['ส้ม', 'น้ำส้มสด', 'น้ำส้ม']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 64 น้ำส้มสด):' || chr(10) || '1. ใช้น้ำส้มคั้น 2 ขวด (~200-240 ml) + น้ำหวานสูตรชาทร (CS) 40 ml' || chr(10) || '2. เติมน้ำมะนาว 2 ช้อนชา (10 ml) + เกลือปลายช้อนชา คนให้เข้ากัน เทใส่น้ำแข็งเต็มแก้ว 22 ออนซ์'),
    ('CT-SM-02F', 'ส้ม', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['น้ำส้มปั่น', 'ส้มปั่น', 'ส้มสมูทตี้']::text[], ARRAY['ส้ม', 'น้ำส้มปั่น', 'ส้มปั่น', 'สมูทตี้']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 65 น้ำส้มปั่น):' || chr(10) || '1. น้ำส้มคั้น 2 ขวด (~200-240 ml) + น้ำหวานสูตรชาทร (CS) 60 ml + น้ำมะนาว 2 ช้อนชา (10 ml) + เกลือปลายช้อนชา' || chr(10) || '2. ปั่นกับน้ำแข็ง 1 แก้วพูน (22 ออนซ์) จนเนียนละเอียด'),
    ('CT-SM-03F', 'มะนาว', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['มะนาวสมูทตี้', 'น้ำมะนาวปั่น', 'มะนาวปั่น']::text[], ARRAY['มะนาว', 'มะนาวปั่น', 'มะนาวสมูทตี้', 'สมูทตี้']::text[], 'แก้ว 22 ออนซ์ (น้ำมะนาวปั่นสมูทตี้):' || chr(10) || '1. น้ำมะนาวคั้นสด 30 ml + น้ำหวานสูตรชาทร (CS) 80 ml + น้ำเปล่า 80 ml + เกลือปลายช้อนชา' || chr(10) || '2. ปั่นกับน้ำแข็งพูนแก้ว 22 ออนซ์จนเนียนละเอียด'),
    ('CT-SM-04F', 'สตรอว์เบอร์รี่สมูทตี้', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE', 'R', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['สตรอว์เบอร์รี่สมูตตี้', 'สตอเบอร์รี่สมูทตี้']::text[], ARRAY['สตรอว์เบอร์รี่สมูทตี้', 'สตอเบอรี่', 'สมูทตี้']::text[], 'แก้ว 16 ออนซ์ (สูตรข้อ 24):' || chr(10) || '1. ซอสสตรอว์เบอร์รี่กวน 80 กรัม + ไซรัปสตรอว์เบอร์รี่ 40 ml' || chr(10) || '2. เติมนมสดสูตรชาทร (CM) 100 ml + นมข้นจืด 30 ml + นมข้นหวาน 20 ml ปั่นกับน้ำแข็งพูนแก้ว 16 ออนซ์'),
    ('CT-SM-05F', 'บลูเบอร์รี่สมูทตี้', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE', 'R', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['บลูเบอร์รี่สมูตตี้', 'บลูเบอรี่สมูทตี้']::text[], ARRAY['บลูเบอร์รี่สมูทตี้', 'บลูเบอรี่', 'สมูทตี้']::text[], 'แก้ว 16 ออนซ์ (สูตรข้อ 25):' || chr(10) || '1. ไซรัปบลูเบอร์รี่ 60 ml + นมสดสูตรชาทร (CM) 120 ml + นมข้นจืด 30 ml + นมข้นหวาน 30 ml' || chr(10) || '2. ปั่นกับน้ำแข็งพูนแก้ว 16 ออนซ์จนเนียนสมูท'),
    ('CT-SM-06F', 'สตอเบอรี่โยเกิร์ต', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE', 'R', 'FRAPPE', (45)::numeric, true, NULL::text, ARRAY['สตรอว์เบอร์รี่โยเกิร์ต']::text[], ARRAY['สตอเบอรี่โยเกิร์ต', 'สตรอว์เบอร์รี่โยเกิร์ต', 'โยเกิร์ต', 'สมูทตี้']::text[], 'แก้ว 16 ออนซ์ (สูตรข้อ 26):' || chr(10) || '1. ตักโยเกิร์ตครึ่งถ้วย ปาดตกแต่งรอบด้านในแก้ว 16 ออนซ์' || chr(10) || '2. ปั่นซอสสตรอว์เบอร์รี่กวน 100 กรัม + ไซรัปสตรอว์เบอร์รี่ 30 ml + น้ำเปล่า 30 ml กับน้ำแข็งจนเนียน แล้วเทลงแก้ว'),
    ('CT-SM-07F', 'บลูเบอรี่โยเกิร์ต', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE', 'R', 'FRAPPE', (45)::numeric, true, NULL::text, ARRAY['บลูเบอร์รี่โยเกิร์ต']::text[], ARRAY['บลูเบอรี่โยเกิร์ต', 'บลูเบอร์รี่โยเกิร์ต', 'โยเกิร์ต', 'สมูทตี้']::text[], 'แก้ว 16 ออนซ์ (สูตรข้อ 27):' || chr(10) || '1. ตักโยเกิร์ตครึ่งถ้วย ปาดตกแต่งรอบด้านในแก้ว 16 ออนซ์' || chr(10) || '2. ปั่นไซรัปบลูเบอร์รี่ 60 ml + น้ำหวานสูตรชาทร (CS) 30 ml + น้ำเปล่า 30 ml กับน้ำแข็งจนเนียน แล้วเทลงแก้ว'),
    ('CT-SM-08F', 'โอริโอ้ปั่น', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE', 'L', 'FRAPPE', (40)::numeric, true, NULL::text, ARRAY['โอริโอ้ปั่นนมสด']::text[], ARRAY['โอริโอ้ปั่น', 'โอริโอ้', 'สมูทตี้', 'ปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 22 โอริโอ้ปั่นนมสด):' || chr(10) || '1. นมสดสูตรชาทร (CM) 180 ml + นมข้นหวาน 20 ml + นมข้นจืด 30 ml ปั่นกับน้ำแข็ง' || chr(10) || '2. ใส่โอริโอ้ 1 ห่อ (3 ชิ้น) ปั่นรวมให้กระจายตัวสวยงาม'),
    ('CT-SM-09F', 'นมเปรี้ยวปีโป้', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['นมเปรี้ยวปีโป้ปั่น']::text[], ARRAY['นมเปรี้ยวปีโป้', 'ปีโป้', 'ปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 28):' || chr(10) || '1. นมข้นจืด 40 ml + นมข้นหวาน 40 ml + น้ำเปล่า 40 ml + ไซรัปสตรอว์เบอร์รี่ 50 ml + น้ำหวาน/น้ำเชื่อม 40 ml ปั่นกับน้ำแข็งให้เนียน' || chr(10) || '2. ใส่ปีโป้ 2 ชิ้น กดปั่นสั้นๆ 2 ครั้ง แล้วเทเสิร์ฟ'),
    ('CT-SM-10F', 'M 150 ปีโป้', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE', 'L', 'FRAPPE', (35)::numeric, true, NULL::text, ARRAY['M150ปีโป้', 'น้ำ M150 ปั่นปีโป้', 'เอ็มร้อยปีโป้']::text[], ARRAY['M 150 ปีโป้', 'M150', 'ปีโป้', 'ปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 38):' || chr(10) || '1. เท M-150 1 ขวด + น้ำหวานสูตรชาทร (CS) 50 ml + เกลือปลายช้อนชา ปั่นกับน้ำแข็งให้เนียนก่อน' || chr(10) || '2. ใส่ปีโป้ 2 ชิ้น กดปั่นสั้นๆ 2 ครั้ง แล้วเทเสิร์ฟ'),
    ('CT-EX-01I', 'ชานมไต้หวัน', '1. ชาไทย & ชาต้นตำรับ', 'CT_SIGNATURE_TEA', 'L', 'ICE', (35)::numeric, false, 'สูตรมาตรฐานในคู่มือชาทร (ยังไม่ได้แสดงบนป้ายเมนูหน้าร้านปัจจุบัน — กดเปิดขายและปรับราคาได้ทันที)', ARRAY['ชานม']::text[], ARRAY['ชานม', 'ชานมไต้หวัน']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 7):' || chr(10) || '1. เบสชานม (MT) 100 ml + ครีมเทียม 1 ช้อน (10g) คนละลาย' || chr(10) || '2. เติมนมข้นหวาน 50 ml (หวานน้อย 40 / หวานมาก 60) + นมข้นจืด 30 ml เทใส่น้ำแข็ง'),
    ('CT-EX-02I', 'มอคค่าเย็น (สูตรโบราณ)', '3. กาแฟสด & กาแฟโบราณ', 'CT_COFFEE', 'L', 'ICE', (35)::numeric, false, 'สูตรมาตรฐานในคู่มือชาทร (ยังไม่ได้แสดงบนป้ายเมนูหน้าร้านปัจจุบัน — กดเปิดขายและปรับราคาได้ทันที)', ARRAY['มอคค่าเย็น']::text[], ARRAY['มอคค่า']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 20):' || chr(10) || '1. ผงกาแฟดำ 2 ช้อนชา (10g) + ผงโกโก้ 2 ช้อนชา (15g) ละลายในน้ำร้อน 80 ml' || chr(10) || '2. เติมครีมเทียม 2 ช้อนชา (15g) + นมข้นหวาน 40 ml + นมข้นจืด 30 ml เทใส่น้ำแข็ง'),
    ('CT-EX-03I', 'นมสดสตรอเบอร์รี่', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'R', 'ICE', (40)::numeric, false, 'สูตรมาตรฐานในคู่มือชาทร (ยังไม่ได้แสดงบนป้ายเมนูหน้าร้านปัจจุบัน — กดเปิดขายและปรับราคาได้ทันที)', ARRAY['นมสดสตอเบอรี่']::text[], ARRAY['นมสดสตรอเบอร์รี่']::text[], 'แก้ว 16 ออนซ์ (สูตรข้อ 23):' || chr(10) || '1. ใส่ซอสสตรอว์เบอร์รี่กวน 100 กรัม ด้านล่างแก้ว ตักน้ำแข็งใส่' || chr(10) || '2. ผสมนมสดสูตรชาทร (CM) 150 ml + นมข้นจืด 30 ml รินท็อปแยกชั้น'),
    ('CT-EX-04I', 'น้ำผึ้งมะนาวโซดา', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (35)::numeric, false, 'สูตรมาตรฐานในคู่มือชาทร (ยังไม่ได้แสดงบนป้ายเมนูหน้าร้านปัจจุบัน — กดเปิดขายและปรับราคาได้ทันที)', ARRAY['น้ำผึ้งมะนาว']::text[], ARRAY['น้ำผึ้งมะนาว', 'น้ำผึ้งมะนาวโซดา']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 37):' || chr(10) || '1. ละลายน้ำผึ้งดอยคำ 2 ช้อนชา (10 ml) กับน้ำร้อน 20 ml' || chr(10) || '2. เติมน้ำหวานชาทร (CS) 50 ml + น้ำมะนาว 30 ml + น้ำเปล่าหรือโซดา 120 ml + เกลือปลายช้อนชา'),
    ('CT-EX-05F', 'แอปเปิ้ลปั่น', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE', 'L', 'FRAPPE', (40)::numeric, false, 'สูตรมาตรฐานในคู่มือชาทร (ยังไม่ได้แสดงบนป้ายเมนูหน้าร้านปัจจุบัน — กดเปิดขายและปรับราคาได้ทันที)', ARRAY['น้ำแอปเปิ้ลปั่น']::text[], ARRAY['แอปเปิ้ลปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 72): เนื้อแอปเปิ้ลสด 100 กรัม + น้ำหวานชาทร (CS) 80 ml + น้ำเปล่า 40 ml + เกลือปลายช้อนชา ปั่นกับน้ำแข็ง'),
    ('CT-EX-06F', 'เสาวรสปั่น', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE', 'L', 'FRAPPE', (40)::numeric, false, 'สูตรมาตรฐานในคู่มือชาทร (ยังไม่ได้แสดงบนป้ายเมนูหน้าร้านปัจจุบัน — กดเปิดขายและปรับราคาได้ทันที)', ARRAY['น้ำเสาวรสปั่น']::text[], ARRAY['เสาวรสปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 73): เนื้อเสาวรส 100 กรัม + น้ำหวานชาทร (CS) 80 ml + น้ำเปล่า 40 ml + เกลือครึ่งช้อนชา (2.5g) ปั่นกับน้ำแข็ง'),
    ('CT-EX-07F', 'กีวี่ปั่น', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE', 'L', 'FRAPPE', (40)::numeric, false, 'สูตรมาตรฐานในคู่มือชาทร (ยังไม่ได้แสดงบนป้ายเมนูหน้าร้านปัจจุบัน — กดเปิดขายและปรับราคาได้ทันที)', ARRAY['น้ำกีวี่ปั่น']::text[], ARRAY['กีวี่ปั่น']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 74): กีวี่สด 1 ลูก (~80g) + ไซรัปกีวี่ 20 ml + น้ำหวานชาทร (CS) 60 ml + น้ำเปล่า 40 ml + เกลือปลายช้อนชา ปั่นกับน้ำแข็ง'),
    ('CT-EX-08I', 'ชาเงาะ', '5. ชาผลไม้ & อิตาเลียนโซดา', 'CT_FRUIT_SODA', 'L', 'ICE', (40)::numeric, false, 'สูตรมาตรฐานในคู่มือชาทร (ยังไม่ได้แสดงบนป้ายเมนูหน้าร้านปัจจุบัน — กดเปิดขายและปรับราคาได้ทันที)', ARRAY['ชาไทยเงาะ']::text[], ARRAY['ชาเงาะ']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 76):' || chr(10) || '1. ชั้นล่าง: น้ำเงาะในกระป๋อง 70 ml + น้ำหวานชาทร (CS) 20 ml + เกลือปลายช้อนชา ตักน้ำแข็งใส่' || chr(10) || '2. ชั้นบน: เบสชาไทย (BT) 30 ml + น้ำเปล่า 30 ml รินท็อป ตกแต่งเนื้อเงาะ 4 ลูก (~120g)'),
    ('CT-EX-09F', 'นมสดปั่นบิสคอฟ', '6. เมนูปั่น & สมูทตี้', 'CT_FRAPPE_SMOOTHIE', 'L', 'FRAPPE', (45)::numeric, false, 'สูตรมาตรฐานในคู่มือชาทร (ยังไม่ได้แสดงบนป้ายเมนูหน้าร้านปัจจุบัน — กดเปิดขายและปรับราคาได้ทันที)', ARRAY['นมสดปั่นบิทคอฟ']::text[], ARRAY['นมสดปั่นบิสคอฟ', 'บิสคอฟ']::text[], 'แก้ว 22 ออนซ์ (สูตรข้อ 77): นมสดสูตรชาทร (CM) 180 ml + นมข้นจืด 50 ml + นมข้นหวาน 40 ml + สเปรดบิสคอฟ/เนยถั่ว 1 ช้อนพูน (20g) ปั่นกับน้ำแข็งจนเนียนสมูท'),
    ('CT-PB-01I', 'ชาเย็น (ถุงกระดาษ)', '1. ชาไทย & ชาต้นตำรับ', 'CT_SIGNATURE_TEA', 'SINGLE', 'ICE', (35)::numeric, false, 'สูตรมาตรฐานในคู่มือชาทร (ยังไม่ได้แสดงบนป้ายเมนูหน้าร้านปัจจุบัน — กดเปิดขายและปรับราคาได้ทันที)', ARRAY['ชาไทยถุงกระดาษ']::text[], ARRAY['ชาเย็นถุงกระดาษ']::text[], 'สูตรถุงกระดาษ (ข้อ 67): เบสชาไทย (BT) 160 ml + ครีมเทียม 2 ช้อน (20g) + น้ำตาลทราย 2 ช้อน (20g) + นมข้นหวาน 60 ml + นมข้นจืด 40 ml'),
    ('CT-PB-02I', 'ชาเขียว (ถุงกระดาษ)', '2. ชาเขียว & มัทฉะ', 'CT_GREEN_MATCHA', 'SINGLE', 'ICE', (35)::numeric, false, 'สูตรมาตรฐานในคู่มือชาทร (ยังไม่ได้แสดงบนป้ายเมนูหน้าร้านปัจจุบัน — กดเปิดขายและปรับราคาได้ทันที)', ARRAY['ชาเขียวถุงกระดาษ']::text[], ARRAY['ชาเขียวถุงกระดาษ']::text[], 'สูตรถุงกระดาษ (ข้อ 68): ผงชาเขียว 30g สกัดน้ำชา 150 ml + ครีมเทียม 2 ช้อน (20g) + น้ำตาลทราย 2 ช้อน (20g) + นมข้นหวาน 60 ml + นมข้นจืด 40 ml'),
    ('CT-PB-03I', 'โกโก้ (ถุงกระดาษ)', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'SINGLE', 'ICE', (35)::numeric, false, 'สูตรมาตรฐานในคู่มือชาทร (ยังไม่ได้แสดงบนป้ายเมนูหน้าร้านปัจจุบัน — กดเปิดขายและปรับราคาได้ทันที)', ARRAY['โกโก้ถุงกระดาษ']::text[], ARRAY['โกโก้ถุงกระดาษ']::text[], 'สูตรถุงกระดาษ (ข้อ 69): ผงโกโก้ 4 ช้อนพูน (45g) + น้ำร้อน 100 ml + ครีมเทียม 2 ช้อน (20g) + น้ำตาล 3 ช้อน (30g) + นมข้นหวาน 60 ml + นมข้นจืด 40 ml'),
    ('CT-PB-04I', 'โอวัลติน (ถุงกระดาษ)', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'SINGLE', 'ICE', (35)::numeric, false, 'สูตรมาตรฐานในคู่มือชาทร (ยังไม่ได้แสดงบนป้ายเมนูหน้าร้านปัจจุบัน — กดเปิดขายและปรับราคาได้ทันที)', ARRAY['โอวัลตินถุงกระดาษ']::text[], ARRAY['โอวัลตินถุงกระดาษ']::text[], 'สูตรถุงกระดาษ (ข้อ 70): ผงโอวัลติน 4 ช้อนพูน (45g) + ผงโกโก้ครึ่งช้อน (5g) + น้ำร้อน 100 ml + ครีมเทียม 2 ช้อน (20g) + น้ำตาล 2 ช้อน (20g) + นมข้นหวาน 60 ml + นมข้นจืด 40 ml'),
    ('CT-PB-05I', 'เผือกหอม (ถุงกระดาษ)', '4. นมสด โกโก้ & ช็อกโกแลต', 'CT_MILK_COCOA', 'SINGLE', 'ICE', (35)::numeric, false, 'สูตรมาตรฐานในคู่มือชาทร (ยังไม่ได้แสดงบนป้ายเมนูหน้าร้านปัจจุบัน — กดเปิดขายและปรับราคาได้ทันที)', ARRAY['นมเผือกถุงกระดาษ']::text[], ARRAY['เผือกถุงกระดาษ']::text[], 'สูตรถุงกระดาษ (ข้อ 71): ผงเผือก 4 ช้อนพูน (45g) + น้ำร้อน 100 ml + ครีมเทียม 2 ช้อน (20g) + น้ำตาล 2 ช้อน (20g) + นมข้นหวาน 60 ml + นมข้นจืด 40 ml')
),
existing_menus AS (
  SELECT DISTINCT ON (menu_code) id, menu_code
  FROM fnb.menus
  WHERE brand_code = 'CHATORN'
  ORDER BY menu_code, created_at ASC
),
updated_menus AS (
  UPDATE fnb.menus t
  SET menu_name_th = s.menu_name_th,
      menu_category = s.menu_category,
      pos_cat_code = s.pos_cat_code,
      cup_size = s.cup_size,
      temperature = s.temperature,
      retail_price = s.retail_price,
      is_active = s.is_active,
      archive_reason = s.archive_reason,
      is_bom_pending = false,
      bom_approval_status = 'APPROVED',
      pos_aliases = s.pos_aliases,
      line_search_keywords = s.line_search_keywords,
      brewing_steps_th = s.brewing_steps_th,
      updated_at = now()
  FROM menu_src s
  JOIN existing_menus em ON em.menu_code = s.menu_code
  WHERE t.id = em.id
  RETURNING t.menu_code
)
INSERT INTO fnb.menus (
  brand_code, menu_code, menu_name_th, menu_category, pos_cat_code,
  cup_size, temperature, retail_price, is_active, archive_reason,
  is_bom_pending, bom_approval_status, pos_aliases, line_search_keywords, brewing_steps_th
)
SELECT
  'CHATORN', s.menu_code, s.menu_name_th, s.menu_category, s.pos_cat_code,
  s.cup_size, s.temperature, s.retail_price, s.is_active, s.archive_reason,
  false, 'APPROVED', s.pos_aliases, s.line_search_keywords, s.brewing_steps_th
FROM menu_src s
WHERE NOT EXISTS (
  SELECT 1 FROM fnb.menus ex WHERE ex.brand_code = 'CHATORN' AND ex.menu_code = s.menu_code
);

-- 4B. Refresh Non-Customized Menu BOM Lines & Insert 895 Multi-Level BOM Lines
DELETE FROM fnb.menu_bom_lines bl
USING fnb.menus m
WHERE bl.menu_id = m.id
  AND m.brand_code = 'CHATORN'
  AND bl.is_user_customized = false
  AND m.menu_code IN ('CT-TEA-01I', 'CT-TEA-01F', 'CT-TEA-02I', 'CT-TEA-02F', 'CT-TEA-03I', 'CT-TEA-03F', 'CT-TEA-04I', 'CT-TEA-04F', 'CT-TEA-05I', 'CT-TEA-05F', 'CT-GM-01I', 'CT-GM-01F', 'CT-GM-02I', 'CT-GM-02F', 'CT-GM-03I', 'CT-GM-03F', 'CT-GM-04I', 'CT-GM-05I', 'CT-GM-06I', 'CT-GM-07I', 'CT-GM-08I', 'CT-GM-09I', 'CT-GM-10I', 'CT-CF-01I', 'CT-CF-02I', 'CT-CF-02F', 'CT-CF-03I', 'CT-CF-03F', 'CT-CF-04I', 'CT-CF-04F', 'CT-CF-05I', 'CT-CF-06I', 'CT-CF-07I', 'CT-CF-07F', 'CT-CF-08I', 'CT-CF-08F', 'CT-MK-01I', 'CT-MK-01F', 'CT-MK-02I', 'CT-MK-03I', 'CT-MK-03F', 'CT-MK-04I', 'CT-MK-04F', 'CT-MK-05I', 'CT-MK-05F', 'CT-MK-06I', 'CT-MK-06F', 'CT-MK-07I', 'CT-MK-07F', 'CT-MK-08I', 'CT-MK-08F', 'CT-BM-01I', 'CT-BM-01F', 'CT-BM-02I', 'CT-BM-02F', 'CT-BM-03I', 'CT-BM-03F', 'CT-BM-04F', 'CT-BM-05F', 'CT-BM-06F', 'CT-BM-07F', 'CT-SD-01I', 'CT-SD-01F', 'CT-SD-02I', 'CT-SD-02F', 'CT-SD-03I', 'CT-SD-03F', 'CT-SD-04I', 'CT-SD-04F', 'CT-SD-05I', 'CT-SD-05F', 'CT-SD-06I', 'CT-SD-06F', 'CT-SD-07I', 'CT-SD-07F', 'CT-SD-08I', 'CT-SD-08F', 'CT-SD-09I', 'CT-SD-09F', 'CT-SD-10I', 'CT-SD-10F', 'CT-SD-11I', 'CT-SD-11F', 'CT-SD-12I', 'CT-SD-12F', 'CT-SD-13I', 'CT-SD-13F', 'CT-SD-14I', 'CT-SD-14F', 'CT-SD-15I', 'CT-SD-15F', 'CT-SD-16I', 'CT-SD-16F', 'CT-SD-17I', 'CT-SD-17F', 'CT-SD-18I', 'CT-SD-18F', 'CT-SD-19I', 'CT-SD-19F', 'CT-SM-01F', 'CT-SM-02I', 'CT-SM-02F', 'CT-SM-03F', 'CT-SM-04F', 'CT-SM-05F', 'CT-SM-06F', 'CT-SM-07F', 'CT-SM-08F', 'CT-SM-09F', 'CT-SM-10F', 'CT-EX-01I', 'CT-EX-02I', 'CT-EX-03I', 'CT-EX-04I', 'CT-EX-05F', 'CT-EX-06F', 'CT-EX-07F', 'CT-EX-08I', 'CT-EX-09F', 'CT-PB-01I', 'CT-PB-02I', 'CT-PB-03I', 'CT-PB-04I', 'CT-PB-05I');

WITH bom_src (
  menu_code, component_type, item_short_code, prep_base_code, utility_code,
  usage_qty, usage_uom, line_tolerance_pct, is_packaging, is_user_customized, sort_order
) AS (
  VALUES
    ('CT-TEA-01I', 'PREP_BASE', NULL::varchar, 'BT', NULL::varchar, (120)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-TEA-01I', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 20),
    ('CT-TEA-01I', 'RAW_ITEM', 'SUGAR', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 30), ('CT-TEA-01I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-TEA-01I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-TEA-01I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-TEA-01I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-TEA-01I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-TEA-01F', 'PREP_BASE', NULL::varchar, 'BT', NULL::varchar, (120)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-TEA-01F', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 20),
    ('CT-TEA-01F', 'RAW_ITEM', 'SUGAR', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 30), ('CT-TEA-01F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-TEA-01F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-TEA-01F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-TEA-01F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-TEA-01F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-TEA-02I', 'PREP_BASE', NULL::varchar, 'BT', NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-TEA-02I', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (100)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-TEA-02I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-TEA-02I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-TEA-02I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-TEA-02I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-TEA-02F', 'PREP_BASE', NULL::varchar, 'BT', NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-TEA-02F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (100)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-TEA-02F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-TEA-02F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-TEA-02F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-TEA-02F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-TEA-03I', 'PREP_BASE', NULL::varchar, 'BT', NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-TEA-03I', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (100)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-TEA-03I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-TEA-03I', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-TEA-03I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 50), ('CT-TEA-03I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-TEA-03I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-TEA-03I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-TEA-03F', 'PREP_BASE', NULL::varchar, 'BT', NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-TEA-03F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (100)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-TEA-03F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (70)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-TEA-03F', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-TEA-03F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 50), ('CT-TEA-03F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-TEA-03F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-TEA-03F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-TEA-04I', 'PREP_BASE', NULL::varchar, 'BT', NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-TEA-04I', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (50)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-TEA-04I', 'RAW_ITEM', 'ORANGE-B', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 30), ('CT-TEA-04I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-TEA-04I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-TEA-04I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-TEA-04F', 'PREP_BASE', NULL::varchar, 'BT', NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-TEA-04F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (50)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-TEA-04F', 'RAW_ITEM', 'ORANGE-B', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 30), ('CT-TEA-04F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-TEA-04F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-TEA-04F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-TEA-04F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-TEA-05I', 'PREP_BASE', NULL::varchar, 'BT', NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-TEA-05I', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (100)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-TEA-05I', 'RAW_ITEM', 'PLUM-PC', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 30),
    ('CT-TEA-05I', 'RAW_ITEM', 'PLUM-J', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-TEA-05I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-TEA-05I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-TEA-05I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-TEA-05F', 'PREP_BASE', NULL::varchar, 'BT', NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-TEA-05F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (100)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-TEA-05F', 'RAW_ITEM', 'PLUM-PC', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 30), ('CT-TEA-05F', 'RAW_ITEM', 'PLUM-J', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-TEA-05F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-TEA-05F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-TEA-05F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-TEA-05F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-GM-01I', 'RAW_ITEM', 'JT-LEAF', NULL::varchar, NULL::varchar, (19)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-GM-01I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (100)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-GM-01I', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 30), ('CT-GM-01I', 'RAW_ITEM', 'SUGAR', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-GM-01I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-GM-01I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 60),
    ('CT-GM-01I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-GM-01I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-GM-01I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90), ('CT-GM-01F', 'RAW_ITEM', 'JT-LEAF', NULL::varchar, NULL::varchar, (19)::numeric, 'g', (5)::numeric, false, false, 10),
    ('CT-GM-01F', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (100)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-GM-01F', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 30),
    ('CT-GM-01F', 'RAW_ITEM', 'SUGAR', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 40), ('CT-GM-01F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 50),
    ('CT-GM-01F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 60), ('CT-GM-01F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-GM-01F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-GM-01F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90),
    ('CT-GM-02I', 'RAW_ITEM', 'JT-LEAF', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-GM-02I', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (150)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-GM-02I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-GM-02I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-GM-02I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-GM-02I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-GM-02F', 'RAW_ITEM', 'JT-LEAF', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-GM-02F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (150)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-GM-02F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-GM-02F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-GM-02F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-GM-02F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-GM-03I', 'RAW_ITEM', 'JT-LEAF', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-GM-03I', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (150)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-GM-03I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-GM-03I', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-GM-03I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 50), ('CT-GM-03I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-GM-03I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-GM-03I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-GM-03F', 'RAW_ITEM', 'JT-LEAF', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-GM-03F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (150)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-GM-03F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (70)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-GM-03F', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-GM-03F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 50), ('CT-GM-03F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-GM-03F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-GM-03F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-GM-04I', 'RAW_ITEM', 'MP', NULL::varchar, NULL::varchar, (3)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-GM-04I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (60)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-GM-04I', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (100)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-GM-04I', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-GM-04I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-GM-04I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-GM-05I', 'RAW_ITEM', 'MP', NULL::varchar, NULL::varchar, (5)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-GM-05I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (60)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-GM-05I', 'RAW_ITEM', 'COCO-W', NULL::varchar, NULL::varchar, (140)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-GM-05I', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-GM-05I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-GM-05I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-GM-06I', 'RAW_ITEM', 'MP', NULL::varchar, NULL::varchar, (5)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-GM-06I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (60)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-GM-06I', 'RAW_ITEM', 'MK', NULL::varchar, NULL::varchar, (80)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-GM-06I', 'RAW_ITEM', 'MITR-SYR', NULL::varchar, NULL::varchar, (10)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-GM-06I', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-GM-06I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-GM-06I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-GM-07I', 'RAW_ITEM', 'MP', NULL::varchar, NULL::varchar, (5)::numeric, 'g', (5)::numeric, false, false, 10),
    ('CT-GM-07I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (60)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-GM-07I', 'RAW_ITEM', 'MK', NULL::varchar, NULL::varchar, (80)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-GM-07I', 'RAW_ITEM', 'PALM-SYR', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-GM-07I', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-GM-07I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-GM-07I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-GM-08I', 'RAW_ITEM', 'MP', NULL::varchar, NULL::varchar, (5)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-GM-08I', 'RAW_ITEM', 'COCO-W', NULL::varchar, NULL::varchar, (140)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-GM-08I', 'RAW_ITEM', 'MK', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-GM-08I', 'RAW_ITEM', 'WHIP-PWD', NULL::varchar, NULL::varchar, (5)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-GM-08I', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-GM-08I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-GM-08I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-GM-09I', 'RAW_ITEM', 'MP', NULL::varchar, NULL::varchar, (5)::numeric, 'g', (5)::numeric, false, false, 10),
    ('CT-GM-09I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (60)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-GM-09I', 'RAW_ITEM', 'MK', NULL::varchar, NULL::varchar, (80)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-GM-09I', 'RAW_ITEM', 'MITR-SYR', NULL::varchar, NULL::varchar, (10)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-GM-09I', 'RAW_ITEM', 'STR-JAM', NULL::varchar, NULL::varchar, (100)::numeric, 'g', (5)::numeric, false, false, 50),
    ('CT-GM-09I', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-GM-09I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-GM-09I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-GM-10I', 'RAW_ITEM', 'MP', NULL::varchar, NULL::varchar, (5)::numeric, 'g', (5)::numeric, false, false, 10),
    ('CT-GM-10I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (60)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-GM-10I', 'RAW_ITEM', 'MK', NULL::varchar, NULL::varchar, (80)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-GM-10I', 'RAW_ITEM', 'MITR-SYR', NULL::varchar, NULL::varchar, (10)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-GM-10I', 'RAW_ITEM', 'NUTELLA', NULL::varchar, NULL::varchar, (20)::numeric, 'g', (5)::numeric, false, false, 50),
    ('CT-GM-10I', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-GM-10I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-GM-10I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-CF-01I', 'RAW_ITEM', 'CF-BEAN', NULL::varchar, NULL::varchar, (19)::numeric, 'g', (5)::numeric, false, false, 10),
    ('CT-CF-01I', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (160)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-CF-01I', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 30),
    ('CT-CF-01I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40), ('CT-CF-01I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-CF-02I', 'RAW_ITEM', 'CF-BEAN', NULL::varchar, NULL::varchar, (19)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-CF-02I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (60)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-CF-02I', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 30), ('CT-CF-02I', 'RAW_ITEM', 'MK', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-CF-02I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-CF-02I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 60),
    ('CT-CF-02I', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-CF-02I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-CF-02I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90), ('CT-CF-02F', 'RAW_ITEM', 'CF-BEAN', NULL::varchar, NULL::varchar, (19)::numeric, 'g', (5)::numeric, false, false, 10),
    ('CT-CF-02F', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (60)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-CF-02F', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 30),
    ('CT-CF-02F', 'RAW_ITEM', 'MK', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-CF-02F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 50),
    ('CT-CF-02F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 60), ('CT-CF-02F', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-CF-02F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-CF-02F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90),
    ('CT-CF-03I', 'RAW_ITEM', 'CF-BEAN', NULL::varchar, NULL::varchar, (19)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-CF-03I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (60)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-CF-03I', 'RAW_ITEM', 'MK', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-CF-03I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-CF-03I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-CF-03I', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-CF-03I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-CF-03I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-CF-03F', 'RAW_ITEM', 'CF-BEAN', NULL::varchar, NULL::varchar, (19)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-CF-03F', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (60)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-CF-03F', 'RAW_ITEM', 'MK', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-CF-03F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-CF-03F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-CF-03F', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-CF-03F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-CF-03F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-CF-04I', 'RAW_ITEM', 'CF-BEAN', NULL::varchar, NULL::varchar, (19)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-CF-04I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (60)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-CF-04I', 'RAW_ITEM', 'MK', NULL::varchar, NULL::varchar, (90)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-CF-04I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-CF-04I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-CF-04I', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-CF-04I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-CF-04I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-CF-04F', 'RAW_ITEM', 'CF-BEAN', NULL::varchar, NULL::varchar, (19)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-CF-04F', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (60)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-CF-04F', 'RAW_ITEM', 'MK', NULL::varchar, NULL::varchar, (90)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-CF-04F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-CF-04F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-CF-04F', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-CF-04F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-CF-04F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-CF-05I', 'RAW_ITEM', 'CF-BEAN', NULL::varchar, NULL::varchar, (19)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-CF-05I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (60)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-CF-05I', 'RAW_ITEM', 'ORANGE-B', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 30), ('CT-CF-05I', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-CF-05I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-CF-05I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-CF-06I', 'RAW_ITEM', 'CF-BEAN', NULL::varchar, NULL::varchar, (19)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-CF-06I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-CF-06I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-CF-06I', 'RAW_ITEM', 'HONEY', NULL::varchar, NULL::varchar, (10)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-CF-06I', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-CF-06I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 60),
    ('CT-CF-06I', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-CF-06I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-CF-06I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90), ('CT-CF-07I', 'RAW_ITEM', 'CF-SACHET', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 10),
    ('CT-CF-07I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (70)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-CF-07I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-CF-07I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-CF-07I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-CF-07I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-CF-07I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-CF-07F', 'RAW_ITEM', 'CF-SACHET', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 10), ('CT-CF-07F', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (70)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-CF-07F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-CF-07F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-CF-07F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-CF-07F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-CF-07F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-CF-08I', 'RAW_ITEM', 'CF-TRAD', NULL::varchar, NULL::varchar, (25)::numeric, 'g', (5)::numeric, false, false, 10),
    ('CT-CF-08I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (200)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-CF-08I', 'RAW_ITEM', 'SUGAR', NULL::varchar, NULL::varchar, (25)::numeric, 'g', (5)::numeric, false, false, 30),
    ('CT-CF-08I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40), ('CT-CF-08I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-CF-08I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-CF-08F', 'RAW_ITEM', 'CF-TRAD', NULL::varchar, NULL::varchar, (25)::numeric, 'g', (5)::numeric, false, false, 10),
    ('CT-CF-08F', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (200)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-CF-08F', 'RAW_ITEM', 'SUGAR', NULL::varchar, NULL::varchar, (25)::numeric, 'g', (5)::numeric, false, false, 30),
    ('CT-CF-08F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-CF-08F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-CF-08F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-CF-08F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-MK-01I', 'RAW_ITEM', 'COCOA', NULL::varchar, NULL::varchar, (30)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-MK-01I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (70)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-MK-01I', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (15)::numeric, 'g', (5)::numeric, false, false, 30), ('CT-MK-01I', 'RAW_ITEM', 'SUGAR', NULL::varchar, NULL::varchar, (15)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-MK-01I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-MK-01I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 60),
    ('CT-MK-01I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-MK-01I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-MK-01I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90), ('CT-MK-01F', 'RAW_ITEM', 'COCOA', NULL::varchar, NULL::varchar, (30)::numeric, 'g', (5)::numeric, false, false, 10),
    ('CT-MK-01F', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (70)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-MK-01F', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (15)::numeric, 'g', (5)::numeric, false, false, 30),
    ('CT-MK-01F', 'RAW_ITEM', 'SUGAR', NULL::varchar, NULL::varchar, (15)::numeric, 'g', (5)::numeric, false, false, 40), ('CT-MK-01F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 50),
    ('CT-MK-01F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 60), ('CT-MK-01F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-MK-01F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-MK-01F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90),
    ('CT-MK-02I', 'PREP_BASE', NULL::varchar, 'CM', NULL::varchar, (100)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-MK-02I', 'RAW_ITEM', 'SYR-MINT', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-MK-02I', 'RAW_ITEM', 'COCOA', NULL::varchar, NULL::varchar, (20)::numeric, 'g', (5)::numeric, false, false, 30), ('CT-MK-02I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (40)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-MK-02I', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-MK-02I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-MK-02I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-MK-03I', 'RAW_ITEM', 'OVALTINE', NULL::varchar, NULL::varchar, (30)::numeric, 'g', (5)::numeric, false, false, 10),
    ('CT-MK-03I', 'RAW_ITEM', 'COCOA', NULL::varchar, NULL::varchar, (5)::numeric, 'g', (5)::numeric, false, false, 20), ('CT-MK-03I', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (15)::numeric, 'g', (5)::numeric, false, false, 30),
    ('CT-MK-03I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (70)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-MK-03I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 50),
    ('CT-MK-03I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 60), ('CT-MK-03I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-MK-03I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-MK-03I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90),
    ('CT-MK-03F', 'RAW_ITEM', 'OVALTINE', NULL::varchar, NULL::varchar, (30)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-MK-03F', 'RAW_ITEM', 'COCOA', NULL::varchar, NULL::varchar, (5)::numeric, 'g', (5)::numeric, false, false, 20),
    ('CT-MK-03F', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (15)::numeric, 'g', (5)::numeric, false, false, 30), ('CT-MK-03F', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (70)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-MK-03F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-MK-03F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 60),
    ('CT-MK-03F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-MK-03F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-MK-03F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90), ('CT-MK-04I', 'RAW_ITEM', 'TARO', NULL::varchar, NULL::varchar, (30)::numeric, 'g', (5)::numeric, false, false, 10),
    ('CT-MK-04I', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (15)::numeric, 'g', (5)::numeric, false, false, 20), ('CT-MK-04I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (70)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-MK-04I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-MK-04I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 50),
    ('CT-MK-04I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-MK-04I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-MK-04I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-MK-04F', 'RAW_ITEM', 'TARO', NULL::varchar, NULL::varchar, (30)::numeric, 'g', (5)::numeric, false, false, 10),
    ('CT-MK-04F', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (15)::numeric, 'g', (5)::numeric, false, false, 20), ('CT-MK-04F', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (70)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-MK-04F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-MK-04F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 50),
    ('CT-MK-04F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-MK-04F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-MK-04F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-MK-05I', 'PREP_BASE', NULL::varchar, 'CM', NULL::varchar, (180)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-MK-05I', 'RAW_ITEM', 'HB-RED', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-MK-05I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-MK-05I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40), ('CT-MK-05I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-MK-05I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-MK-05F', 'PREP_BASE', NULL::varchar, 'CM', NULL::varchar, (180)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-MK-05F', 'RAW_ITEM', 'HB-RED', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-MK-05F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-MK-05F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-MK-05F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-MK-05F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-MK-05F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-MK-06I', 'PREP_BASE', NULL::varchar, 'CM', NULL::varchar, (180)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-MK-06I', 'RAW_ITEM', 'HB-GRN', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-MK-06I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-MK-06I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-MK-06I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-MK-06I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-MK-06F', 'PREP_BASE', NULL::varchar, 'CM', NULL::varchar, (180)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-MK-06F', 'RAW_ITEM', 'HB-GRN', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-MK-06F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-MK-06F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-MK-06F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-MK-06F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-MK-06F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-MK-07I', 'PREP_BASE', NULL::varchar, 'CM', NULL::varchar, (180)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-MK-07I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-MK-07I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 30),
    ('CT-MK-07I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40), ('CT-MK-07I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-MK-07F', 'PREP_BASE', NULL::varchar, 'CM', NULL::varchar, (180)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-MK-07F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-MK-07F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-MK-07F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-MK-07F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-MK-07F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-MK-08I', 'PREP_BASE', NULL::varchar, 'CM', NULL::varchar, (180)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-MK-08I', 'RAW_ITEM', 'SYR-CAR', NULL::varchar, NULL::varchar, (35)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-MK-08I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-MK-08I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-MK-08I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-MK-08I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-MK-08F', 'PREP_BASE', NULL::varchar, 'CM', NULL::varchar, (180)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-MK-08F', 'RAW_ITEM', 'SYR-CAR', NULL::varchar, NULL::varchar, (35)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-MK-08F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-MK-08F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-MK-08F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-MK-08F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-MK-08F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-BM-01I', 'RAW_ITEM', 'BEAR-MK', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 10),
    ('CT-BM-01I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-BM-01I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-BM-01I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40), ('CT-BM-01I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-BM-01I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-BM-01F', 'RAW_ITEM', 'BEAR-MK', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 10),
    ('CT-BM-01F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-BM-01F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-BM-01F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40), ('CT-BM-01F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-BM-01F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-BM-02I', 'RAW_ITEM', 'BEAR-MK', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 10),
    ('CT-BM-02I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-BM-02I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-BM-02I', 'RAW_ITEM', 'SYR-CAR', NULL::varchar, NULL::varchar, (35)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-BM-02I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-BM-02I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-BM-02I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-BM-02F', 'RAW_ITEM', 'BEAR-MK', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 10), ('CT-BM-02F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-BM-02F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-BM-02F', 'RAW_ITEM', 'SYR-CAR', NULL::varchar, NULL::varchar, (35)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-BM-02F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-BM-02F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-BM-02F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-BM-03I', 'RAW_ITEM', 'BEAR-MK', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 10),
    ('CT-BM-03I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-BM-03I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-BM-03I', 'RAW_ITEM', 'COCOA', NULL::varchar, NULL::varchar, (15)::numeric, 'g', (5)::numeric, false, false, 40), ('CT-BM-03I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (40)::numeric, 'ml', (5)::numeric, false, false, 50),
    ('CT-BM-03I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-BM-03I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-BM-03I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-BM-03F', 'RAW_ITEM', 'BEAR-MK', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 10),
    ('CT-BM-03F', 'RAW_ITEM', 'COCOA', NULL::varchar, NULL::varchar, (30)::numeric, 'g', (5)::numeric, false, false, 20), ('CT-BM-03F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-BM-03F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-BM-03F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-BM-03F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-BM-03F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-BM-04F', 'RAW_ITEM', 'BEAR-MK', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 10), ('CT-BM-04F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-BM-04F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-BM-04F', 'RAW_ITEM', 'STR-JAM', NULL::varchar, NULL::varchar, (50)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-BM-04F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-BM-04F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-BM-04F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-BM-05F', 'RAW_ITEM', 'BEAR-MK', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 10),
    ('CT-BM-05F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-BM-05F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-BM-05F', 'RAW_ITEM', 'PEPO', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 40), ('CT-BM-05F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-BM-05F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-BM-05F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-BM-06F', 'RAW_ITEM', 'BEAR-MK', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 10), ('CT-BM-06F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-BM-06F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-BM-06F', 'RAW_ITEM', 'OREO-PK', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 40),
    ('CT-BM-06F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-BM-06F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-BM-06F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-BM-07F', 'RAW_ITEM', 'BEAR-MK', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 10),
    ('CT-BM-07F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-BM-07F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-BM-07F', 'RAW_ITEM', 'OVALTINE', NULL::varchar, NULL::varchar, (20)::numeric, 'g', (5)::numeric, false, false, 40), ('CT-BM-07F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-BM-07F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-BM-07F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SD-01I', 'RAW_ITEM', 'SYR-STR', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-SD-01I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (150)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-01I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 30), ('CT-SD-01I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-SD-01I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SD-01I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-01F', 'RAW_ITEM', 'SYR-STR', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-SD-01F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-01F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SD-01F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-SD-01F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SD-01F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-01F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SD-02I', 'RAW_ITEM', 'SYR-LYC', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SD-02I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (150)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-02I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 30),
    ('CT-SD-02I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40), ('CT-SD-02I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SD-02I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SD-02F', 'RAW_ITEM', 'SYR-LYC', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SD-02F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-02F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SD-02F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40), ('CT-SD-02F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SD-02F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SD-02F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SD-03I', 'RAW_ITEM', 'SYR-BLU', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-SD-03I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (150)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-03I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 30), ('CT-SD-03I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-SD-03I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SD-03I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-03F', 'RAW_ITEM', 'SYR-BLU', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-SD-03F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-03F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SD-03F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-SD-03F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SD-03F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-03F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SD-04I', 'RAW_ITEM', 'SYR-GRP', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SD-04I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (150)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-04I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 30),
    ('CT-SD-04I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40), ('CT-SD-04I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SD-04I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SD-04F', 'RAW_ITEM', 'SYR-GRP', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SD-04F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-04F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SD-04F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40), ('CT-SD-04F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SD-04F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SD-04F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SD-05I', 'RAW_ITEM', 'SYR-KIW', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-SD-05I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (150)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-05I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 30), ('CT-SD-05I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-SD-05I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SD-05I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-05F', 'RAW_ITEM', 'SYR-KIW', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-SD-05F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-05F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SD-05F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-SD-05F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SD-05F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-05F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SD-06I', 'RAW_ITEM', 'SYR-APL', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SD-06I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (150)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-06I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 30),
    ('CT-SD-06I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40), ('CT-SD-06I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SD-06I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SD-06F', 'RAW_ITEM', 'SYR-APL', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SD-06F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-06F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SD-06F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40), ('CT-SD-06F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SD-06F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SD-06F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SD-07I', 'RAW_ITEM', 'SYR-CNT', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-SD-07I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (150)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-07I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 30), ('CT-SD-07I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-SD-07I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SD-07I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-07F', 'RAW_ITEM', 'SYR-CNT', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-SD-07F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-07F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SD-07F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-SD-07F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SD-07F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-07F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SD-08I', 'RAW_ITEM', 'SYR-BHW', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SD-08I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (150)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-08I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 30),
    ('CT-SD-08I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40), ('CT-SD-08I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SD-08I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SD-08F', 'RAW_ITEM', 'SYR-BHW', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SD-08F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-08F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SD-08F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40), ('CT-SD-08F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SD-08F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SD-08F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SD-09I', 'RAW_ITEM', 'HB-RED', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-SD-09I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (150)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-09I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 30), ('CT-SD-09I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-SD-09I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SD-09F', 'RAW_ITEM', 'HB-RED', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SD-09F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-09F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SD-09F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40), ('CT-SD-09F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SD-09F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SD-10I', 'RAW_ITEM', 'HB-GRN', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SD-10I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (150)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-10I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 30),
    ('CT-SD-10I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40), ('CT-SD-10I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SD-10F', 'RAW_ITEM', 'HB-GRN', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-SD-10F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-10F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SD-10F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-SD-10F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SD-10F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-11I', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-SD-11I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-11I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (120)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SD-11I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-SD-11I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SD-11I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-11I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SD-11F', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SD-11F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (80)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-11F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SD-11F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40), ('CT-SD-11F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SD-11F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SD-11F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SD-12I', 'RAW_ITEM', 'HB-RED', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-SD-12I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (150)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-12I', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SD-12I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-SD-12I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SD-12I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-12I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SD-12F', 'RAW_ITEM', 'HB-RED', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SD-12F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-12F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SD-12F', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-SD-12F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 50),
    ('CT-SD-12F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SD-12F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SD-12F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-SD-13I', 'RAW_ITEM', 'HB-GRN', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SD-13I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (150)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-13I', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SD-13I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40), ('CT-SD-13I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SD-13I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SD-13I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SD-13F', 'RAW_ITEM', 'HB-GRN', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-SD-13F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-13F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SD-13F', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-SD-13F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 50), ('CT-SD-13F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-13F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SD-13F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-SD-14I', 'RAW_ITEM', 'PLUM-PC', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 10), ('CT-SD-14I', 'RAW_ITEM', 'PLUM-J', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-14I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (150)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SD-14I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-SD-14I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SD-14I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-14I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SD-14F', 'RAW_ITEM', 'PLUM-PC', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 10),
    ('CT-SD-14F', 'RAW_ITEM', 'PLUM-J', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-14F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (100)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SD-14F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-SD-14F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SD-14F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SD-14F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SD-15I', 'RAW_ITEM', 'PLUM-PC', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 10), ('CT-SD-15I', 'RAW_ITEM', 'PLUM-J', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-15I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (140)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SD-15I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-SD-15I', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-SD-15I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-15I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SD-15I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-SD-15F', 'RAW_ITEM', 'PLUM-PC', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 10), ('CT-SD-15F', 'RAW_ITEM', 'PLUM-J', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-15F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (100)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SD-15F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-SD-15F', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-SD-15F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-15F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SD-15F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-SD-16I', 'RAW_ITEM', 'PLUM-PC', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 10), ('CT-SD-16I', 'RAW_ITEM', 'PLUM-J', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-16I', 'RAW_ITEM', 'HB-RED', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SD-16I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (120)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-SD-16I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SD-16I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-16I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SD-16F', 'RAW_ITEM', 'PLUM-PC', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 10),
    ('CT-SD-16F', 'RAW_ITEM', 'PLUM-J', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-16F', 'RAW_ITEM', 'HB-RED', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SD-16F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-SD-16F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 50),
    ('CT-SD-16F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SD-16F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SD-16F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-SD-17I', 'RAW_ITEM', 'PLUM-PC', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 10),
    ('CT-SD-17I', 'RAW_ITEM', 'PLUM-J', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-17I', 'RAW_ITEM', 'HB-GRN', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SD-17I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (120)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-SD-17I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SD-17I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SD-17I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SD-17F', 'RAW_ITEM', 'PLUM-PC', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 10), ('CT-SD-17F', 'RAW_ITEM', 'PLUM-J', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-17F', 'RAW_ITEM', 'HB-GRN', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SD-17F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-SD-17F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-SD-17F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SD-17F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SD-17F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-SD-18I', 'RAW_ITEM', 'PLUM-PC', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 10), ('CT-SD-18I', 'RAW_ITEM', 'PLUM-J', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-18I', 'RAW_ITEM', 'HB-RED', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SD-18I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (120)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-SD-18I', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-SD-18I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 60),
    ('CT-SD-18I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SD-18I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-SD-18I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90), ('CT-SD-18F', 'RAW_ITEM', 'PLUM-PC', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 10),
    ('CT-SD-18F', 'RAW_ITEM', 'PLUM-J', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-18F', 'RAW_ITEM', 'HB-RED', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SD-18F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-SD-18F', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 50),
    ('CT-SD-18F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 60), ('CT-SD-18F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SD-18F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-SD-18F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90),
    ('CT-SD-19I', 'RAW_ITEM', 'PLUM-PC', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 10), ('CT-SD-19I', 'RAW_ITEM', 'PLUM-J', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SD-19I', 'RAW_ITEM', 'HB-GRN', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SD-19I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (120)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-SD-19I', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-SD-19I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 60),
    ('CT-SD-19I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SD-19I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-SD-19I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90), ('CT-SD-19F', 'RAW_ITEM', 'PLUM-PC', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 10),
    ('CT-SD-19F', 'RAW_ITEM', 'PLUM-J', NULL::varchar, NULL::varchar, (15)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SD-19F', 'RAW_ITEM', 'HB-GRN', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SD-19F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-SD-19F', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 50),
    ('CT-SD-19F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 60), ('CT-SD-19F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SD-19F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-SD-19F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90),
    ('CT-SM-01F', 'RAW_ITEM', 'WTR-MLN', NULL::varchar, NULL::varchar, (280)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-SM-01F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (70)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SM-01F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 30), ('CT-SM-01F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40),
    ('CT-SM-01F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SM-01F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SM-02I', 'RAW_ITEM', 'ORANGE-B', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 10), ('CT-SM-02I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SM-02I', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (10)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SM-02I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-SM-02I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SM-02I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SM-02I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SM-02F', 'RAW_ITEM', 'ORANGE-B', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 10),
    ('CT-SM-02F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SM-02F', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (10)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SM-02F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40), ('CT-SM-02F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SM-02F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SM-02F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SM-03F', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-SM-03F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (80)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SM-03F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SM-03F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-SM-03F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SM-03F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SM-03F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SM-04F', 'RAW_ITEM', 'STR-JAM', NULL::varchar, NULL::varchar, (80)::numeric, 'g', (5)::numeric, false, false, 10),
    ('CT-SM-04F', 'RAW_ITEM', 'SYR-STR', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SM-04F', 'PREP_BASE', NULL::varchar, 'CM', NULL::varchar, (100)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SM-04F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-SM-04F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 50),
    ('CT-SM-04F', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SM-04F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SM-04F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-SM-05F', 'RAW_ITEM', 'SYR-BLU', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SM-05F', 'PREP_BASE', NULL::varchar, 'CM', NULL::varchar, (120)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SM-05F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SM-05F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-SM-05F', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SM-05F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SM-05F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SM-06F', 'RAW_ITEM', 'STR-JAM', NULL::varchar, NULL::varchar, (100)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-SM-06F', 'RAW_ITEM', 'SYR-STR', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SM-06F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (30)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SM-06F', 'RAW_ITEM', 'YOGURT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'pcs', (5)::numeric, false, false, 40),
    ('CT-SM-06F', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SM-06F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SM-06F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SM-07F', 'RAW_ITEM', 'SYR-BLU', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SM-07F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SM-07F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (30)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SM-07F', 'RAW_ITEM', 'YOGURT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'pcs', (5)::numeric, false, false, 40), ('CT-SM-07F', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-SM-07F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-SM-07F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SM-08F', 'PREP_BASE', NULL::varchar, 'CM', NULL::varchar, (180)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-SM-08F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SM-08F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-SM-08F', 'RAW_ITEM', 'OREO-PK', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 40),
    ('CT-SM-08F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SM-08F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SM-08F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-SM-09F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-SM-09F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-SM-09F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (40)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-SM-09F', 'RAW_ITEM', 'SYR-STR', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-SM-09F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 50),
    ('CT-SM-09F', 'RAW_ITEM', 'PEPO', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 60), ('CT-SM-09F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-SM-09F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-SM-09F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90),
    ('CT-SM-10F', 'RAW_ITEM', 'M150', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, false, false, 10), ('CT-SM-10F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-SM-10F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 30), ('CT-SM-10F', 'RAW_ITEM', 'PEPO', NULL::varchar, NULL::varchar, (2)::numeric, 'pcs', (5)::numeric, false, false, 40),
    ('CT-SM-10F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-SM-10F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-SM-10F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-EX-01I', 'PREP_BASE', NULL::varchar, 'MT', NULL::varchar, (100)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-EX-01I', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 20), ('CT-EX-01I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-EX-01I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-EX-01I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-EX-01I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-EX-01I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-EX-02I', 'RAW_ITEM', 'CF-INST', NULL::varchar, NULL::varchar, (10)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-EX-02I', 'RAW_ITEM', 'COCOA', NULL::varchar, NULL::varchar, (15)::numeric, 'g', (5)::numeric, false, false, 20),
    ('CT-EX-02I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (80)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-EX-02I', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (15)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-EX-02I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-EX-02I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 60),
    ('CT-EX-02I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-EX-02I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-EX-02I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90), ('CT-EX-03I', 'PREP_BASE', NULL::varchar, 'CM', NULL::varchar, (150)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-EX-03I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-EX-03I', 'RAW_ITEM', 'STR-JAM', NULL::varchar, NULL::varchar, (100)::numeric, 'g', (5)::numeric, false, false, 30),
    ('CT-EX-03I', 'RAW_ITEM', 'CUP-16', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 40), ('CT-EX-03I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-EX-03I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-EX-04I', 'RAW_ITEM', 'HONEY', NULL::varchar, NULL::varchar, (10)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-EX-04I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (20)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-EX-04I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-EX-04I', 'RAW_ITEM', 'LIME-J', NULL::varchar, NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-EX-04I', 'RAW_ITEM', 'SODA', NULL::varchar, NULL::varchar, (120)::numeric, 'ml', (5)::numeric, false, false, 50),
    ('CT-EX-04I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 60), ('CT-EX-04I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-EX-04I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80), ('CT-EX-04I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90),
    ('CT-EX-05F', 'RAW_ITEM', 'FR-APL', NULL::varchar, NULL::varchar, (100)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-EX-05F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (80)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-EX-05F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (40)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-EX-05F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-EX-05F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-EX-05F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-EX-05F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-EX-06F', 'RAW_ITEM', 'FR-PAS', NULL::varchar, NULL::varchar, (100)::numeric, 'g', (5)::numeric, false, false, 10),
    ('CT-EX-06F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (80)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-EX-06F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (40)::numeric, 'ml', (5)::numeric, false, false, 30),
    ('CT-EX-06F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (2.5)::numeric, 'g', (5)::numeric, false, false, 40), ('CT-EX-06F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50),
    ('CT-EX-06F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-EX-06F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-EX-07F', 'RAW_ITEM', 'FR-KIW', NULL::varchar, NULL::varchar, (80)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-EX-07F', 'RAW_ITEM', 'SYR-KIW', NULL::varchar, NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-EX-07F', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-EX-07F', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (40)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-EX-07F', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 50), ('CT-EX-07F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-EX-07F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-EX-07F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-EX-08I', 'RAW_ITEM', 'RAMB-CAN', NULL::varchar, NULL::varchar, (190)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-EX-08I', 'PREP_BASE', NULL::varchar, 'CS', NULL::varchar, (20)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-EX-08I', 'PREP_BASE', NULL::varchar, 'BT', NULL::varchar, (30)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-EX-08I', 'UTILITY', NULL::varchar, NULL::varchar, 'WATER', (30)::numeric, 'ml', (5)::numeric, false, false, 40),
    ('CT-EX-08I', 'RAW_ITEM', 'SALT', NULL::varchar, NULL::varchar, (0.5)::numeric, 'g', (5)::numeric, false, false, 50), ('CT-EX-08I', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-EX-08I', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-EX-08I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-EX-09F', 'PREP_BASE', NULL::varchar, 'CM', NULL::varchar, (180)::numeric, 'ml', (5)::numeric, false, false, 10), ('CT-EX-09F', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (50)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-EX-09F', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-EX-09F', 'RAW_ITEM', 'BISCOFF', NULL::varchar, NULL::varchar, (20)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-EX-09F', 'RAW_ITEM', 'CUP-22', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 50), ('CT-EX-09F', 'RAW_ITEM', 'LID-95', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60),
    ('CT-EX-09F', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-PB-01I', 'PREP_BASE', NULL::varchar, 'BT', NULL::varchar, (160)::numeric, 'ml', (5)::numeric, false, false, 10),
    ('CT-PB-01I', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (20)::numeric, 'g', (5)::numeric, false, false, 20), ('CT-PB-01I', 'RAW_ITEM', 'SUGAR', NULL::varchar, NULL::varchar, (20)::numeric, 'g', (5)::numeric, false, false, 30),
    ('CT-PB-01I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 40), ('CT-PB-01I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 50),
    ('CT-PB-01I', 'RAW_ITEM', 'PBAG-SET', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 60), ('CT-PB-01I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-PB-02I', 'RAW_ITEM', 'JT-LEAF', NULL::varchar, NULL::varchar, (30)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-PB-02I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (150)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-PB-02I', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (20)::numeric, 'g', (5)::numeric, false, false, 30), ('CT-PB-02I', 'RAW_ITEM', 'SUGAR', NULL::varchar, NULL::varchar, (20)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-PB-02I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-PB-02I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 60),
    ('CT-PB-02I', 'RAW_ITEM', 'PBAG-SET', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-PB-02I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-PB-03I', 'RAW_ITEM', 'COCOA', NULL::varchar, NULL::varchar, (45)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-PB-03I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (100)::numeric, 'ml', (5)::numeric, false, false, 20),
    ('CT-PB-03I', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (20)::numeric, 'g', (5)::numeric, false, false, 30), ('CT-PB-03I', 'RAW_ITEM', 'SUGAR', NULL::varchar, NULL::varchar, (30)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-PB-03I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 50), ('CT-PB-03I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 60),
    ('CT-PB-03I', 'RAW_ITEM', 'PBAG-SET', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70), ('CT-PB-03I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-PB-04I', 'RAW_ITEM', 'OVALTINE', NULL::varchar, NULL::varchar, (45)::numeric, 'g', (5)::numeric, false, false, 10), ('CT-PB-04I', 'RAW_ITEM', 'COCOA', NULL::varchar, NULL::varchar, (5)::numeric, 'g', (5)::numeric, false, false, 20),
    ('CT-PB-04I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (100)::numeric, 'ml', (5)::numeric, false, false, 30), ('CT-PB-04I', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (20)::numeric, 'g', (5)::numeric, false, false, 40),
    ('CT-PB-04I', 'RAW_ITEM', 'SUGAR', NULL::varchar, NULL::varchar, (20)::numeric, 'g', (5)::numeric, false, false, 50), ('CT-PB-04I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 60),
    ('CT-PB-04I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 70), ('CT-PB-04I', 'RAW_ITEM', 'PBAG-SET', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80),
    ('CT-PB-04I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 90), ('CT-PB-05I', 'RAW_ITEM', 'TARO', NULL::varchar, NULL::varchar, (45)::numeric, 'g', (5)::numeric, false, false, 10),
    ('CT-PB-05I', 'UTILITY', NULL::varchar, NULL::varchar, 'HOT_WATER', (100)::numeric, 'ml', (5)::numeric, false, false, 20), ('CT-PB-05I', 'RAW_ITEM', 'CREAMER', NULL::varchar, NULL::varchar, (20)::numeric, 'g', (5)::numeric, false, false, 30),
    ('CT-PB-05I', 'RAW_ITEM', 'SUGAR', NULL::varchar, NULL::varchar, (20)::numeric, 'g', (5)::numeric, false, false, 40), ('CT-PB-05I', 'RAW_ITEM', 'SCM', NULL::varchar, NULL::varchar, (60)::numeric, 'ml', (5)::numeric, false, false, 50),
    ('CT-PB-05I', 'RAW_ITEM', 'EVM', NULL::varchar, NULL::varchar, (40)::numeric, 'ml', (5)::numeric, false, false, 60), ('CT-PB-05I', 'RAW_ITEM', 'PBAG-SET', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 70),
    ('CT-PB-05I', 'RAW_ITEM', 'STRAW', NULL::varchar, NULL::varchar, (1)::numeric, 'pcs', (5)::numeric, true, false, 80)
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
  cm.id,
  'CHATORN',
  s.component_type,
  CASE WHEN s.component_type = 'RAW_ITEM' THEN ci.id ELSE NULL END,
  s.prep_base_code,
  s.utility_code,
  s.usage_qty,
  s.usage_uom,
  s.line_tolerance_pct,
  s.is_packaging,
  s.is_user_customized,
  s.sort_order
FROM bom_src s
JOIN chatorn_menus cm ON cm.menu_code = s.menu_code
LEFT JOIN chatorn_items ci ON s.component_type = 'RAW_ITEM' AND ci.short_code = s.item_short_code
WHERE (s.component_type <> 'RAW_ITEM' OR ci.id IS NOT NULL)
  AND NOT EXISTS (
    SELECT 1 FROM fnb.menu_bom_lines ex WHERE ex.menu_id = cm.id
  );

COMMIT;
