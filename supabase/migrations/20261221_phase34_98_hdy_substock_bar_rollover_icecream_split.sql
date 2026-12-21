-- =============================================================================
-- Phase 34.98 / FnBSystem rev139
-- Evidence copy of the SQL already applied on Supabase Cloud.
-- 1) LC-HDY-MID sub-stock zone
-- 2) rollover_negative_bar_containers_atomic
-- 3) reconcile_ice_cream_two_zones_atomic + save_display_section_counts_atomic
-- Idempotent. Does not ALTER public, holding, media, prop, or agri.
-- =============================================================================

INSERT INTO fnb.storage_locations (
  branch_code, location_code, location_name_th, zone_type, default_count_schedule,
  count_weekdays, is_default_gr_target, is_pos_deduction_source, sort_order,
  is_active, short_label, allow_open_pack_weight
)
SELECT
  'LC-HDY', 'LC-HDY-MID', 'ใต้เคาน์เตอร์ & ตู้แช่เย็น (หาดใหญ่)', 'SUB_STOCK',
  'ON_DEMAND', '{}'::integer[], false, false, 15, true, 'ใต้เคาน์เตอร์', true
WHERE NOT EXISTS (
  SELECT 1 FROM fnb.storage_locations WHERE location_code = 'LC-HDY-MID'
);

INSERT INTO fnb.branch_storage_zones (
  branch_code, zone_code, zone_name_th, mapped_location_code,
  allow_open_pack_weight, prefer_carton_input, sort_order, is_active
)
SELECT
  'LC-HDY', 'LC-HDY-MID', 'ใต้เคาน์เตอร์ & ตู้แช่เย็น (หาดใหญ่)', 'LC-HDY-MID',
  true, false, 15, true
WHERE NOT EXISTS (
  SELECT 1 FROM fnb.branch_storage_zones
  WHERE branch_code = 'LC-HDY' AND (zone_code = 'LC-HDY-MID' OR mapped_location_code = 'LC-HDY-MID')
);

