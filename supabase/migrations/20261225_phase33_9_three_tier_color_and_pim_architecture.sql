-- =============================================================================
-- Phase 33.9 — 3-Tier Apparel Color Architecture & PIM Storefront Layer
-- Evidence copy of the SQL already applied on Supabase Cloud.
-- Adds nullable / defaulted columns on public.mst_colors, public.products,
-- and public.product_models. Does not drop or rename existing public columns.
-- Service SKUs keep using master color codes; brand aliases stay on products.
-- =============================================================================

BEGIN;

ALTER TABLE public.mst_colors
  ADD COLUMN IF NOT EXISTS hex_secondary VARCHAR(7),
  ADD COLUMN IF NOT EXISTS is_two_tone BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS color_id UUID,
  ADD COLUMN IF NOT EXISTS brand_color_code VARCHAR(30),
  ADD COLUMN IF NOT EXISTS brand_color_name VARCHAR(100);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'products_color_id_fkey'
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_color_id_fkey
      FOREIGN KEY (color_id) REFERENCES public.mst_colors(id)
      ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS products_color_id_idx
  ON public.products (color_id);

ALTER TABLE public.product_models
  ADD COLUMN IF NOT EXISTS brand_model_code VARCHAR(100),
  ADD COLUMN IF NOT EXISTS internal_search_keywords TEXT,
  ADD COLUMN IF NOT EXISTS web_title VARCHAR(255),
  ADD COLUMN IF NOT EXISTS web_slug VARCHAR(255),
  ADD COLUMN IF NOT EXISTS web_description TEXT,
  ADD COLUMN IF NOT EXISTS fabric_spec VARCHAR(255),
  ADD COLUMN IF NOT EXISTS is_published_on_web BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS product_models_brand_model_code_idx
  ON public.product_models (brand_model_code);

CREATE INDEX IF NOT EXISTS product_models_web_slug_idx
  ON public.product_models (web_slug);

COMMIT;
