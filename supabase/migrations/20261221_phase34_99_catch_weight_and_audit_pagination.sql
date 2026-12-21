-- =============================================================================
-- Phase 34.99 / FnBSystem rev143
-- Evidence copy of the SQL already applied on Supabase Cloud.
-- 1) fnb.get_effective_grams_per_piece
-- 2) fnb.get_fnb_item_stock_card  (has_exact_piece_qty + piece_qty_delta)
-- 3) fnb.get_executive_inventory_overview (by_location_piece_qty)
-- 4) Lemon transfer FBT-261221-6B58 was repaired on Cloud before this commit.
--    Post-repair ledger: LC-PSU TRANSFER_OUT -25 pieces / -3097.5 g at LC-PSU-MID,
--    LC-HDY TRANSFER_IN +25 pieces / +2750 g at LC-HDY-BACK, factor 123.90.
-- Idempotent function replace. Do not re-run the data repair.
-- Does not ALTER public, holding, media, prop, or agri.
-- =============================================================================

-- fnb.get_effective_grams_per_piece
CREATE OR REPLACE FUNCTION fnb.get_effective_grams_per_piece(p_branch_code character varying, p_item_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'fnb', 'public'
AS $function$

DECLARE

  v_item fnb.items%ROWTYPE;

  v_gr_avg NUMERIC(8,2);

  v_fallback_avg NUMERIC(8,2);

BEGIN

  SELECT * INTO v_item FROM fnb.items WHERE id = p_item_id;

  IF NOT FOUND THEN

    RETURN 110.00;

  END IF;

  -- Primary source: actual weighed Goods Receipts (GR_IN) in the last 60 days at this branch

  SELECT round((SUM(qty_delta) / NULLIF(SUM(piece_qty_delta), 0))::numeric, 2)

  INTO v_gr_avg

  FROM fnb.stock_ledger

  WHERE branch_code = p_branch_code

    AND item_id = p_item_id

    AND tx_type = 'GR_IN'

    AND qty_delta > 0

    AND piece_qty_delta > 0

    AND tx_date >= ((now() AT TIME ZONE 'Asia/Bangkok')::date - 60);

  IF v_gr_avg IS NOT NULL AND v_gr_avg BETWEEN 20 AND 1000 THEN

    RETURN v_gr_avg;

  END IF;

  -- Secondary fallback (only when branch has no GR_IN yet): non-transfer positive receipts

  SELECT round((SUM(qty_delta) / NULLIF(SUM(piece_qty_delta), 0))::numeric, 2)

  INTO v_fallback_avg

  FROM fnb.stock_ledger

  WHERE branch_code = p_branch_code

    AND item_id = p_item_id

    AND tx_type NOT IN ('TRANSFER_IN', 'LOAN_IN', 'LOAN_RETURN_IN', 'CYCLE_COUNT_ADJ', 'BLIND_COUNT_ADJ')

    AND qty_delta > 0

    AND piece_qty_delta > 0

    AND tx_date >= ((now() AT TIME ZONE 'Asia/Bangkok')::date - 60);

  IF v_fallback_avg IS NOT NULL AND v_fallback_avg BETWEEN 20 AND 1000 THEN

    RETURN v_fallback_avg;

  END IF;

  RETURN COALESCE(v_item.avg_gross_grams_per_piece, 110.00);

END;

$function$

-- fnb.get_executive_inventory_overview
CREATE OR REPLACE FUNCTION fnb.get_executive_inventory_overview(p_branch_code character varying)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'fnb', 'public'
AS $function$

DECLARE

  v_branch fnb.branches%ROWTYPE;

  v_today DATE := (now() AT TIME ZONE 'Asia/Bangkok')::date;

  v_front_loc VARCHAR(50);

  v_back_loc  VARCHAR(50);

  v_locations JSONB;

  v_items JSONB;

BEGIN

  SELECT * INTO v_branch FROM fnb.branches WHERE branch_code = p_branch_code;

  IF NOT FOUND THEN

    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบข้อมูลสาขา');

  END IF;

  SELECT location_code INTO v_front_loc

  FROM fnb.storage_locations

  WHERE branch_code = p_branch_code AND zone_type = 'FRONT_DISPLAY' AND is_active = true

  ORDER BY is_pos_deduction_source DESC, sort_order ASC LIMIT 1;

  SELECT location_code INTO v_back_loc

  FROM fnb.storage_locations

  WHERE branch_code = p_branch_code AND zone_type = 'BACKROOM' AND is_active = true

  ORDER BY is_default_gr_target DESC, sort_order ASC LIMIT 1;

  SELECT COALESCE(jsonb_agg(

    jsonb_build_object(

      'location_code', location_code,

      'location_name_th', location_name_th,

      'short_label', COALESCE(NULLIF(btrim(short_label), ''), location_name_th),

      'zone_type', zone_type,

      'sort_order', sort_order

    ) ORDER BY

      CASE zone_type

        WHEN 'FRONT_DISPLAY' THEN 1

        WHEN 'SUB_STOCK' THEN 2

        WHEN 'BACKROOM' THEN 3

        ELSE 4

      END,

      sort_order ASC

  ), '[]'::jsonb)

  INTO v_locations

  FROM fnb.storage_locations

  WHERE branch_code = p_branch_code AND is_active = true;

  WITH ledger_loc AS (

    SELECT

      item_id,

      COALESCE(location_code, v_front_loc, v_back_loc) AS location_code,

      SUM(qty_delta) AS bal_recipe_qty,

      SUM(piece_qty_delta) AS bal_piece_qty

    FROM fnb.stock_ledger

    WHERE branch_code = p_branch_code

    GROUP BY item_id, COALESCE(location_code, v_front_loc, v_back_loc)

  ),

  latest_front_count AS (

    SELECT DISTINCT ON (z.item_id)

      z.item_id,

      COALESCE(z.location_code, v_front_loc) AS location_code,

      (z.counted_qty * GREATEST(COALESCE(i.recipe_per_count_uom, 1), 1)) AS front_recipe_qty

    FROM fnb.zone_stock_counts z

    JOIN fnb.items i ON i.id = z.item_id

    WHERE z.branch_code = p_branch_code

      AND z.count_stage IN ('CLOSING', 'OPENING', 'CYCLE_COUNT')

      AND z.location_code = v_front_loc

    ORDER BY z.item_id, z.count_date DESC, z.updated_at DESC

  ),

  merged_loc AS (

    SELECT item_id, location_code, bal_recipe_qty, bal_piece_qty FROM ledger_loc

    UNION ALL

    SELECT f.item_id, f.location_code, f.front_recipe_qty, 0::numeric

    FROM latest_front_count f

    WHERE f.location_code IS NOT NULL

      AND f.front_recipe_qty > 0

      AND NOT EXISTS (

        SELECT 1 FROM ledger_loc ll

        WHERE ll.item_id = f.item_id AND ll.location_code = f.location_code

      )

  ),

  zone_pack_caps AS (

    SELECT

      ml.item_id,

      ml.location_code,

      GREATEST(

        0::numeric,

        CASE

          WHEN i.is_catch_weight_produce AND COALESCE(ml.bal_piece_qty, 0) <> 0 THEN round(ml.bal_piece_qty, 0)

          WHEN i.is_catch_weight_produce THEN ceil((ml.bal_recipe_qty / GREATEST(fnb.get_effective_grams_per_piece(p_branch_code, i.id), 1)) - 0.0001)

          WHEN COALESCE(i.allow_decimal_count_qty, false) THEN round(ml.bal_recipe_qty / GREATEST(COALESCE(i.recipe_per_count_uom, 1), 1), 2)

          ELSE ceil((ml.bal_recipe_qty / GREATEST(COALESCE(i.recipe_per_count_uom, 1), 1)) - 0.0001)

        END

      ) AS max_packs

    FROM merged_loc ml

    JOIN fnb.items i ON i.id = ml.item_id

  ),

  item_loc_agg AS (

    SELECT

      item_id,

      SUM(bal_recipe_qty) AS total_recipe_qty,

      SUM(bal_piece_qty) AS total_piece_qty,

      BOOL_OR(bal_recipe_qty < -0.01 OR bal_piece_qty < -0.01) AS has_negative_zone,

      jsonb_object_agg(COALESCE(location_code, 'UNASSIGNED'), round(bal_recipe_qty, 2)) AS by_location_recipe_qty,

      jsonb_object_agg(COALESCE(location_code, 'UNASSIGNED'), round(bal_piece_qty, 1)) AS by_location_piece_qty

    FROM merged_loc

    GROUP BY item_id

  ),

  usage_14d AS (

    SELECT

      item_id,

      GREATEST(

        0,

        COALESCE(ABS(SUM(qty_delta) FILTER (

          WHERE tx_type IN ('POS_SALE_OUT', 'BAR_ISSUE_OUT', 'CALIBRATION_OUT', 'COFFEE_CALIBRATION', 'NIGHT_WASTE_OUT', 'DRINK_ERROR_WASTE_OUT', 'STAFF_DRINK_OUT')

            AND qty_delta < 0

        )), 0)

        - COALESCE(SUM(qty_delta) FILTER (WHERE tx_type = 'VOID_RETURN_IN' AND qty_delta > 0), 0)

      ) AS used_recipe_qty,

      LEAST(14, GREATEST((v_today - COALESCE(MIN(tx_date) FILTER (

        WHERE tx_type IN ('POS_SALE_OUT', 'BAR_ISSUE_OUT', 'CALIBRATION_OUT', 'COFFEE_CALIBRATION', 'NIGHT_WASTE_OUT', 'DRINK_ERROR_WASTE_OUT', 'STAFF_DRINK_OUT')

          AND qty_delta < 0

      ), v_today)) + 1, 3)) AS window_days

    FROM fnb.stock_ledger

    WHERE branch_code = p_branch_code

      AND tx_date BETWEEN (v_today - 13) AND v_today

    GROUP BY item_id

  ),

  unified_sealed_lots AS (

    SELECT

      el.item_id,

      el.location_code,

      el.mfg_date,

      el.expiry_date,

      el.lot_qty_in_count_uom AS qty,

      el.count_uom AS uom,

      el.recorded_by_name AS recorded_by,

      el.last_counted_date AS recorded_date,

      'WAREHOUSE'::text AS lot_source,

      1 AS src_rank

    FROM fnb.inventory_expiry_lots el

    WHERE el.branch_code = p_branch_code

      AND el.lot_qty_in_count_uom > 0

    UNION ALL

    SELECT

      dl.item_id,

      COALESCE(dl.location_code, v_front_loc) AS location_code,

      dl.effective_day_1 AS mfg_date,

      dl.display_expiry_date AS expiry_date,

      dl.remaining_qty::numeric AS qty,

      COALESCE(it.count_uom, 'ชิ้น') AS uom,

      dl.placed_by_name AS recorded_by,

      (dl.placed_at AT TIME ZONE 'Asia/Bangkok')::date AS recorded_date,

      'DISPLAY'::text AS lot_source,

      2 AS src_rank

    FROM fnb.display_chiller_lots dl

    JOIN fnb.items it ON it.id = dl.item_id

    WHERE dl.branch_code = p_branch_code

      AND dl.lot_status = 'ACTIVE'

      AND dl.remaining_qty > 0

    UNION ALL

    SELECT

      il.item_id,

      COALESCE(

        NULLIF(btrim(grl.target_location_code), ''),

        NULLIF(btrim(gr.target_location_code), ''),

        v_back_loc

      ) AS location_code,

      il.mfg_date,

      il.expiry_date,

      il.remaining_pack_qty AS qty,

      il.pack_uom AS uom,

      COALESCE(il.recorded_by, '') AS recorded_by,

      (il.created_at AT TIME ZONE 'Asia/Bangkok')::date AS recorded_date,

      'RECEIPT'::text AS lot_source,

      3 AS src_rank

    FROM fnb.item_expiry_lots il

    LEFT JOIN fnb.goods_receipt_lines grl ON grl.id = il.gr_line_id

    LEFT JOIN fnb.goods_receipts gr ON gr.id = il.gr_id

    WHERE il.branch_code = p_branch_code

      AND il.lot_status = 'ACTIVE'

      AND il.remaining_pack_qty > 0

      AND NOT EXISTS (

        SELECT 1 FROM fnb.inventory_expiry_lots el2

        WHERE el2.branch_code = p_branch_code

          AND el2.item_id = il.item_id

          AND el2.lot_qty_in_count_uom > 0

      )

      AND NOT EXISTS (

        SELECT 1 FROM fnb.zone_stock_counts zc2

        WHERE zc2.branch_code = p_branch_code

          AND zc2.item_id = il.item_id

          AND zc2.location_code = COALESCE(NULLIF(btrim(grl.target_location_code), ''), NULLIF(btrim(gr.target_location_code), ''), v_back_loc)

          AND zc2.counted_at >= il.created_at

      )

  ),

  ranked_lots AS (

    SELECT

      u.*,

      COALESCE(zpc.max_packs, 0) AS zone_cap,

      SUM(u.qty) OVER (

        PARTITION BY u.item_id, u.location_code

        ORDER BY u.expiry_date DESC, u.recorded_date DESC NULLS LAST, u.src_rank ASC

        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW

      ) AS cum_from_newest

    FROM unified_sealed_lots u

    LEFT JOIN zone_pack_caps zpc

      ON zpc.item_id = u.item_id AND zpc.location_code = u.location_code

  ),

  capped_sealed_lots AS (

    SELECT

      item_id,

      location_code,

      mfg_date,

      expiry_date,

      round(GREATEST(0::numeric, LEAST(qty, zone_cap - (cum_from_newest - qty))), 2) AS qty,

      uom,

      recorded_by,

      recorded_date,

      lot_source

    FROM ranked_lots

    WHERE GREATEST(0::numeric, LEAST(qty, zone_cap - (cum_from_newest - qty))) > 0.001

  ),

  exp_agg AS (

    SELECT

      item_id,

      MIN(expiry_date) AS nearest_expiry_date,

      COUNT(*) AS active_lot_count,

      jsonb_agg(

        jsonb_build_object(

          'location_code', location_code,

          'mfg_date', mfg_date,

          'expiry_date', expiry_date,

          'qty', qty,

          'uom', uom,

          'recorded_by', COALESCE(recorded_by, ''),

          'recorded_date', recorded_date,

          'lot_source', lot_source

        ) ORDER BY expiry_date ASC, location_code ASC

      ) AS expiry_lots

    FROM capped_sealed_lots

    GROUP BY item_id

  ),

  opened_bar_agg AS (

    SELECT DISTINCT ON (src.item_id)

      src.item_id,

      src.opened_expiry_date,

      src.opened_date,

      src.opened_by_name

    FROM (

      SELECT

        s.item_id,

        s.bar_expires_date AS opened_expiry_date,

        s.opened_date AS opened_date,

        COALESCE(s.opened_by_name, '') AS opened_by_name,

        1 AS priority,

        s.opened_at AS sort_ts

      FROM fnb.bar_active_sauce_lots s

      WHERE s.branch_code = p_branch_code

        AND s.lot_status = 'ACTIVE'

      UNION ALL

      SELECT

        bw.item_id,

        (bw.expires_at AT TIME ZONE 'Asia/Bangkok')::date AS opened_expiry_date,

        (bw.opened_at AT TIME ZONE 'Asia/Bangkok')::date AS opened_date,

        COALESCE(bw.opened_by_name, '') AS opened_by_name,

        2 AS priority,

        bw.opened_at AS sort_ts

      FROM fnb.bar_wip_batches bw

      JOIN fnb.items it2 ON it2.id = bw.item_id

      WHERE bw.branch_code = p_branch_code

        AND bw.item_id IS NOT NULL

        AND bw.batch_status = 'ACTIVE'

        AND COALESCE(bw.is_voided_duplicate, false) = false

        AND COALESCE(it2.is_catch_weight_produce, false) = false

        AND NOT EXISTS (

          SELECT 1 FROM fnb.bar_active_sauce_lots s2

          WHERE s2.branch_code = p_branch_code AND s2.item_id = bw.item_id

        )

    ) src

    ORDER BY src.item_id, src.priority ASC, src.sort_ts DESC

  ),

  last_cnt AS (

    SELECT DISTINCT ON (item_id)

      item_id,

      count_date,

      COALESCE(NULLIF(btrim(counted_by_name), ''), staff_name) AS staff_name,

      open_pack_net_recipe_qty,

      updated_at

    FROM fnb.zone_stock_counts

    WHERE branch_code = p_branch_code

    ORDER BY item_id, updated_at DESC

  )

  SELECT COALESCE(jsonb_agg(

    jsonb_build_object(

      'item_id', i.id,

      'short_code', i.short_code,

      'external_code', i.external_code,

      'name_th', i.name_th,

      'spec_text', i.spec_text,

      'shelf_life_text', i.shelf_life_text,

      'item_category', i.item_category,

      'display_sub_group', i.display_sub_group,

      'display_walk_order', i.display_walk_order,

      'sort_order', i.sort_order,

      'image_urls', i.image_urls,

      'image_captions', i.image_captions,

      'requires_expiry_tracking', (

        COALESCE(i.requires_expiry_tracking, true)

        AND i.item_category NOT IN ('MERCHANDISE', 'EQUIPMENT_CAPEX', 'CLEANING_SUPPLY')

      ),

      'allow_direct_front_receive', COALESCE(i.allow_direct_front_receive, false),

      'recipe_uom', i.recipe_uom,

      'count_uom', CASE WHEN i.is_catch_weight_produce THEN i.piece_uom_label ELSE i.count_uom END,

      'default_purchase_uom', i.default_purchase_uom,

      'has_carton_uom', COALESCE(i.has_carton_uom, false),

      'packs_per_carton', COALESCE(

        NULLIF(i.packs_per_carton, 0),

        CASE WHEN COALESCE(i.recipe_per_count_uom, 0) > 0 AND COALESCE(i.recipe_per_purchase_uom, 0) / i.recipe_per_count_uom >= 2

          THEN round(i.recipe_per_purchase_uom / i.recipe_per_count_uom, 2)

          ELSE 0

        END

      ),

      'carton_uom_label', COALESCE(NULLIF(btrim(i.carton_uom_label), ''), NULLIF(btrim(i.default_purchase_uom), ''), 'ลัง'),

      'allow_decimal_count_qty', COALESCE(i.allow_decimal_count_qty, false),

      'recipe_per_count_uom', CASE

        WHEN i.is_catch_weight_produce THEN GREATEST(fnb.get_effective_grams_per_piece(p_branch_code, i.id), 1)

        ELSE GREATEST(COALESCE(i.recipe_per_count_uom, 1), 1)

      END,

      'is_catch_weight_produce', i.is_catch_weight_produce,

      'reorder_point_count_qty', i.reorder_point_count_qty,

      'total_recipe_qty', round(COALESCE(ila.total_recipe_qty, 0), 2),

      'total_count_qty', CASE

        WHEN i.is_catch_weight_produce AND COALESCE(ila.total_piece_qty, 0) <> 0 THEN round(ila.total_piece_qty, 0)

        WHEN i.is_catch_weight_produce THEN trunc(COALESCE(ila.total_recipe_qty, 0) / GREATEST(fnb.get_effective_grams_per_piece(p_branch_code, i.id), 1))

        WHEN COALESCE(i.allow_decimal_count_qty, false) THEN round(COALESCE(ila.total_recipe_qty, 0) / GREATEST(COALESCE(i.recipe_per_count_uom, 1), 1), 2)

        ELSE trunc(COALESCE(ila.total_recipe_qty, 0) / GREATEST(COALESCE(i.recipe_per_count_uom, 1), 1))

      END,

      'open_remainder_recipe_qty', CASE

        WHEN i.is_catch_weight_produce OR COALESCE(i.recipe_per_count_uom, 1) <= 1 THEN 0

        WHEN COALESCE(ila.total_recipe_qty, 0) > 0 THEN round(mod(COALESCE(ila.total_recipe_qty, 0), GREATEST(COALESCE(i.recipe_per_count_uom, 1), 1)), 0)

        ELSE 0

      END,

      'avg_daily_count_qty', CASE

        WHEN COALESCE(u14.used_recipe_qty, 0) > 0 THEN

          round((u14.used_recipe_qty / u14.window_days) / (CASE WHEN i.is_catch_weight_produce THEN GREATEST(fnb.get_effective_grams_per_piece(p_branch_code, i.id), 1) ELSE GREATEST(COALESCE(i.recipe_per_count_uom, 1), 1) END), 2)

        ELSE 0

      END,

      'days_of_supply', CASE

        WHEN COALESCE(u14.used_recipe_qty, 0) > 0 THEN

          round(GREATEST(COALESCE(ila.total_recipe_qty, 0), 0) / (u14.used_recipe_qty / u14.window_days), 1)

        ELSE NULL

      END,

      'has_negative_zone', (COALESCE(ila.has_negative_zone, false) OR COALESCE(ila.total_recipe_qty, 0) < -0.01),

      'by_location_recipe_qty', COALESCE(ila.by_location_recipe_qty, '{}'::jsonb),

      'by_location_piece_qty', COALESCE(ila.by_location_piece_qty, '{}'::jsonb),

      'is_reference_cost_fallback', (COALESCE(i.moving_avg_cost_per_recipe_unit, 0) <= 0 AND COALESCE(i.reference_purchase_price, 0) > 0),

      'unit_cost_per_count_uom', round(

        (CASE

          WHEN COALESCE(i.moving_avg_cost_per_recipe_unit, 0) > 0 THEN i.moving_avg_cost_per_recipe_unit

          WHEN COALESCE(i.recipe_per_purchase_uom, 0) > 0 AND COALESCE(i.reference_purchase_price, 0) > 0 THEN

            (CASE WHEN i.default_vat_mode = 'INC_VAT' THEN i.reference_purchase_price / 1.07 ELSE i.reference_purchase_price END) / i.recipe_per_purchase_uom

          ELSE 0

        END) * (

          CASE

            WHEN i.is_catch_weight_produce THEN GREATEST(fnb.get_effective_grams_per_piece(p_branch_code, i.id), 1)

            ELSE GREATEST(COALESCE(i.recipe_per_count_uom, 1), 1)

          END

        ), 2

      ),

      'total_stock_value_thb', round(

        GREATEST(COALESCE(ila.total_recipe_qty, 0), 0) * (

          CASE

            WHEN COALESCE(i.moving_avg_cost_per_recipe_unit, 0) > 0 THEN i.moving_avg_cost_per_recipe_unit

            WHEN COALESCE(i.recipe_per_purchase_uom, 0) > 0 AND COALESCE(i.reference_purchase_price, 0) > 0 THEN

              (CASE WHEN i.default_vat_mode = 'INC_VAT' THEN i.reference_purchase_price / 1.07 ELSE i.reference_purchase_price END) / i.recipe_per_purchase_uom

            ELSE 0

          END

        ), 2

      ),

      'nearest_expiry_date', ea.nearest_expiry_date,

      'active_lot_count', COALESCE(ea.active_lot_count, 0),

      'expiry_lots', COALESCE(ea.expiry_lots, '[]'::jsonb),

      'opened_bar_expiry_date', oba.opened_expiry_date,

      'opened_bar_date', oba.opened_date,

      'opened_bar_by_name', COALESCE(oba.opened_by_name, ''),

      'last_counted_at', lc.updated_at,

      'last_counted_by', lc.staff_name,

      'open_pack_net_recipe_qty', COALESCE(lc.open_pack_net_recipe_qty, 0)

    ) ORDER BY

      CASE i.item_category

        WHEN 'RAW_MATERIAL'    THEN 10

        WHEN 'BAKERY_FROZEN'   THEN 20

        WHEN 'ICE_CREAM'       THEN 30

        WHEN 'PACKAGING'       THEN 40

        WHEN 'MERCHANDISE'     THEN 50

        WHEN 'CLEANING_SUPPLY' THEN 60

        WHEN 'EQUIPMENT_CAPEX' THEN 70

        ELSE 99

      END ASC,

      COALESCE(i.display_walk_order, 100) ASC,

      i.sort_order ASC,

      i.short_code ASC

  ), '[]'::jsonb)

  INTO v_items

  FROM fnb.items i

  LEFT JOIN item_loc_agg ila ON ila.item_id = i.id

  LEFT JOIN usage_14d u14 ON u14.item_id = i.id

  LEFT JOIN exp_agg ea ON ea.item_id = i.id

  LEFT JOIN opened_bar_agg oba ON oba.item_id = i.id

  LEFT JOIN last_cnt lc ON lc.item_id = i.id

  WHERE i.brand_scope = v_branch.brand_code

    AND i.is_active = true

    AND COALESCE(i.is_provisional_hidden, false) = false;

  RETURN jsonb_build_object(

    'ok', true,

    'branch_code', v_branch.branch_code,

    'branch_name_th', v_branch.branch_name_th,

    'brand_code', v_branch.brand_code,

    'locations', v_locations,

    'items', v_items

  );

END;

$function$

-- fnb.get_fnb_item_stock_card
CREATE OR REPLACE FUNCTION fnb.get_fnb_item_stock_card(p_branch_code character varying, p_item_id uuid, p_location_code character varying DEFAULT NULL::character varying, p_from_date date DEFAULT NULL::date, p_to_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'fnb', 'public'
AS $function$

DECLARE

  v_item fnb.items%ROWTYPE;

  v_today DATE := (now() AT TIME ZONE 'Asia/Bangkok')::date;

  v_from DATE := COALESCE(p_from_date, ((now() AT TIME ZONE 'Asia/Bangkok')::date - 30));

  v_to   DATE := COALESCE(p_to_date, (now() AT TIME ZONE 'Asia/Bangkok')::date);

  v_bf_recipe NUMERIC(14,4) := 0;

  v_divisor NUMERIC(14,4);

  v_display_uom VARCHAR(20);

  v_packs_per_carton NUMERIC(12,2);

  v_carton_label VARCHAR(20);

  v_running NUMERIC(14,4);

  v_total_branch_recipe NUMERIC(14,4) := 0;

  v_used_14d_recipe NUMERIC(14,4) := 0;

  v_first_use_date DATE := NULL;

  v_window_days INTEGER := 14;

  v_avg_daily_recipe NUMERIC(14,4) := 0;

  v_avg_daily_count NUMERIC(14,4) := 0;

  v_days_of_supply NUMERIC(12,1) := NULL;

  v_has_exact_pcs BOOLEAN;

  v_rows JSONB := '[]'::jsonb;

  r RECORD;

BEGIN

  SELECT * INTO v_item FROM fnb.items WHERE id = p_item_id;

  IF NOT FOUND THEN

    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบข้อมูลวัตถุดิบ');

  END IF;

  v_divisor := CASE

    WHEN v_item.is_catch_weight_produce THEN GREATEST(fnb.get_effective_grams_per_piece(p_branch_code, v_item.id), 1)

    ELSE GREATEST(COALESCE(v_item.recipe_per_count_uom, 1), 1)

  END;

  v_display_uom := CASE WHEN v_item.is_catch_weight_produce THEN v_item.piece_uom_label ELSE v_item.count_uom END;

  v_packs_per_carton := COALESCE(

    NULLIF(v_item.packs_per_carton, 0),

    CASE WHEN COALESCE(v_item.recipe_per_count_uom, 0) > 0 AND COALESCE(v_item.recipe_per_purchase_uom, 0) / v_item.recipe_per_count_uom >= 2

      THEN round(v_item.recipe_per_purchase_uom / v_item.recipe_per_count_uom, 2)

      ELSE 0

    END

  );

  v_carton_label := COALESCE(NULLIF(btrim(v_item.carton_uom_label), ''), NULLIF(btrim(v_item.default_purchase_uom), ''), 'ลัง');

  SELECT COALESCE(SUM(qty_delta), 0)

  INTO v_bf_recipe

  FROM fnb.stock_ledger

  WHERE branch_code = p_branch_code

    AND item_id = p_item_id

    AND (p_location_code IS NULL OR p_location_code = 'ALL' OR location_code = p_location_code)

    AND tx_date < v_from;

  v_running := v_bf_recipe;

  FOR r IN

    SELECT

      sl.id,

      sl.tx_date,

      sl.created_at,

      to_char(sl.created_at AT TIME ZONE 'Asia/Bangkok', 'DD/MM/YYYY HH24:MI:SS') AS tx_datetime_th,

      sl.location_code,

      COALESCE(NULLIF(btrim(loc.short_label), ''), loc.location_name_th, sl.location_code, 'หน้าบาร์ (ตัดสูตร)') AS location_name_th,

      sl.tx_type,

      sl.qty_delta,

      COALESCE(sl.piece_qty_delta, 0) AS piece_qty_delta,

      sl.total_cost_ex_vat,

      COALESCE(NULLIF(btrim(sl.actor_name), ''), 'ระบบอัตโนมัติ') AS actor_name,

      CASE

        WHEN mn.id IS NOT NULL THEN

          'เมนู: ' || mn.menu_name_th || CASE WHEN COALESCE(btrim(mn.cup_size), '') <> '' AND mn.cup_size <> 'SINGLE' THEN ' (' || mn.cup_size || ')' ELSE '' END

        ELSE COALESCE(sl.notes, '')

      END AS notes

    FROM fnb.stock_ledger sl

    LEFT JOIN fnb.storage_locations loc ON loc.location_code = sl.location_code

    LEFT JOIN fnb.menus mn ON sl.tx_type = 'POS_SALE_OUT' AND mn.id::text = btrim(COALESCE(sl.notes, ''))

    WHERE sl.branch_code = p_branch_code

      AND sl.item_id = p_item_id

      AND (p_location_code IS NULL OR p_location_code = 'ALL' OR sl.location_code = p_location_code)

      AND sl.tx_date BETWEEN v_from AND v_to

    ORDER BY

      sl.tx_date ASC,

      sl.created_at ASC,

      CASE sl.tx_type

        WHEN 'TRANSFER_OUT' THEN 1

        WHEN 'TRANSFER_IN' THEN 2

        ELSE 3

      END ASC,

      sl.id ASC

  LOOP

    v_running := round(v_running + r.qty_delta, 4);

    v_has_exact_pcs := (COALESCE(v_item.is_catch_weight_produce, false) AND ABS(r.piece_qty_delta) >= 0.01);

    v_rows := v_rows || jsonb_build_array(jsonb_build_object(

      'id', r.id,

      'tx_date', r.tx_date,

      'tx_datetime_th', r.tx_datetime_th,

      'location_code', r.location_code,

      'location_name_th', r.location_name_th,

      'tx_type', r.tx_type,

      'actor_name', r.actor_name,

      'notes', r.notes,

      'has_exact_piece_qty', v_has_exact_pcs,

      'in_recipe_qty', CASE WHEN r.qty_delta > 0 THEN round(r.qty_delta, 2) ELSE 0 END,

      'out_recipe_qty', CASE WHEN r.qty_delta < 0 THEN round(abs(r.qty_delta), 2) ELSE 0 END,

      'balance_recipe_qty', round(v_running, 2),

      'in_count_qty', CASE

        WHEN v_has_exact_pcs AND r.piece_qty_delta > 0 THEN round(r.piece_qty_delta, 2)

        WHEN NOT v_has_exact_pcs AND r.qty_delta > 0 THEN round(r.qty_delta / v_divisor, 4)

        ELSE 0

      END,

      'out_count_qty', CASE

        WHEN v_has_exact_pcs AND r.piece_qty_delta < 0 THEN round(abs(r.piece_qty_delta), 2)

        WHEN NOT v_has_exact_pcs AND r.qty_delta < 0 THEN round(abs(r.qty_delta) / v_divisor, 4)

        ELSE 0

      END,

      'balance_count_qty', round(v_running / v_divisor, 4),

      'total_cost_ex_vat', r.total_cost_ex_vat

    ));

  END LOOP;

  SELECT COALESCE(SUM(qty_delta), 0)

  INTO v_total_branch_recipe

  FROM fnb.stock_ledger

  WHERE branch_code = p_branch_code

    AND item_id = p_item_id;

  SELECT

    GREATEST(

      0,

      COALESCE(ABS(SUM(qty_delta) FILTER (

        WHERE tx_type IN ('POS_SALE_OUT', 'BAR_ISSUE_OUT', 'CALIBRATION_OUT', 'COFFEE_CALIBRATION', 'NIGHT_WASTE_OUT', 'DRINK_ERROR_WASTE_OUT', 'STAFF_DRINK_OUT')

          AND qty_delta < 0

      )), 0)

      - COALESCE(SUM(qty_delta) FILTER (WHERE tx_type = 'VOID_RETURN_IN' AND qty_delta > 0), 0)

    ),

    MIN(tx_date) FILTER (

      WHERE tx_type IN ('POS_SALE_OUT', 'BAR_ISSUE_OUT', 'CALIBRATION_OUT', 'COFFEE_CALIBRATION', 'NIGHT_WASTE_OUT', 'DRINK_ERROR_WASTE_OUT', 'STAFF_DRINK_OUT')

        AND qty_delta < 0

    )

  INTO v_used_14d_recipe, v_first_use_date

  FROM fnb.stock_ledger

  WHERE branch_code = p_branch_code

    AND item_id = p_item_id

    AND tx_date BETWEEN (v_today - 13) AND v_today;

  IF v_used_14d_recipe > 0 AND v_first_use_date IS NOT NULL THEN

    v_window_days := LEAST(14, GREATEST((v_today - v_first_use_date) + 1, 3));

    v_avg_daily_recipe := round(v_used_14d_recipe / v_window_days, 2);

    v_avg_daily_count := round(v_avg_daily_recipe / v_divisor, 2);

    IF v_avg_daily_recipe > 0 THEN

      v_days_of_supply := round(GREATEST(v_total_branch_recipe, 0) / v_avg_daily_recipe, 1);

    END IF;

  END IF;

  RETURN jsonb_build_object(

    'ok', true,

    'item_id', v_item.id,

    'short_code', v_item.short_code,

    'name_th', v_item.name_th,

    'is_catch_weight_produce', COALESCE(v_item.is_catch_weight_produce, false),

    'recipe_uom', v_item.recipe_uom,

    'base_uom_label', COALESCE(NULLIF(btrim(v_item.base_uom_label), ''), v_item.recipe_uom),

    'count_uom', v_display_uom,

    'recipe_per_count_uom', v_divisor,

    'packs_per_carton', v_packs_per_carton,

    'carton_uom_label', v_carton_label,

    'reorder_point_count_qty', COALESCE(v_item.reorder_point_count_qty, 0),

    'shelf_life_text', COALESCE(v_item.shelf_life_text, ''),

    'requires_expiry_tracking', (

      COALESCE(v_item.requires_expiry_tracking, true)

      AND v_item.item_category NOT IN ('MERCHANDISE', 'EQUIPMENT_CAPEX', 'CLEANING_SUPPLY')

    ),

    'from_date', v_from,

    'to_date', v_to,

    'brought_forward_recipe_qty', round(v_bf_recipe, 2),

    'brought_forward_count_qty', round(v_bf_recipe / v_divisor, 4),

    'closing_recipe_qty', round(v_running, 2),

    'closing_count_qty', CASE

      WHEN COALESCE(v_item.allow_decimal_count_qty, false) THEN round(v_running / v_divisor, 2)

      ELSE trunc(v_running / v_divisor)

    END,

    'closing_open_recipe_qty', CASE

      WHEN v_divisor <= 1 OR v_running <= 0 THEN 0

      ELSE round(mod(v_running, v_divisor), 0)

    END,

    'open_remainder_recipe_qty', CASE

      WHEN v_divisor <= 1 OR v_running <= 0 THEN 0

      ELSE round(mod(v_running, v_divisor), 0)

    END,

    'used_14d_recipe_qty', round(v_used_14d_recipe, 2),

    'usage_window_days', v_window_days,

    'avg_daily_recipe_qty', v_avg_daily_recipe,

    'avg_daily_count_qty', v_avg_daily_count,

    'days_of_supply', v_days_of_supply,

    'movements', v_rows

  );

END;

$function$


-- Verification only. The executive already repaired FBT-261221-6B58 on Cloud.
-- SELECT request_no, status, item_code, requested_qty, dispatched_qty, received_good_qty,
--        uom_to_recipe_factor, from_branch_code, to_branch_code
-- FROM fnb.branch_stock_requests
-- WHERE request_no = 'FBT-261221-6B58';
--
-- SELECT tx_type, branch_code, location_code, qty_delta, piece_qty_delta, notes
-- FROM fnb.stock_ledger
-- WHERE notes ILIKE '%FBT-261221-6B58%'
-- ORDER BY created_at;
