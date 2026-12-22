-- =============================================================================
-- Phase 35.00 / FnBSystem rev144
-- Evidence copy of the Catch-Weight Produce SQL already applied on Supabase Cloud.
-- Lemon (LEM) uses single-point depletion at BAR_ISSUE_OUT.
-- DAILY_EOD slice batches close at end of day.
-- Stock card hides kg carton packs for piece-counted catch-weight items.
-- Idempotent function replace. Do not re-run data repairs.
-- Does not ALTER public, holding, media, prop, or agri.
-- =============================================================================
-- fnb.get_fnb_item_stock_card
CREATE OR REPLACE FUNCTION fnb.get_fnb_item_stock_card(p_branch_code character varying, p_item_id uuid, p_location_code character varying DEFAULT NULL::character varying, p_from_date date DEFAULT NULL::date, p_to_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'fnb', 'public'
AS $function$

DECLARE

  v_item fnb.items%ROWTYPE;

  v_is_cw BOOLEAN := false;

  v_today DATE := (now() AT TIME ZONE 'Asia/Bangkok')::date;

  v_from DATE := COALESCE(p_from_date, ((now() AT TIME ZONE 'Asia/Bangkok')::date - 30));

  v_to   DATE := COALESCE(p_to_date, (now() AT TIME ZONE 'Asia/Bangkok')::date);

  v_bf_recipe NUMERIC(14,4) := 0;

  v_bf_pieces NUMERIC(14,4) := 0;

  v_divisor NUMERIC(14,4);

  v_display_uom VARCHAR(20);

  v_packs_per_carton NUMERIC(12,2);

  v_carton_label VARCHAR(20);

  v_running NUMERIC(14,4);

  v_running_pieces NUMERIC(14,4);

  v_row_count_bal NUMERIC(14,4);

  v_total_branch_recipe NUMERIC(14,4) := 0;

  v_total_branch_pieces NUMERIC(14,4) := 0;

  v_used_14d_recipe NUMERIC(14,4) := 0;

  v_used_14d_pieces NUMERIC(14,4) := 0;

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



  v_is_cw := COALESCE(v_item.is_catch_weight_produce, false);

  v_divisor := CASE

    WHEN v_is_cw THEN GREATEST(fnb.get_effective_grams_per_piece(p_branch_code, v_item.id), 1)

    ELSE GREATEST(COALESCE(v_item.recipe_per_count_uom, 1), 1)

  END;

  v_display_uom := CASE WHEN v_is_cw THEN COALESCE(NULLIF(btrim(v_item.piece_uom_label), ''), 'ลูก') ELSE v_item.count_uom END;



  -- Critical: Do NOT apply kg-based packs_per_carton (e.g. 15 kg/carton) to piece-counted catch-weight items!

  v_packs_per_carton := CASE

    WHEN v_is_cw THEN 0

    ELSE COALESCE(

      NULLIF(v_item.packs_per_carton, 0),

      CASE WHEN COALESCE(v_item.recipe_per_count_uom, 0) > 0 AND COALESCE(v_item.recipe_per_purchase_uom, 0) / v_item.recipe_per_count_uom >= 2

        THEN round(v_item.recipe_per_purchase_uom / v_item.recipe_per_count_uom, 2)

        ELSE 0

      END

    )

  END;

  v_carton_label := COALESCE(NULLIF(btrim(v_item.carton_uom_label), ''), NULLIF(btrim(v_item.default_purchase_uom), ''), 'ลัง');



  SELECT COALESCE(SUM(qty_delta), 0), COALESCE(SUM(piece_qty_delta), 0)

  INTO v_bf_recipe, v_bf_pieces

  FROM fnb.stock_ledger

  WHERE branch_code = p_branch_code

    AND item_id = p_item_id

    AND (p_location_code IS NULL OR p_location_code = 'ALL' OR location_code = p_location_code)

    AND tx_date < v_from;



  v_running := v_bf_recipe;

  v_running_pieces := v_bf_pieces;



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

    v_running_pieces := round(v_running_pieces + r.piece_qty_delta, 2);

    v_has_exact_pcs := (v_is_cw AND ABS(r.piece_qty_delta) >= 0.01);

    v_row_count_bal := CASE

      WHEN v_is_cw THEN round(v_running_pieces, 0)

      ELSE round(v_running / v_divisor, 4)

    END;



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

      'balance_recipe_qty', CASE WHEN v_is_cw THEN round(v_row_count_bal * v_divisor, 2) ELSE round(v_running, 2) END,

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

      'balance_count_qty', v_row_count_bal,

      'total_cost_ex_vat', r.total_cost_ex_vat

    ));

  END LOOP;



  SELECT COALESCE(SUM(qty_delta), 0), COALESCE(SUM(piece_qty_delta), 0)

  INTO v_total_branch_recipe, v_total_branch_pieces

  FROM fnb.stock_ledger

  WHERE branch_code = p_branch_code

    AND item_id = p_item_id;



  -- For catch-weight produce (Single-Point Depletion at BAR_ISSUE_OUT), do NOT double-count POS_SALE_OUT!

  SELECT

    GREATEST(

      0,

      COALESCE(ABS(SUM(qty_delta) FILTER (

        WHERE (

          (v_is_cw AND tx_type IN ('BAR_ISSUE_OUT', 'NIGHT_WASTE_OUT'))

          OR (NOT v_is_cw AND tx_type IN ('POS_SALE_OUT', 'BAR_ISSUE_OUT', 'CALIBRATION_OUT', 'COFFEE_CALIBRATION', 'NIGHT_WASTE_OUT', 'DRINK_ERROR_WASTE_OUT', 'STAFF_DRINK_OUT'))

        ) AND qty_delta < 0

      )), 0)

      - COALESCE(SUM(qty_delta) FILTER (WHERE tx_type = 'VOID_RETURN_IN' AND qty_delta > 0), 0)

    ),

    COALESCE(ABS(SUM(piece_qty_delta) FILTER (

      WHERE tx_type IN ('BAR_ISSUE_OUT', 'NIGHT_WASTE_OUT') AND piece_qty_delta < 0

    )), 0),

    MIN(tx_date) FILTER (

      WHERE (

        (v_is_cw AND tx_type IN ('BAR_ISSUE_OUT', 'NIGHT_WASTE_OUT'))

        OR (NOT v_is_cw AND tx_type IN ('POS_SALE_OUT', 'BAR_ISSUE_OUT', 'CALIBRATION_OUT', 'COFFEE_CALIBRATION', 'NIGHT_WASTE_OUT', 'DRINK_ERROR_WASTE_OUT', 'STAFF_DRINK_OUT'))

      ) AND qty_delta < 0

    )

  INTO v_used_14d_recipe, v_used_14d_pieces, v_first_use_date

  FROM fnb.stock_ledger

  WHERE branch_code = p_branch_code

    AND item_id = p_item_id

    AND tx_date BETWEEN (v_today - 13) AND v_today;



  IF v_used_14d_recipe > 0 AND v_first_use_date IS NOT NULL THEN

    v_window_days := LEAST(14, GREATEST((v_today - v_first_use_date) + 1, 3));

    v_avg_daily_recipe := round(v_used_14d_recipe / v_window_days, 2);

    v_avg_daily_count := CASE

      WHEN v_is_cw AND v_used_14d_pieces > 0 THEN round(v_used_14d_pieces / v_window_days, 2)

      ELSE round(v_avg_daily_recipe / v_divisor, 2)

    END;

    IF v_is_cw AND v_avg_daily_count > 0 THEN

      v_days_of_supply := round(GREATEST(v_total_branch_pieces, 0) / v_avg_daily_count, 1);

    ELSIF v_avg_daily_recipe > 0 THEN

      v_days_of_supply := round(GREATEST(v_total_branch_recipe, 0) / v_avg_daily_recipe, 1);

    END IF;

  END IF;



  RETURN jsonb_build_object(

    'ok', true,

    'item_id', v_item.id,

    'short_code', v_item.short_code,

    'name_th', v_item.name_th,

    'is_catch_weight_produce', v_is_cw,

    'allow_decimal_count_qty', CASE WHEN v_is_cw THEN false ELSE COALESCE(v_item.allow_decimal_count_qty, false) END,

    'recipe_uom', v_item.recipe_uom,

    'base_uom_label', COALESCE(NULLIF(btrim(v_item.base_uom_label), ''), v_item.recipe_uom),

    'count_uom', v_display_uom,

    'recipe_per_count_uom', v_divisor,

    'has_carton_uom', CASE WHEN v_is_cw THEN false ELSE COALESCE(v_item.has_carton_uom, false) END,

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

    'brought_forward_count_qty', CASE WHEN v_is_cw THEN round(v_bf_pieces, 0) ELSE round(v_bf_recipe / v_divisor, 4) END,

    'closing_recipe_qty', CASE WHEN v_is_cw THEN round(v_running_pieces * v_divisor, 2) ELSE round(v_running, 2) END,

    'closing_count_qty', CASE

      WHEN v_is_cw THEN round(v_running_pieces, 0)

      WHEN COALESCE(v_item.allow_decimal_count_qty, false) THEN round(v_running / v_divisor, 2)

      ELSE trunc(v_running / v_divisor)

    END,

    'closing_open_recipe_qty', CASE

      WHEN v_is_cw OR v_divisor <= 1 OR v_running <= 0 THEN 0

      ELSE round(mod(v_running, v_divisor), 0)

    END,

    'open_remainder_recipe_qty', CASE

      WHEN v_is_cw OR v_divisor <= 1 OR v_running <= 0 THEN 0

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
;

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
;

-- fnb.issue_catch_weight_produce_slice
CREATE OR REPLACE FUNCTION fnb.issue_catch_weight_produce_slice(p_branch_code character varying, p_work_date date, p_shift_instance character varying, p_item_id uuid, p_piece_count integer, p_actual_sliced_grams numeric DEFAULT NULL::numeric, p_staff_name text DEFAULT 'พนักงาน'::text, p_line_user_id character varying DEFAULT NULL::character varying, p_photo_urls text[] DEFAULT '{}'::text[], p_notes text DEFAULT NULL::text, p_source_ref_type character varying DEFAULT 'FRUIT_SLICE_ISSUE'::character varying, p_from_location_code character varying DEFAULT NULL::character varying)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'fnb', 'holding', 'public'
AS $function$

DECLARE

  v_branch fnb.branches%ROWTYPE;

  v_item fnb.items%ROWTYPE;

  v_recent fnb.bar_wip_batches%ROWTYPE;

  v_back_loc VARCHAR(40);

  v_sub_loc VARCHAR(40);

  v_wh_loc VARCHAR(40);

  v_from_loc VARCHAR(40);

  v_back_avail NUMERIC(14,4) := 0;

  v_sub_avail NUMERIC(14,4) := 0;

  v_wh_avail NUMERIC(14,4) := 0;

  v_avg_gross_g NUMERIC(8,2);

  v_yield_pct NUMERIC(5,2);

  v_gross_deduct_g NUMERIC(14,4);

  v_usable_net_g NUMERIC(14,4);

  v_is_est BOOLEAN := false;

  v_total_cost NUMERIC(12,2);

  v_expires_at TIMESTAMPTZ;

  v_sticker TEXT;

  v_batch_id UUID;

  v_batch_no VARCHAR(35);

  v_pc_label VARCHAR(20);

BEGIN

  IF COALESCE(p_piece_count, 0) <= 0 THEN

    RETURN jsonb_build_object('ok', false, 'error', 'กรุณาระบุจำนวนลูกที่หั่นเป็นจำนวนเต็มมากกว่า 0');

  END IF;



  SELECT * INTO v_branch FROM fnb.branches WHERE branch_code = p_branch_code;

  IF NOT FOUND THEN

    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบข้อมูลสาขา');

  END IF;



  SELECT * INTO v_item FROM fnb.items WHERE id = p_item_id AND brand_scope = v_branch.brand_code;

  IF NOT FOUND THEN

    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบข้อมูลวัตถุดิบของแบรนด์นี้');

  END IF;



  v_pc_label := COALESCE(NULLIF(btrim(v_item.piece_uom_label), ''), 'ลูก');



  -- Auto-close any stale DAILY_EOD slice batches from earlier dates

  UPDATE fnb.bar_wip_batches

  SET batch_status = 'CLOSED_EOD',

      closed_at = COALESCE(closed_at, now()),

      closed_by_name = COALESCE(closed_by_name, 'ระบบเคลียร์สิ้นวันอัตโนมัติ'),

      updated_at = now()

  WHERE branch_code = p_branch_code

    AND item_id = p_item_id

    AND shelf_life_mode = 'DAILY_EOD'

    AND batch_status = 'ACTIVE'

    AND work_date < p_work_date;



  -- 30-Second Anti-Double-Tap Shield

  SELECT * INTO v_recent

  FROM fnb.bar_wip_batches

  WHERE branch_code = p_branch_code

    AND work_date = p_work_date

    AND item_id = p_item_id

    AND sliced_piece_count = p_piece_count

    AND opened_by_name = p_staff_name

    AND COALESCE(is_voided_duplicate, false) = false

    AND opened_at >= (now() - INTERVAL '30 seconds')

  ORDER BY opened_at DESC

  LIMIT 1;



  IF FOUND THEN

    RETURN jsonb_build_object(

      'ok', true,

      'deduplicated', true,

      'batch_id', v_recent.id,

      'batch_no', v_recent.batch_no,

      'sliced_piece_count', v_recent.sliced_piece_count,

      'actual_usable_qty', v_recent.actual_usable_qty,

      'is_estimated_net_weight', v_recent.is_estimated_net_weight,

      'sticker_label_text', v_recent.sticker_label_text

    );

  END IF;



  SELECT location_code INTO v_back_loc FROM fnb.storage_locations WHERE branch_code = p_branch_code AND zone_type = 'BACKROOM' AND is_active = true ORDER BY sort_order LIMIT 1;

  SELECT location_code INTO v_sub_loc FROM fnb.storage_locations WHERE branch_code = p_branch_code AND zone_type = 'SUB_STOCK' AND is_active = true ORDER BY sort_order LIMIT 1;

  SELECT location_code INTO v_wh_loc FROM fnb.storage_locations WHERE branch_code = p_branch_code AND zone_type = 'WAREHOUSE' AND is_active = true ORDER BY sort_order LIMIT 1;



  v_avg_gross_g := fnb.get_effective_grams_per_piece(p_branch_code, v_item.id);

  v_yield_pct := COALESCE(v_item.prep_yield_pct, 80.00);

  v_gross_deduct_g := round(p_piece_count * v_avg_gross_g, 2);



  IF p_from_location_code IS NOT NULL AND btrim(p_from_location_code) <> '' THEN

    SELECT location_code INTO v_from_loc

    FROM fnb.storage_locations

    WHERE branch_code = p_branch_code

      AND location_code = btrim(p_from_location_code)

      AND zone_type <> 'FRONT_DISPLAY'

      AND is_active = true

    LIMIT 1;

  END IF;



  -- Smart Source-Zone Cascade if selected zone has insufficient whole pieces

  IF v_from_loc IS NOT NULL THEN

    IF COALESCE((SELECT SUM(piece_qty_delta) FROM fnb.stock_ledger WHERE branch_code = p_branch_code AND location_code = v_from_loc AND item_id = v_item.id), 0) < p_piece_count THEN

      v_from_loc := NULL;

    END IF;

  END IF;



  IF v_from_loc IS NULL THEN

    v_sub_avail := CASE WHEN v_sub_loc IS NOT NULL THEN COALESCE((SELECT SUM(piece_qty_delta) FROM fnb.stock_ledger WHERE branch_code = p_branch_code AND location_code = v_sub_loc AND item_id = v_item.id), 0) ELSE 0 END;

    v_back_avail := CASE WHEN v_back_loc IS NOT NULL THEN COALESCE((SELECT SUM(piece_qty_delta) FROM fnb.stock_ledger WHERE branch_code = p_branch_code AND location_code = v_back_loc AND item_id = v_item.id), 0) ELSE 0 END;

    v_wh_avail := CASE WHEN v_wh_loc IS NOT NULL THEN COALESCE((SELECT SUM(piece_qty_delta) FROM fnb.stock_ledger WHERE branch_code = p_branch_code AND location_code = v_wh_loc AND item_id = v_item.id), 0) ELSE 0 END;



    IF v_sub_loc IS NOT NULL AND v_sub_avail >= p_piece_count THEN

      v_from_loc := v_sub_loc;

    ELSIF v_back_loc IS NOT NULL AND v_back_avail >= p_piece_count THEN

      v_from_loc := v_back_loc;

    ELSIF v_wh_loc IS NOT NULL AND v_wh_avail >= p_piece_count THEN

      v_from_loc := v_wh_loc;

    ELSE

      v_from_loc := COALESCE(NULLIF(btrim(p_from_location_code), ''), v_sub_loc, v_back_loc, v_wh_loc);

    END IF;

  END IF;



  IF p_actual_sliced_grams IS NOT NULL AND p_actual_sliced_grams > 0 THEN

    v_usable_net_g := round(p_actual_sliced_grams, 1);

    v_is_est := false;

  ELSE

    v_usable_net_g := round(v_gross_deduct_g * (v_yield_pct / 100.0), 1);

    v_is_est := true;

  END IF;



  v_total_cost := round(v_gross_deduct_g * COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0), 2);

  v_expires_at := ((p_work_date::text || ' 23:59:59')::timestamp AT TIME ZONE 'Asia/Bangkok');



  v_sticker := format('หั่น %s %s (เนื้อ %s g%s) · เคลียร์สิ้นวัน',

    p_piece_count, v_pc_label, fnb.format_clean_qty(v_usable_net_g),

    CASE WHEN v_is_est THEN ' · ค่าเฉลี่ย' ELSE ' · ชั่งจริง' END

  );



  v_batch_no := 'SLI-' || to_char(p_work_date, 'YYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 5));



  INSERT INTO fnb.bar_wip_batches (

    batch_no, branch_code, brand_code, work_date, shift_instance,

    batch_kind, item_id, brew_portion_mode,

    packs_deducted, pack_uom, recipe_uom,

    theoretical_full_qty, actual_usable_qty,

    sliced_piece_count, is_estimated_net_weight,

    total_issued_cost_thb, unbrewed_rule_cost_thb,

    shelf_life_mode, opened_at, expires_at, sticker_label_text,

    opened_by_name, opened_by_line_user_id, open_photo_urls,

    source_ref_type, notes

  )

  VALUES (

    v_batch_no, p_branch_code, v_branch.brand_code, p_work_date, COALESCE(p_shift_instance, 'SHIFT_1'),

    'OPEN_ITEM', v_item.id, 'FULL_RECIPE',

    p_piece_count, v_pc_label, 'g',

    v_gross_deduct_g, v_usable_net_g,

    p_piece_count, v_is_est,

    v_total_cost, 0,

    'DAILY_EOD', now(), v_expires_at, v_sticker,

    p_staff_name, p_line_user_id, COALESCE(p_photo_urls, '{}'),

    COALESCE(p_source_ref_type, 'FRUIT_SLICE_ISSUE'),

    CONCAT_WS(' · ', format('เบิกจาก %s', COALESCE(v_from_loc, 'หลังร้าน')), COALESCE(NULLIF(btrim(p_notes), ''), v_sticker))

  )

  RETURNING id INTO v_batch_id;



  INSERT INTO fnb.stock_ledger (

    branch_code, location_code, item_id, tx_date, tx_type,

    qty_delta, piece_qty_delta,

    unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name

  )

  VALUES (

    p_branch_code, v_from_loc, v_item.id, p_work_date, 'BAR_ISSUE_OUT',

    -v_gross_deduct_g, -p_piece_count,

    COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0), v_total_cost,

    'bar_wip_batches', v_batch_id,

    CONCAT_WS(' · ', format('เบิกจาก %s', COALESCE(v_from_loc, 'หลังร้าน')), v_sticker),

    p_staff_name

  );



  RETURN jsonb_build_object(

    'ok', true,

    'batch_id', v_batch_id,

    'batch_no', v_batch_no,

    'from_location_code', v_from_loc,

    'sliced_piece_count', p_piece_count,

    'piece_uom_label', v_pc_label,

    'gross_deducted_grams', v_gross_deduct_g,

    'actual_usable_qty', v_usable_net_g,

    'is_estimated_net_weight', v_is_est,

    'total_issued_cost_thb', v_total_cost,

    'sticker_label_text', v_sticker

  );

