-- =============================================================================
-- Phase 35.01 / FnBSystem rev145
-- Evidence copy of the bar materials SQL already applied on Supabase Cloud.
-- Functions: record_sauce_lot_expired_dump, close_open_container_batch,
-- issue_bar_wip_batch, record_shift_drink_remake, sync_daily_calibration_stock_ledger.
-- Sauce dump RPC signature:
--   p_branch_code, p_work_date, p_item_id, p_waste_recipe_qty, p_staff_name, p_notes
-- Idempotent function replace. Do not re-run data repairs.
-- Does not ALTER public, holding, media, prop, or agri.
-- =============================================================================
-- fnb.record_sauce_lot_expired_dump
CREATE OR REPLACE FUNCTION fnb.record_sauce_lot_expired_dump(p_branch_code character varying, p_work_date date, p_item_id uuid, p_waste_recipe_qty numeric, p_staff_name text DEFAULT 'พนักงาน'::text, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'fnb', 'holding', 'public'
AS $function$

DECLARE

  v_item fnb.items%ROWTYPE;

  v_lot fnb.bar_active_sauce_lots%ROWTYPE;

  v_front_loc VARCHAR(40);

  v_max_container NUMERIC(14,4);

  v_wqty NUMERIC(14,4);

  v_front_avail NUMERIC(14,4) := 0;

  v_ledger_deduct NUMERIC(14,4) := 0;

  v_wcost NUMERIC(12,2) := 0;

BEGIN

  SELECT * INTO v_item FROM fnb.items WHERE id = p_item_id;

  IF NOT FOUND THEN

    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบข้อมูลวัตถุดิบ');

  END IF;



  SELECT * INTO v_lot

  FROM fnb.bar_active_sauce_lots

  WHERE branch_code = p_branch_code AND item_id = p_item_id AND lot_status = 'ACTIVE'

  ORDER BY opened_at DESC LIMIT 1;



  v_max_container := GREATEST(COALESCE(v_item.recipe_per_count_uom, 1000), 1);

  v_wqty := LEAST(GREATEST(COALESCE(p_waste_recipe_qty, 0), 0), v_max_container);

  v_wcost := round(v_wqty * COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0), 2);



  IF v_wqty > 0 AND NOT COALESCE(v_item.is_catch_weight_produce, false) THEN

    SELECT location_code INTO v_front_loc

    FROM fnb.storage_locations

    WHERE branch_code = p_branch_code AND (is_pos_deduction_source = true OR zone_type = 'FRONT_DISPLAY') AND is_active = true

    ORDER BY CASE WHEN is_pos_deduction_source = true THEN 0 ELSE 1 END, sort_order LIMIT 1;



    IF v_front_loc IS NOT NULL THEN

      SELECT COALESCE(SUM(qty_delta), 0) INTO v_front_avail

      FROM fnb.stock_ledger

      WHERE branch_code = p_branch_code AND location_code = v_front_loc AND item_id = p_item_id;



      -- Never push FRONT_DISPLAY negative when dumping an expired open bottle

      v_ledger_deduct := round(LEAST(v_wqty, GREATEST(v_front_avail, 0)), 4);



      IF v_ledger_deduct > 0.01 THEN

        INSERT INTO fnb.stock_ledger (

          branch_code, location_code, item_id, tx_date, tx_type, qty_delta,

          unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name

        ) VALUES (

          p_branch_code, v_front_loc, p_item_id, p_work_date, 'NIGHT_WASTE_OUT', -v_ledger_deduct,

          COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0),

          round(v_ledger_deduct * COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0), 2),

          'bar_active_sauce_lots', v_lot.id,

          format('เททิ้งซอส/วัตถุดิบหมดอายุหน้าบาร์ (%s) ชั่งทิ้ง %s %s%s',

            v_item.short_code, fnb.format_clean_qty(v_wqty), v_item.recipe_uom,

            CASE WHEN COALESCE(btrim(p_notes), '') <> '' THEN ' · ' || btrim(p_notes) ELSE '' END),

          p_staff_name

        );

      END IF;

    END IF;

  END IF;



  UPDATE fnb.bar_active_sauce_lots

  SET lot_status = CASE WHEN v_wqty > 0 THEN 'EXPIRED_DUMPED' ELSE 'CONSUMED' END,

      waste_discarded_base_qty = v_wqty,

      closed_at = now(),

      closed_by_name = p_staff_name,

      close_note = COALESCE(NULLIF(btrim(p_notes), ''), CASE WHEN v_wqty > 0 THEN 'ขวดเดิมหมดอายุ (ชั่งเททิ้ง)' ELSE 'ขวดเดิมใช้หมดปกติ' END),

      updated_at = now()

  WHERE branch_code = p_branch_code AND item_id = p_item_id AND lot_status = 'ACTIVE';



  UPDATE fnb.bar_wip_batches

  SET batch_status = CASE WHEN v_wqty > 0 THEN 'EXPIRED_DUMPED' ELSE 'CONSUMED_EMPTY' END,

      waste_qty = v_wqty,

      waste_cost_thb = v_wcost,

      closed_at = now(),

      closed_by_name = p_staff_name,

      notes = COALESCE(NULLIF(btrim(p_notes), ''), notes),

      updated_at = now()

  WHERE branch_code = p_branch_code

    AND batch_kind = 'OPEN_ITEM'

    AND item_id = p_item_id

    AND batch_status = 'ACTIVE'

    AND COALESCE(is_voided_duplicate, false) = false;



  RETURN jsonb_build_object(

    'ok', true,

    'waste_qty', v_wqty,

    'ledger_deducted_qty', v_ledger_deduct,

    'waste_cost_thb', v_wcost

  );

