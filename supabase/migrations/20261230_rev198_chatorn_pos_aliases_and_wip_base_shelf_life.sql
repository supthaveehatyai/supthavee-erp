-- ============================================================================
-- SURGICAL MIGRATION (rev198 — CHATORN WONGNAI POS ALIASES & MULTI-DAY WIP BASE)
-- CHATORN ONLY — ZERO IMPACT ON LUCKY CUP
-- 1) Upgrade fnb.issue_bar_wip_batch to honor fnb.prep_bases.open_shelf_life_mode
--    (DAYS_AFTER_OPEN for Chatorn BT/MT 3d, CM 7d, CS 10d; DAILY_EOD unchanged for Lucky Cup)
--    and 6-decimal ratio precision so 1,000 ml / 6,000 ml yields exact 1,000 ml
-- 2) Pre-seed 258 Wongnai POS Menu Aliases in fnb.pos_menu_aliases for CHATORN
--    disambiguating all 43 ICE vs FRAPPE menu families from Day 1
-- ============================================================================

BEGIN;

-- 1. Upgrade fnb.issue_bar_wip_batch (16-param signature preserved 100%)
CREATE OR REPLACE FUNCTION fnb.issue_bar_wip_batch(
  p_branch_code character varying,
  p_work_date date,
  p_shift_instance character varying,
  p_batch_kind character varying,
  p_prep_base_code character varying DEFAULT NULL::character varying,
  p_item_id uuid DEFAULT NULL::uuid,
  p_brew_portion_mode character varying DEFAULT 'FULL_RECIPE'::character varying,
  p_pack_qty numeric DEFAULT 1,
  p_staff_name text DEFAULT 'พนักงาน'::text,
  p_line_user_id character varying DEFAULT NULL::character varying,
  p_photo_urls text[] DEFAULT '{}'::text[],
  p_notes text DEFAULT NULL::text,
  p_source_ref_type character varying DEFAULT 'MANUAL_BAR_ISSUE'::character varying,
  p_source_ref_id uuid DEFAULT NULL::uuid,
  p_from_location_code character varying DEFAULT NULL::character varying,
  p_prev_close_reason character varying DEFAULT 'CONSUMED_EMPTY'::character varying
)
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
  v_ratio NUMERIC(14,6);
  v_yield_ratio NUMERIC(14,6);
  v_qty_txt TEXT;
  v_theo_qty NUMERIC(14,4);
  v_usable_qty NUMERIC(14,4);
  v_raw_deduct NUMERIC(14,4);
  v_line_cost NUMERIC(12,2);
  v_total_cost NUMERIC(12,2) := 0;
  v_unbrewed_cost NUMERIC(12,2) := 0;
  v_sl_mode VARCHAR(25) := 'DAYS_AFTER_OPEN';
  v_sl_val INTEGER := 5;
  v_base_sl_mode VARCHAR(25);
  v_base_sl_val INTEGER;
  v_expires_at TIMESTAMPTZ;
  v_sticker TEXT;
  v_back_loc VARCHAR(40);
  v_sub_loc VARCHAR(40);
  v_wh_loc VARCHAR(40);
  v_front_loc VARCHAR(40);
  v_from_loc VARCHAR(40);
  v_brew_loc VARCHAR(40);
  v_sub_avail NUMERIC(14,4) := 0;
  v_back_avail NUMERIC(14,4) := 0;
  v_wh_avail NUMERIC(14,4) := 0;
  v_from_avail NUMERIC(14,4) := 0;
  v_left NUMERIC(12,4);
  v_take NUMERIC(12,4);
  r_lot RECORD;
  v_dest_lot_id UUID;