END;

$function$
;

-- fnb.issue_bar_wip_batch
CREATE OR REPLACE FUNCTION fnb.issue_bar_wip_batch(p_branch_code character varying, p_work_date date, p_shift_instance character varying, p_batch_kind character varying, p_prep_base_code character varying DEFAULT NULL::character varying, p_item_id uuid DEFAULT NULL::uuid, p_brew_portion_mode character varying DEFAULT 'FULL_RECIPE'::character varying, p_pack_qty numeric DEFAULT 1, p_staff_name text DEFAULT 'พนักงาน'::text, p_line_user_id character varying DEFAULT NULL::character varying, p_photo_urls text[] DEFAULT '{}'::text[], p_notes text DEFAULT NULL::text, p_source_ref_type character varying DEFAULT 'MANUAL_BAR_ISSUE'::character varying, p_source_ref_id uuid DEFAULT NULL::uuid, p_from_location_code character varying DEFAULT NULL::character varying, p_prev_close_reason character varying DEFAULT 'CONSUMED_EMPTY'::character varying)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'fnb', 'holding', 'public'
AS $function$

DECLARE

  v_branch fnb.branches%ROWTYPE;

  v_base fnb.prep_bases%ROWTYPE;

  v_bline RECORD;

  v_item fnb.items%ROWTYPE;

  v_rule RECORD;

  v_sauce_days INTEGER;

  v_recent fnb.bar_wip_batches%ROWTYPE;

  v_batch_id UUID;

  v_batch_no VARCHAR(35);

  v_portion VARCHAR(30);

  v_norm_portion VARCHAR(30);

  v_ratio NUMERIC(12,4);

  v_yield_ratio NUMERIC(12,4);

  v_qty_txt TEXT;

  v_theo_qty NUMERIC(14,4);

  v_usable_qty NUMERIC(14,4);

  v_raw_deduct NUMERIC(14,4);

  v_line_cost NUMERIC(12,2);

  v_total_cost NUMERIC(12,2) := 0;

  v_unbrewed_cost NUMERIC(12,2) := 0;

  v_sl_mode VARCHAR(25) := 'DAYS_AFTER_OPEN';

  v_sl_val INTEGER := 5;

  v_expires_at TIMESTAMPTZ;

  v_sticker TEXT;

  v_back_loc VARCHAR(40);

  v_sub_loc VARCHAR(40);

  v_wh_loc VARCHAR(40);

  v_front_loc VARCHAR(40);

  v_from_loc VARCHAR(40);

  v_brew_loc VARCHAR(40);

  v_front_avail NUMERIC(14,4) := 0;

  v_sub_avail NUMERIC(14,4) := 0;

  v_back_avail NUMERIC(14,4) := 0;

  v_wh_avail NUMERIC(14,4) := 0;

  v_from_avail NUMERIC(14,4) := 0;

  v_is_bar_sauce BOOLEAN := false;

  v_left NUMERIC(12,4);

  v_take NUMERIC(12,4);

  r_lot RECORD;

  v_dest_lot_id UUID;

