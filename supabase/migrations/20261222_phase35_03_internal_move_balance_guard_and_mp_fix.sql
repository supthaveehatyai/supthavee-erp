-- =============================================================================
-- Phase 35.03 / FnBSystem rev147
-- Evidence copy of the internal-move SQL already applied on Supabase Cloud.
-- fnb.record_internal_zone_replenishment now rejects a move that exceeds
-- the source-zone on-hand balance.
-- LC-HDY MP matcha 10 bags was repaired onto LC-HDY-MID before this commit.
-- Post-repair ledger: LC-HDY-BACK TRANSFER_OUT -3000 g / 10 bags,
-- LC-HDY-MID TRANSFER_IN +3000 g / 10 bags.
-- Idempotent function replace. Do not re-run the data repair.
-- Does not ALTER public, holding, media, prop, or agri.
-- =============================================================================
-- fnb.record_internal_zone_replenishment
CREATE OR REPLACE FUNCTION fnb.record_internal_zone_replenishment(p_branch_code character varying, p_work_date date, p_from_location_code character varying, p_to_location_code character varying, p_item_id uuid, p_qty_in_count_uom numeric, p_staff_name text, p_is_auto_reconciled boolean DEFAULT false, p_photo_url text DEFAULT NULL::text, p_notes text DEFAULT NULL::text, p_is_evening_for_tomorrow boolean DEFAULT NULL::boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'fnb', 'public'
AS $function$

DECLARE

  v_item fnb.items%ROWTYPE;

  v_from_loc fnb.storage_locations%ROWTYPE;

  v_to_loc fnb.storage_locations%ROWTYPE;

  v_tx_id UUID;

  v_lot_id UUID := NULL;

  v_tx_no VARCHAR(35);

  v_qty NUMERIC(12,4);

  v_factor NUMERIC(14,4);

  v_rqty NUMERIC(14,4);

  v_pieces NUMERIC(12,2) := 0;

  v_uom_label VARCHAR(20);

  v_cost NUMERIC(12,2);

  v_src_avail_recipe NUMERIC(14,4) := 0;

  v_src_avail_pieces NUMERIC(14,4) := 0;

  v_src_avail_units NUMERIC(14,4) := 0;

  v_from_name TEXT;

  v_bkk_hour INTEGER := EXTRACT(HOUR FROM (now() AT TIME ZONE 'Asia/Bangkok'))::int;

  v_evening BOOLEAN;

  v_day_1 DATE;

  v_sl_days INTEGER;

  v_exp_date DATE := NULL;

  v_sticker TEXT := NULL;

  v_left NUMERIC(12,4);

  v_take NUMERIC(12,4);

  r_lot RECORD;

  v_dest_lot_id UUID;

  v_src_zc RECORD;

  v_dst_zc RECORD;

  v_src_after NUMERIC(12,4);

  v_dst_after NUMERIC(12,4);

BEGIN

  IF p_from_location_code = p_to_location_code THEN

    RETURN jsonb_build_object('ok', false, 'error', 'จุดจัดเก็บต้นทางและปลายทางต้องไม่ซ้ำกัน');

  END IF;



  SELECT * INTO v_item FROM fnb.items WHERE id = p_item_id;

  IF NOT FOUND THEN

    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบข้อมูลสินค้า');

  END IF;



  v_qty := GREATEST(COALESCE(p_qty_in_count_uom, 0), 0);

  IF v_qty <= 0 THEN

    RETURN jsonb_build_object('ok', false, 'error', 'กรุณาระบุจำนวนที่ต้องการเบิกย้ายให้มากกว่า 0');

  END IF;



  IF (COALESCE(v_item.is_catch_weight_produce, false) OR NOT COALESCE(v_item.allow_decimal_count_qty, false))

     AND v_qty <> trunc(v_qty) THEN

    RETURN jsonb_build_object('ok', false, 'error', format('สินค้า "%s" ต้องระบุเป็นจำนวนเต็ม', v_item.name_th));

  END IF;



  SELECT * INTO v_from_loc FROM fnb.storage_locations WHERE location_code = p_from_location_code;

  SELECT * INTO v_to_loc FROM fnb.storage_locations WHERE location_code = p_to_location_code;



  v_uom_label := CASE

    WHEN COALESCE(v_item.is_catch_weight_produce, false) THEN COALESCE(NULLIF(btrim(v_item.piece_uom_label), ''), 'ลูก')

    ELSE COALESCE(NULLIF(btrim(v_item.count_uom), ''), 'ชิ้น')

  END;



  v_factor := CASE

    WHEN COALESCE(v_item.is_catch_weight_produce, false)

      THEN GREATEST(fnb.get_effective_grams_per_piece(p_branch_code, v_item.id), 1)

    ELSE GREATEST(COALESCE(v_item.recipe_per_count_uom, 1), 1)

  END;



  -- Strict Source-Zone Balance Guard for manual staff moves

  IF NOT COALESCE(p_is_auto_reconciled, false) THEN

    SELECT COALESCE(SUM(qty_delta), 0), COALESCE(SUM(piece_qty_delta), 0)

    INTO v_src_avail_recipe, v_src_avail_pieces

    FROM fnb.stock_ledger

    WHERE branch_code = p_branch_code

      AND location_code = p_from_location_code

      AND item_id = p_item_id;



    v_src_avail_units := CASE

      WHEN COALESCE(v_item.is_catch_weight_produce, false) THEN round(v_src_avail_pieces, 2)

      WHEN COALESCE(v_item.allow_decimal_count_qty, false) THEN round(v_src_avail_recipe / v_factor, 2)

      ELSE floor((v_src_avail_recipe + 0.01) / v_factor)

    END;



    IF v_src_avail_units + 0.001 < v_qty THEN

      v_from_name := COALESCE(NULLIF(btrim(v_from_loc.short_label), ''), v_from_loc.location_name_th, p_from_location_code);

      RETURN jsonb_build_object(

        'ok', false,

        'error', format(

          'สต็อกใน "%s" มีอยู่ %s %s ไม่พอย้ายออก %s %s (กรุณาเช็กว่าเลือกคลังต้นทางถูกจุด หรือบันทึกรับของ/นับปรับยอดคลังต้นทางก่อนย้าย)',

          v_from_name,

          fnb.format_clean_qty(GREATEST(v_src_avail_units, 0)),

          v_uom_label,

          fnb.format_clean_qty(v_qty),

          v_uom_label

        )

      );

    END IF;

  END IF;



  v_rqty := round(v_qty * v_factor, 4);

  IF COALESCE(v_item.is_catch_weight_produce, false) THEN

    v_pieces := round(v_qty, 2);

  END IF;

  v_cost := round(v_rqty * COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0), 2);



  v_tx_no := 'ZTR-' || to_char(p_work_date, 'YYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 5));



  INSERT INTO fnb.internal_zone_transfers (

    transfer_no, branch_code, work_date, from_location_code, to_location_code,

    item_id, qty_in_count_uom, total_recipe_qty, staff_name,

    is_auto_reconciled_at_close, photo_url, notes

  )

  VALUES (

    v_tx_no, p_branch_code, p_work_date, p_from_location_code, p_to_location_code,

    p_item_id, v_qty, v_rqty, p_staff_name,

    COALESCE(p_is_auto_reconciled, false), p_photo_url, p_notes

  )

  RETURNING id INTO v_tx_id;



  INSERT INTO fnb.stock_ledger (

    branch_code, location_code, item_id, tx_date, tx_type,

    qty_delta, piece_qty_delta, unit_cost_ex_vat, total_cost_ex_vat,

    ref_table, ref_id, notes, actor_name

  )

  VALUES

    (p_branch_code, p_from_location_code, p_item_id, p_work_date, 'TRANSFER_OUT',

     -v_rqty, CASE WHEN v_pieces > 0 THEN -v_pieces ELSE 0 END,

     COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0), v_cost, 'internal_zone_transfers', v_tx_id,

     format('เบิกย้ายออก %s %s ไป %s', fnb.format_clean_qty(v_qty), v_uom_label, p_to_location_code), p_staff_name),

    (p_branch_code, p_to_location_code, p_item_id, p_work_date, 'TRANSFER_IN',

     v_rqty, CASE WHEN v_pieces > 0 THEN v_pieces ELSE 0 END,

     COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0), v_cost, 'internal_zone_transfers', v_tx_id,

     format('รับเบิกเติมเข้า %s %s จาก %s', fnb.format_clean_qty(v_qty), v_uom_label, p_from_location_code), p_staff_name);



  -- Move FEFO inventory_expiry_lots along with transferred packs

  v_left := v_qty;

  FOR r_lot IN

    SELECT * FROM fnb.inventory_expiry_lots

    WHERE branch_code = p_branch_code

      AND location_code = p_from_location_code

      AND item_id = p_item_id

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

      AND location_code = p_to_location_code

      AND item_id = p_item_id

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

        p_branch_code, p_to_location_code, p_item_id, r_lot.entry_mode, r_lot.mfg_date,

        r_lot.shelf_life_value, r_lot.shelf_life_unit, r_lot.expiry_date,

        v_take, COALESCE(r_lot.count_uom, v_uom_label), p_work_date, p_staff_name, now()

      );

    END IF;

    v_left := v_left - v_take;

  END LOOP;



  -- Update today's count rows ONLY if staff already physically counted that zone today

  SELECT * INTO v_src_zc

  FROM fnb.zone_stock_counts

  WHERE branch_code = p_branch_code

    AND location_code = p_from_location_code

    AND count_date = p_work_date

    AND item_id = p_item_id

    AND count_stage IN ('CYCLE_COUNT', 'CLOSING')

  ORDER BY updated_at DESC LIMIT 1;



  IF v_src_zc.id IS NOT NULL THEN

    v_src_after := GREATEST(COALESCE(v_src_zc.total_full_packs_qty, v_src_zc.counted_qty, 0) - v_qty, 0);

    IF NOT COALESCE(v_item.allow_decimal_count_qty, false) THEN v_src_after := trunc(v_src_after); END IF;

    UPDATE fnb.zone_stock_counts

    SET counted_qty = v_src_after,

        sealed_pack_qty = v_src_after,

        total_full_packs_qty = v_src_after,

        total_recipe_qty = round(v_src_after * v_factor, 4) + COALESCE(open_pack_net_recipe_qty, 0),

        uom_breakdown_json = jsonb_build_array(jsonb_build_object('qty', v_src_after, 'label', v_uom_label, 'multiplier', 1)),

        breakdown_summary_text = format('%s %s (ย้ายออก -%s)', fnb.format_clean_qty(v_src_after), v_uom_label, fnb.format_clean_qty(v_qty)),

        updated_at = now()

    WHERE id = v_src_zc.id;

  END IF;



  SELECT * INTO v_dst_zc

  FROM fnb.zone_stock_counts

  WHERE branch_code = p_branch_code

    AND location_code = p_to_location_code

    AND count_date = p_work_date

    AND item_id = p_item_id

    AND count_stage IN ('CYCLE_COUNT', 'CLOSING')

  ORDER BY updated_at DESC LIMIT 1;



  IF v_dst_zc.id IS NOT NULL THEN

    v_dst_after := COALESCE(v_dst_zc.total_full_packs_qty, v_dst_zc.counted_qty, 0) + v_qty;

    IF NOT COALESCE(v_item.allow_decimal_count_qty, false) THEN v_dst_after := trunc(v_dst_after); END IF;

    UPDATE fnb.zone_stock_counts

    SET counted_qty = v_dst_after,

        sealed_pack_qty = v_dst_after,

        total_full_packs_qty = v_dst_after,

        total_recipe_qty = round(v_dst_after * v_factor, 4) + COALESCE(open_pack_net_recipe_qty, 0),

        uom_breakdown_json = jsonb_build_array(jsonb_build_object('qty', v_dst_after, 'label', v_uom_label, 'multiplier', 1)),

        breakdown_summary_text = format('%s %s (รับย้ายเข้า +%s)', fnb.format_clean_qty(v_dst_after), v_uom_label, fnb.format_clean_qty(v_qty)),

        updated_at = now()

    WHERE id = v_dst_zc.id;

  END IF;



  IF v_to_loc.zone_type = 'FRONT_DISPLAY' AND COALESCE(v_item.display_shelf_life_days, 0) > 0 THEN

    v_evening := COALESCE(p_is_evening_for_tomorrow, (v_bkk_hour >= 17));

    v_day_1 := CASE WHEN v_evening THEN p_work_date + 1 ELSE p_work_date END;

    v_sl_days := GREATEST(v_item.display_shelf_life_days, 1);

    v_exp_date := v_day_1 + (v_sl_days - 1);



    v_sticker := format('%s (%s %s) · เริ่มนับวันที่ 1: %s -> หมดอายุสิ้นวัน %s (%s วัน)',

      v_item.name_th, trunc(v_qty), v_uom_label,

      to_char(v_day_1, 'DD/MM/YYYY'), to_char(v_exp_date, 'DD/MM/YYYY'), v_sl_days);



    INSERT INTO fnb.display_chiller_lots (

      branch_code, location_code, item_id, source_transfer_id,

      placed_at, is_evening_for_tomorrow, effective_day_1, shelf_life_days,

      display_expiry_date, initial_qty, remaining_qty, placed_by_name, notes

    )

    VALUES (

      p_branch_code, p_to_location_code, p_item_id, v_tx_id,

      now(), v_evening, v_day_1, v_sl_days,

      v_exp_date, trunc(v_qty)::int, trunc(v_qty)::int, p_staff_name, p_notes

    )

    RETURNING id INTO v_lot_id;

  END IF;



  RETURN jsonb_build_object(

    'ok', true,

    'transfer_id', v_tx_id,

    'transfer_no', v_tx_no,

    'source_count_after', v_src_after,

    'dest_count_after', v_dst_after,

    'display_lot_id', v_lot_id,

    'effective_day_1', v_day_1,

    'display_expiry_date', v_exp_date,

    'sticker_label_text', v_sticker

  );

END;

$function$
;

-- Verification only. The executive already repaired LC-HDY MP 10 bags onto LC-HDY-MID.
-- SELECT i.short_code, sl.location_code, sl.tx_type, sl.qty_delta, sl.notes, sl.tx_date
-- FROM fnb.stock_ledger sl
-- JOIN fnb.items i ON i.id = sl.item_id
-- WHERE i.short_code = 'MP' AND sl.branch_code = 'LC-HDY'
-- ORDER BY sl.created_at DESC
-- LIMIT 12;