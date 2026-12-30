-- Phase rev193: F&B multi-photo menu/category albums + LINE OA #เมนู catalog command.
-- Additive and idempotent. Safe to re-run on Supabase Cloud SQL Editor.
-- Does not touch public (Supthavee) tables.

ALTER TABLE fnb.menus
  ADD COLUMN IF NOT EXISTS image_urls text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS image_captions text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS image_visibilities text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS brewing_steps_th text,
  ADD COLUMN IF NOT EXISTS line_search_keywords text[] NOT NULL DEFAULT '{}'::text[];

COMMENT ON COLUMN fnb.menus.image_urls IS
  'Public HTTPS album URLs for this menu. Cover photo is index 0.';
COMMENT ON COLUMN fnb.menus.image_captions IS
  'Captions aligned by index with image_urls.';
COMMENT ON COLUMN fnb.menus.image_visibilities IS
  'Per-photo visibility aligned with image_urls: PUBLIC_CUSTOMER | INTERNAL_SOP.';
COMMENT ON COLUMN fnb.menus.brewing_steps_th IS
  'Barista brewing steps for staff/LIFF only. Never sent on LINE OA customer replies.';
COMMENT ON COLUMN fnb.menus.line_search_keywords IS
  'Extra LINE OA #เมนู search keywords for this menu family.';

ALTER TABLE fnb.pos_slip_categories
  ADD COLUMN IF NOT EXISTS poster_image_urls text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS poster_captions text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS line_search_keywords text[] NOT NULL DEFAULT '{}'::text[];

COMMENT ON COLUMN fnb.pos_slip_categories.poster_image_urls IS
  'Category poster album URLs used by LINE OA #เมนู <หมวด>.';
COMMENT ON COLUMN fnb.pos_slip_categories.poster_captions IS
  'Captions aligned by index with poster_image_urls.';
COMMENT ON COLUMN fnb.pos_slip_categories.line_search_keywords IS
  'LINE OA #เมนู category search keywords.';

UPDATE fnb.pos_slip_categories
SET line_search_keywords = ARRAY['ชาไทย','ชาเย็น','ชาใต้','ชานม','ชาดำ','ชามะนาว','ชาต้นตำรับ','thai tea']
WHERE brand_code = 'CHATORN' AND pos_cat_code = 'CT_SIGNATURE_TEA'
  AND (line_search_keywords IS NULL OR cardinality(line_search_keywords) = 0);

UPDATE fnb.pos_slip_categories
SET line_search_keywords = ARRAY['ชาเขียว','มัทฉะ','เขียวใส','เขียวมะนาว','เพียวมัทฉะ','matcha','green tea']
WHERE brand_code = 'CHATORN' AND pos_cat_code = 'CT_GREEN_MATCHA'
  AND (line_search_keywords IS NULL OR cardinality(line_search_keywords) = 0);

UPDATE fnb.pos_slip_categories
SET line_search_keywords = ARRAY['กาแฟ','กาแฟสด','กาแฟโบราณ','โอเลี้ยง','อเมริกาโน่','เอสเพรสโซ่','เอสเปรสโซ','ลาเต้','คาปูชิโน่','มอคค่า','coffee']
WHERE brand_code = 'CHATORN' AND pos_cat_code = 'CT_COFFEE'
  AND (line_search_keywords IS NULL OR cardinality(line_search_keywords) = 0);

UPDATE fnb.pos_slip_categories
SET line_search_keywords = ARRAY['นม','นมสด','นมชมพู','นมเย็น','นมหมี','โกโก้','ช็อกโกแลต','ช็อคมิ้นต์','โอวัลติน','เผือก','milk','cocoa']
WHERE brand_code = 'CHATORN' AND pos_cat_code = 'CT_MILK_COCOA'
  AND (line_search_keywords IS NULL OR cardinality(line_search_keywords) = 0);