BEGIN

  SELECT * INTO v_branch FROM fnb.branches WHERE branch_code = p_branch_code;

  IF NOT FOUND THEN

    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบข้อมูลสาขา');

  END IF;



  SELECT location_code INTO v_back_loc

  FROM fnb.storage_locations

  WHERE branch_code = p_branch_code AND zone_type = 'BACKROOM' AND is_active = true

  ORDER BY sort_order LIMIT 1;



  SELECT location_code INTO v_sub_loc

  FROM fnb.storage_locations

  WHERE branch_code = p_branch_code AND zone_type = 'SUB_STOCK' AND is_active = true

  ORDER BY sort_order LIMIT 1;



  SELECT location_code INTO v_wh_loc

  FROM fnb.storage_locations

  WHERE branch_code = p_branch_code AND zone_type = 'WAREHOUSE' AND is_active = true

  ORDER BY sort_order LIMIT 1;



  SELECT location_code INTO v_front_loc

  FROM fnb.storage_locations

  WHERE branch_code = p_branch_code AND (is_pos_deduction_source = true OR zone_type = 'FRONT_DISPLAY') AND is_active = true

  ORDER BY CASE WHEN is_pos_deduction_source = true THEN 0 ELSE 1 END, sort_order LIMIT 1;



  IF v_front_loc IS NULL THEN

    v_front_loc := p_branch_code || '-FRONT';

  END IF;



  IF p_from_location_code IS NOT NULL AND btrim(p_from_location_code) <> '' THEN

    SELECT location_code INTO v_from_loc

    FROM fnb.storage_locations

    WHERE branch_code = p_branch_code AND location_code = btrim(p_from_location_code) AND is_active = true

    LIMIT 1;

  END IF;

  v_from_loc := COALESCE(v_from_loc, v_back_loc, v_sub_loc, v_wh_loc);



  v_batch_no := 'WIP-' || to_char(p_work_date, 'YYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 5));

  v_portion := COALESCE(NULLIF(upper(btrim(p_brew_portion_mode)), ''), 'FULL_RECIPE');



  -- CASE 1: PREP_BASE

  IF upper(btrim(p_batch_kind)) = 'PREP_BASE' THEN

    SELECT * INTO v_base

    FROM fnb.prep_bases

    WHERE brand_code = v_branch.brand_code

      AND base_code = upper(btrim(p_prep_base_code));



    IF NOT FOUND THEN

      RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบรหัสเบสของแบรนด์นี้');

    END IF;



    IF v_portion = 'HALF_LIQUID_FULL_PACK' THEN

      v_ratio := 1.0000;

      v_yield_ratio := 0.5000;

      v_norm_portion := 'HALF_LIQUID_FULL_PACK';

    ELSE

      v_ratio := CASE

        WHEN v_portion = 'PCT_25' THEN 0.25

        WHEN v_portion = 'PCT_50' THEN 0.50

        WHEN v_portion = 'PCT_75' THEN 0.75

        ELSE GREATEST(COALESCE(p_pack_qty, 1), 0.10)

      END;

      v_yield_ratio := v_ratio;

      v_norm_portion := CASE

        WHEN abs(v_ratio - 0.25) < 0.01 THEN 'PCT_25'

        WHEN abs(v_ratio - 0.50) < 0.01 THEN 'PCT_50'

        WHEN abs(v_ratio - 0.75) < 0.01 THEN 'PCT_75'

        WHEN abs(v_ratio - 1.00) < 0.01 THEN 'FULL_RECIPE'

        ELSE 'CUSTOM_RATIO'

      END;

    END IF;



    SELECT * INTO v_recent

    FROM fnb.bar_wip_batches

    WHERE branch_code = p_branch_code

      AND work_date = p_work_date

      AND batch_kind = 'PREP_BASE'

      AND prep_base_code = v_base.base_code

      AND abs(COALESCE(packs_deducted, 0) - v_ratio) < 0.01

      AND opened_by_name = p_staff_name

      AND COALESCE(is_voided_duplicate, false) = false

      AND opened_at >= (now() - INTERVAL '45 seconds')

    ORDER BY opened_at DESC

    LIMIT 1;



    IF FOUND THEN

      RETURN jsonb_build_object(

        'ok', true, 'deduplicated', true, 'batch_id', v_recent.id, 'batch_no', v_recent.batch_no,

        'actual_usable_qty', v_recent.actual_usable_qty, 'total_issued_cost_thb', v_recent.total_issued_cost_thb,

        'sticker_label_text', v_recent.sticker_label_text, 'expires_at', v_recent.expires_at

      );

    END IF;



    v_theo_qty := round(v_ratio * v_base.yield_qty_ml, 2);

    v_usable_qty := round(v_yield_ratio * v_base.yield_qty_ml, 2);

    v_expires_at := ((p_work_date::text || ' 23:59:59')::timestamp AT TIME ZONE 'Asia/Bangkok');

    v_sticker := CASE

      WHEN v_norm_portion = 'HALF_LIQUID_FULL_PACK'

        THEN format('ครึ่งหม้อ (%s ml · ตัดใบชาเต็มถุง) · เคลียร์สิ้นวัน', fnb.format_clean_qty(v_usable_qty))

      ELSE format('%s%% (%s ml) · เคลียร์สิ้นวัน', fnb.format_clean_qty(v_yield_ratio * 100), fnb.format_clean_qty(v_usable_qty))

    END;



    INSERT INTO fnb.bar_wip_batches (

      batch_no, branch_code, brand_code, work_date, shift_instance,

      batch_kind, prep_base_code, brew_portion_mode,

      packs_deducted, pack_uom, recipe_uom,

      theoretical_full_qty, actual_usable_qty,

      total_issued_cost_thb, unbrewed_rule_cost_thb,

      shelf_life_mode, opened_at, expires_at, sticker_label_text,

      opened_by_name, opened_by_line_user_id, open_photo_urls,

      source_ref_type, source_ref_id, notes

    )

    VALUES (

      v_batch_no, p_branch_code, v_branch.brand_code, p_work_date, COALESCE(p_shift_instance, 'SHIFT_1'),

      'PREP_BASE', v_base.base_code, v_norm_portion,

      v_ratio, 'สัดส่วนสูตร', 'ml',

      v_theo_qty, v_usable_qty, 0, 0,

      'DAILY_EOD', now(), v_expires_at, v_sticker,

      p_staff_name, p_line_user_id, COALESCE(p_photo_urls, '{}'),

      COALESCE(p_source_ref_type, 'MANUAL_BAR_ISSUE'), p_source_ref_id, p_notes

    )

    RETURNING id INTO v_batch_id;



    FOR v_bline IN

      SELECT l.input_recipe_qty, i.id AS raw_item_id, i.recipe_uom, i.moving_avg_cost_per_recipe_unit

      FROM fnb.prep_base_lines l

      JOIN fnb.items i ON i.id = l.item_id

      WHERE l.brand_code = v_branch.brand_code AND l.base_code = v_base.base_code AND l.is_active = true

    LOOP

      v_raw_deduct := round(v_ratio * v_bline.input_recipe_qty, 4);

      v_line_cost := round(v_raw_deduct * COALESCE(v_bline.moving_avg_cost_per_recipe_unit, 0), 2);

      v_total_cost := v_total_cost + v_line_cost;



      SELECT COALESCE(SUM(qty_delta), 0) INTO v_front_avail

      FROM fnb.stock_ledger

      WHERE branch_code = p_branch_code AND location_code = v_front_loc AND item_id = v_bline.raw_item_id;



      v_sub_avail := CASE WHEN v_sub_loc IS NOT NULL THEN COALESCE((

        SELECT SUM(qty_delta) FROM fnb.stock_ledger

        WHERE branch_code = p_branch_code AND location_code = v_sub_loc AND item_id = v_bline.raw_item_id

      ), 0) ELSE 0 END;



      v_back_avail := CASE WHEN v_back_loc IS NOT NULL THEN COALESCE((

        SELECT SUM(qty_delta) FROM fnb.stock_ledger

        WHERE branch_code = p_branch_code AND location_code = v_back_loc AND item_id = v_bline.raw_item_id

      ), 0) ELSE 0 END;



      v_wh_avail := CASE WHEN v_wh_loc IS NOT NULL THEN COALESCE((

        SELECT SUM(qty_delta) FROM fnb.stock_ledger

        WHERE branch_code = p_branch_code AND location_code = v_wh_loc AND item_id = v_bline.raw_item_id

      ), 0) ELSE 0 END;



      SELECT EXISTS (

        SELECT 1 FROM fnb.bar_sauce_configs

        WHERE brand_code = v_branch.brand_code AND item_id = v_bline.raw_item_id AND is_active = true

      ) INTO v_is_bar_sauce;



      v_brew_loc := CASE

        WHEN v_front_avail >= v_raw_deduct OR v_is_bar_sauce THEN v_front_loc

        WHEN p_from_location_code IS NOT NULL AND btrim(p_from_location_code) <> '' THEN v_from_loc

        WHEN v_sub_loc IS NOT NULL AND v_sub_avail >= v_raw_deduct THEN v_sub_loc

        WHEN v_back_loc IS NOT NULL AND v_back_avail >= v_raw_deduct THEN v_back_loc

        WHEN v_wh_loc IS NOT NULL AND v_wh_avail >= v_raw_deduct THEN v_wh_loc

        ELSE COALESCE(v_front_loc, v_back_loc)

      END;



      INSERT INTO fnb.stock_ledger (

        branch_code, location_code, item_id, tx_date, tx_type, qty_delta,

        unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name

      )

      VALUES (

        p_branch_code, v_brew_loc, v_bline.raw_item_id, p_work_date, 'BAR_ISSUE_OUT', -v_raw_deduct,

        COALESCE(v_bline.moving_avg_cost_per_recipe_unit, 0), v_line_cost,

        'bar_wip_batches', v_batch_id,

        format('ต้มเบส %s (%s%%) ใช้ %s %s', v_base.base_code, fnb.format_clean_qty(v_ratio * 100), fnb.format_clean_qty(v_raw_deduct), v_bline.recipe_uom),

        p_staff_name

      );

    END LOOP;



    v_unbrewed_cost := CASE WHEN v_norm_portion = 'HALF_LIQUID_FULL_PACK' THEN round(v_total_cost * 0.5, 2) ELSE 0 END;

    UPDATE fnb.bar_wip_batches

    SET total_issued_cost_thb = v_total_cost,

        unbrewed_rule_cost_thb = v_unbrewed_cost

    WHERE id = v_batch_id;



    RETURN jsonb_build_object(

      'ok', true, 'batch_id', v_batch_id, 'batch_no', v_batch_no,

      'actual_usable_qty', v_usable_qty, 'total_issued_cost_thb', v_total_cost,

      'sticker_label_text', v_sticker, 'expires_at', v_expires_at

    );

  END IF;



  -- CASE 2: OPEN_ITEM (ย้ายคลังเข้าตู้หน้า พร้อม Smart Source-Zone Cascade จากคลังที่มีสต็อกจริง)

  SELECT * INTO v_item FROM fnb.items WHERE id = p_item_id AND brand_scope = v_branch.brand_code;

  IF NOT FOUND THEN

    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบรายการวัตถุดิบของแบรนด์นี้');

  END IF;



  IF NOT COALESCE(v_item.allow_decimal_count_qty, false) AND p_pack_qty <> trunc(p_pack_qty) THEN

    RETURN jsonb_build_object('ok', false, 'error', format('วัตถุดิบ "%s" เบิกเป็น "%s" (จำนวนเต็ม) ห้ามใส่ทศนิยม', v_item.name_th, v_item.count_uom));

  END IF;



  v_ratio := GREATEST(COALESCE(p_pack_qty, 1), 0.05);



  SELECT * INTO v_recent

  FROM fnb.bar_wip_batches

  WHERE branch_code = p_branch_code

    AND work_date = p_work_date

    AND batch_kind = 'OPEN_ITEM'

    AND item_id = v_item.id

    AND abs(COALESCE(packs_deducted, 0) - v_ratio) < 0.01

    AND opened_by_name = p_staff_name

    AND COALESCE(is_voided_duplicate, false) = false

    AND opened_at >= (now() - INTERVAL '45 seconds')

  ORDER BY opened_at DESC

  LIMIT 1;



  IF FOUND THEN

    RETURN jsonb_build_object(

      'ok', true, 'deduplicated', true, 'batch_id', v_recent.id, 'batch_no', v_recent.batch_no,

      'actual_usable_qty', v_recent.actual_usable_qty, 'total_issued_cost_thb', v_recent.total_issued_cost_thb,

      'sticker_label_text', v_recent.sticker_label_text, 'expires_at', v_recent.expires_at

    );

  END IF;



  v_qty_txt := fnb.format_clean_qty(v_ratio);

  v_theo_qty := round(v_ratio * COALESCE(v_item.recipe_per_count_uom, 1), 4);

  v_total_cost := round(v_theo_qty * COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0), 2);



  IF v_from_loc IS NOT NULL THEN

    SELECT COALESCE(SUM(qty_delta), 0) INTO v_from_avail

    FROM fnb.stock_ledger

    WHERE branch_code = p_branch_code AND location_code = v_from_loc AND item_id = v_item.id;

  END IF;



  IF COALESCE(v_from_avail, 0) < v_theo_qty THEN

    v_sub_avail := CASE WHEN v_sub_loc IS NOT NULL THEN COALESCE((SELECT SUM(qty_delta) FROM fnb.stock_ledger WHERE branch_code = p_branch_code AND location_code = v_sub_loc AND item_id = v_item.id), 0) ELSE 0 END;

    v_back_avail := CASE WHEN v_back_loc IS NOT NULL THEN COALESCE((SELECT SUM(qty_delta) FROM fnb.stock_ledger WHERE branch_code = p_branch_code AND location_code = v_back_loc AND item_id = v_item.id), 0) ELSE 0 END;

    v_wh_avail := CASE WHEN v_wh_loc IS NOT NULL THEN COALESCE((SELECT SUM(qty_delta) FROM fnb.stock_ledger WHERE branch_code = p_branch_code AND location_code = v_wh_loc AND item_id = v_item.id), 0) ELSE 0 END;



    IF v_sub_loc IS NOT NULL AND v_sub_avail >= v_theo_qty THEN

      v_from_loc := v_sub_loc;

    ELSIF v_back_loc IS NOT NULL AND v_back_avail >= v_theo_qty THEN

      v_from_loc := v_back_loc;

    ELSIF v_wh_loc IS NOT NULL AND v_wh_avail >= v_theo_qty THEN

      v_from_loc := v_wh_loc;

    END IF;

  END IF;



  IF v_item.item_category = 'PACKAGING' OR COALESCE(v_item.requires_expiry_tracking, true) = false THEN

    v_sl_mode := 'NONE';

    v_sl_val := 0;

    v_expires_at := ((p_work_date + 365)::text || ' 23:59:59')::timestamp AT TIME ZONE 'Asia/Bangkok';

    v_sticker := format('เบิกขึ้นหน้าบาร์ %s %s', v_qty_txt, v_item.count_uom);

  ELSE

    SELECT opened_shelf_life_days INTO v_sauce_days

    FROM fnb.bar_sauce_configs

    WHERE brand_code = v_branch.brand_code AND item_id = v_item.id AND is_active = true

    LIMIT 1;



    IF COALESCE(v_sauce_days, 0) > 0 THEN

      v_sl_mode := 'DAYS_AFTER_OPEN';

      v_sl_val := v_sauce_days;

    ELSE

      SELECT open_shelf_life_mode, open_shelf_life_value

      INTO v_rule

      FROM fnb.item_open_shelf_life_rules

      WHERE item_id = v_item.id AND brand_code IN (v_branch.brand_code, 'ALL')

      ORDER BY CASE WHEN brand_code = v_branch.brand_code THEN 0 ELSE 1 END

      LIMIT 1;



      IF FOUND AND v_rule.open_shelf_life_mode <> 'NONE' THEN

        v_sl_mode := v_rule.open_shelf_life_mode;

        v_sl_val := GREATEST(COALESCE(v_rule.open_shelf_life_value, 1), 1);

      ELSE

        v_sl_mode := 'DAYS_AFTER_OPEN';

        v_sl_val := 5;

      END IF;

    END IF;



    IF v_sl_mode = 'DAILY_EOD' THEN

      v_expires_at := ((p_work_date::text || ' 23:59:59')::timestamp AT TIME ZONE 'Asia/Bangkok');

      v_sticker := format('%s %s · เคลียร์สิ้นวัน', v_qty_txt, v_item.count_uom);

    ELSIF v_sl_mode = 'HOURS_AFTER_OPEN' THEN

      v_expires_at := now() + make_interval(hours => GREATEST(v_sl_val, 1));

      v_sticker := format('%s %s · หมดอายุ %s น.', v_qty_txt, v_item.count_uom, to_char(v_expires_at AT TIME ZONE 'Asia/Bangkok', 'DD/MM/YYYY HH24:MI'));

    ELSE

      v_expires_at := (((p_work_date + GREATEST(v_sl_val, 1))::text || ' 22:00:00')::timestamp AT TIME ZONE 'Asia/Bangkok');

      v_sticker := format('%s %s (แกะใหม่) · หมดอายุ %s', v_qty_txt, v_item.count_uom, to_char(p_work_date + GREATEST(v_sl_val, 1), 'DD/MM/YYYY'));

    END IF;

  END IF;



  IF v_sl_mode <> 'NONE' THEN

    UPDATE fnb.bar_wip_batches

    SET batch_status = CASE WHEN upper(COALESCE(p_prev_close_reason, '')) = 'EXPIRED_DUMPED' THEN 'EXPIRED_DUMPED' ELSE 'CONSUMED_EMPTY' END,

        closed_at = now(),

        closed_by_name = p_staff_name,

        notes = CONCAT_WS(' · ', notes, CASE WHEN upper(COALESCE(p_prev_close_reason, '')) = 'EXPIRED_DUMPED' THEN 'ขวดเดิมหมดอายุ' ELSE 'ขวดเดิมใช้หมดปกติ' END)

    WHERE branch_code = p_branch_code

      AND batch_kind = 'OPEN_ITEM'

      AND item_id = v_item.id

      AND batch_status = 'ACTIVE'

      AND COALESCE(is_voided_duplicate, false) = false;

  END IF;



  INSERT INTO fnb.bar_wip_batches (

    batch_no, branch_code, brand_code, work_date, shift_instance,

    batch_kind, item_id, brew_portion_mode,

    packs_deducted, pack_uom, recipe_uom,

    theoretical_full_qty, actual_usable_qty,

    total_issued_cost_thb, unbrewed_rule_cost_thb,

    shelf_life_mode, opened_at, expires_at, sticker_label_text,

    opened_by_name, opened_by_line_user_id, open_photo_urls,

    source_ref_type, source_ref_id, notes

  )

  VALUES (

    v_batch_no, p_branch_code, v_branch.brand_code, p_work_date, COALESCE(p_shift_instance, 'SHIFT_1'),

    'OPEN_ITEM', v_item.id, 'FULL_RECIPE',

    v_ratio, v_item.count_uom, v_item.recipe_uom,

    v_theo_qty, v_theo_qty, 0, 0,

    v_sl_mode, now(), v_expires_at, v_sticker,

    p_staff_name, p_line_user_id, COALESCE(p_photo_urls, '{}'),

    COALESCE(p_source_ref_type, 'MANUAL_BAR_ISSUE'), p_source_ref_id,

    CONCAT_WS(' · ', format('เบิกจาก %s ขึ้นหน้าบาร์', COALESCE(v_from_loc, 'หลังร้าน')), NULLIF(btrim(COALESCE(p_notes, '')), ''))

  )

  RETURNING id INTO v_batch_id;



  IF v_from_loc IS NOT NULL AND v_from_loc <> v_front_loc THEN

    INSERT INTO fnb.stock_ledger (

      branch_code, location_code, item_id, tx_date, tx_type, qty_delta,

      unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name

    )

    VALUES

      (

        p_branch_code, v_from_loc, v_item.id, p_work_date, 'TRANSFER_OUT', -v_theo_qty,

        COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0), v_total_cost,

        'bar_wip_batches', v_batch_id,

        format('เบิกย้ายขึ้นหน้าบาร์ %s %s (%s -> %s)', v_qty_txt, v_item.count_uom, v_from_loc, v_front_loc),

        p_staff_name

      ),

      (

        p_branch_code, v_front_loc, v_item.id, p_work_date, 'TRANSFER_IN', v_theo_qty,

        COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0), v_total_cost,

        'bar_wip_batches', v_batch_id,

        format('รับขึ้นหน้าบาร์ %s %s (จาก %s · %s)', v_qty_txt, v_item.count_uom, v_from_loc, v_sticker),

        p_staff_name

      );



    v_left := v_ratio;

    FOR r_lot IN

      SELECT * FROM fnb.inventory_expiry_lots

      WHERE branch_code = p_branch_code

        AND location_code = v_from_loc

        AND item_id = v_item.id

        AND lot_qty_in_count_uom > 0

      ORDER BY expiry_date ASC

    LOOP

      EXIT WHEN v_left <= 0;

      v_take := LEAST(r_lot.lot_qty_in_count_uom, v_left);

      UPDATE fnb.inventory_expiry_lots

      SET lot_qty_in_count_uom = lot_qty_in_count_uom - v_take, updated_at = now()

      WHERE id = r_lot.id;



      SELECT id INTO v_dest_lot_id

      FROM fnb.inventory_expiry_lots

      WHERE branch_code = p_branch_code

        AND location_code = v_front_loc

        AND item_id = v_item.id

        AND expiry_date = r_lot.expiry_date

      LIMIT 1;



      IF v_dest_lot_id IS NOT NULL THEN

        UPDATE fnb.inventory_expiry_lots

        SET lot_qty_in_count_uom = lot_qty_in_count_uom + v_take, updated_at = now()

        WHERE id = v_dest_lot_id;

      ELSE

        INSERT INTO fnb.inventory_expiry_lots (

          branch_code, location_code, item_id, entry_mode, mfg_date,

          shelf_life_value, shelf_life_unit, expiry_date,

          lot_qty_in_count_uom, count_uom, last_counted_date, recorded_by_name, updated_at

        ) VALUES (

          p_branch_code, v_front_loc, v_item.id, r_lot.entry_mode, r_lot.mfg_date,

          r_lot.shelf_life_value, r_lot.shelf_life_unit, r_lot.expiry_date,

          v_take, COALESCE(r_lot.count_uom, v_item.count_uom), p_work_date, p_staff_name, now()

        );

      END IF;

      v_left := v_left - v_take;

    END LOOP;

  END IF;



  RETURN jsonb_build_object(

    'ok', true, 'batch_id', v_batch_id, 'batch_no', v_batch_no,

    'from_location_code', v_from_loc, 'to_location_code', v_front_loc,

    'actual_usable_qty', v_theo_qty, 'total_issued_cost_thb', 0,

    'sticker_label_text', v_sticker, 'expires_at', v_expires_at

  );

