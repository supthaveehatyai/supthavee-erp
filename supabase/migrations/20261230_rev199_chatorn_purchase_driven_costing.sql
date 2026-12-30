-- =============================================================================
-- rev199 — Purchase-document driven TAS 2 costing for unreceived CHATORN items
-- Lucky Cup items, received Chatorn items, and public schema stay untouched.
-- =============================================================================

BEGIN;

-- 1) Clear dummy starter costs on CHATORN items that have never been received
--    and have never posted to stock_ledger.
UPDATE fnb.items i
   SET reference_purchase_price = 0,
       moving_avg_cost_per_recipe_unit = 0,
       updated_at = now()
 WHERE i.brand_scope = 'CHATORN'
   AND NOT EXISTS (
     SELECT 1 FROM fnb.goods_receipt_lines g WHERE g.item_id = i.id
   )
   AND NOT EXISTS (
     SELECT 1 FROM fnb.stock_ledger s WHERE s.item_id = i.id
   );

-- 2) Fresh milk / produce stay VAT-exempt; remaining unreceived CHATORN items
--    use INC_VAT so later purchase receipts can strip 7% into TAS 2 Ex-VAT cost.
UPDATE fnb.items i
   SET default_vat_mode = 'EXEMPT',
       updated_at = now()
 WHERE i.brand_scope = 'CHATORN'
   AND i.short_code IN ('MK', 'LIME-J', 'ORANGE-B', 'WTR-MLN', 'FR-APL', 'FR-PAS', 'FR-KIW')
   AND NOT EXISTS (
     SELECT 1 FROM fnb.goods_receipt_lines g WHERE g.item_id = i.id
   )
   AND NOT EXISTS (
     SELECT 1 FROM fnb.stock_ledger s WHERE s.item_id = i.id
   );

UPDATE fnb.items i
   SET default_vat_mode = 'INC_VAT',
       updated_at = now()
 WHERE i.brand_scope = 'CHATORN'
   AND i.short_code NOT IN ('MK', 'LIME-J', 'ORANGE-B', 'WTR-MLN', 'FR-APL', 'FR-PAS', 'FR-KIW')
   AND NOT EXISTS (
     SELECT 1 FROM fnb.goods_receipt_lines g WHERE g.item_id = i.id
   )
   AND NOT EXISTS (
     SELECT 1 FROM fnb.stock_ledger s WHERE s.item_id = i.id
   );