CREATE OR REPLACE FUNCTION fnb.rollover_negative_bar_containers_atomic(
  p_branch_code character varying,
  p_work_date date,
  p_actor_name text,
  p_item_ids uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
VOLATILE
SET search_path = fnb, public
AS $$
DECLARE
  v_front text;
  v_source text;
  v_item record;
  v_front_qty numeric;
  v_source_qty numeric;
  v_need numeric;
  v_take numeric;
  v_take_count numeric;
  v_transfer_id uuid;
  v_transfer_no text;
  v_moved integer := 0;
BEGIN
  SELECT location_code INTO v_front
  FROM fnb.storage_locations
  WHERE branch_code = p_branch_code AND is_active = true AND zone_type = 'FRONT_DISPLAY'
  ORDER BY sort_order
  LIMIT 1;

  IF v_front IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบคลังตู้หน้าของสาขานี้');
  END IF;

  FOR v_item IN
    SELECT i.id, GREATEST(COALESCE(i.recipe_per_count_uom, 1), 0.0001) AS per,
           COALESCE(i.moving_avg_cost_per_recipe_unit, 0) AS cost
    FROM fnb.items i
    WHERE i.is_active = true
      AND (p_item_ids IS NULL OR i.id = ANY (p_item_ids))
  LOOP
    SELECT COALESCE(SUM(qty_delta), 0) INTO v_front_qty
    FROM fnb.stock_ledger
    WHERE branch_code = p_branch_code AND item_id = v_item.id AND location_code = v_front;

    IF v_front_qty >= -0.0001 THEN
      CONTINUE;
    END IF;

    v_need := ABS(v_front_qty);

    FOREACH v_source IN ARRAY ARRAY[
      (SELECT location_code FROM fnb.storage_locations WHERE branch_code = p_branch_code AND is_active = true AND zone_type = 'SUB_STOCK' ORDER BY sort_order LIMIT 1),
      (SELECT location_code FROM fnb.storage_locations WHERE branch_code = p_branch_code AND is_active = true AND zone_type = 'BACKROOM' ORDER BY sort_order LIMIT 1),
      (SELECT location_code FROM fnb.storage_locations WHERE branch_code = p_branch_code AND is_active = true AND zone_type = 'WAREHOUSE' ORDER BY sort_order LIMIT 1)
    ]
    LOOP
      EXIT WHEN v_need <= 0.0001 OR v_source IS NULL;
      SELECT COALESCE(SUM(qty_delta), 0) INTO v_source_qty
      FROM fnb.stock_ledger
      WHERE branch_code = p_branch_code AND item_id = v_item.id AND location_code = v_source;
      IF v_source_qty <= 0.0001 THEN
        CONTINUE;
      END IF;

      v_take_count := CEIL((LEAST(v_source_qty, v_need) / v_item.per) - 0.0001);
      v_take := LEAST(v_source_qty, v_take_count * v_item.per);
      IF v_take <= 0.0001 THEN
        CONTINUE;
      END IF;

      v_transfer_id := gen_random_uuid();
      v_transfer_no := 'FNB-BR-' || to_char(p_work_date, 'YYMMDD') || '-' || upper(substr(replace(v_transfer_id::text, '-', ''), 1, 4));

      INSERT INTO fnb.internal_zone_transfers (
        id, transfer_no, branch_code, work_date, from_location_code, to_location_code,
        item_id, qty_in_count_uom, total_recipe_qty, staff_name, notes
      ) VALUES (
        v_transfer_id, v_transfer_no, p_branch_code, p_work_date, v_source, v_front,
        v_item.id, ROUND(v_take / v_item.per, 4), v_take,
        COALESCE(NULLIF(p_actor_name, ''), 'ระบบดึงหน่วยบรรจุขึ้นบาร์'),
        '[AUTO_BAR_ROLLOVER] ดึงหน่วยบรรจุเต็มขึ้นตู้หน้าเพื่อล้างยอดติดลบ'
      );

      INSERT INTO fnb.stock_ledger (
        branch_code, item_id, location_code, tx_date, tx_type, qty_delta,
        unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name
      ) VALUES
        (p_branch_code, v_item.id, v_source, p_work_date, 'TRANSFER_OUT', -v_take, v_item.cost, ROUND(v_take * v_item.cost, 2), 'internal_zone_transfers', v_transfer_id, '[AUTO_BAR_ROLLOVER] ตัดคลังสำรองขึ้นบาร์', COALESCE(NULLIF(p_actor_name, ''), 'ระบบดึงหน่วยบรรจุขึ้นบาร์')),
        (p_branch_code, v_item.id, v_front, p_work_date, 'TRANSFER_IN', v_take, v_item.cost, ROUND(v_take * v_item.cost, 2), 'internal_zone_transfers', v_transfer_id, '[AUTO_BAR_ROLLOVER] เติมตู้หน้าจากคลังสำรอง', COALESCE(NULLIF(p_actor_name, ''), 'ระบบดึงหน่วยบรรจุขึ้นบาร์'));

      v_need := v_need - v_take;
      v_moved := v_moved + 1;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'moved', v_moved);
END;
$$;

COMMENT ON FUNCTION fnb.rollover_negative_bar_containers_atomic(character varying, date, text, uuid[]) IS
  'FnBSystem rev139: pull full containers SUB_STOCK -> BACKROOM -> WAREHOUSE into FRONT_DISPLAY when bar items go negative.';