END;

$function$
;

-- fnb.record_night_waste_and_reverse_bom
CREATE OR REPLACE FUNCTION fnb.record_night_waste_and_reverse_bom(p_branch_code character varying, p_work_date date, p_staff_name text, p_waste_entries jsonb, p_photo_urls text[] DEFAULT '{}'::text[], p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$

DECLARE

  v_waste_id UUID;

  v_entry JSONB;

  v_code TEXT;

  v_qty NUMERIC(12,4);

  v_base RECORD;

  v_bline RECORD;

  v_item RECORD;

  v_deduct_qty NUMERIC(14,4);

  v_line_cost NUMERIC(12,2);

  v_total_cost NUMERIC(12,2) := 0;

  v_breakdown JSONB := '[]'::jsonb;

BEGIN

  INSERT INTO fnb.daily_waste_logs (

    branch_code, work_date, staff_name, waste_summary_json, total_waste_cost_thb, photo_urls, notes

  )

  VALUES (

    p_branch_code, p_work_date, p_staff_name, COALESCE(p_waste_entries, '[]'::jsonb),

    0, COALESCE(p_photo_urls, '{}'), p_notes

  )

  RETURNING id INTO v_waste_id;



  FOR v_entry IN SELECT * FROM jsonb_array_elements(COALESCE(p_waste_entries, '[]'::jsonb))

  LOOP

    v_code := upper(btrim(COALESCE(v_entry->>'code', '')));

    v_qty := COALESCE((v_entry->>'qty')::numeric, 0);

    IF v_code = '' OR v_qty <= 0 THEN

      CONTINUE;

    END IF;



    -- Case A: Prep Base (JT, BT, MMK, ML, CCF) -> Reverse BOM into raw items

    SELECT * INTO v_base FROM fnb.prep_bases WHERE base_code = v_code AND is_active = true;

    IF FOUND AND v_base.yield_qty_ml > 0 THEN

      FOR v_bline IN

        SELECT l.input_recipe_qty, i.id AS item_id, i.short_code, i.name_th, i.recipe_uom, i.moving_avg_cost_per_recipe_unit

        FROM fnb.prep_base_lines l

        JOIN fnb.items i ON i.id = l.item_id

        WHERE l.base_code = v_code

      LOOP

        v_deduct_qty := round((v_qty / v_base.yield_qty_ml) * v_bline.input_recipe_qty, 4);

        v_line_cost := round(v_deduct_qty * COALESCE(v_bline.moving_avg_cost_per_recipe_unit, 0), 2);

        v_total_cost := v_total_cost + v_line_cost;



        INSERT INTO fnb.stock_ledger (

          branch_code, item_id, tx_date, tx_type, qty_delta,

          unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name

        )

        VALUES (

          p_branch_code, v_bline.item_id, p_work_date, 'NIGHT_WASTE_OUT', -v_deduct_qty,

          COALESCE(v_bline.moving_avg_cost_per_recipe_unit, 0), v_line_cost,

          'daily_waste_logs', v_waste_id,

          format('Reverse BOM จากของเหลือทิ้ง %s %s ml -> %s %s %s', v_code, v_qty, v_bline.short_code, v_deduct_qty, v_bline.recipe_uom),

          p_staff_name

        );



        v_breakdown := v_breakdown || jsonb_build_array(jsonb_build_object(

          'source_code', v_code,

          'source_qty', v_qty,

          'raw_short_code', v_bline.short_code,

          'raw_name_th', v_bline.name_th,

          'deducted_qty', v_deduct_qty,

          'uom', v_bline.recipe_uom,

          'cost_thb', v_line_cost

        ));

      END LOOP;

    ELSE

      -- Case B: Direct Raw Item (e.g. LEM in grams)

      SELECT * INTO v_item FROM fnb.items WHERE upper(short_code) = v_code LIMIT 1;

      IF FOUND THEN

        v_line_cost := round(v_qty * COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0), 2);

        v_total_cost := v_total_cost + v_line_cost;



        INSERT INTO fnb.stock_ledger (

          branch_code, item_id, tx_date, tx_type, qty_delta,

          unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name

        )

        VALUES (

          p_branch_code, v_item.id, p_work_date, 'NIGHT_WASTE_OUT', -v_qty,

          COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0), v_line_cost,

          'daily_waste_logs', v_waste_id,

          format('ของเหลือทิ้งท้ายวัน %s %s %s', v_item.short_code, v_qty, v_item.recipe_uom),

          p_staff_name

        );



        v_breakdown := v_breakdown || jsonb_build_array(jsonb_build_object(

          'source_code', v_code,

          'source_qty', v_qty,

          'raw_short_code', v_item.short_code,

          'raw_name_th', v_item.name_th,

          'deducted_qty', v_qty,

          'uom', v_item.recipe_uom,

          'cost_thb', v_line_cost

        ));

      END IF;

    END IF;

  END LOOP;



  UPDATE fnb.daily_waste_logs

  SET

    waste_summary_json = jsonb_build_object('inputs', COALESCE(p_waste_entries, '[]'::jsonb), 'reverse_bom', v_breakdown),

    total_waste_cost_thb = v_total_cost

  WHERE id = v_waste_id;



  RETURN jsonb_build_object(

    'ok', true,

    'waste_id', v_waste_id,

    'total_waste_cost_thb', v_total_cost,

    'breakdown', v_breakdown

  );