-- 3) TAS 2 Ex-VAT effective unit cost: moving average first, else reference
--    purchase price stripped of 7% when default_vat_mode = INC_VAT.
CREATE OR REPLACE FUNCTION fnb.get_bom_usage_variance_and_forecast(
  p_branch_code character varying,
  p_from_date date,
  p_to_date date,
  p_forecast_days integer DEFAULT 7
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'fnb', 'holding', 'public'
AS $function$
DECLARE
  v_branch fnb.branches%ROWTYPE;
  v_days INTEGER := GREATEST((p_to_date - p_from_date) + 1, 1);
  v_rows JSONB := '[]'::jsonb;
BEGIN
  SELECT * INTO v_branch FROM fnb.branches WHERE branch_code = p_branch_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบข้อมูลสาขา');
  END IF;

  WITH direct_bom AS (
    SELECT b.item_id, SUM(sms.qty_sold * b.usage_qty) AS theo_recipe_qty
    FROM fnb.shift_menu_sales sms
    JOIN fnb.menu_bom_lines b ON b.menu_id = sms.menu_id AND b.component_type = 'RAW_ITEM'
    WHERE sms.branch_code = p_branch_code
      AND sms.work_date BETWEEN p_from_date AND p_to_date
    GROUP BY b.item_id
  ),
  exploded_prep_bom AS (
    SELECT
      pbl.item_id,
      SUM(sms.qty_sold * (b.usage_qty / GREATEST(pb.yield_qty_ml, 1)) * pbl.input_recipe_qty) AS theo_recipe_qty
    FROM fnb.shift_menu_sales sms
    JOIN fnb.menu_bom_lines b ON b.menu_id = sms.menu_id AND b.component_type = 'PREP_BASE'
    JOIN fnb.prep_bases pb ON pb.brand_code = v_branch.brand_code AND pb.base_code = b.prep_base_code
    JOIN fnb.prep_base_lines pbl ON pbl.brand_code = pb.brand_code AND pbl.base_code = pb.base_code AND pbl.is_active = true
    WHERE sms.branch_code = p_branch_code
      AND sms.work_date BETWEEN p_from_date AND p_to_date
    GROUP BY pbl.item_id
  ),
  combined_theo AS (
    SELECT item_id, SUM(theo_recipe_qty) AS total_theo_qty
    FROM (SELECT * FROM direct_bom UNION ALL SELECT * FROM exploded_prep_bom) u
    GROUP BY item_id
  ),
  ledger_stats AS (
    SELECT
      item_id,
      GREATEST(
        0,
        COALESCE(ABS(SUM(qty_delta) FILTER (
          WHERE tx_type IN ('BAR_ISSUE_OUT', 'POS_SALE_OUT', 'CALIBRATION_OUT', 'COFFEE_CALIBRATION', 'NIGHT_WASTE_OUT', 'DRINK_ERROR_WASTE_OUT', 'STAFF_DRINK_OUT')
            AND qty_delta < 0
        )), 0)
        - COALESCE(SUM(qty_delta) FILTER (WHERE tx_type = 'VOID_RETURN_IN' AND qty_delta > 0), 0)
        - COALESCE(SUM(qty_delta) FILTER (WHERE tx_type IN ('CYCLE_COUNT_ADJ', 'BLIND_COUNT_ADJ')), 0)
      ) AS actual_out_qty
    FROM fnb.stock_ledger
    WHERE branch_code = p_branch_code
      AND tx_date BETWEEN p_from_date AND p_to_date
    GROUP BY item_id
  ),
  on_hand_now AS (
    SELECT item_id, COALESCE(SUM(qty_delta), 0) AS on_hand_recipe_qty
    FROM fnb.stock_ledger
    WHERE branch_code = p_branch_code
    GROUP BY item_id
  ),
  item_eff_cost AS (
    SELECT
      i.id AS item_id,
      CASE
        WHEN COALESCE(i.moving_avg_cost_per_recipe_unit, 0) > 0
          THEN i.moving_avg_cost_per_recipe_unit
        WHEN COALESCE(i.reference_purchase_price, 0) > 0
             AND COALESCE(NULLIF(i.recipe_per_purchase_uom, 0), NULLIF(i.recipe_per_count_uom, 0), 0) > 0
          THEN (
            CASE
              WHEN UPPER(COALESCE(i.default_vat_mode, 'EX_VAT')) = 'INC_VAT'
                THEN i.reference_purchase_price / 1.07
              ELSE i.reference_purchase_price
            END
          ) / COALESCE(NULLIF(i.recipe_per_purchase_uom, 0), NULLIF(i.recipe_per_count_uom, 0))
        ELSE 0
      END AS eff_unit_cost
    FROM fnb.items i
    WHERE i.brand_scope = v_branch.brand_code
  )
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'item_id', i.id,
      'short_code', i.short_code,
      'name_th', i.name_th,
      'item_category', i.item_category,
      'recipe_uom', i.recipe_uom,
      'count_uom', i.count_uom,
      'recipe_per_count_uom', i.recipe_per_count_uom,
      'tolerance_pct', i.usage_tolerance_pct,
      'theoretical_recipe_qty', round(COALESCE(ct.total_theo_qty, 0), 2),
      'theoretical_cost_thb', round(COALESCE(ct.total_theo_qty, 0) * COALESCE(ec.eff_unit_cost, 0), 2),
      'actual_used_recipe_qty', round(COALESCE(ls.actual_out_qty, 0), 2),
      'actual_cost_thb', round(COALESCE(ls.actual_out_qty, 0) * COALESCE(ec.eff_unit_cost, 0), 2),
      'variance_recipe_qty', round(COALESCE(ls.actual_out_qty, 0) - COALESCE(ct.total_theo_qty, 0), 2),
      'variance_pct', CASE
        WHEN COALESCE(ct.total_theo_qty, 0) > 0 THEN round(((COALESCE(ls.actual_out_qty, 0) - ct.total_theo_qty) / ct.total_theo_qty) * 100, 2)
        ELSE 0
      END,
      'is_over_tolerance', (
        COALESCE(ct.total_theo_qty, 0) > 0
        AND abs(((COALESCE(ls.actual_out_qty, 0) - ct.total_theo_qty) / ct.total_theo_qty) * 100) > i.usage_tolerance_pct
      ),
      'on_hand_count_qty', round(COALESCE(oh.on_hand_recipe_qty, 0) / GREATEST(COALESCE(i.recipe_per_count_uom, 1), 1), 2),
      'forecast_need_count_qty', round(
        ((COALESCE(ct.total_theo_qty, 0) / v_days) * GREATEST(p_forecast_days, 1) * (1 + (i.usage_tolerance_pct / 100.0)))
        / GREATEST(COALESCE(i.recipe_per_count_uom, 1), 1),
        2
      ),
      'recommended_order_count_qty', GREATEST(
        ceil(
          (((COALESCE(ct.total_theo_qty, 0) / v_days) * GREATEST(p_forecast_days, 1) * (1 + (i.usage_tolerance_pct / 100.0)))
          - GREATEST(COALESCE(oh.on_hand_recipe_qty, 0), 0))
          / GREATEST(COALESCE(i.recipe_per_count_uom, 1), 1)
        ),
        0
      )
    ) ORDER BY i.item_category, i.sort_order, i.short_code
  ), '[]'::jsonb)
  INTO v_rows
  FROM fnb.items i
  LEFT JOIN item_eff_cost ec ON ec.item_id = i.id
  LEFT JOIN combined_theo ct ON ct.item_id = i.id
  LEFT JOIN ledger_stats ls ON ls.item_id = i.id
  LEFT JOIN on_hand_now oh ON oh.item_id = i.id
  WHERE i.brand_scope = v_branch.brand_code
    AND i.is_active = true
    AND (COALESCE(ct.total_theo_qty, 0) > 0 OR COALESCE(ls.actual_out_qty, 0) > 0 OR i.item_category IN ('RAW_MATERIAL', 'PACKAGING'));

  RETURN jsonb_build_object(
    'ok', true,
    'branch_code', p_branch_code,
    'period_days', v_days,
    'forecast_days', p_forecast_days,
    'items', v_rows
  );
END;
$function$;

COMMIT;
