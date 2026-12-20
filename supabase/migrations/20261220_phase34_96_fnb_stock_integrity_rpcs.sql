-- =============================================================================
-- Phase 34.96 / FnBSystem rev137 — stock integrity RPCs
-- Evidence copy of the SQL already applied on Supabase Cloud.
-- Idempotent: CREATE OR REPLACE leaves a matching Cloud database unchanged.
-- Does not ALTER public, holding, media, prop, or agri.
-- =============================================================================

CREATE OR REPLACE FUNCTION fnb.get_branch_stock_balances_aggregated(
  p_branch_codes text[] DEFAULT NULL,
  p_item_ids uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = fnb, public
AS $$
DECLARE
  v_rows jsonb;
BEGIN
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'branch_code', s.branch_code,
        'location_code', s.location_code,
        'item_id', s.item_id,
        'recipe_qty', s.recipe_qty,
        'piece_qty', s.piece_qty
      )
      ORDER BY s.branch_code, s.location_code, s.item_id
    ),
    '[]'::jsonb
  )
  INTO v_rows
  FROM (
    SELECT
      l.branch_code::text AS branch_code,
      COALESCE(l.location_code, '')::text AS location_code,
      l.item_id,
      COALESCE(SUM(l.qty_delta), 0) AS recipe_qty,
      COALESCE(SUM(l.piece_qty_delta), 0) AS piece_qty
    FROM fnb.stock_ledger l
    WHERE (p_branch_codes IS NULL OR l.branch_code = ANY (p_branch_codes))
      AND (p_item_ids IS NULL OR l.item_id = ANY (p_item_ids))
    GROUP BY l.branch_code, COALESCE(l.location_code, ''), l.item_id
  ) s;

  RETURN jsonb_build_object('ok', true, 'rows', v_rows);
END;
$$;

COMMENT ON FUNCTION fnb.get_branch_stock_balances_aggregated(text[], uuid[]) IS
  'FnBSystem rev137: aggregate fnb.stock_ledger in SQL so Node never sums a 5,000-row page. recipe_qty = SUM(qty_delta), piece_qty = SUM(piece_qty_delta).';

REVOKE ALL ON FUNCTION fnb.get_branch_stock_balances_aggregated(text[], uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fnb.get_branch_stock_balances_aggregated(text[], uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION fnb.reconcile_zone_expiry_lots_on_count(
  p_branch_code character varying,
  p_location_code character varying,
  p_item_id uuid,
  p_actor_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
VOLATILE
SET search_path = fnb, public
AS $$
DECLARE
  v_recipe_qty numeric := 0;
  v_per numeric := 1;
  v_cap numeric := 0;
  v_left numeric := 0;
  v_lot record;
  v_keep numeric;
  v_trimmed integer := 0;
BEGIN
  SELECT COALESCE(SUM(l.qty_delta), 0)
  INTO v_recipe_qty
  FROM fnb.stock_ledger l
  WHERE l.branch_code = p_branch_code
    AND l.item_id = p_item_id
    AND COALESCE(l.location_code, '') = COALESCE(p_location_code, '');

  SELECT GREATEST(COALESCE(i.recipe_per_count_uom, 1), 0.0001)
  INTO v_per
  FROM fnb.items i
  WHERE i.id = p_item_id;

  v_cap := GREATEST(CEIL((v_recipe_qty / v_per) - 0.0001), 0);
  v_left := v_cap;

  -- Keep newest lots first (FEFO remainder). Oldest leftover lots are zeroed.
  FOR v_lot IN
    SELECT id, lot_qty_in_count_uom
    FROM fnb.inventory_expiry_lots
    WHERE branch_code = p_branch_code
      AND location_code = p_location_code
      AND item_id = p_item_id
      AND lot_qty_in_count_uom > 0
    ORDER BY expiry_date DESC, updated_at DESC, id DESC
  LOOP
    IF v_left <= 0 THEN
      UPDATE fnb.inventory_expiry_lots
      SET lot_qty_in_count_uom = 0,
          recorded_by_name = COALESCE(NULLIF(p_actor_name, ''), recorded_by_name),
          updated_at = now()
      WHERE id = v_lot.id;
      v_trimmed := v_trimmed + 1;
    ELSE
      v_keep := LEAST(v_lot.lot_qty_in_count_uom, v_left);
      IF v_keep < v_lot.lot_qty_in_count_uom THEN
        UPDATE fnb.inventory_expiry_lots
        SET lot_qty_in_count_uom = v_keep,
            recorded_by_name = COALESCE(NULLIF(p_actor_name, ''), recorded_by_name),
            updated_at = now()
        WHERE id = v_lot.id;
        v_trimmed := v_trimmed + 1;
      END IF;
      v_left := v_left - v_keep;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'branch_code', p_branch_code,
    'location_code', p_location_code,
    'item_id', p_item_id,
    'recipe_qty', v_recipe_qty,
    'pack_cap', v_cap,
    'trimmed', v_trimmed
  );
END;
$$;

COMMENT ON FUNCTION fnb.reconcile_zone_expiry_lots_on_count(character varying, character varying, uuid, text) IS
  'FnBSystem rev137: after a zone count, cap inventory_expiry_lots to the live zone pack balance and drop oldest leftover FEFO lots first.';

REVOKE ALL ON FUNCTION fnb.reconcile_zone_expiry_lots_on_count(character varying, character varying, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fnb.reconcile_zone_expiry_lots_on_count(character varying, character varying, uuid, text) TO service_role;