BEGIN
  SELECT * INTO v_branch FROM fnb.branches WHERE branch_code = p_branch_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบข้อมูลสาขา');
  END IF;

  SELECT location_code INTO v_back_loc FROM fnb.storage_locations WHERE branch_code = p_branch_code AND zone_type = 'BACKROOM' AND is_active = true ORDER BY sort_order LIMIT 1;
  SELECT location_code INTO v_sub_loc FROM fnb.storage_locations WHERE branch_code = p_branch_code AND zone_type = 'SUB_STOCK' AND is_active = true ORDER BY sort_order LIMIT 1;
  SELECT location_code INTO v_wh_loc FROM fnb.storage_locations WHERE branch_code = p_branch_code AND zone_type = 'WAREHOUSE' AND is_active = true ORDER BY sort_order LIMIT 1;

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
      v_ratio := 1.000000;
      v_yield_ratio := 0.500000;
      v_norm_portion := 'HALF_LIQUID_FULL_PACK';
    ELSE
      v_ratio := CASE
        WHEN v_portion = 'PCT_25' THEN 0.250000
        WHEN v_portion = 'PCT_50' THEN 0.500000
        WHEN v_portion = 'PCT_75' THEN 0.750000
        ELSE GREATEST(COALESCE(p_pack_qty, 1), 0.050000)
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
      AND COALESCE(source_ref_type, '') = COALESCE(p_source_ref_type, 'MANUAL_BAR_ISSUE')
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

    v_theo_qty := round(v_ratio * v_base.yield_qty_ml, 0);
    v_usable_qty := round(v_yield_ratio * v_base.yield_qty_ml, 0);
    v_base_sl_mode := COALESCE(NULLIF(btrim(v_base.open_shelf_life_mode), ''), 'DAILY_EOD');
    v_base_sl_val := GREATEST(COALESCE(v_base.open_shelf_life_value, 1), 1);

    IF v_base_sl_mode = 'DAYS_AFTER_OPEN' THEN
      v_expires_at := (((p_work_date + v_base_sl_val)::text || ' 22:00:00')::timestamp AT TIME ZONE 'Asia/Bangkok');
      v_sticker := format(
        '%s %s ml%s · เก็บถึง %s',
        v_base.base_code,
        fnb.format_clean_qty(v_usable_qty),
        CASE WHEN COALESCE(p_source_ref_type, '') = 'CLOSING_OVERNIGHT_PREP' THEN ' (บ่มข้ามคืน)' ELSE '' END,
        to_char(p_work_date + v_base_sl_val, 'DD/MM/YYYY')
      );
    ELSIF v_base_sl_mode = 'HOURS_AFTER_OPEN' THEN
      v_expires_at := now() + make_interval(hours => v_base_sl_val);
      v_sticker := format('%s %s ml · หมดอายุ %s น.', v_base.base_code, fnb.format_clean_qty(v_usable_qty), to_char(v_expires_at AT TIME ZONE 'Asia/Bangkok', 'DD/MM/YYYY HH24:MI'));
    ELSE
      v_base_sl_mode := 'DAILY_EOD';
      v_expires_at := ((p_work_date::text || ' 23:59:59')::timestamp AT TIME ZONE 'Asia/Bangkok');
      v_sticker := CASE
        WHEN v_norm_portion = 'HALF_LIQUID_FULL_PACK'
          THEN format('ครึ่งหม้อ (%s ml · ตัดใบชาเต็มถุง) · เคลียร์สิ้นวัน', fnb.format_clean_qty(v_usable_qty))
        ELSE format('%s%% (%s ml) · เคลียร์สิ้นวัน', fnb.format_clean_qty(round(v_yield_ratio * 100, 1)), fnb.format_clean_qty(v_usable_qty))
      END;
    END IF;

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
      round(v_ratio, 4), 'สัดส่วนสูตร', 'ml',
      v_theo_qty, v_usable_qty, 0, 0,
      v_base_sl_mode, now(), v_expires_at, v_sticker,
      p_staff_name, p_line_user_id, COALESCE(p_photo_urls, '{}'),
      COALESCE(p_source_ref_type, 'MANUAL_BAR_ISSUE'), p_source_ref_id, p_notes
    )
    RETURNING id INTO v_batch_id;

    FOR v_bline IN
      SELECT
        l.input_recipe_qty,
        i.id AS raw_item_id,
        i.recipe_uom,
        i.recipe_per_count_uom,
        i.is_catch_weight_produce,
        i.moving_avg_cost_per_recipe_unit
      FROM fnb.prep_base_lines l
      JOIN fnb.items i ON i.id = l.item_id
      WHERE l.brand_code = v_branch.brand_code AND l.base_code = v_base.base_code AND l.is_active = true
    LOOP
      v_raw_deduct := round(v_ratio * v_bline.input_recipe_qty, 4);
      v_line_cost := round(v_raw_deduct * COALESCE(v_bline.moving_avg_cost_per_recipe_unit, 0), 2);
      v_total_cost := v_total_cost + v_line_cost;

      v_brew_loc := COALESCE(v_front_loc, v_back_loc);

      INSERT INTO fnb.stock_ledger (
        branch_code, location_code, item_id, tx_date, tx_type, qty_delta,
        unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name
      )
      VALUES (
        p_branch_code, v_brew_loc, v_bline.raw_item_id, p_work_date, 'BAR_ISSUE_OUT', -v_raw_deduct,
        COALESCE(v_bline.moving_avg_cost_per_recipe_unit, 0), v_line_cost,
        'bar_wip_batches', v_batch_id,
        format('ต้มเบส %s (%s ml) ใช้ %s %s', v_base.base_code, fnb.format_clean_qty(v_usable_qty), fnb.format_clean_qty(v_raw_deduct), v_bline.recipe_uom),
        p_staff_name
      );

      IF NOT COALESCE(v_bline.is_catch_weight_produce, false) AND COALESCE(v_bline.recipe_per_count_uom, 1) > 1 THEN
        PERFORM fnb.rollover_negative_bar_containers_atomic(
          p_branch_code, p_work_date, p_staff_name, ARRAY[v_bline.raw_item_id]
        );
      END IF;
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

  -- CASE 2: OPEN_ITEM (Unchanged)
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
    round(v_ratio, 4), v_item.count_uom, v_item.recipe_uom,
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

    v_left := round(v_ratio, 4);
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
$function$;