END;

$function$
;

-- fnb.record_night_waste_and_reverse_bom
CREATE OR REPLACE FUNCTION fnb.record_night_waste_and_reverse_bom(p_branch_code character varying, p_work_date date, p_staff_name text, p_waste_entries jsonb, p_photo_urls text[] DEFAULT '{}'::text[], p_notes text DEFAULT NULL::text, p_is_edit boolean DEFAULT false, p_edit_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$

DECLARE

  v_existing fnb.daily_waste_logs%ROWTYPE;

  v_waste_id UUID;

  v_entry JSONB;

  v_code TEXT;

  v_qty NUMERIC(12,4);

  v_base RECORD;

  v_bline RECORD;

  v_item RECORD;

  v_wip_issued_cost NUMERIC(12,2);

  v_wip_theo_qty NUMERIC(14,4);

  v_wip_usable_qty NUMERIC(14,4);

  v_wip_unbrewed_cost NUMERIC(12,2);

  v_deduct_qty NUMERIC(14,4);

  v_line_cost NUMERIC(12,2);

  v_total_cost NUMERIC(12,2) := 0;

  v_breakdown JSONB := '[]'::jsonb;

  v_reason TEXT := btrim(COALESCE(p_edit_reason, ''));

BEGIN

  SELECT * INTO v_existing

  FROM fnb.daily_waste_logs

  WHERE branch_code = p_branch_code AND work_date = p_work_date

  FOR UPDATE;



  IF FOUND THEN

    IF NOT COALESCE(p_is_edit, false) THEN

      RETURN jsonb_build_object(

        'ok', false,

        'already_exists', true,

        'error', 'บันทึกของเหลือทิ้งปิดร้านของวันนี้ไปแล้ว (บันทึกได้วันละ 1 ครั้ง) หากต้องการแก้ไขกรุณากด "แก้ไขข้อมูล" พร้อมระบุสาเหตุ'

      );

    END IF;

    IF char_length(v_reason) < 3 THEN

      RETURN jsonb_build_object('ok', false, 'error', 'กรุณาระบุสาเหตุการแก้ไขของเหลือทิ้ง');

    END IF;

    v_waste_id := v_existing.id;

    DELETE FROM fnb.stock_ledger WHERE ref_table = 'daily_waste_logs' AND ref_id = v_waste_id;

  ELSE

    INSERT INTO fnb.daily_waste_logs (

      branch_code, work_date, staff_name, waste_summary_json, total_waste_cost_thb, photo_urls, notes

    )

    VALUES (

      p_branch_code, p_work_date, p_staff_name, '[]'::jsonb, 0, COALESCE(p_photo_urls, '{}'), p_notes

    )

    RETURNING id INTO v_waste_id;

  END IF;



  FOR v_entry IN SELECT * FROM jsonb_array_elements(COALESCE(p_waste_entries, '[]'::jsonb))

  LOOP

    v_code := upper(btrim(COALESCE(v_entry->>'code', '')));

    v_qty := COALESCE((v_entry->>'qty')::numeric, 0);

    IF v_code = '' OR v_qty < 0 THEN CONTINUE; END IF;



    SELECT * INTO v_base FROM fnb.prep_bases WHERE base_code = v_code AND is_active = true;

    IF FOUND AND v_base.yield_qty_ml > 0 THEN

      -- Check if BAR_ISSUE_OUT batches were already recorded today for this Prep Base!

      SELECT

        COALESCE(sum(total_issued_cost_thb), 0),

        COALESCE(sum(theoretical_full_qty), 0),

        COALESCE(sum(actual_usable_qty), 0),

        COALESCE(sum(unbrewed_rule_cost_thb), 0)

      INTO v_wip_issued_cost, v_wip_theo_qty, v_wip_usable_qty, v_wip_unbrewed_cost

      FROM fnb.bar_wip_batches

      WHERE branch_code = p_branch_code

        AND work_date = p_work_date

        AND batch_kind = 'PREP_BASE'

        AND prep_base_code = v_code;



      IF v_wip_theo_qty > 0 THEN

        -- WIP EXISTS: Compute waste cost from WIP unit cost & close today's DAILY_EOD batches WITHOUT double-deducting stock_ledger!

        v_line_cost := round(v_qty * (v_wip_issued_cost / v_wip_theo_qty), 2);

        v_total_cost := v_total_cost + v_line_cost;



        UPDATE fnb.bar_wip_batches

        SET batch_status = 'CLOSED_EOD',

            closed_at = now(),

            closed_by_name = p_staff_name,

            waste_qty = round(v_qty * (actual_usable_qty / NULLIF(v_wip_usable_qty, 0)), 2),

            waste_cost_thb = round(v_line_cost * (actual_usable_qty / NULLIF(v_wip_usable_qty, 0)), 2),

            close_photo_urls = COALESCE(p_photo_urls, '{}'),

            updated_at = now()

        WHERE branch_code = p_branch_code

          AND work_date = p_work_date

          AND batch_kind = 'PREP_BASE'

          AND prep_base_code = v_code;



        v_breakdown := v_breakdown || jsonb_build_array(jsonb_build_object(

          'source_code', v_code,

          'source_qty', v_qty,

          'wip_reconciled', true,

          'total_brewed_usable_ml', v_wip_usable_qty,

          'total_issued_cost_thb', v_wip_issued_cost,

          'unbrewed_half_pack_rule_thb', v_wip_unbrewed_cost,

          'cost_thb', v_line_cost,

          'loss_pct', CASE WHEN v_wip_usable_qty > 0 THEN round((v_qty / v_wip_usable_qty) * 100, 2) ELSE 0 END

        ));

      ELSIF v_qty > 0 THEN

        -- Fallback (if no morning/afternoon WIP batch was logged): deduct Reverse BOM directly

        FOR v_bline IN

          SELECT l.input_recipe_qty, i.id AS item_id, i.short_code, i.name_th, i.recipe_uom, i.moving_avg_cost_per_recipe_unit

          FROM fnb.prep_base_lines l JOIN fnb.items i ON i.id = l.item_id

          WHERE l.base_code = v_code

        LOOP

          v_deduct_qty := round((v_qty / v_base.yield_qty_ml) * v_bline.input_recipe_qty, 4);

          v_line_cost := round(v_deduct_qty * COALESCE(v_bline.moving_avg_cost_per_recipe_unit, 0), 2);

          v_total_cost := v_total_cost + v_line_cost;



          INSERT INTO fnb.stock_ledger (

            branch_code, item_id, tx_date, tx_type, qty_delta,

            unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name

          )

          VALUES (

            p_branch_code, v_bline.item_id, p_work_date, 'NIGHT_WASTE_OUT', -v_deduct_qty,

            COALESCE(v_bline.moving_avg_cost_per_recipe_unit, 0), v_line_cost,

            'daily_waste_logs', v_waste_id,

            format('Reverse BOM (ไม่ได้กดเบิกเบสก่อน) %s %s ml -> %s %s %s', v_code, v_qty, v_bline.short_code, v_deduct_qty, v_bline.recipe_uom),

            p_staff_name

          );



          v_breakdown := v_breakdown || jsonb_build_array(jsonb_build_object(

            'source_code', v_code, 'source_qty', v_qty, 'wip_reconciled', false,

            'raw_short_code', v_bline.short_code, 'raw_name_th', v_bline.name_th,

            'deducted_qty', v_deduct_qty, 'uom', v_bline.recipe_uom, 'cost_thb', v_line_cost

          ));

        END LOOP;

      END IF;

    ELSE

      -- Direct Raw Item (e.g. LEM)

      SELECT * INTO v_item FROM fnb.items WHERE upper(short_code) = v_code LIMIT 1;

      IF FOUND THEN

        SELECT COALESCE(sum(total_issued_cost_thb), 0), COALESCE(sum(actual_usable_qty), 0)

        INTO v_wip_issued_cost, v_wip_usable_qty

        FROM fnb.bar_wip_batches

        WHERE branch_code = p_branch_code

          AND work_date = p_work_date

          AND batch_kind = 'OPEN_ITEM'

          AND item_id = v_item.id

          AND shelf_life_mode = 'DAILY_EOD';



        v_line_cost := round(v_qty * COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0), 2);

        v_total_cost := v_total_cost + v_line_cost;



        IF v_wip_usable_qty > 0 THEN

          UPDATE fnb.bar_wip_batches

          SET batch_status = 'CLOSED_EOD',

              closed_at = now(),

              closed_by_name = p_staff_name,

              waste_qty = round(v_qty * (actual_usable_qty / NULLIF(v_wip_usable_qty, 0)), 2),

              waste_cost_thb = round(v_line_cost * (actual_usable_qty / NULLIF(v_wip_usable_qty, 0)), 2),

              close_photo_urls = COALESCE(p_photo_urls, '{}'),

              updated_at = now()

          WHERE branch_code = p_branch_code

            AND work_date = p_work_date

            AND batch_kind = 'OPEN_ITEM'

            AND item_id = v_item.id

            AND shelf_life_mode = 'DAILY_EOD';

        ELSIF v_qty > 0 THEN

          INSERT INTO fnb.stock_ledger (

            branch_code, item_id, tx_date, tx_type, qty_delta,

            unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name

          )

          VALUES (

            p_branch_code, v_item.id, p_work_date, 'NIGHT_WASTE_OUT', -v_qty,

            COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0), v_line_cost,

            'daily_waste_logs', v_waste_id,

            format('ของเหลือทิ้งท้ายวัน %s %s %s', v_item.short_code, v_qty, v_item.recipe_uom),

            p_staff_name

          );

        END IF;



        v_breakdown := v_breakdown || jsonb_build_array(jsonb_build_object(

          'source_code', v_code, 'source_qty', v_qty,

          'wip_reconciled', (v_wip_usable_qty > 0),

          'raw_short_code', v_item.short_code, 'raw_name_th', v_item.name_th,

          'deducted_qty', v_qty, 'uom', v_item.recipe_uom, 'cost_thb', v_line_cost

        ));

      END IF;

    END IF;

  END LOOP;



  UPDATE fnb.daily_waste_logs

  SET

    staff_name = p_staff_name,

    waste_summary_json = jsonb_build_object('inputs', COALESCE(p_waste_entries, '[]'::jsonb), 'reverse_bom', v_breakdown),

    total_waste_cost_thb = v_total_cost,

    photo_urls = CASE WHEN cardinality(COALESCE(p_photo_urls, '{}')) > 0 THEN p_photo_urls ELSE photo_urls END,

    notes = p_notes,

    revision_count = CASE WHEN v_existing.id IS NOT NULL THEN v_existing.revision_count + 1 ELSE 0 END,

    last_edit_reason = CASE WHEN v_existing.id IS NOT NULL THEN v_reason ELSE NULL END,

    updated_at = now()

  WHERE id = v_waste_id;



  RETURN jsonb_build_object('ok', true, 'waste_id', v_waste_id, 'total_waste_cost_thb', v_total_cost, 'breakdown', v_breakdown);

