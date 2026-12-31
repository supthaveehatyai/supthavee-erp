-- ============================================================================
-- SURGICAL MIGRATION (rev205 — CHATORN OPEN-SHELF RULES, STOREFRONT HOURS & NONE RULE FIX)
-- CHATORN ONLY + SAFE 'NONE' RULE HONOR IN fnb.issue_bar_wip_batch
-- 1) Fix fnb.issue_bar_wip_batch so open_shelf_life_mode = 'NONE' on single-serve
--    raw items (BEAR-MK, ORANGE-B, SODA, M150, YOGURT, OREO-PK, CF-SACHET) transfers
--    stock to front bar cleanly WITHOUT spawning fake 5-day open container cards
-- 2) Seed 55 open-shelf-life rules in fnb.item_open_shelf_life_rules for CHATORN
--    (fresh fruit 2-5d, milk/lime/coconut 3-4d, coffee/cream cheese 14d, dry/syrup 30-60d)
-- 3) Publish default storefront operating hours (07:00-18:00 DAILY_SAME) on CT-KLN,
--    CT-BNP, CT-NMM where not yet published so LINE #เวลาทำการ works out-of-the-box
-- ============================================================================

BEGIN;

-- 1. Upgrade fnb.issue_bar_wip_batch to honor open_shelf_life_mode = 'NONE' (16-param signature preserved)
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

      IF FOUND AND v_rule.open_shelf_life_mode = 'NONE' THEN
        v_sl_mode := 'NONE';
        v_sl_val := 0;
      ELSIF FOUND AND v_rule.open_shelf_life_mode <> 'NONE' THEN
        v_sl_mode := v_rule.open_shelf_life_mode;
        v_sl_val := GREATEST(COALESCE(v_rule.open_shelf_life_value, 1), 1);
      ELSE
        v_sl_mode := 'DAYS_AFTER_OPEN';
        v_sl_val := 5;
      END IF;
    END IF;

    IF v_sl_mode = 'NONE' THEN
      v_expires_at := ((p_work_date + 365)::text || ' 23:59:59')::timestamp AT TIME ZONE 'Asia/Bangkok';
      v_sticker := format('เบิกขึ้นหน้าบาร์ %s %s', v_qty_txt, v_item.count_uom);
    ELSIF v_sl_mode = 'DAILY_EOD' THEN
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