UPDATE fnb.pos_slip_categories
SET line_search_keywords = ARRAY['โซดา','ชาผลไม้','อิตาเลียนโซดา','บ๊วย','มะนาวโซดา','น้ำผึ้งมะนาว','น้ำส้ม','ชาเงาะ','soda','fruit']
WHERE brand_code = 'CHATORN' AND pos_cat_code = 'CT_FRUIT_SODA'
  AND (line_search_keywords IS NULL OR cardinality(line_search_keywords) = 0);

UPDATE fnb.pos_slip_categories
SET line_search_keywords = ARRAY['ปั่น','สมูทตี้','เมนูปั่น','โยเกิร์ต','ปีโป้','ผลไม้ปั่น','นมหมีปั่น','smoothie','frappe']
WHERE brand_code = 'CHATORN' AND pos_cat_code = 'CT_FRAPPE_SMOOTHIE'
  AND (line_search_keywords IS NULL OR cardinality(line_search_keywords) = 0);

UPDATE fnb.pos_slip_categories
SET line_search_keywords = ARRAY['ขนม','เบเกอรี่','ของทานเล่น','bakery','snack']
WHERE brand_code = 'CHATORN' AND pos_cat_code = 'CT_BAKERY_SNACK'
  AND (line_search_keywords IS NULL OR cardinality(line_search_keywords) = 0);

UPDATE fnb.pos_slip_categories
SET line_search_keywords = ARRAY['ท็อปปิ้ง','ไข่มุก','บุก','วิปครีม','ฟองนม','topping']
WHERE brand_code = 'CHATORN' AND pos_cat_code = 'CT_TOPPING_ADDON'
  AND (line_search_keywords IS NULL OR cardinality(line_search_keywords) = 0);

INSERT INTO holding.line_oa_commands (
  channel_code,
  workspace_key,
  command_key,
  aliases,
  display_syntax,
  badge_label,
  badge_tone,
  audience_scope,
  handler_type,
  system_handler_code,
  description_th,
  example_chips,
  reply_mode,
  sort_order,
  is_active
) VALUES
  (
    'FNB_CHATORN',
    'fnb',
    'เมนู',
    ARRAY['ใบเมนู','รายการเมนู','ราคาเมนู','รายการน้ำ','menu'],
    '#เมนู [หมวด/ชื่อเมนู]',
    'ส่งลูกค้าได้',
    'emerald',
    'PUBLIC_SAFE',
    'SYSTEM_BUILTIN',
    'FNB_MENU_CATALOG',
    'ดูรูปใบเมนูและราคารายหมวดหรือรายเมนู (เช่น #เมนู กาแฟ, #เมนู ชาไทย)',
    ARRAY['#เมนู','#เมนู กาแฟ','#เมนู ชาไทย','#เมนู มัทฉะ'],
    'TEXT',
    25,
    true
  ),
  (
    'FNB_LUCKY_CUP',
    'fnb',
    'เมนู',
    ARRAY['ใบเมนู','รายการเมนู','ราคาเมนู','รายการน้ำ','menu'],
    '#เมนู [หมวด/ชื่อเมนู]',
    'ส่งลูกค้าได้',
    'emerald',
    'PUBLIC_SAFE',
    'SYSTEM_BUILTIN',
    'FNB_MENU_CATALOG',
    'ดูรูปใบเมนูและราคารายหมวดหรือรายเมนู (เช่น #เมนู กาแฟ, #เมนู ชาไทย)',
    ARRAY['#เมนู','#เมนู กาแฟ','#เมนู ชาไทย','#เมนู มัทฉะ'],
    'TEXT',
    25,
    true
  )
ON CONFLICT (channel_code, command_key) DO UPDATE
SET
  aliases = EXCLUDED.aliases,
  display_syntax = EXCLUDED.display_syntax,
  badge_label = EXCLUDED.badge_label,
  badge_tone = EXCLUDED.badge_tone,
  audience_scope = EXCLUDED.audience_scope,
  handler_type = EXCLUDED.handler_type,
  system_handler_code = EXCLUDED.system_handler_code,
  description_th = EXCLUDED.description_th,
  example_chips = EXCLUDED.example_chips,
  reply_mode = EXCLUDED.reply_mode,
  sort_order = EXCLUDED.sort_order,
  is_active = true,
  updated_at = now();