END;

$function$
;

-- fnb.close_open_container_batch
CREATE OR REPLACE FUNCTION fnb.close_open_container_batch(p_batch_id uuid, p_close_mode character varying, p_waste_qty numeric DEFAULT 0, p_staff_name text DEFAULT 'พนักงาน'::text, p_photo_urls text[] DEFAULT '{}'::text[], p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'fnb', 'holding', 'public'
AS $function$

DECLARE

  v_batch fnb.bar_wip_batches%ROWTYPE;

  v_item fnb.items%ROWTYPE;

  v_front_loc VARCHAR(40);

  v_unit_cost NUMERIC(14,6) := 0;

  v_max_qty NUMERIC(14,4) := 0;

  v_wqty NUMERIC(14,4) := 0;

  v_front_avail NUMERIC(14,4) := 0;

  v_ledger_deduct NUMERIC(14,4) := 0;

  v_wcost NUMERIC(12,2) := 0;

  v_loss_pct NUMERIC(6,2) := 0;

BEGIN

  SELECT * INTO v_batch FROM fnb.bar_wip_batches WHERE id = p_batch_id FOR UPDATE;

  IF NOT FOUND THEN

    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบรายการขวด/กระป๋องที่เปิดใช้งาน');

  END IF;



  -- Idempotency guard: if already closed, return stored figures without double-deducting stock_ledger

  IF upper(COALESCE(v_batch.batch_status, '')) IN ('CONSUMED_EMPTY', 'EXPIRED_DUMPED', 'CLOSED_EOD') THEN

    RETURN jsonb_build_object(

      'ok', true,

      'already_closed', true,

      'status', v_batch.batch_status,

      'waste_qty', COALESCE(v_batch.waste_qty, 0),

      'waste_cost_thb', COALESCE(v_batch.waste_cost_thb, 0),

      'loss_pct', CASE WHEN COALESCE(v_batch.theoretical_full_qty, 0) > 0 THEN round((COALESCE(v_batch.waste_qty, 0) / v_batch.theoretical_full_qty) * 100, 2) ELSE 0 END

    );

  END IF;



  IF upper(btrim(p_close_mode)) = 'CONSUMED_EMPTY' THEN

    UPDATE fnb.bar_wip_batches

    SET batch_status = 'CONSUMED_EMPTY',

        waste_qty = 0,

        waste_cost_thb = 0,

        closed_at = now(),

        closed_by_name = p_staff_name,

        notes = COALESCE(p_notes, 'ใช้หมดขวดปกติ'),

        updated_at = now()

    WHERE id = p_batch_id;



    IF v_batch.item_id IS NOT NULL THEN

      UPDATE fnb.bar_active_sauce_lots

      SET lot_status = 'CONSUMED',

          closed_at = now(),

          closed_by_name = p_staff_name,

          close_note = COALESCE(p_notes, 'ใช้หมดขวดปกติ'),

          updated_at = now()

      WHERE branch_code = v_batch.branch_code AND item_id = v_batch.item_id AND lot_status = 'ACTIVE';

    END IF;



    RETURN jsonb_build_object('ok', true, 'status', 'CONSUMED_EMPTY', 'waste_cost_thb', 0, 'loss_pct', 0);

  END IF;



  IF v_batch.item_id IS NOT NULL THEN

    SELECT * INTO v_item FROM fnb.items WHERE id = v_batch.item_id;

  END IF;



  v_max_qty := GREATEST(COALESCE(v_batch.theoretical_full_qty, 0), COALESCE(v_batch.actual_usable_qty, 0), COALESCE(v_item.recipe_per_count_uom, 1000));

  v_wqty := LEAST(GREATEST(COALESCE(p_waste_qty, 0), 0), v_max_qty);

  v_unit_cost := COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0);

  v_wcost := round(v_wqty * v_unit_cost, 2);

  v_loss_pct := CASE WHEN v_max_qty > 0 THEN round((v_wqty / v_max_qty) * 100, 2) ELSE 0 END;



  IF v_wqty > 0 AND v_batch.item_id IS NOT NULL AND NOT COALESCE(v_item.is_catch_weight_produce, false) THEN

    SELECT location_code INTO v_front_loc

    FROM fnb.storage_locations

    WHERE branch_code = v_batch.branch_code AND (is_pos_deduction_source = true OR zone_type = 'FRONT_DISPLAY') AND is_active = true

    ORDER BY CASE WHEN is_pos_deduction_source = true THEN 0 ELSE 1 END, sort_order LIMIT 1;



    IF v_front_loc IS NOT NULL THEN

      SELECT COALESCE(SUM(qty_delta), 0) INTO v_front_avail

      FROM fnb.stock_ledger

      WHERE branch_code = v_batch.branch_code AND location_code = v_front_loc AND item_id = v_batch.item_id;



      v_ledger_deduct := round(LEAST(v_wqty, GREATEST(v_front_avail, 0)), 4);



      IF v_ledger_deduct > 0.01 THEN

        INSERT INTO fnb.stock_ledger (

          branch_code, location_code, item_id, tx_date, tx_type, qty_delta,

          unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name

        ) VALUES (

          v_batch.branch_code, v_front_loc, v_batch.item_id, ((now() AT TIME ZONE 'Asia/Bangkok')::date),

          'NIGHT_WASTE_OUT', -v_ledger_deduct,

          v_unit_cost, round(v_ledger_deduct * v_unit_cost, 2),

          'bar_wip_batches', p_batch_id,

          format('เททิ้งของเหลือหมดอายุหน้าบาร์ (%s) ชั่งทิ้ง %s %s', COALESCE(v_item.short_code, 'ITEM'), fnb.format_clean_qty(v_wqty), COALESCE(v_item.recipe_uom, 'g')),

          p_staff_name

        );

      END IF;

    END IF;

  END IF;



  UPDATE fnb.bar_wip_batches

  SET batch_status = 'EXPIRED_DUMPED',

      waste_qty = v_wqty,

      waste_cost_thb = v_wcost,

      closed_at = now(),

      closed_by_name = p_staff_name,

      close_photo_urls = COALESCE(p_photo_urls, '{}'),

      notes = COALESCE(p_notes, 'ครบอายุ — ชั่งเททิ้ง'),

      updated_at = now()

  WHERE id = p_batch_id;



  IF v_batch.item_id IS NOT NULL THEN

    UPDATE fnb.bar_active_sauce_lots

    SET lot_status = 'EXPIRED_DUMPED',

        waste_discarded_base_qty = v_wqty,

        closed_at = now(),

        closed_by_name = p_staff_name,

        close_note = COALESCE(p_notes, 'ครบอายุ — ชั่งเททิ้ง'),

        updated_at = now()

    WHERE branch_code = v_batch.branch_code AND item_id = v_batch.item_id AND lot_status = 'ACTIVE';

  END IF;



  RETURN jsonb_build_object(

    'ok', true,

    'status', 'EXPIRED_DUMPED',

    'waste_qty', v_wqty,

    'ledger_deducted_qty', v_ledger_deduct,

    'waste_cost_thb', v_wcost,

    'loss_pct', v_loss_pct,

    'used_qty', GREATEST(v_max_qty - v_wqty, 0)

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



  -- CASE 1: PREP_BASE (Point-of-Use Deduction at FRONT_DISPLAY + Whole-Pack FEFO Rollover from Reserves)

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



      -- Deduct at FRONT_DISPLAY (bar point-of-use), then immediately rollover whole sealed packs + FEFO lots from SUB_STOCK -> BACKROOM -> WAREHOUSE!

      v_brew_loc := COALESCE(v_front_loc, v_back_loc);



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

-- fnb.record_shift_drink_remake
CREATE OR REPLACE FUNCTION fnb.record_shift_drink_remake(p_branch_code character varying, p_work_date date, p_shift_type character varying, p_menu_id uuid, p_custom_menu_name text DEFAULT NULL::text, p_qty_cups integer DEFAULT 1, p_mistake_category character varying DEFAULT 'WRONG_RECIPE_SWEETNESS'::character varying, p_mistake_staff_name text DEFAULT 'พนักงาน'::text, p_reported_by_name text DEFAULT 'พนักงาน'::text, p_user_id uuid DEFAULT NULL::uuid, p_photo_urls text[] DEFAULT '{}'::text[], p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'fnb', 'holding', 'public'
AS $function$

DECLARE

  v_branch fnb.branches%ROWTYPE;

  v_menu fnb.menus%ROWTYPE;

  v_shift VARCHAR(20) := CASE WHEN upper(btrim(COALESCE(p_shift_type, ''))) IN ('AFTERNOON', 'SHIFT_2') THEN 'AFTERNOON' ELSE 'MORNING' END;

  v_front_loc VARCHAR(40);

  v_inc_id UUID;

  v_inc_no VARCHAR(35);

  v_mname TEXT;

  v_csize VARCHAR(15) := 'R';

  v_bom RECORD;

  v_pb RECORD;

  v_deduct_qty NUMERIC(14,4);

  v_gross_equiv NUMERIC(14,4);

  v_line_cost NUMERIC(12,2);

  v_total_loss NUMERIC(12,2) := 0;

  v_summary JSONB := '[]'::jsonb;

BEGIN

  IF COALESCE(p_qty_cups, 0) <= 0 THEN

    RETURN jsonb_build_object('ok', false, 'error', 'จำนวนแก้วที่ทำผิดต้องมากกว่า 0');

  END IF;



  SELECT * INTO v_branch FROM fnb.branches WHERE branch_code = p_branch_code;

  IF NOT FOUND THEN

    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบข้อมูลสาขา');

  END IF;



  SELECT location_code INTO v_front_loc

  FROM fnb.storage_locations

  WHERE branch_code = p_branch_code AND (is_pos_deduction_source = true OR zone_type = 'FRONT_DISPLAY') AND is_active = true

  ORDER BY CASE WHEN is_pos_deduction_source = true THEN 0 ELSE 1 END, sort_order LIMIT 1;



  IF p_menu_id IS NOT NULL THEN

    SELECT * INTO v_menu FROM fnb.menus WHERE id = p_menu_id;

  END IF;



  v_mname := COALESCE(v_menu.menu_name_th, NULLIF(btrim(COALESCE(p_custom_menu_name, '')), ''), 'เมนูไม่ระบุชื่อ');

  v_csize := COALESCE(v_menu.cup_size, 'R');

  v_inc_no := 'ERR-' || to_char(p_work_date, 'YYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 5));



  INSERT INTO fnb.shift_drink_remake_logs (

    incident_no, branch_code, brand_code, work_date, shift_type,

    menu_id, menu_name_th, cup_size, qty_cups, mistake_category,

    mistake_staff_name, reported_by_name, reported_by_user_id,

    photo_urls, notes

  )

  VALUES (

    v_inc_no, p_branch_code, v_branch.brand_code, p_work_date, v_shift,

    v_menu.id, v_mname, v_csize, p_qty_cups, COALESCE(p_mistake_category, 'WRONG_RECIPE_SWEETNESS'),

    COALESCE(NULLIF(btrim(p_mistake_staff_name), ''), p_reported_by_name), p_reported_by_name, p_user_id,

    COALESCE(p_photo_urls, '{}'), p_notes

  )

  RETURNING id INTO v_inc_id;



  IF v_menu.id IS NOT NULL THEN

    FOR v_bom IN

      SELECT

        b.*,

        i.short_code,

        i.name_th AS item_name_th,

        i.recipe_uom,

        i.is_catch_weight_produce,

        i.prep_yield_pct,

        i.moving_avg_cost_per_recipe_unit

      FROM fnb.menu_bom_lines b

      LEFT JOIN fnb.items i ON i.id = b.item_id

      WHERE b.menu_id = v_menu.id

    LOOP

      IF upper(COALESCE(v_bom.component_type, '')) NOT IN ('UTILITY', 'PREP_BASE') AND v_bom.item_id IS NOT NULL THEN

        v_deduct_qty := round(p_qty_cups * v_bom.usage_qty, 4);



        IF COALESCE(v_bom.is_catch_weight_produce, false) THEN

          -- Catch-weight produce (LEM): already deducted when sliced via BAR_ISSUE_OUT; record yield-adjusted loss cost only!

          v_gross_equiv := round(v_deduct_qty / (GREATEST(COALESCE(v_bom.prep_yield_pct, 80), 10) / 100.0), 4);

          v_line_cost := round(v_gross_equiv * COALESCE(v_bom.moving_avg_cost_per_recipe_unit, 0), 2);

          v_total_loss := v_total_loss + v_line_cost;

        ELSE

          v_line_cost := round(v_deduct_qty * COALESCE(v_bom.moving_avg_cost_per_recipe_unit, 0), 2);

          v_total_loss := v_total_loss + v_line_cost;



          INSERT INTO fnb.stock_ledger (

            branch_code, location_code, item_id, tx_date, tx_type, qty_delta,

            unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name

          )

          VALUES (

            p_branch_code, v_front_loc, v_bom.item_id, p_work_date, 'DRINK_ERROR_WASTE_OUT', -v_deduct_qty,

            COALESCE(v_bom.moving_avg_cost_per_recipe_unit, 0), v_line_cost,

            'shift_drink_remake_logs', v_inc_id,

            format('ทำเมนูผิด [%s] %s (%s แก้ว)', v_shift, v_mname, p_qty_cups),

            p_reported_by_name

          );

        END IF;



        v_summary := v_summary || jsonb_build_array(jsonb_build_object(

          'code', v_bom.short_code, 'name_th', v_bom.item_name_th,

          'qty', v_deduct_qty, 'uom', v_bom.recipe_uom, 'cost_thb', v_line_cost

        ));

      ELSIF upper(COALESCE(v_bom.component_type, '')) = 'PREP_BASE' AND v_bom.prep_base_code IS NOT NULL THEN

        FOR v_pb IN

          SELECT pbl.input_recipe_qty, pb.yield_qty_ml, i.short_code, i.moving_avg_cost_per_recipe_unit

          FROM fnb.prep_bases pb

          JOIN fnb.prep_base_lines pbl ON pbl.brand_code = pb.brand_code AND pbl.base_code = pb.base_code

          JOIN fnb.items i ON i.id = pbl.item_id

          WHERE pb.brand_code = v_branch.brand_code AND pb.base_code = v_bom.prep_base_code

        LOOP

          v_line_cost := round((p_qty_cups * (v_bom.usage_qty / GREATEST(v_pb.yield_qty_ml, 1)) * v_pb.input_recipe_qty) * COALESCE(v_pb.moving_avg_cost_per_recipe_unit, 0), 2);

          v_total_loss := v_total_loss + v_line_cost;

        END LOOP;



        v_summary := v_summary || jsonb_build_array(jsonb_build_object(

          'code', v_bom.prep_base_code, 'name_th', 'เบส ' || v_bom.prep_base_code,

          'qty', round(p_qty_cups * v_bom.usage_qty, 1), 'uom', 'ml'

        ));

      END IF;

    END LOOP;



    -- Auto-rollover any negative bar containers / cup sleeves caused by remake waste

    PERFORM fnb.rollover_negative_bar_containers_atomic(p_branch_code, p_work_date, p_reported_by_name, NULL);

  END IF;



  UPDATE fnb.shift_drink_remake_logs

  SET bom_deducted_summary_json = v_summary,

      total_bom_loss_thb = v_total_loss

  WHERE id = v_inc_id;



  RETURN jsonb_build_object(

    'ok', true,

    'incident_id', v_inc_id,

    'incident_no', v_inc_no,

    'total_bom_loss_thb', v_total_loss,

    'bom_deducted_summary', v_summary

  );

END;

$function$
;

-- fnb.sync_daily_calibration_stock_ledger
CREATE OR REPLACE FUNCTION fnb.sync_daily_calibration_stock_ledger(p_branch_code character varying, p_work_date date, p_actor_name text DEFAULT 'พนักงาน'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'fnb', 'holding', 'public'
AS $function$

DECLARE

  v_branch fnb.branches%ROWTYPE;

  v_cal fnb.daily_equipment_calibrations%ROWTYPE;

  v_loc VARCHAR(40);

  v_notes JSONB := '{}'::jsonb;

  v_head JSONB;

  v_cf fnb.items%ROWTYPE;

  v_syr_item fnb.items%ROWTYPE;

  v_coffee_g NUMERIC(14,4) := 0;

  v_coffee_shots INTEGER := 0;

  v_extra_g NUMERIC(14,4) := 0;

  v_head_coffee_g NUMERIC(14,4) := 0;

  v_head_type TEXT;

  v_head_code TEXT;

  v_shots NUMERIC(10,2);

  v_dose NUMERIC(10,2);

  v_actual_g NUMERIC(10,2);

  v_linked_code TEXT;

  v_linked_id UUID;

BEGIN

  SELECT * INTO v_branch FROM fnb.branches WHERE branch_code = p_branch_code;

  IF NOT FOUND THEN

    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบข้อมูลสาขา');

  END IF;



  DELETE FROM fnb.stock_ledger

  WHERE branch_code = p_branch_code

    AND tx_date = p_work_date

    AND ref_table = 'daily_equipment_calibrations';



  SELECT * INTO v_cal

  FROM fnb.daily_equipment_calibrations

  WHERE branch_code = p_branch_code AND work_date = p_work_date

  LIMIT 1;



  IF NOT FOUND THEN

    RETURN jsonb_build_object('ok', true, 'coffee_grams', 0);

  END IF;



  SELECT sl.location_code INTO v_loc

  FROM fnb.storage_locations sl

  WHERE sl.branch_code = p_branch_code AND sl.is_active = true

  ORDER BY CASE WHEN sl.zone_type = 'FRONT_DISPLAY' THEN 1 WHEN sl.zone_type = 'BACKROOM' THEN 2 ELSE 3 END,

           sl.location_code

  LIMIT 1;



  IF v_loc IS NULL THEN

    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบคลังสินค้าของสาขา');

  END IF;



  IF COALESCE(v_cal.notes, '') LIKE '{%' THEN

    BEGIN

      v_notes := v_cal.notes::jsonb;

    EXCEPTION WHEN OTHERS THEN

      v_notes := '{}'::jsonb;

    END;

  END IF;



  IF jsonb_typeof(v_notes->'heads') = 'array' THEN

    FOR v_head IN SELECT * FROM jsonb_array_elements(v_notes->'heads')

    LOOP

      v_head_code := UPPER(COALESCE(v_head->>'headCode', ''));

      v_head_type := UPPER(COALESCE(v_head->>'headType', ''));

      v_linked_id := NULL;

      v_linked_code := NULL;



      SELECT c.linked_item_id, c.linked_item_code

      INTO v_linked_id, v_linked_code

      FROM fnb.equipment_head_configs c

      WHERE c.brand_code = v_branch.brand_code

        AND (c.branch_code = p_branch_code OR c.branch_code IS NULL)

        AND UPPER(c.head_code) = v_head_code

      ORDER BY CASE WHEN c.branch_code = p_branch_code THEN 0 ELSE 1 END

      LIMIT 1;



      IF v_head_type = 'SYRUP' OR v_head_type = 'SYRUP_RANDOM_HEAD' OR v_head_code LIKE 'SYRUP%' THEN

        IF UPPER(COALESCE(v_head->>'disposition', '')) = 'DISCARD' THEN

          v_actual_g := COALESCE(NULLIF(v_head->>'actualG', '')::numeric, 0);

          IF v_actual_g > 0 THEN

            SELECT * INTO v_syr_item

            FROM fnb.items

            WHERE brand_scope = v_branch.brand_code

              AND is_active = true

              AND ((v_linked_id IS NOT NULL AND id = v_linked_id) OR (COALESCE(v_linked_code, '') <> '' AND short_code = v_linked_code))

            LIMIT 1;



            IF FOUND THEN

              INSERT INTO fnb.stock_ledger (

                branch_code, location_code, item_id, tx_date, tx_type, qty_delta,

                unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name

              ) VALUES (

                p_branch_code, v_loc, v_syr_item.id, p_work_date, 'CALIBRATION_OUT', -round(v_actual_g, 4),

                COALESCE(v_syr_item.moving_avg_cost_per_recipe_unit, 0),

                round(v_actual_g * COALESCE(v_syr_item.moving_avg_cost_per_recipe_unit, 0), 2),

                'daily_equipment_calibrations', v_cal.id,

                format('เททิ้งน้ำเชื่อมจูนเครื่องเปิดร้าน (%s) %s %s', COALESCE(v_head->>'label', v_head_code), trim(to_char(v_actual_g, 'FM999990.##')), v_syr_item.recipe_uom),

                COALESCE(NULLIF(btrim(p_actor_name), ''), v_cal.staff_name, 'พนักงาน')

              );

            END IF;

          END IF;

        END IF;

      ELSE

        v_shots := GREATEST(COALESCE(NULLIF(v_head->>'shots', '')::numeric, 0), 0);

        v_dose  := GREATEST(COALESCE(NULLIF(v_head->>'doseG', '')::numeric, 0), 0);

        v_head_coffee_g := round(v_shots * v_dose, 4);

        v_coffee_g := v_coffee_g + v_head_coffee_g;

        v_coffee_shots := v_coffee_shots + trunc(v_shots)::int;

        IF v_shots > 1 THEN

          v_extra_g := v_extra_g + ((v_shots - 1) * v_dose);

        END IF;



        IF v_head_coffee_g > 0 THEN

          SELECT * INTO v_cf

          FROM fnb.items

          WHERE brand_scope = v_branch.brand_code

            AND is_active = true

            AND (

              (v_linked_id IS NOT NULL AND id = v_linked_id)

              OR (COALESCE(v_linked_code, '') <> '' AND short_code = v_linked_code)

              OR (v_linked_id IS NULL AND COALESCE(v_linked_code, '') = '' AND short_code = 'CF')

            )

          ORDER BY CASE WHEN (v_linked_id IS NOT NULL AND id = v_linked_id) THEN 0 ELSE 1 END

          LIMIT 1;



          IF FOUND THEN

            INSERT INTO fnb.stock_ledger (

              branch_code, location_code, item_id, tx_date, tx_type, qty_delta,

              unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name

            ) VALUES (

              p_branch_code, v_loc, v_cf.id, p_work_date, 'CALIBRATION_OUT', -v_head_coffee_g,

              COALESCE(v_cf.moving_avg_cost_per_recipe_unit, 0),

              round(v_head_coffee_g * COALESCE(v_cf.moving_avg_cost_per_recipe_unit, 0), 2),

              'daily_equipment_calibrations', v_cal.id,

              format('เบิกเมล็ดกาแฟเทสต์เครื่องเปิดร้าน (%s: %s ช็อต = %s g)', COALESCE(v_head->>'label', v_head_code), trunc(v_shots)::int, trim(to_char(v_head_coffee_g, 'FM999990.##'))),

              COALESCE(NULLIF(btrim(p_actor_name), ''), v_cal.staff_name, 'พนักงาน')

            );

          END IF;

        END IF;

      END IF;

    END LOOP;

  ELSE

    v_coffee_shots := GREATEST(COALESCE(v_cal.calibration_shots, 0), 0);

    v_coffee_g := v_coffee_shots * GREATEST(COALESCE(v_cal.grinder_dose_g, 0), 0);

    IF v_coffee_g > 0 THEN

      SELECT * INTO v_cf

      FROM fnb.items

      WHERE brand_scope = v_branch.brand_code AND short_code = 'CF' AND is_active = true

      LIMIT 1;

      IF FOUND THEN

        INSERT INTO fnb.stock_ledger (

          branch_code, location_code, item_id, tx_date, tx_type, qty_delta,

          unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name

        ) VALUES (

          p_branch_code, v_loc, v_cf.id, p_work_date, 'CALIBRATION_OUT', -round(v_coffee_g, 4),

          COALESCE(v_cf.moving_avg_cost_per_recipe_unit, 0),

          round(v_coffee_g * COALESCE(v_cf.moving_avg_cost_per_recipe_unit, 0), 2),

          'daily_equipment_calibrations', v_cal.id,

          format('เบิกเมล็ดกาแฟเทสต์เครื่องเปิดร้าน (หมวดที่ 2) รวม %s ช็อต = %s g', v_coffee_shots, trim(to_char(v_coffee_g, 'FM999990.##'))),

          COALESCE(NULLIF(btrim(p_actor_name), ''), v_cal.staff_name, 'พนักงาน')

        );

      END IF;

    END IF;

  END IF;



  -- Auto-rollover any negative coffee/syrup container on FRONT_DISPLAY immediately

  PERFORM fnb.rollover_negative_bar_containers_atomic(

    p_branch_code, p_work_date, COALESCE(NULLIF(btrim(p_actor_name), ''), v_cal.staff_name, 'พนักงาน'), NULL

  );



  RETURN jsonb_build_object(

    'ok', true,

    'coffee_grams', round(v_coffee_g, 2),

    'coffee_shots', v_coffee_shots,

    'extra_grams', round(v_extra_g, 2)

  );

END;

$function$
;