-- 2. Seed 55 open-shelf-life rules for CHATORN active raw materials (UPDATE-then-INSERT WHERE NOT EXISTS)
WITH rule_src (short_code, mode_code, life_val, req_photo) AS (
  VALUES
    ('BT-LEAF', 'DAYS_AFTER_OPEN', 30, false), ('JT-LEAF', 'DAYS_AFTER_OPEN', 30, false), ('MT-LEAF', 'DAYS_AFTER_OPEN', 30, false),
    ('MP', 'DAYS_AFTER_OPEN', 30, false), ('CF-BEAN', 'DAYS_AFTER_OPEN', 14, false), ('CF-TRAD', 'DAYS_AFTER_OPEN', 30, false),
    ('CF-INST', 'DAYS_AFTER_OPEN', 30, false), ('COCOA', 'DAYS_AFTER_OPEN', 30, false), ('OVALTINE', 'DAYS_AFTER_OPEN', 30, false),
    ('MILO', 'DAYS_AFTER_OPEN', 30, false), ('TARO', 'DAYS_AFTER_OPEN', 30, false), ('CREAMER', 'DAYS_AFTER_OPEN', 30, false),
    ('SUGAR', 'DAYS_AFTER_OPEN', 30, false), ('SALT', 'DAYS_AFTER_OPEN', 60, false), ('WHIP-PWD', 'DAYS_AFTER_OPEN', 30, false),
    ('CREAM-CHZ', 'DAYS_AFTER_OPEN', 14, false), ('PEARL-RAW', 'DAYS_AFTER_OPEN', 7, false), ('MK', 'DAYS_AFTER_OPEN', 4, true),
    ('SCM', 'DAYS_AFTER_OPEN', 7, true), ('EVM', 'DAYS_AFTER_OPEN', 4, true), ('COCO-W', 'DAYS_AFTER_OPEN', 3, true),
    ('LIME-J', 'DAYS_AFTER_OPEN', 3, true), ('WTR-MLN', 'DAYS_AFTER_OPEN', 2, true), ('FR-APL', 'DAYS_AFTER_OPEN', 3, true),
    ('FR-PAS', 'DAYS_AFTER_OPEN', 5, true), ('FR-KIW', 'DAYS_AFTER_OPEN', 3, true), ('RAMB-CAN', 'DAYS_AFTER_OPEN', 3, true),
    ('STR-FRZ', 'DAYS_AFTER_OPEN', 30, false), ('MITR-SYR', 'DAYS_AFTER_OPEN', 30, false), ('PALM-SYR', 'DAYS_AFTER_OPEN', 30, false),
    ('HONEY', 'DAYS_AFTER_OPEN', 60, false), ('HB-RED', 'DAYS_AFTER_OPEN', 30, false), ('HB-GRN', 'DAYS_AFTER_OPEN', 30, false),
    ('SYR-CAR', 'DAYS_AFTER_OPEN', 30, false), ('SYR-MINT', 'DAYS_AFTER_OPEN', 30, false), ('SYR-STR', 'DAYS_AFTER_OPEN', 30, false),
    ('SYR-BLU', 'DAYS_AFTER_OPEN', 30, false), ('SYR-LYC', 'DAYS_AFTER_OPEN', 30, false), ('SYR-GRP', 'DAYS_AFTER_OPEN', 30, false),
    ('SYR-KIW', 'DAYS_AFTER_OPEN', 30, false), ('SYR-APL', 'DAYS_AFTER_OPEN', 30, false), ('SYR-CNT', 'DAYS_AFTER_OPEN', 30, false),
    ('SYR-BHW', 'DAYS_AFTER_OPEN', 30, false), ('NUTELLA', 'DAYS_AFTER_OPEN', 30, false), ('BISCOFF', 'DAYS_AFTER_OPEN', 30, false),
    ('PLUM-PC', 'DAYS_AFTER_OPEN', 60, false), ('PLUM-J', 'DAYS_AFTER_OPEN', 60, false), ('PEPO', 'DAYS_AFTER_OPEN', 30, false),
    ('CF-SACHET', 'NONE', 0, false), ('BEAR-MK', 'NONE', 0, false), ('YOGURT', 'NONE', 0, false),
    ('ORANGE-B', 'NONE', 0, false), ('SODA', 'NONE', 0, false), ('M150', 'NONE', 0, false),
    ('OREO-PK', 'NONE', 0, false)
),
target_rules AS (
  SELECT
    i.id AS item_id,
    'CHATORN'::varchar AS brand_code,
    s.mode_code,
    s.life_val,
    s.req_photo
  FROM rule_src s
  JOIN fnb.items i ON i.brand_scope = 'CHATORN' AND i.short_code = s.short_code
),
updated_rules AS (
  UPDATE fnb.item_open_shelf_life_rules r
     SET open_shelf_life_mode = tr.mode_code,
         open_shelf_life_value = tr.life_val,
         require_expiry_clear_photo = tr.req_photo,
         updated_at = now()
    FROM target_rules tr
   WHERE r.item_id = tr.item_id
     AND r.brand_code = tr.brand_code
  RETURNING r.item_id
)
INSERT INTO fnb.item_open_shelf_life_rules (
  item_id,
  brand_code,
  open_shelf_life_mode,
  open_shelf_life_value,
  require_expiry_clear_photo,
  updated_at
)
SELECT
  tr.item_id,
  tr.brand_code,
  tr.mode_code,
  tr.life_val,
  tr.req_photo,
  now()
FROM target_rules tr
WHERE NOT EXISTS (
  SELECT 1
  FROM fnb.item_open_shelf_life_rules r
  WHERE r.item_id = tr.item_id
    AND r.brand_code = tr.brand_code
);

-- 3. Publish Chatorn 3-branch storefront hours (07:00-18:00 DAILY_SAME) where not yet published
UPDATE fnb.branches
   SET is_hours_published = true,
       storefront_hours_json = '{"mode": "DAILY_SAME", "days": {"0": {"open": "07:00", "close": "18:00", "closed": false}, "1": {"open": "07:00", "close": "18:00", "closed": false}, "2": {"open": "07:00", "close": "18:00", "closed": false}, "3": {"open": "07:00", "close": "18:00", "closed": false}, "4": {"open": "07:00", "close": "18:00", "closed": false}, "5": {"open": "07:00", "close": "18:00", "closed": false}, "6": {"open": "07:00", "close": "18:00", "closed": false}}, "note": ""}'::jsonb,
       opening_time = COALESCE(opening_time, TIME '07:00:00'),
       closing_time = COALESCE(closing_time, TIME '18:00:00'),
       updated_at = now()
 WHERE brand_code = 'CHATORN'
   AND COALESCE(is_hours_published, false) = false;

COMMIT;