-- 2. Seed 258 Wongnai POS Menu Aliases for CHATORN (Idempotent Set-Based Upsert)
WITH alias_src (menu_code, slip_raw_text, normalized_key, cup_size, pos_cat_code, default_unit_price) AS (
  VALUES
    ('CT-BM-01F', 'นมหมีปั่น', 'นมหมีปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric), ('CT-BM-01F', 'นมหมีออริจินอลปั่น', 'นมหมีออริจินอลปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric), ('CT-BM-01I', 'นมหมีออริจินอล', 'นมหมีออริจินอล', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-BM-01I', 'นมหมีออริจินอลเย็น', 'นมหมีออริจินอลเย็น', '', 'CT_MILK_COCOA', (35.00)::numeric), ('CT-BM-01I', 'นมหมีเย็น', 'นมหมีเย็น', '', 'CT_MILK_COCOA', (35.00)::numeric), ('CT-BM-02F', 'นมหมีคาราเมลปั่น', 'นมหมีคาราเมลปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-02F', 'นมหมีปั่นคาราเมล', 'นมหมีปั่นคาราเมล', '', 'CT_MILK_COCOA', (40.00)::numeric), ('CT-BM-02I', 'นมหมีคาราเมล', 'นมหมีคาราเมล', '', 'CT_MILK_COCOA', (40.00)::numeric), ('CT-BM-02I', 'นมหมีคาราเมลเย็น', 'นมหมีคาราเมลเย็น', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-03F', 'นมหมีปั่นโกโก้', 'นมหมีปั่นโกโก้', '', 'CT_MILK_COCOA', (40.00)::numeric), ('CT-BM-03F', 'นมหมีโกโก้ปั่น', 'นมหมีโกโก้ปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric), ('CT-BM-03I', 'นมหมีโกโก้', 'นมหมีโกโก้', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-03I', 'นมหมีโกโก้เย็น', 'นมหมีโกโก้เย็น', '', 'CT_MILK_COCOA', (40.00)::numeric), ('CT-BM-03I', 'นมหมีโกโก้แยกชั้น', 'นมหมีโกโก้แยกชั้น', '', 'CT_MILK_COCOA', (40.00)::numeric), ('CT-BM-04F', 'นมหมีปั่นสตอเบอรี่', 'นมหมีปั่นสตอเบอรี่', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-04F', 'นมหมีสตรอว์เบอร์รี่', 'นมหมีสตรอเบอร์รี่', '', 'CT_MILK_COCOA', (40.00)::numeric), ('CT-BM-04F', 'นมหมีสตรอว์เบอร์รี่ปั่น', 'นมหมีสตรอเบอร์รี่ปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric), ('CT-BM-04F', 'นมหมีสตอเบอรี่', 'นมหมีสตอเบอรี่', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-05F', 'นมหมีปีโป้', 'นมหมีปีโป้', '', 'CT_MILK_COCOA', (40.00)::numeric), ('CT-BM-05F', 'นมหมีปีโป้ปั่น', 'นมหมีปีโป้ปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric), ('CT-BM-06F', 'นมหมีโอริโอ้', 'นมหมีโอริโอ้', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-06F', 'นมหมีโอริโอ้ปั่น', 'นมหมีโอริโอ้ปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric), ('CT-BM-07F', 'นมหมีปั่นภูเขาไฟ', 'นมหมีปั่นภูเขาไฟ', '', 'CT_MILK_COCOA', (40.00)::numeric), ('CT-BM-07F', 'นมหมีภูเขาไฟ', 'นมหมีภูเขาไฟ', '', 'CT_MILK_COCOA', (40.00)::numeric),
    ('CT-BM-07F', 'นมหมีภูเขาไฟปั่น', 'นมหมีภูเขาไฟปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric), ('CT-CF-01I', 'Americano', 'americano', '', 'CT_COFFEE', (40.00)::numeric), ('CT-CF-01I', 'อเมริกาโน่', 'อเมริกาโน่', '', 'CT_COFFEE', (40.00)::numeric),
    ('CT-CF-01I', 'อเมริกาโน่เย็น', 'อเมริกาโน่เย็น', '', 'CT_COFFEE', (40.00)::numeric), ('CT-CF-02F', 'ลาเต้ปั่น', 'ลาเต้ปั่น', '', 'CT_COFFEE', (50.00)::numeric), ('CT-CF-02I', 'Latte', 'latte', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-02I', 'ลาเต้', 'ลาเต้', '', 'CT_COFFEE', (45.00)::numeric), ('CT-CF-02I', 'ลาเต้เย็น', 'ลาเต้เย็น', '', 'CT_COFFEE', (45.00)::numeric), ('CT-CF-03F', 'เอสเปรสโซปั่น', 'เอสเปรสโซปั่น', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-03F', 'เอสเพรสโซ่ปั่น', 'เอสเพรสโซ่ปั่น', '', 'CT_COFFEE', (50.00)::numeric), ('CT-CF-03I', 'Espresso', 'espresso', '', 'CT_COFFEE', (45.00)::numeric), ('CT-CF-03I', 'เอสเปรสโซ', 'เอสเปรสโซ', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-03I', 'เอสเพรสโซ่', 'เอสเพรสโซ่', '', 'CT_COFFEE', (45.00)::numeric), ('CT-CF-03I', 'เอสเพรสโซ่เย็น', 'เอสเพรสโซ่เย็น', '', 'CT_COFFEE', (45.00)::numeric), ('CT-CF-04F', 'คาปูชิโน่ปั่น', 'คาปูชิโน่ปั่น', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-04I', 'Cappuccino', 'cappuccino', '', 'CT_COFFEE', (45.00)::numeric), ('CT-CF-04I', 'คาปูชิโน่', 'คาปูชิโน่', '', 'CT_COFFEE', (45.00)::numeric), ('CT-CF-04I', 'คาปูชิโน่เย็น', 'คาปูชิโน่เย็น', '', 'CT_COFFEE', (45.00)::numeric),
    ('CT-CF-05I', 'กาแฟส้ม', 'กาแฟส้ม', '', 'CT_COFFEE', (50.00)::numeric), ('CT-CF-05I', 'อเมริกาโน่+น้ำส้ม', 'อเมริกาโน่+น้ําส้ม', '', 'CT_COFFEE', (50.00)::numeric), ('CT-CF-05I', 'อเมริกาโน่ส้ม', 'อเมริกาโน่ส้ม', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-05I', 'อเมริกาโน่ส้มเย็น', 'อเมริกาโน่ส้มเย็น', '', 'CT_COFFEE', (50.00)::numeric), ('CT-CF-06I', 'กาแฟน้ำผึ้งมะนาว', 'กาแฟน้ําผึ้งมะนาว', '', 'CT_COFFEE', (50.00)::numeric), ('CT-CF-06I', 'อเมริกาโน่+น้ำผึ้งมะนาว', 'อเมริกาโน่+น้ําผึ้งมะนาว', '', 'CT_COFFEE', (50.00)::numeric),
    ('CT-CF-06I', 'อเมริกาโน่น้ำผึ้งมะนาว', 'อเมริกาโน่น้ําผึ้งมะนาว', '', 'CT_COFFEE', (50.00)::numeric), ('CT-CF-06I', 'อเมริกาโน่น้ำผึ้งมะนาวเย็น', 'อเมริกาโน่น้ําผึ้งมะนาวเย็น', '', 'CT_COFFEE', (50.00)::numeric), ('CT-CF-07F', 'กาแฟชาทรปั่น', 'กาแฟชาทรปั่น', '', 'CT_COFFEE', (40.00)::numeric),
    ('CT-CF-07F', 'กาแฟ (ลาเต้สูตรชาทร)ปั่น', 'กาแฟลาเต้สูตรชาทรปั่น', '', 'CT_COFFEE', (40.00)::numeric), ('CT-CF-07F', 'ลาเต้สูตรชาทรปั่น', 'ลาเต้สูตรชาทรปั่น', '', 'CT_COFFEE', (40.00)::numeric), ('CT-CF-07I', 'กาแฟชาทร', 'กาแฟชาทร', '', 'CT_COFFEE', (35.00)::numeric),
    ('CT-CF-07I', 'กาแฟ (ลาเต้สูตร ชาทร)', 'กาแฟลาเต้สูตรชาทร', '', 'CT_COFFEE', (35.00)::numeric), ('CT-CF-07I', 'กาแฟ (ลาเต้สูตรชาทร)เย็น', 'กาแฟลาเต้สูตรชาทรเย็น', '', 'CT_COFFEE', (35.00)::numeric), ('CT-CF-07I', 'กาแฟโบราณชาทร', 'กาแฟโบราณชาทร', '', 'CT_COFFEE', (35.00)::numeric),
    ('CT-CF-08F', 'โอเลี้ยงปั่น', 'โอเลี้ยงปั่น', '', 'CT_COFFEE', (35.00)::numeric), ('CT-CF-08I', 'โอเลี้ยง', 'โอเลี้ยง', '', 'CT_COFFEE', (30.00)::numeric), ('CT-CF-08I', 'โอเลี้ยงยกล้อ', 'โอเลี้ยงยกล้อ', '', 'CT_COFFEE', (30.00)::numeric),
    ('CT-CF-08I', 'โอเลี้ยงเย็น', 'โอเลี้ยงเย็น', '', 'CT_COFFEE', (30.00)::numeric), ('CT-GM-01F', 'ชาเขียวนมปั่น', 'ชาเขียวนมปั่น', '', 'CT_GREEN_MATCHA', (35.00)::numeric), ('CT-GM-01F', 'ชาเขียวปั่น', 'ชาเขียวปั่น', '', 'CT_GREEN_MATCHA', (35.00)::numeric),
    ('CT-GM-01I', 'ชาเขียว', 'ชาเขียว', '', 'CT_GREEN_MATCHA', (30.00)::numeric), ('CT-GM-01I', 'ชาเขียวนม', 'ชาเขียวนม', '', 'CT_GREEN_MATCHA', (30.00)::numeric), ('CT-GM-01I', 'ชาเขียวเย็น', 'ชาเขียวเย็น', '', 'CT_GREEN_MATCHA', (30.00)::numeric),
    ('CT-GM-02F', 'ชาเขียวใสปั่น', 'ชาเขียวใสปั่น', '', 'CT_GREEN_MATCHA', (35.00)::numeric), ('CT-GM-02I', 'ชาเขียวมะลิใส', 'ชาเขียวมะลิใส', '', 'CT_GREEN_MATCHA', (30.00)::numeric), ('CT-GM-02I', 'ชาเขียวใส', 'ชาเขียวใส', '', 'CT_GREEN_MATCHA', (30.00)::numeric),
    ('CT-GM-02I', 'ชาเขียวใสเย็น', 'ชาเขียวใสเย็น', '', 'CT_GREEN_MATCHA', (30.00)::numeric), ('CT-GM-03F', 'ชาเขียวมะนาวปั่น', 'ชาเขียวมะนาวปั่น', '', 'CT_GREEN_MATCHA', (40.00)::numeric), ('CT-GM-03I', 'ชาเขียวมะนาว', 'ชาเขียวมะนาว', '', 'CT_GREEN_MATCHA', (35.00)::numeric),
    ('CT-GM-03I', 'ชาเขียวมะนาวเย็น', 'ชาเขียวมะนาวเย็น', '', 'CT_GREEN_MATCHA', (35.00)::numeric), ('CT-GM-04I', 'Pure Matcha', 'purematcha', '', 'CT_GREEN_MATCHA', (49.00)::numeric), ('CT-GM-04I', 'มัทฉะเพียว', 'มัทฉะเพียว', '', 'CT_GREEN_MATCHA', (49.00)::numeric),
    ('CT-GM-04I', 'เพียวมัทฉะ', 'เพียวมัทฉะ', '', 'CT_GREEN_MATCHA', (49.00)::numeric), ('CT-GM-04I', 'เพียวมัทฉะเย็น', 'เพียวมัทฉะเย็น', '', 'CT_GREEN_MATCHA', (49.00)::numeric), ('CT-GM-05I', 'มัทฉะน้ำมะพร้าว', 'มัทฉะน้ํามะพร้าว', '', 'CT_GREEN_MATCHA', (59.00)::numeric),
    ('CT-GM-05I', 'มัทฉะมะพร้าว', 'มัทฉะมะพร้าว', '', 'CT_GREEN_MATCHA', (59.00)::numeric), ('CT-GM-05I', 'มัทฉะมะพร้าวเย็น', 'มัทฉะมะพร้าวเย็น', '', 'CT_GREEN_MATCHA', (59.00)::numeric), ('CT-GM-06I', 'Matcha Latte', 'matchalatte', '', 'CT_GREEN_MATCHA', (59.00)::numeric),
    ('CT-GM-06I', 'มัทฉะลาเต้', 'มัทฉะลาเต้', '', 'CT_GREEN_MATCHA', (59.00)::numeric), ('CT-GM-06I', 'มัทฉะลาเต้เย็น', 'มัทฉะลาเต้เย็น', '', 'CT_GREEN_MATCHA', (59.00)::numeric), ('CT-GM-07I', 'มัทฉะลาเต้ + น้ำตาลโตนด', 'มัทฉะลาเต้+น้ําตาลโตนด', '', 'CT_GREEN_MATCHA', (69.00)::numeric),
    ('CT-GM-07I', 'มัทฉะลาเต้น้ำตาลโตนด', 'มัทฉะลาเต้น้ําตาลโตนด', '', 'CT_GREEN_MATCHA', (69.00)::numeric), ('CT-GM-07I', 'มัทฉะลาเต้น้ำตาลโตนดเย็น', 'มัทฉะลาเต้น้ําตาลโตนดเย็น', '', 'CT_GREEN_MATCHA', (69.00)::numeric), ('CT-GM-07I', 'มัทฉะโตนด', 'มัทฉะโตนด', '', 'CT_GREEN_MATCHA', (69.00)::numeric),
    ('CT-GM-08I', 'มัทฉะน้ำมะพร้าว + โฟม', 'มัทฉะน้ํามะพร้าว+โฟม', '', 'CT_GREEN_MATCHA', (79.00)::numeric), ('CT-GM-08I', 'มัทฉะมะพร้าวโฟม', 'มัทฉะมะพร้าวโฟม', '', 'CT_GREEN_MATCHA', (79.00)::numeric), ('CT-GM-08I', 'มัทฉะโฟมมะพร้าว', 'มัทฉะโฟมมะพร้าว', '', 'CT_GREEN_MATCHA', (79.00)::numeric),
    ('CT-GM-08I', 'มัทฉะโฟมมะพร้าวเย็น', 'มัทฉะโฟมมะพร้าวเย็น', '', 'CT_GREEN_MATCHA', (79.00)::numeric), ('CT-GM-09I', 'มัทฉะลาเต้ + สตรอเบอร์รี่', 'มัทฉะลาเต้+สตรอเบอร์รี่', '', 'CT_GREEN_MATCHA', (69.00)::numeric), ('CT-GM-09I', 'มัทฉะสตรอว์เบอร์รี่', 'มัทฉะสตรอเบอร์รี่', '', 'CT_GREEN_MATCHA', (69.00)::numeric),
    ('CT-GM-09I', 'มัทฉะสตอเบอรี่', 'มัทฉะสตอเบอรี่', '', 'CT_GREEN_MATCHA', (69.00)::numeric), ('CT-GM-09I', 'มัทฉะสตอเบอรี่เย็น', 'มัทฉะสตอเบอรี่เย็น', '', 'CT_GREEN_MATCHA', (69.00)::numeric), ('CT-GM-10I', 'มัทฉะนูเทลล่า', 'มัทฉะนูเทลล่า', '', 'CT_GREEN_MATCHA', (79.00)::numeric),
    ('CT-GM-10I', 'มัทฉะนูเทล่า', 'มัทฉะนูเทล่า', '', 'CT_GREEN_MATCHA', (79.00)::numeric), ('CT-GM-10I', 'มัทฉะนูเทล่าเย็น', 'มัทฉะนูเทล่าเย็น', '', 'CT_GREEN_MATCHA', (79.00)::numeric), ('CT-MK-01F', 'โกโก้ปั่น', 'โกโก้ปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-01I', 'โกโก้', 'โกโก้', '', 'CT_MILK_COCOA', (30.00)::numeric), ('CT-MK-01I', 'โกโก้เย็น', 'โกโก้เย็น', '', 'CT_MILK_COCOA', (30.00)::numeric), ('CT-MK-02I', 'ช็อกมิ้น', 'ช็อกมิ้น', '', 'CT_MILK_COCOA', (45.00)::numeric),
    ('CT-MK-02I', 'ช็อกมิ้นต์เย็น', 'ช็อกมิ้นต์เย็น', '', 'CT_MILK_COCOA', (45.00)::numeric), ('CT-MK-02I', 'ช็อกมิ้นเย็น', 'ช็อกมิ้นเย็น', '', 'CT_MILK_COCOA', (45.00)::numeric), ('CT-MK-02I', 'ช็อคมิ้นต์', 'ช็อคมิ้นต์', '', 'CT_MILK_COCOA', (45.00)::numeric),
    ('CT-MK-03F', 'โอวันตินปั่น', 'โอวันตินปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric), ('CT-MK-03F', 'โอวัลตินปั่น', 'โอวัลตินปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric), ('CT-MK-03I', 'โอวันติน', 'โอวันติน', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-03I', 'โอวัลติน', 'โอวัลติน', '', 'CT_MILK_COCOA', (30.00)::numeric), ('CT-MK-03I', 'โอวัลตินเย็น', 'โอวัลตินเย็น', '', 'CT_MILK_COCOA', (30.00)::numeric), ('CT-MK-04F', 'นมเผือกปั่น', 'นมเผือกปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-04F', 'เผือกหอมปั่น', 'เผือกหอมปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric), ('CT-MK-04I', 'นมเผือก', 'นมเผือก', '', 'CT_MILK_COCOA', (30.00)::numeric), ('CT-MK-04I', 'นมเผือกเย็น', 'นมเผือกเย็น', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-04I', 'เผือกหอม', 'เผือกหอม', '', 'CT_MILK_COCOA', (30.00)::numeric), ('CT-MK-05F', 'นมชมพูปั่น', 'นมชมพูปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric), ('CT-MK-05F', 'นมเย็นปั่น', 'นมเย็นปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-05I', 'นมชมพู', 'นมชมพู', '', 'CT_MILK_COCOA', (30.00)::numeric), ('CT-MK-05I', 'นมชมพูเย็น', 'นมชมพูเย็น', '', 'CT_MILK_COCOA', (30.00)::numeric), ('CT-MK-05I', 'นมเย็น', 'นมเย็น', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-06F', 'นมเขียวปั่น', 'นมเขียวปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric), ('CT-MK-06I', 'นมเขียว', 'นมเขียว', '', 'CT_MILK_COCOA', (30.00)::numeric), ('CT-MK-06I', 'นมเขียวเย็น', 'นมเขียวเย็น', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-07F', 'นมสดปั่น', 'นมสดปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric), ('CT-MK-07F', 'นมสดเย็นปั่น', 'นมสดเย็นปั่น', '', 'CT_MILK_COCOA', (35.00)::numeric), ('CT-MK-07I', 'นมสด', 'นมสด', '', 'CT_MILK_COCOA', (30.00)::numeric),
    ('CT-MK-07I', 'นมสดเย็น', 'นมสดเย็น', '', 'CT_MILK_COCOA', (30.00)::numeric), ('CT-MK-08F', 'นมสดคาราเมลปั่น', 'นมสดคาราเมลปั่น', '', 'CT_MILK_COCOA', (40.00)::numeric), ('CT-MK-08I', 'นมสดคาราเมล', 'นมสดคาราเมล', '', 'CT_MILK_COCOA', (35.00)::numeric),
    ('CT-MK-08I', 'นมสดคาราเมลเย็น', 'นมสดคาราเมลเย็น', '', 'CT_MILK_COCOA', (35.00)::numeric), ('CT-SD-01F', 'สตรอว์เบอร์รี่โซดาปั่น', 'สตรอเบอร์รี่โซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-01I', 'สตรอว์เบอร์รี่โซดา', 'สตรอเบอร์รี่โซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-01I', 'สตรอว์เบอร์รี่โซดาเย็น', 'สตรอเบอร์รี่โซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-01I', 'สตอเบอรี่โซดา', 'สตอเบอรี่โซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-02F', 'ลิ้นจี่โซดาปั่น', 'ลิ้นจี่โซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-02I', 'ลิ้นจี่โซดา', 'ลิ้นจี่โซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-02I', 'ลิ้นจี่โซดาเย็น', 'ลิ้นจี่โซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-03F', 'บลูเบอร์รี่โซดาปั่น', 'บลูเบอร์รี่โซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-03I', 'บลูเบอรี่โซดา', 'บลูเบอรี่โซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-03I', 'บลูเบอร์รี่โซดา', 'บลูเบอร์รี่โซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-03I', 'บลูเบอร์รี่โซดาเย็น', 'บลูเบอร์รี่โซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-04F', 'องุ่นโซดาปั่น', 'องุ่นโซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-04I', 'องุ่นโซดา', 'องุ่นโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-04I', 'องุ่นโซดาเย็น', 'องุ่นโซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-05F', 'กีวี่โซดาปั่น', 'กีวี่โซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-05I', 'กีวี่โซดา', 'กีวี่โซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-05I', 'กีวี่โซดาเย็น', 'กีวี่โซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-06F', 'แอปเปิ้ลเขียวโซดาปั่น', 'แอปเปิลเขียวโซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-06I', 'แอปเปิ้ลเขียวโซดา', 'แอปเปิลเขียวโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-06I', 'แอปเปิ้ลเขียวโซดาเย็น', 'แอปเปิลเขียวโซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-06I', 'แอปเปิ้ลโซดา', 'แอปเปิลโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-07F', 'แคนตาลูปโซดาปั่น', 'แคนตาลูปโซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-07I', 'แคนตาลูปโซดา', 'แคนตาลูปโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-07I', 'แคนตาลูปโซดาเย็น', 'แคนตาลูปโซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-08F', 'บลูฮาวายโซดาปั่น', 'บลูฮาวายโซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-08I', 'บลูฮาวายโซดา', 'บลูฮาวายโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-08I', 'บลูฮาวายโซดาเย็น', 'บลูฮาวายโซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-09F', 'แดงโซดาปั่น', 'แดงโซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-09I', 'น้ำแดงโซดา', 'น้ําแดงโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-09I', 'แดงโซดา', 'แดงโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-09I', 'แดงโซดาเย็น', 'แดงโซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-10F', 'เขียวโซดาปั่น', 'เขียวโซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-10I', 'น้ำเขียวโซดา', 'น้ําเขียวโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-10I', 'เขียวโซดา', 'เขียวโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-10I', 'เขียวโซดาเย็น', 'เขียวโซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-11F', 'มะนาวโซดาปั่น', 'มะนาวโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric), ('CT-SD-11I', 'น้ำมะนาวเย็น', 'น้ํามะนาวเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-11I', 'น้ำมะนาวโซดา', 'น้ํามะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-11I', 'มะนาวโซดา', 'มะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-11I', 'มะนาวโซดาเย็น', 'มะนาวโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-12F', 'แดงมะนาวโซดาปั่น', 'แดงมะนาวโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric),
    ('CT-SD-12I', 'น้ำแดงมะนาวโซดา', 'น้ําแดงมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-12I', 'แดงมะนาวโซดา', 'แดงมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-12I', 'แดงมะนาวโซดาเย็น', 'แดงมะนาวโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-13F', 'เขียวมะนาวโซดาปั่น', 'เขียวมะนาวโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric), ('CT-SD-13I', 'น้ำเขียวมะนาวโซดา', 'น้ําเขียวมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-13I', 'เขียวมะนาวโซดา', 'เขียวมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-13I', 'เขียวมะนาวโซดาเย็น', 'เขียวมะนาวโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-14F', 'บ๊วยโซดาปั่น', 'บ๊วยโซดาปั่น', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-14I', 'น้ำบ๊วยโซดา', 'น้ําบ๊วยโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric),
    ('CT-SD-14I', 'บ๊วยโซดา', 'บ๊วยโซดา', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-14I', 'บ๊วยโซดาเย็น', 'บ๊วยโซดาเย็น', '', 'CT_FRUIT_SODA', (30.00)::numeric), ('CT-SD-15F', 'บ๊วยมะนาวโซดาปั่น', 'บ๊วยมะนาวโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric),
    ('CT-SD-15I', 'น้ำบ๊วยมะนาวโซดา', 'น้ําบ๊วยมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-15I', 'บ๊วยมะนาวโซดา', 'บ๊วยมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-15I', 'บ๊วยมะนาวโซดาเย็น', 'บ๊วยมะนาวโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-16F', 'แดงบ๊วยโซดาปั่น', 'แดงบ๊วยโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric), ('CT-SD-16I', 'น้ำแดงบ๊วยโซดา', 'น้ําแดงบ๊วยโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-16I', 'แดงบ๊วยโซดา', 'แดงบ๊วยโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-16I', 'แดงบ๊วยโซดาเย็น', 'แดงบ๊วยโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-17F', 'เขียวบ๊วยโซดาปั่น', 'เขียวบ๊วยโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric), ('CT-SD-17I', 'น้ำเขียวบ๊วยโซดา', 'น้ําเขียวบ๊วยโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-17I', 'เขียวบ๊วยโซดา', 'เขียวบ๊วยโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-17I', 'เขียวบ๊วยโซดาเย็น', 'เขียวบ๊วยโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-18F', 'แดงบ๊วยมะนาวโซดาปั่น', 'แดงบ๊วยมะนาวโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric),
    ('CT-SD-18I', 'น้ำแดงบ๊วยมะนาวโซดา', 'น้ําแดงบ๊วยมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-18I', 'แดงบ๊วยมะนาวโซดา', 'แดงบ๊วยมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-18I', 'แดงบ๊วยมะนาวโซดาเย็น', 'แดงบ๊วยมะนาวโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-19F', 'เขียวบ๊วยมะนาวโซดาปั่น', 'เขียวบ๊วยมะนาวโซดาปั่น', '', 'CT_FRUIT_SODA', (40.00)::numeric), ('CT-SD-19I', 'น้ำเขียวบ๊วยมะนาวโซดา', 'น้ําเขียวบ๊วยมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SD-19I', 'เขียวบ๊วยมะนาวโซดา', 'เขียวบ๊วยมะนาวโซดา', '', 'CT_FRUIT_SODA', (35.00)::numeric),
    ('CT-SD-19I', 'เขียวบ๊วยมะนาวโซดาเย็น', 'เขียวบ๊วยมะนาวโซดาเย็น', '', 'CT_FRUIT_SODA', (35.00)::numeric), ('CT-SM-01F', 'น้ำแตงโมปั่น', 'น้ําแตงโมปั่น', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric), ('CT-SM-01F', 'แตงโม', 'แตงโม', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-01F', 'แตงโมปั่น', 'แตงโมปั่น', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric), ('CT-SM-01F', 'แตงโมสมูทตี้', 'แตงโมสมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric), ('CT-SM-02F', 'น้ำส้มปั่น', 'น้ําส้มปั่น', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-02F', 'ส้มปั่น', 'ส้มปั่น', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric), ('CT-SM-02F', 'ส้มสมูทตี้', 'ส้มสมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric), ('CT-SM-02I', 'น้ำส้ม', 'น้ําส้ม', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-02I', 'น้ำส้มสด', 'น้ําส้มสด', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric), ('CT-SM-02I', 'ส้ม', 'ส้ม', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric), ('CT-SM-02I', 'ส้มเย็น', 'ส้มเย็น', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-03F', 'น้ำมะนาวปั่น', 'น้ํามะนาวปั่น', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric), ('CT-SM-03F', 'มะนาว', 'มะนาว', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric), ('CT-SM-03F', 'มะนาวปั่น', 'มะนาวปั่น', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-03F', 'มะนาวสมูทตี้', 'มะนาวสมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric), ('CT-SM-04F', 'สตรอว์เบอร์รี่สมูตตี้', 'สตรอเบอร์รี่สมูตตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric), ('CT-SM-04F', 'สตรอว์เบอร์รี่สมูทตี้', 'สตรอเบอร์รี่สมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-04F', 'สตรอว์เบอร์รี่สมูทตี้ปั่น', 'สตรอเบอร์รี่สมูทตี้ปั่น', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric), ('CT-SM-04F', 'สตอเบอร์รี่สมูทตี้', 'สตอเบอร์รี่สมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric), ('CT-SM-05F', 'บลูเบอรี่สมูทตี้', 'บลูเบอรี่สมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-05F', 'บลูเบอร์รี่สมูตตี้', 'บลูเบอร์รี่สมูตตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric), ('CT-SM-05F', 'บลูเบอร์รี่สมูทตี้', 'บลูเบอร์รี่สมูทตี้', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric), ('CT-SM-05F', 'บลูเบอร์รี่สมูทตี้ปั่น', 'บลูเบอร์รี่สมูทตี้ปั่น', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric),
    ('CT-SM-06F', 'สตรอว์เบอร์รี่โยเกิร์ต', 'สตรอเบอร์รี่โยเกิร์ต', '', 'CT_FRAPPE_SMOOTHIE', (45.00)::numeric), ('CT-SM-06F', 'สตอเบอรี่โยเกิร์ต', 'สตอเบอรี่โยเกิร์ต', '', 'CT_FRAPPE_SMOOTHIE', (45.00)::numeric), ('CT-SM-06F', 'สตอเบอรี่โยเกิร์ตปั่น', 'สตอเบอรี่โยเกิร์ตปั่น', '', 'CT_FRAPPE_SMOOTHIE', (45.00)::numeric),
    ('CT-SM-07F', 'บลูเบอรี่โยเกิร์ต', 'บลูเบอรี่โยเกิร์ต', '', 'CT_FRAPPE_SMOOTHIE', (45.00)::numeric), ('CT-SM-07F', 'บลูเบอรี่โยเกิร์ตปั่น', 'บลูเบอรี่โยเกิร์ตปั่น', '', 'CT_FRAPPE_SMOOTHIE', (45.00)::numeric), ('CT-SM-07F', 'บลูเบอร์รี่โยเกิร์ต', 'บลูเบอร์รี่โยเกิร์ต', '', 'CT_FRAPPE_SMOOTHIE', (45.00)::numeric),
    ('CT-SM-08F', 'โอริโอ้ปั่น', 'โอริโอ้ปั่น', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric), ('CT-SM-08F', 'โอริโอ้ปั่นนมสด', 'โอริโอ้ปั่นนมสด', '', 'CT_FRAPPE_SMOOTHIE', (40.00)::numeric), ('CT-SM-09F', 'นมเปรี้ยวปีโป้', 'นมเปรี้ยวปีโป้', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-09F', 'นมเปรี้ยวปีโป้ปั่น', 'นมเปรี้ยวปีโป้ปั่น', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric), ('CT-SM-10F', 'M150ปีโป้', 'm150ปีโป้', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric), ('CT-SM-10F', 'M 150 ปีโป้ปั่น', 'm150ปีโป้ปั่น', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric),
    ('CT-SM-10F', 'น้ำ M150 ปั่นปีโป้', 'น้ําm150ปั่นปีโป้', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric), ('CT-SM-10F', 'เอ็มร้อยปีโป้', 'เอ็มร้อยปีโป้', '', 'CT_FRAPPE_SMOOTHIE', (35.00)::numeric), ('CT-TEA-01F', 'ชาเย็นปั่น', 'ชาเย็นปั่น', '', 'CT_SIGNATURE_TEA', (35.00)::numeric),
    ('CT-TEA-01F', 'ชาไทยปั่น', 'ชาไทยปั่น', '', 'CT_SIGNATURE_TEA', (35.00)::numeric), ('CT-TEA-01I', 'ชาเย็น', 'ชาเย็น', '', 'CT_SIGNATURE_TEA', (30.00)::numeric), ('CT-TEA-01I', 'ชาเย็นชาทร', 'ชาเย็นชาทร', '', 'CT_SIGNATURE_TEA', (30.00)::numeric),
    ('CT-TEA-01I', 'ชาไทย', 'ชาไทย', '', 'CT_SIGNATURE_TEA', (30.00)::numeric), ('CT-TEA-01I', 'ชาไทยเย็น', 'ชาไทยเย็น', '', 'CT_SIGNATURE_TEA', (30.00)::numeric), ('CT-TEA-02F', 'ชาดำปั่น', 'ชาดําปั่น', '', 'CT_SIGNATURE_TEA', (35.00)::numeric),
    ('CT-TEA-02I', 'ชาดำ', 'ชาดํา', '', 'CT_SIGNATURE_TEA', (30.00)::numeric), ('CT-TEA-02I', 'ชาดำเย็น', 'ชาดําเย็น', '', 'CT_SIGNATURE_TEA', (30.00)::numeric), ('CT-TEA-03F', 'ชามะนาวปั่น', 'ชามะนาวปั่น', '', 'CT_SIGNATURE_TEA', (40.00)::numeric),
    ('CT-TEA-03I', 'ชามะนาว', 'ชามะนาว', '', 'CT_SIGNATURE_TEA', (35.00)::numeric), ('CT-TEA-03I', 'ชามะนาวเย็น', 'ชามะนาวเย็น', '', 'CT_SIGNATURE_TEA', (35.00)::numeric), ('CT-TEA-04F', 'ชาส้มปั่น', 'ชาส้มปั่น', '', 'CT_SIGNATURE_TEA', (45.00)::numeric),
    ('CT-TEA-04I', 'ชาส้ม', 'ชาส้ม', '', 'CT_SIGNATURE_TEA', (40.00)::numeric), ('CT-TEA-04I', 'ชาส้มเย็น', 'ชาส้มเย็น', '', 'CT_SIGNATURE_TEA', (40.00)::numeric), ('CT-TEA-04I', 'ชาไทยส้ม', 'ชาไทยส้ม', '', 'CT_SIGNATURE_TEA', (40.00)::numeric),
    ('CT-TEA-05F', 'ชาบ๊วยปั่น', 'ชาบ๊วยปั่น', '', 'CT_SIGNATURE_TEA', (35.00)::numeric), ('CT-TEA-05I', 'ชาบ๊วย', 'ชาบ๊วย', '', 'CT_SIGNATURE_TEA', (30.00)::numeric), ('CT-TEA-05I', 'ชาบ๊วยเย็น', 'ชาบ๊วยเย็น', '', 'CT_SIGNATURE_TEA', (30.00)::numeric)
),
chatorn_menus AS (
  SELECT DISTINCT ON (menu_code) id, menu_code
  FROM fnb.menus
  WHERE brand_code = 'CHATORN'
  ORDER BY menu_code, created_at ASC
)
INSERT INTO fnb.pos_menu_aliases (
  brand_code,
  learned_from_branch,
  slip_raw_text,
  normalized_key,
  cup_size,
  pos_cat_code,
  target_type,
  menu_id,
  item_id,
  default_unit_price,
  updated_at
)
SELECT
  'CHATORN',
  NULL,
  s.slip_raw_text,
  s.normalized_key,
  s.cup_size,
  s.pos_cat_code,
  'MENU',
  cm.id,
  NULL,
  s.default_unit_price,
  now()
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

COMMIT;
