-- =============================================================================
-- Phase 33.96 — Pure Thai Master Color Names Cleanup
-- Evidence copy of the SQL already applied on Supabase Cloud.
-- Strips trailing English translations in parentheses from Thai color names,
-- for example "เลือดหมู (Maroon)" -> "เลือดหมู".
-- Thai parentheses such as "(สั่งตัด)" and hyphenated brand codes such as
-- "แดงส้ม-RO" are left untouched.
-- =============================================================================

BEGIN;

UPDATE public.mst_colors
SET color_name = btrim(regexp_replace(color_name, '\s*\([A-Za-z][A-Za-z0-9 ./&-]*\)', '', 'g'))
WHERE color_name ~ '[ก-๙]'
  AND color_name ~ '\([A-Za-z]';

UPDATE public.products
SET
  color = btrim(regexp_replace(COALESCE(color, ''), '\s*\([A-Za-z][A-Za-z0-9 ./&-]*\)', '', 'g')),
  name = btrim(regexp_replace(name, '\s*\([A-Za-z][A-Za-z0-9 ./&-]*\)', '', 'g'))
WHERE (COALESCE(color, '') ~ '[ก-๙]' AND COALESCE(color, '') ~ '\([A-Za-z]')
   OR (name ~ '[ก-๙]' AND name ~ '\([A-Za-z]');

UPDATE public.vendor_product_mapping
SET vendor_product_name = btrim(
  regexp_replace(COALESCE(vendor_product_name, ''), '\s*\([A-Za-z][A-Za-z0-9 ./&-]*\)', '', 'g')
)
WHERE COALESCE(vendor_product_name, '') ~ '[ก-๙]'
  AND COALESCE(vendor_product_name, '') ~ '\([A-Za-z]';

UPDATE public.brand_color_dictionary
SET brand_color_name = btrim(
  regexp_replace(COALESCE(brand_color_name, ''), '\s*\([A-Za-z][A-Za-z0-9 ./&-]*\)', '', 'g')
)
WHERE COALESCE(brand_color_name, '') ~ '[ก-๙]'
  AND COALESCE(brand_color_name, '') ~ '\([A-Za-z]';

COMMIT;
