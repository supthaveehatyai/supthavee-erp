-- =============================================================================
-- Phase 34.97 / FnBSystem rev138 — showcase front ledger sync
-- Evidence copy of the SQL already applied on Supabase Cloud.
-- Idempotent: CREATE OR REPLACE leaves a matching Cloud database unchanged.
-- Does not ALTER public, holding, media, prop, or agri.
-- =============================================================================

CREATE OR REPLACE FUNCTION fnb.reconcile_showcase_front_ledger_atomic(
  p_branch_code character varying,
  p_work_date date,
  p_stage_code character varying,
  p_item_id uuid,
  p_counted_qty numeric,
  p_staff_name text,
  p_reason_code text DEFAULT NULL,
  p_pos_finalized boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
VOLATILE
SET search_path = fnb, public
AS $$
DECLARE
  v_front text;
  v_back text;
  v_per numeric := 1;
  v_cost numeric := 0;
  v_count_uom text := 'ชิ้น';
  v_front_recipe numeric := 0;
  v_back_recipe numeric := 0;
  v_target_recipe numeric := 0;
  v_need_recipe numeric := 0;
  v_take_recipe numeric := 0;
  v_take_count numeric := 0;
  v_delta numeric := 0;
  v_transfer_id uuid;
  v_transfer_no text;
  v_stage text := upper(COALESCE(p_stage_code, 'CLOSING'));
BEGIN
  IF p_counted_qty IS NULL OR p_counted_qty < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ยอดนับตู้หน้าไม่ถูกต้อง');
  END IF;

  SELECT location_code INTO v_front
  FROM fnb.storage_locations
  WHERE branch_code = p_branch_code AND is_active = true AND zone_type = 'FRONT_DISPLAY'
  ORDER BY sort_order
  LIMIT 1;

  SELECT location_code INTO v_back
  FROM fnb.storage_locations
  WHERE branch_code = p_branch_code AND is_active = true AND zone_type = 'BACKROOM'
  ORDER BY sort_order
  LIMIT 1;

  IF v_front IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบคลังตู้หน้าของสาขานี้');
  END IF;

  SELECT
    GREATEST(COALESCE(recipe_per_count_uom, 1), 0.0001),
    COALESCE(moving_avg_cost_per_recipe_unit, 0),
    COALESCE(NULLIF(count_uom, ''), 'ชิ้น')
  INTO v_per, v_cost, v_count_uom
  FROM fnb.items
  WHERE id = p_item_id;

  v_target_recipe := ROUND(p_counted_qty * v_per, 4);

  SELECT COALESCE(SUM(qty_delta), 0) INTO v_front_recipe
  FROM fnb.stock_ledger
  WHERE branch_code = p_branch_code AND item_id = p_item_id AND location_code = v_front;

  -- Auto-backflush unlogged midday restocks so the front ledger can meet the physical count
  -- without staying negative overnight. These rows are marked [AUTO_SYNC] and must not be
  -- counted again as manual restocks.
  IF v_stage = 'CLOSING' AND v_back IS NOT NULL AND v_front_recipe + 0.0001 < v_target_recipe THEN
    SELECT COALESCE(SUM(qty_delta), 0) INTO v_back_recipe
    FROM fnb.stock_ledger
    WHERE branch_code = p_branch_code AND item_id = p_item_id AND location_code = v_back;

    v_need_recipe := v_target_recipe - v_front_recipe;
    v_take_recipe := LEAST(GREATEST(v_back_recipe, 0), v_need_recipe);
    IF v_take_recipe > 0.0001 THEN
      v_take_count := ROUND(v_take_recipe / v_per, 4);
      v_transfer_id := gen_random_uuid();
      v_transfer_no := 'FNB-AS-' || to_char(p_work_date, 'YYMMDD') || '-' || upper(substr(replace(v_transfer_id::text, '-', ''), 1, 4));

      INSERT INTO fnb.internal_zone_transfers (
        id, transfer_no, branch_code, work_date, from_location_code, to_location_code,
        item_id, qty_in_count_uom, total_recipe_qty, staff_name, is_auto_reconciled_at_close, notes
      ) VALUES (
        v_transfer_id, v_transfer_no, p_branch_code, p_work_date, v_back, v_front,
        p_item_id, v_take_count, v_take_recipe, COALESCE(NULLIF(p_staff_name, ''), 'ระบบซิงก์ปิดกะ'),
        true, '[AUTO_SYNC] ปรับฐานเบิกเติมตู้หน้าที่ไม่ได้คีย์ระหว่างวัน'
      );

      INSERT INTO fnb.stock_ledger (
        branch_code, item_id, location_code, tx_date, tx_type, qty_delta,
        unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name
      ) VALUES
        (p_branch_code, p_item_id, v_back, p_work_date, 'TRANSFER_OUT', -v_take_recipe, v_cost, ROUND(v_take_recipe * v_cost, 2), 'internal_zone_transfers', v_transfer_id, '[AUTO_SYNC] ตัดคลังหลังร้านให้ตรงยอดนับตู้หน้า', COALESCE(NULLIF(p_staff_name, ''), 'ระบบซิงก์ปิดกะ')),
        (p_branch_code, p_item_id, v_front, p_work_date, 'TRANSFER_IN', v_take_recipe, v_cost, ROUND(v_take_recipe * v_cost, 2), 'internal_zone_transfers', v_transfer_id, '[AUTO_SYNC] เติมตู้หน้าให้ตรงยอดนับจริง', COALESCE(NULLIF(p_staff_name, ''), 'ระบบซิงก์ปิดกะ'));

      v_front_recipe := v_front_recipe + v_take_recipe;
    END IF;
  END IF;

  v_delta := ROUND(v_target_recipe - v_front_recipe, 4);
  IF ABS(v_delta) > 0.0001 THEN
    INSERT INTO fnb.stock_ledger (
      branch_code, item_id, location_code, tx_date, tx_type, qty_delta,
      unit_cost_ex_vat, total_cost_ex_vat, ref_table, notes, actor_name
    ) VALUES (
      p_branch_code, p_item_id, v_front, p_work_date, 'CYCLE_COUNT_ADJ', v_delta,
      v_cost, ROUND(ABS(v_delta) * v_cost, 2), 'daily_shelf_checks',
      CASE
        WHEN v_stage = 'OPENING' THEN 'ซิงก์ยอดนับเปิดตู้หน้าเข้าสมุดคลัง'
        ELSE 'ซิงก์ยอดนับปิดตู้หน้าเข้าสมุดคลัง'
      END || COALESCE(' · ' || NULLIF(p_reason_code, ''), ''),
      COALESCE(NULLIF(p_staff_name, ''), 'ระบบซิงก์ปิดกะ')
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'branch_code', p_branch_code,
    'work_date', p_work_date,
    'stage_code', v_stage,
    'item_id', p_item_id,
    'front_location', v_front,
    'counted_qty', p_counted_qty,
    'target_recipe_qty', v_target_recipe,
    'adjusted_recipe_qty', v_delta,
    'auto_restock_recipe_qty', COALESCE(v_take_recipe, 0)
  );
END;
$$;

COMMENT ON FUNCTION fnb.reconcile_showcase_front_ledger_atomic(character varying, date, character varying, uuid, numeric, text, text, boolean) IS
  'FnBSystem rev138: sync opening/closing showcase physical counts into fnb.stock_ledger and auto-backflush unlogged restocks after POS is finalized.';

REVOKE ALL ON FUNCTION fnb.reconcile_showcase_front_ledger_atomic(character varying, date, character varying, uuid, numeric, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fnb.reconcile_showcase_front_ledger_atomic(character varying, date, character varying, uuid, numeric, text, text, boolean) TO service_role;

-- -----------------------------------------------------------------------------
-- save_display_section_counts_atomic was upgraded on Cloud to persist the section
-- confirmation and then sync each counted item through
-- reconcile_showcase_front_ledger_atomic. The replacement below keeps the live
-- signature used by saveDisplaySectionCountsAction.
-- -----------------------------------------------------------------------------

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
  v_item jsonb;
  v_item_id uuid;
  v_qty numeric;
  v_count_uom text;
  v_existing uuid;
  v_confirm uuid;
  v_sync jsonb;
  v_stage text := upper(COALESCE(p_stage_code, 'OPENING'));
BEGIN
  SELECT location_code INTO v_front
  FROM fnb.storage_locations
  WHERE branch_code = p_branch_code AND is_active = true AND zone_type = 'FRONT_DISPLAY'
  ORDER BY sort_order
  LIMIT 1;

  IF v_front IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบคลังตู้หน้าของสาขานี้');
  END IF;

  SELECT id INTO v_confirm
  FROM fnb.daily_stage_section_confirmations
  WHERE branch_code = p_branch_code
    AND work_date = p_work_date
    AND section_key = p_section_key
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
    IF v_item_id IS NULL THEN
      CONTINUE;
    END IF;

    SELECT COALESCE(NULLIF(count_uom, ''), 'ชิ้น') INTO v_count_uom
    FROM fnb.items WHERE id = v_item_id;

    SELECT id INTO v_existing
    FROM fnb.zone_stock_counts
    WHERE branch_code = p_branch_code
      AND location_code = v_front
      AND item_id = v_item_id
      AND count_date = p_work_date
      AND count_stage = v_stage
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

    v_sync := fnb.reconcile_showcase_front_ledger_atomic(
      p_branch_code,
      p_work_date,
      v_stage,
      v_item_id,
      v_qty,
      p_staff_name,
      NULL,
      v_stage <> 'CLOSING'
    );
    IF COALESCE(v_sync->>'ok', 'false') <> 'true' THEN
      RETURN jsonb_build_object('ok', false, 'error', COALESCE(v_sync->>'error', 'ซิงก์สมุดคลังตู้หน้าไม่สำเร็จ'));
    END IF;
  END LOOP;

  RETURN jsonb_build_object('ok', true);
END;
$$;

COMMENT ON FUNCTION fnb.save_display_section_counts_atomic(character varying, date, character varying, character varying, text, jsonb, text, uuid, boolean, text, boolean) IS
  'FnBSystem rev138: save display section counts and sync opening showcase quantities into fnb.stock_ledger.';

REVOKE ALL ON FUNCTION fnb.save_display_section_counts_atomic(character varying, date, character varying, character varying, text, jsonb, text, uuid, boolean, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fnb.save_display_section_counts_atomic(character varying, date, character varying, character varying, text, jsonb, text, uuid, boolean, text, boolean) TO service_role;