REVOKE ALL ON FUNCTION fnb.rollover_negative_bar_containers_atomic(character varying, date, text, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fnb.rollover_negative_bar_containers_atomic(character varying, date, text, uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION fnb.reconcile_ice_cream_two_zones_atomic(
  p_branch_code character varying,
  p_work_date date,
  p_stage_code character varying,
  p_item_id uuid,
  p_open_tub_qty numeric,
  p_sub_stock_boxes numeric,
  p_staff_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
VOLATILE
SET search_path = fnb, public
AS $$
DECLARE
  v_front text;
  v_sub text;
  v_per numeric := 6000;
  v_cost numeric := 0;
  v_open numeric := CASE WHEN COALESCE(p_open_tub_qty, 0) >= 1 THEN 1 ELSE 0 END;
  v_boxes numeric := GREATEST(COALESCE(p_sub_stock_boxes, 0), 0);
  v_front_qty numeric := 0;
  v_sub_qty numeric := 0;
  v_front_target numeric;
  v_sub_target numeric;
  v_delta numeric;
BEGIN
  SELECT location_code INTO v_front
  FROM fnb.storage_locations
  WHERE branch_code = p_branch_code AND is_active = true AND zone_type = 'FRONT_DISPLAY'
  ORDER BY sort_order LIMIT 1;

  SELECT location_code INTO v_sub
  FROM fnb.storage_locations
  WHERE branch_code = p_branch_code AND is_active = true AND zone_type = 'SUB_STOCK'
  ORDER BY sort_order LIMIT 1;

  IF v_front IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบคลังตู้หน้าของสาขานี้');
  END IF;

  SELECT GREATEST(COALESCE(recipe_per_count_uom, 6000), 0.0001), COALESCE(moving_avg_cost_per_recipe_unit, 0)
  INTO v_per, v_cost
  FROM fnb.items WHERE id = p_item_id;

  -- Front holds at most one opened 6,000 g tub. Unopened reserve boxes live in SUB_STOCK.
  v_front_target := ROUND(v_open * v_per, 4);
  SELECT COALESCE(SUM(qty_delta), 0) INTO v_front_qty
  FROM fnb.stock_ledger
  WHERE branch_code = p_branch_code AND item_id = p_item_id AND location_code = v_front;
  v_delta := ROUND(v_front_target - v_front_qty, 4);
  IF ABS(v_delta) > 0.0001 THEN
    INSERT INTO fnb.stock_ledger (
      branch_code, item_id, location_code, tx_date, tx_type, qty_delta,
      unit_cost_ex_vat, total_cost_ex_vat, ref_table, notes, actor_name
    ) VALUES (
      p_branch_code, p_item_id, v_front, p_work_date, 'CYCLE_COUNT_ADJ', v_delta,
      v_cost, ROUND(ABS(v_delta) * v_cost, 2), 'daily_shelf_checks',
      'ซิงก์ถังไอศกรีมเปิดตักในตู้หน้า', COALESCE(NULLIF(p_staff_name, ''), 'พนักงาน')
    );
  END IF;

  IF v_sub IS NOT NULL AND p_sub_stock_boxes IS NOT NULL THEN
    v_sub_target := ROUND(v_boxes * v_per, 4);
    SELECT COALESCE(SUM(qty_delta), 0) INTO v_sub_qty
    FROM fnb.stock_ledger
    WHERE branch_code = p_branch_code AND item_id = p_item_id AND location_code = v_sub;
    v_delta := ROUND(v_sub_target - v_sub_qty, 4);
    IF ABS(v_delta) > 0.0001 THEN
      INSERT INTO fnb.stock_ledger (
        branch_code, item_id, location_code, tx_date, tx_type, qty_delta,
        unit_cost_ex_vat, total_cost_ex_vat, ref_table, notes, actor_name
      ) VALUES (
        p_branch_code, p_item_id, v_sub, p_work_date, 'CYCLE_COUNT_ADJ', v_delta,
        v_cost, ROUND(ABS(v_delta) * v_cost, 2), 'daily_shelf_checks',
        'ซิงก์กล่องไอศกรีมสำรองใต้เคาน์เตอร์', COALESCE(NULLIF(p_staff_name, ''), 'พนักงาน')
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'open_tub_qty', v_open,
    'sub_stock_boxes', v_boxes,
    'front_location', v_front,
    'sub_location', v_sub,
    'stage_code', upper(COALESCE(p_stage_code, 'CLOSING'))
  );
END;
$$;

COMMENT ON FUNCTION fnb.reconcile_ice_cream_two_zones_atomic(character varying, date, character varying, uuid, numeric, numeric, text) IS
  'FnBSystem rev139: front holds at most one opened ice-cream tub; unopened reserve boxes stay in SUB_STOCK.';

REVOKE ALL ON FUNCTION fnb.reconcile_ice_cream_two_zones_atomic(character varying, date, character varying, uuid, numeric, numeric, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fnb.reconcile_ice_cream_two_zones_atomic(character varying, date, character varying, uuid, numeric, numeric, text) TO service_role;

CREATE OR REPLACE FUNCTION fnb.save_display_section_counts_atomic(
  p_branch_code character varying,
  p_work_date date,
  p_stage_code character varying,
  p_section_key character varying,
  p_section_title_th text,
  p_items_json jsonb,
  p_staff_name text,
  p_user_id uuid,
  p_is_edit boolean,
  p_edit_reason text,
  p_is_supervisor boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
VOLATILE
SET search_path = fnb, public
AS $$
DECLARE
  v_front text;
  v_sub text;
  v_item jsonb;
  v_item_id uuid;
  v_qty numeric;
  v_sub_qty numeric;
  v_count_uom text;
  v_category text;
  v_code text;
  v_existing uuid;
  v_confirm uuid;
  v_sync jsonb;
  v_stage text := upper(COALESCE(p_stage_code, 'OPENING'));
  v_scoop boolean;
BEGIN
  SELECT location_code INTO v_front
  FROM fnb.storage_locations
  WHERE branch_code = p_branch_code AND is_active = true AND zone_type = 'FRONT_DISPLAY'
  ORDER BY sort_order LIMIT 1;

  SELECT location_code INTO v_sub
  FROM fnb.storage_locations
  WHERE branch_code = p_branch_code AND is_active = true AND zone_type = 'SUB_STOCK'
  ORDER BY sort_order LIMIT 1;

  IF v_front IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบคลังตู้หน้าของสาขานี้');
  END IF;

  SELECT id INTO v_confirm
  FROM fnb.daily_stage_section_confirmations
  WHERE branch_code = p_branch_code AND work_date = p_work_date AND section_key = p_section_key
  LIMIT 1;

  IF v_confirm IS NULL THEN
    INSERT INTO fnb.daily_stage_section_confirmations (
      branch_code, work_date, stage_code, section_key, section_title_th,
      confirmed_by_name, confirmed_by_user_id, payload_json, last_edit_reason,
      is_supervisor_override, confirmed_at
    ) VALUES (
      p_branch_code, p_work_date, v_stage, p_section_key, COALESCE(p_section_title_th, p_section_key),
      COALESCE(NULLIF(p_staff_name, ''), 'พนักงาน'), p_user_id,
      jsonb_build_object('items', COALESCE(p_items_json, '[]'::jsonb)),
      NULLIF(p_edit_reason, ''), COALESCE(p_is_supervisor, false), now()
    );
  ELSE
    UPDATE fnb.daily_stage_section_confirmations
    SET confirmed_by_name = COALESCE(NULLIF(p_staff_name, ''), confirmed_by_name),
        confirmed_by_user_id = COALESCE(p_user_id, confirmed_by_user_id),
        payload_json = jsonb_build_object('items', COALESCE(p_items_json, '[]'::jsonb)),
        last_edit_reason = COALESCE(NULLIF(p_edit_reason, ''), last_edit_reason),
        is_supervisor_override = COALESCE(p_is_supervisor, is_supervisor_override),
        revision_count = CASE WHEN COALESCE(p_is_edit, false) THEN revision_count + 1 ELSE revision_count END,
        confirmed_at = now()
    WHERE id = v_confirm;
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(COALESCE(p_items_json, '[]'::jsonb))
  LOOP
    v_item_id := NULLIF(v_item->>'item_id', '')::uuid;
    v_qty := COALESCE((v_item->>'counted_qty')::numeric, 0);
    v_sub_qty := CASE WHEN v_item ? 'sub_stock_qty' AND NULLIF(v_item->>'sub_stock_qty', '') IS NOT NULL THEN (v_item->>'sub_stock_qty')::numeric ELSE NULL END;
    IF v_item_id IS NULL THEN
      CONTINUE;
    END IF;

    SELECT COALESCE(NULLIF(count_uom, ''), 'ชิ้น'), item_category, short_code
    INTO v_count_uom, v_category, v_code
    FROM fnb.items WHERE id = v_item_id;

    v_scoop := v_category = 'ICE_CREAM' AND COALESCE(v_code, '') NOT IN ('CONE', 'IC');
    IF v_scoop THEN
      v_qty := CASE WHEN v_qty >= 1 THEN 1 ELSE 0 END;
    END IF;

    SELECT id INTO v_existing
    FROM fnb.zone_stock_counts
    WHERE branch_code = p_branch_code AND location_code = v_front AND item_id = v_item_id
      AND count_date = p_work_date AND count_stage = v_stage
    LIMIT 1;

    IF v_existing IS NULL THEN
      INSERT INTO fnb.zone_stock_counts (
        branch_code, location_code, item_id, count_date, count_stage,
        counted_qty, staff_name, count_uom, counted_by_name, counted_by_user_id
      ) VALUES (
        p_branch_code, v_front, v_item_id, p_work_date, v_stage,
        v_qty, COALESCE(NULLIF(p_staff_name, ''), 'พนักงาน'), COALESCE(v_count_uom, 'ชิ้น'),
        COALESCE(NULLIF(p_staff_name, ''), 'พนักงาน'), p_user_id
      );
    ELSE
      UPDATE fnb.zone_stock_counts
      SET counted_qty = v_qty,
          staff_name = COALESCE(NULLIF(p_staff_name, ''), staff_name),
          counted_by_name = COALESCE(NULLIF(p_staff_name, ''), counted_by_name),
          counted_by_user_id = COALESCE(p_user_id, counted_by_user_id),
          counted_at = now(),
          updated_at = now()
      WHERE id = v_existing;
    END IF;

    IF v_scoop AND v_sub IS NOT NULL AND v_sub_qty IS NOT NULL THEN
      SELECT id INTO v_existing
      FROM fnb.zone_stock_counts
      WHERE branch_code = p_branch_code AND location_code = v_sub AND item_id = v_item_id
        AND count_date = p_work_date AND count_stage = v_stage
      LIMIT 1;
      IF v_existing IS NULL THEN
        INSERT INTO fnb.zone_stock_counts (
          branch_code, location_code, item_id, count_date, count_stage,
          counted_qty, staff_name, count_uom, counted_by_name, counted_by_user_id
        ) VALUES (
          p_branch_code, v_sub, v_item_id, p_work_date, v_stage,
          GREATEST(v_sub_qty, 0), COALESCE(NULLIF(p_staff_name, ''), 'พนักงาน'), 'กล่อง',
          COALESCE(NULLIF(p_staff_name, ''), 'พนักงาน'), p_user_id
        );
      ELSE
        UPDATE fnb.zone_stock_counts
        SET counted_qty = GREATEST(v_sub_qty, 0), counted_at = now(), updated_at = now()
        WHERE id = v_existing;
      END IF;
      v_sync := fnb.reconcile_ice_cream_two_zones_atomic(p_branch_code, p_work_date, v_stage, v_item_id, v_qty, v_sub_qty, p_staff_name);
    ELSE
      v_sync := fnb.reconcile_showcase_front_ledger_atomic(
        p_branch_code, p_work_date, v_stage, v_item_id, v_qty, p_staff_name, NULL, v_stage <> 'CLOSING'
      );
    END IF;

    IF COALESCE(v_sync->>'ok', 'false') <> 'true' THEN
      RETURN jsonb_build_object('ok', false, 'error', COALESCE(v_sync->>'error', 'ซิงก์สมุดคลังตู้หน้าไม่สำเร็จ'));
    END IF;
  END LOOP;

  RETURN jsonb_build_object('ok', true);
END;
$$;

COMMENT ON FUNCTION fnb.save_display_section_counts_atomic(character varying, date, character varying, character varying, text, jsonb, text, uuid, boolean, text, boolean) IS
  'FnBSystem rev139: save display counts and split scoop ice cream into front open tub vs under-counter reserve boxes.';

REVOKE ALL ON FUNCTION fnb.save_display_section_counts_atomic(character varying, date, character varying, character varying, text, jsonb, text, uuid, boolean, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fnb.save_display_section_counts_atomic(character varying, date, character varying, character varying, text, jsonb, text, uuid, boolean, text, boolean) TO service_role;