END;

$function$
;

-- fnb.upsert_single_daily_waste_item
CREATE OR REPLACE FUNCTION fnb.upsert_single_daily_waste_item(p_branch_code text, p_work_date date, p_staff_name text, p_user_id uuid, p_item_code text, p_qty numeric, p_uom text, p_photo_url text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'fnb', 'public'
AS $function$

DECLARE

  v_code VARCHAR(30) := UPPER(btrim(COALESCE(p_item_code, '')));

  v_qty NUMERIC(12,2) := ROUND(COALESCE(p_qty, 0), 2);

  v_uom VARCHAR(20) := COALESCE(NULLIF(btrim(p_uom), ''), 'ml');

  v_photo TEXT := btrim(COALESCE(p_photo_url, ''));

  v_staff VARCHAR(150) := COALESCE(NULLIF(btrim(p_staff_name), ''), 'พนักงาน');

  v_brand VARCHAR(20);

  v_name_th VARCHAR(150) := v_code;

  v_yield_ml NUMERIC(12,2) := 0;

  v_brewed_qty NUMERIC(12,2) := 0;

  v_waste_pct NUMERIC(8,2) := NULL;

  v_ratio NUMERIC(12,6) := 0;

  v_cost_thb NUMERIC(12,2) := 0;

  v_formula TEXT := '';

  v_bom JSONB := '[]'::JSONB;

  v_item_id UUID;

  v_avg_g NUMERIC(12,2) := 110;

  v_yield_pct NUMERIC(8,2) := 80;

  v_piece_label VARCHAR(30) := 'ลูก';

  v_unit_cost NUMERIC(12,6) := 0;

  v_gross_g NUMERIC(12,2) := 0;

  v_pieces NUMERIC(12,2) := 0;

  v_total_day_cost NUMERIC(12,2) := 0;

  v_all_photos TEXT[];

  v_summary JSONB;

  v_log_id UUID;

BEGIN

  IF btrim(COALESCE(p_branch_code, '')) = '' OR p_work_date IS NULL OR v_code = '' THEN

    RETURN jsonb_build_object('ok', false, 'error', 'ข้อมูลสาขา วันที่ หรือรหัสรายการไม่ครบถ้วน');

  END IF;

  IF v_qty < 0 THEN

    RETURN jsonb_build_object('ok', false, 'error', 'ปริมาณต้องไม่ติดลบ');

  END IF;

  IF v_photo = '' THEN

    RETURN jsonb_build_object('ok', false, 'error', 'กรุณาถ่ายรูปชั่งของเหลือ หรือรูปเหยือก/ภาชนะเปล่ากรณีขายหมดเกลี้ยงก่อนบันทึก');

  END IF;



  SELECT b.brand_code INTO v_brand FROM fnb.branches b WHERE b.branch_code = p_branch_code LIMIT 1;



  SELECT pb.base_name_th, COALESCE(pb.yield_qty_ml, 0)

  INTO v_name_th, v_yield_ml

  FROM fnb.prep_bases pb

  WHERE pb.base_code = v_code

    AND (v_brand IS NULL OR pb.brand_code = v_brand)

  ORDER BY pb.is_active DESC

  LIMIT 1;



  IF FOUND THEN

    SELECT COALESCE(SUM(w.actual_usable_qty), 0)

    INTO v_brewed_qty

    FROM fnb.bar_wip_batches w

    WHERE w.branch_code = p_branch_code

      AND w.work_date = p_work_date

      AND w.batch_kind = 'PREP_BASE'

      AND UPPER(COALESCE(w.prep_base_code, '')) = v_code

      AND COALESCE(w.is_voided_duplicate, false) = false

      AND w.voided_at IS NULL

      AND UPPER(COALESCE(w.batch_status, '')) NOT IN ('VOID', 'VOIDED');



    IF v_qty = 0 THEN

      v_cost_thb := 0;

      v_bom := '[]'::JSONB;

      v_formula := 'ขายหมดเกลี้ยง 0 ' || v_uom || ' (แนบรูปเหยือก/ภาชนะเปล่าแล้ว)';

      v_waste_pct := CASE WHEN v_brewed_qty > 0 THEN 0 ELSE NULL END;

    ELSE

      v_ratio := CASE WHEN v_yield_ml > 0 THEN v_qty / v_yield_ml ELSE 0 END;

      SELECT

        COALESCE(jsonb_agg(

          jsonb_build_object(

            'short_code', i.short_code,

            'name_th', i.name_th,

            'raw_qty', ROUND(pbl.input_recipe_qty * v_ratio, 2),

            'uom', COALESCE(i.recipe_uom, 'g'),

            'unit_cost_thb', ROUND(

              CASE

                WHEN COALESCE(i.moving_avg_cost_per_recipe_unit, 0) > 0 THEN i.moving_avg_cost_per_recipe_unit

                WHEN COALESCE(i.recipe_per_purchase_uom, 0) > 0 THEN COALESCE(i.reference_purchase_price, 0) / i.recipe_per_purchase_uom

                ELSE 0

              END, 4

            ),

            'line_cost_thb', ROUND(

              (pbl.input_recipe_qty * v_ratio) * (

                CASE

                  WHEN COALESCE(i.moving_avg_cost_per_recipe_unit, 0) > 0 THEN i.moving_avg_cost_per_recipe_unit

                  WHEN COALESCE(i.recipe_per_purchase_uom, 0) > 0 THEN COALESCE(i.reference_purchase_price, 0) / i.recipe_per_purchase_uom

                  ELSE 0

                END

              ), 2

            )

          )

        ), '[]'::JSONB),

        COALESCE(ROUND(SUM(

          (pbl.input_recipe_qty * v_ratio) * (

            CASE

              WHEN COALESCE(i.moving_avg_cost_per_recipe_unit, 0) > 0 THEN i.moving_avg_cost_per_recipe_unit

              WHEN COALESCE(i.recipe_per_purchase_uom, 0) > 0 THEN COALESCE(i.reference_purchase_price, 0) / i.recipe_per_purchase_uom

              ELSE 0

            END

          )

        ), 2), 0)

      INTO v_bom, v_cost_thb

      FROM fnb.prep_base_lines pbl

      JOIN fnb.items i ON i.id = pbl.item_id

      WHERE pbl.base_code = v_code

        AND (v_brand IS NULL OR pbl.brand_code = v_brand);



      v_formula := format('เททิ้ง %s %s จากสูตรเต็ม %s ml (คิดเป็น %s%% ของ 1 หม้อ)', v_qty, v_uom, ROUND(v_yield_ml, 0), ROUND(v_ratio * 100, 1));

      v_waste_pct := CASE WHEN v_brewed_qty > 0 THEN ROUND((v_qty / v_brewed_qty) * 100, 1) ELSE NULL END;

    END IF;



    -- Close today's DAILY_EOD prep base batches

    UPDATE fnb.bar_wip_batches

    SET batch_status = 'CLOSED_EOD',

        closed_at = now(),

        closed_by_name = v_staff,

        updated_at = now()

    WHERE branch_code = p_branch_code

      AND work_date <= p_work_date

      AND batch_kind = 'PREP_BASE'

      AND UPPER(COALESCE(prep_base_code, '')) = v_code

      AND batch_status = 'ACTIVE';

  ELSE

    SELECT

      i.id,

      COALESCE(i.name_th, v_code),

      COALESCE(NULLIF(i.prep_yield_pct, 0), 80),

      COALESCE(NULLIF(btrim(i.piece_uom_label), ''), 'ลูก'),

      CASE

        WHEN COALESCE(i.moving_avg_cost_per_recipe_unit, 0) > 0 THEN i.moving_avg_cost_per_recipe_unit

        WHEN COALESCE(i.recipe_per_purchase_uom, 0) > 0 THEN COALESCE(i.reference_purchase_price, 0) / i.recipe_per_purchase_uom

        ELSE 0

      END

    INTO v_item_id, v_name_th, v_yield_pct, v_piece_label, v_unit_cost

    FROM fnb.items i

    WHERE UPPER(i.short_code) = v_code

      AND (v_brand IS NULL OR i.brand_scope = v_brand OR i.brand_scope = 'ALL' OR i.brand_scope IS NULL)

    ORDER BY i.is_active DESC

    LIMIT 1;



    IF v_item_id IS NOT NULL THEN

      v_avg_g := GREATEST(fnb.get_effective_grams_per_piece(p_branch_code::varchar, v_item_id), 1);



      SELECT COALESCE(SUM(w.actual_usable_qty), 0)

      INTO v_brewed_qty

      FROM fnb.bar_wip_batches w

      WHERE w.branch_code = p_branch_code

        AND w.work_date = p_work_date

        AND w.item_id = v_item_id

        AND COALESCE(w.is_voided_duplicate, false) = false

        AND w.voided_at IS NULL

        AND UPPER(COALESCE(w.batch_status, '')) NOT IN ('VOID', 'VOIDED');



      -- Close today's & any prior active DAILY_EOD sliced fruit batches so no zombie container banner remains!

      UPDATE fnb.bar_wip_batches

      SET batch_status = 'CLOSED_EOD',

          closed_at = now(),

          closed_by_name = v_staff,

          close_photo_urls = ARRAY[v_photo],

          updated_at = now()

      WHERE branch_code = p_branch_code

        AND work_date <= p_work_date

        AND item_id = v_item_id

        AND shelf_life_mode = 'DAILY_EOD'

        AND batch_status = 'ACTIVE';

    END IF;



    IF v_qty = 0 THEN

      v_cost_thb := 0;

      v_bom := '[]'::JSONB;

      v_formula := 'ขายหมดเกลี้ยง 0 ' || v_uom || ' (แนบรูปภาชนะเปล่าแล้ว)';

      v_waste_pct := CASE WHEN v_brewed_qty > 0 THEN 0 ELSE NULL END;

    ELSE

      v_gross_g := ROUND(v_qty / (v_yield_pct / 100.0), 2);

      v_pieces := ROUND(v_gross_g / v_avg_g, 2);

      v_cost_thb := ROUND(v_gross_g * v_unit_cost, 2);

      v_bom := jsonb_build_array(

        jsonb_build_object(

          'short_code', v_code,

          'name_th', COALESCE(v_name_th, v_code),

          'raw_qty', v_gross_g,

          'uom', 'g',

          'unit_cost_thb', ROUND(v_unit_cost, 4),

          'line_cost_thb', v_cost_thb

        )

      );

      v_formula := format('เนื้อหั่นเหลือ %s g ÷ Yield %s%% = คิดเป็นผลสด %s g (~%s %s)', v_qty, ROUND(v_yield_pct, 0), v_gross_g, v_pieces, v_piece_label);

      v_waste_pct := CASE WHEN v_brewed_qty > 0 THEN ROUND((v_qty / v_brewed_qty) * 100, 1) ELSE NULL END;

    END IF;

  END IF;



  INSERT INTO fnb.daily_eod_waste_items (

    branch_code, work_date, item_code, item_name_th,

    wasted_qty, is_sold_out_zero, uom, brewed_today_qty, waste_pct_of_brewed,

    photo_url, cost_thb, formula_note, bom_components,

    recorded_by_user_id, recorded_by_name, updated_at

  ) VALUES (

    p_branch_code, p_work_date, v_code, COALESCE(v_name_th, v_code),

    v_qty, (v_qty = 0), v_uom, v_brewed_qty, v_waste_pct,

    v_photo, v_cost_thb, v_formula, v_bom,

    p_user_id, v_staff, now()

  )

  ON CONFLICT (branch_code, work_date, item_code)

  DO UPDATE SET

    item_name_th = EXCLUDED.item_name_th,

    wasted_qty = EXCLUDED.wasted_qty,

    is_sold_out_zero = EXCLUDED.is_sold_out_zero,

    uom = EXCLUDED.uom,

    brewed_today_qty = EXCLUDED.brewed_today_qty,

    waste_pct_of_brewed = EXCLUDED.waste_pct_of_brewed,

    photo_url = EXCLUDED.photo_url,

    cost_thb = EXCLUDED.cost_thb,

    formula_note = EXCLUDED.formula_note,

    bom_components = EXCLUDED.bom_components,

    recorded_by_user_id = EXCLUDED.recorded_by_user_id,

    recorded_by_name = EXCLUDED.recorded_by_name,

    updated_at = now();



  SELECT

    COALESCE(ROUND(SUM(cost_thb), 2), 0),

    ARRAY_REMOVE(ARRAY_AGG(photo_url ORDER BY item_code), NULL),

    jsonb_build_object(

      'item_count', COUNT(*),

      'recorded_by', v_staff,

      'recorded_at', now(),

      'total_waste_cost_thb', COALESCE(ROUND(SUM(cost_thb), 2), 0),

      'lines', COALESCE(jsonb_agg(

        jsonb_build_object(

          'item_code', item_code,

          'name_th', item_name_th,

          'brewed_today_qty', brewed_today_qty,

          'wasted_qty', wasted_qty,

          'is_sold_out_zero', is_sold_out_zero,

          'uom', uom,

          'waste_pct_of_brewed', waste_pct_of_brewed,

          'photo_urls', jsonb_build_array(photo_url),

          'cost_thb', cost_thb,

          'formula_note', formula_note,

          'bom_components', bom_components

        )

        ORDER BY CASE item_code

          WHEN 'JT' THEN 1 WHEN 'BT' THEN 2 WHEN 'MMK' THEN 3 WHEN 'ML' THEN 4 WHEN 'LEM' THEN 5 ELSE 9

        END, item_code

      ), '[]'::JSONB)

    )

  INTO v_total_day_cost, v_all_photos, v_summary

  FROM fnb.daily_eod_waste_items

  WHERE branch_code = p_branch_code

    AND work_date = p_work_date;



  SELECT id INTO v_log_id FROM fnb.daily_waste_logs WHERE branch_code = p_branch_code AND work_date = p_work_date LIMIT 1;



  IF v_log_id IS NOT NULL THEN

    UPDATE fnb.daily_waste_logs

    SET staff_name = v_staff,

        total_waste_cost_thb = v_total_day_cost,

        photo_urls = COALESCE(v_all_photos, '{}'::TEXT[]),

        waste_summary_json = v_summary,

        updated_at = now()

    WHERE id = v_log_id;

  ELSE

    INSERT INTO fnb.daily_waste_logs (

      branch_code, work_date, staff_name, total_waste_cost_thb, photo_urls, waste_summary_json

    ) VALUES (

      p_branch_code, p_work_date, v_staff, v_total_day_cost, COALESCE(v_all_photos, '{}'::TEXT[]), v_summary

    );

  END IF;



  RETURN jsonb_build_object(

    'ok', true,

    'item_code', v_code,

    'wasted_qty', v_qty,

    'cost_thb', v_cost_thb,

    'total_waste_cost_thb', v_total_day_cost

  );

END;

$function$
;

-- fnb.get_eod_waste_detailed_breakdown
CREATE OR REPLACE FUNCTION fnb.get_eod_waste_detailed_breakdown(p_branch_code text, p_work_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'fnb', 'public'
AS $function$

DECLARE

  v_result JSONB;

  v_fallback JSONB;

BEGIN

  IF EXISTS (

    SELECT 1 FROM fnb.daily_eod_waste_items

    WHERE branch_code = p_branch_code AND work_date = p_work_date

  ) THEN

    SELECT jsonb_build_object(

      'item_count', COUNT(*),

      'recorded_by', (

        SELECT recorded_by_name FROM fnb.daily_eod_waste_items

        WHERE branch_code = p_branch_code AND work_date = p_work_date

        ORDER BY updated_at DESC LIMIT 1

      ),

      'recorded_at', (

        SELECT updated_at FROM fnb.daily_eod_waste_items

        WHERE branch_code = p_branch_code AND work_date = p_work_date

        ORDER BY updated_at DESC LIMIT 1

      ),

      'total_waste_cost_thb', COALESCE(ROUND(SUM(cost_thb), 2), 0),

      'lines', COALESCE(jsonb_agg(

        jsonb_build_object(

          'item_code', item_code,

          'name_th', item_name_th,

          'brewed_today_qty', brewed_today_qty,

          'wasted_qty', wasted_qty,

          'is_sold_out_zero', is_sold_out_zero,

          'uom', uom,

          'waste_pct_of_brewed', waste_pct_of_brewed,

          'photo_urls', jsonb_build_array(photo_url),

          'cost_thb', cost_thb,

          'formula_note', formula_note,

          'bom_components', bom_components

        )

        ORDER BY CASE item_code

          WHEN 'JT' THEN 1 WHEN 'BT' THEN 2 WHEN 'MMK' THEN 3 WHEN 'ML' THEN 4 WHEN 'LEM' THEN 5 ELSE 9

        END, item_code

      ), '[]'::JSONB)

    )

    INTO v_result

    FROM fnb.daily_eod_waste_items

    WHERE branch_code = p_branch_code

      AND work_date = p_work_date;



    RETURN v_result;

  END IF;



  -- Fallback สำหรับข้อมูลวันก่อนหน้าที่เก็บใน waste_summary_json

  SELECT waste_summary_json

  INTO v_fallback

  FROM fnb.daily_waste_logs

  WHERE branch_code = p_branch_code

    AND work_date = p_work_date

  LIMIT 1;



  RETURN COALESCE(v_fallback, '{}'::JSONB);

END;

$function$
;

