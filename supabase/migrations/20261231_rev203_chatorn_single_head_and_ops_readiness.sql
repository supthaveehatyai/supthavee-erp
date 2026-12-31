-- =============================================================================
-- rev203 — Chatorn 1-head extractor, CF-BEAN calibration fallback, ops readiness
-- CHATORN ONLY for branch/head updates. Lucky Cup equipment heads stay untouched.
-- Additive / idempotent. Safe to re-run on Supabase Cloud.
-- NEVER add NOT NULL columns on existing fnb tables.
-- =============================================================================

BEGIN;

-- 1) Lock Chatorn espresso window: 19g dose, 20-35s, 55-65g yield
UPDATE fnb.branches
   SET coffee_dose_min_g = 18.50,
       coffee_dose_max_g = 19.50,
       espresso_time_min_s = 20.00,
       espresso_time_max_s = 35.00,
       espresso_yield_min_g = 55.00,
       espresso_yield_max_g = 65.00,
       updated_at = now()
 WHERE brand_code = 'CHATORN';

-- 2) Upsert ESPRESSO_MAIN for CT-KLN / CT-BNP / CT-NMM and brand-level NULL
UPDATE fnb.equipment_head_configs h
   SET head_label_th = 'เครื่องชง 1 หัวชง (สกัดกาแฟสด & ชาเขียว · เทสต์กาแฟ 19g)',
       head_type = 'ESPRESSO_HEAD',
       linked_item_code = 'CF-BEAN',
       linked_item_id = (
         SELECT i.id
           FROM fnb.items i
          WHERE i.brand_scope = 'CHATORN'
            AND i.short_code = 'CF-BEAN'
          ORDER BY i.created_at ASC
          LIMIT 1
       ),
       target_dose_g = 19.00,
       min_extract_sec = 20.00,
       max_extract_sec = 35.00,
       min_yield_g = 55.00,
       max_yield_g = 65.00,
       is_active = true,
       updated_at = now()
 WHERE h.brand_code = 'CHATORN'
   AND h.head_code = 'ESPRESSO_MAIN'
   AND (h.branch_code IN ('CT-KLN', 'CT-BNP', 'CT-NMM') OR h.branch_code IS NULL);

INSERT INTO fnb.equipment_head_configs (
  brand_code, branch_code, head_code, head_label_th, head_type,
  linked_item_code, linked_item_id, target_dose_g,
  min_extract_sec, max_extract_sec, min_yield_g, max_yield_g,
  is_active, sort_order, require_photo, max_photos_per_head
)
SELECT
  'CHATORN',
  scope.branch_code,
  'ESPRESSO_MAIN',
  'เครื่องชง 1 หัวชง (สกัดกาแฟสด & ชาเขียว · เทสต์กาแฟ 19g)',
  'ESPRESSO_HEAD',
  'CF-BEAN',
  (
    SELECT i.id
      FROM fnb.items i
     WHERE i.brand_scope = 'CHATORN'
       AND i.short_code = 'CF-BEAN'
     ORDER BY i.created_at ASC
     LIMIT 1
  ),
  19.00, 20.00, 35.00, 55.00, 65.00,
  true, 10, true, 4
FROM (
  VALUES
    ('CT-KLN'::varchar),
    ('CT-BNP'::varchar),
    ('CT-NMM'::varchar),
    (NULL::varchar)
) AS scope(branch_code)
WHERE NOT EXISTS (
  SELECT 1
    FROM fnb.equipment_head_configs ex
   WHERE ex.brand_code = 'CHATORN'
     AND ex.head_code = 'ESPRESSO_MAIN'
     AND ex.branch_code IS NOT DISTINCT FROM scope.branch_code
);

-- 3) Calibration stock fallback: CF or CF-BEAN in the branch brand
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
              OR (v_linked_id IS NULL AND COALESCE(v_linked_code, '') = '' AND short_code IN ('CF', 'CF-BEAN'))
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
      WHERE brand_scope = v_branch.brand_code
        AND short_code IN ('CF', 'CF-BEAN')
        AND is_active = true
      ORDER BY CASE WHEN short_code = 'CF-BEAN' THEN 0 ELSE 1 END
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
$function$;

COMMIT;
