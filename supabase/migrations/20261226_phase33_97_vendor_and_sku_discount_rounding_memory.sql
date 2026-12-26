-- =============================================================================
-- Phase 33.97 — Vendor & Product Discount Unit Rounding & Agreed Price Memory
-- Evidence copy of the SQL already applied on Supabase Cloud.
-- =============================================================================

ALTER TABLE public.vendor_product_mapping
  ADD COLUMN IF NOT EXISTS pricing_memory_mode text,
  ADD COLUMN IF NOT EXISTS agreed_net_unit_price numeric(12,4),
  ADD COLUMN IF NOT EXISTS agreed_discount_text varchar(50),
  ADD COLUMN IF NOT EXISTS unit_rounding_override text;

COMMENT ON COLUMN public.vendor_product_mapping.pricing_memory_mode IS
  'FOLLOW_VENDOR | FIXED_NET_PRICE | CUSTOM_RULE';
COMMENT ON COLUMN public.vendor_product_mapping.unit_rounding_override IS
  'EXACT_2DEC | HALF_UP_1BAHT | HALF_DOWN_1BAHT | CEIL_1BAHT | FLOOR_1BAHT | STEP_050';

-- Cloud RPCs already applied:
-- * public.get_vendor_pricing_rounding_profile(p_vendor_id uuid)
--     returns rounding_calc_mode, unit_price_rounding_rule, default_discount_percent
--     from public.contacts.ocr_pattern_config
-- * public.save_vendor_pricing_rounding_profile(
--     p_vendor_id, p_rounding_calc_mode, p_unit_price_rounding_rule,
--     p_default_discount_percent, p_clear_default_discount)
-- * public.save_vendor_product_pricing_override(
--     p_vendor_id, p_internal_product_id, p_pricing_memory_mode,
--     p_agreed_net_unit_price, p_unit_rounding_override,
--     p_agreed_discount_text, p_fallback_vendor_sku)
