-- Phase rev188: Count-UOM identity guard, conversion ladder sync, and goods-receipt UOM resolution.
-- Safe to re-run on Supabase Cloud SQL Editor.

-- 1) Same count/purchase UOM must keep recipe_per_purchase_uom = recipe_per_count_uom.
UPDATE fnb.items
SET
  recipe_per_purchase_uom = recipe_per_count_uom,
  updated_at = now()
WHERE is_active = true
  AND COALESCE(is_catch_weight_produce, false) = false
  AND btrim(COALESCE(count_uom, '')) <> ''
  AND btrim(COALESCE(count_uom, '')) = btrim(COALESCE(default_purchase_uom, ''))
  AND recipe_per_purchase_uom IS DISTINCT FROM recipe_per_count_uom;

-- 2) Keep the conversion ladder aligned with the item master.
UPDATE fnb.item_uom_conversions u
SET
  multiplier_to_count_uom = 1,
  recipe_qty_per_unit = i.recipe_per_count_uom,
  updated_at = now()
FROM fnb.items i
WHERE u.item_id = i.id
  AND u.is_active = true
  AND u.is_base_count_unit = true;

UPDATE fnb.item_uom_conversions u
SET
  recipe_qty_per_unit = ROUND(u.multiplier_to_count_uom * i.recipe_per_count_uom, 4),
  updated_at = now()
FROM fnb.items i
WHERE u.item_id = i.id
  AND u.is_active = true
  AND COALESCE(u.is_base_count_unit, false) = false
  AND COALESCE(u.multiplier_to_count_uom, 0) > 0;

-- 3) Goods receipt uses count-UOM identity, carton packs, then the conversion ladder.
CREATE OR REPLACE FUNCTION fnb.save_fnb_goods_receipt_transaction(
  p_receiving_branch_code character varying,
  p_tax_invoice_branch_code character varying DEFAULT NULL::character varying,
  p_received_date date DEFAULT CURRENT_DATE,
  p_received_by_staff text DEFAULT 'พนักงาน'::text,
  p_vendor_name text DEFAULT NULL::text,
  p_vendor_tax_id character varying DEFAULT NULL::character varying,
  p_vendor_invoice_no character varying DEFAULT NULL::character varying,
  p_vendor_invoice_date date DEFAULT NULL::date,
  p_doc_tax_status character varying DEFAULT 'PENDING_HQ_MATCH'::character varying,
  p_vat_mode character varying DEFAULT 'EX_VAT'::character varying,
  p_discount_coupon_amount numeric DEFAULT 0,
  p_freight_amount numeric DEFAULT 0,
  p_under_moq_surcharge numeric DEFAULT 0,
  p_delivery_photo_urls text[] DEFAULT '{}'::text[],
  p_invoice_file_urls text[] DEFAULT '{}'::text[],
  p_notes text DEFAULT NULL::text,
  p_lines jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = fnb, public
AS $$
DECLARE
  v_branch RECORD;
  v_back_loc VARCHAR(50);
  v_hdr_vat VARCHAR(15);
  v_gr_id UUID;
  v_gr_no VARCHAR(30);
  v_line JSONB;
  v_item RECORD;
  v_qty NUMERIC(12,4);
  v_recv_uom VARCHAR(40);
  v_conv_mult NUMERIC(14,4);
  v_rqty_per_unit NUMERIC(14,4);
  v_total_rqty NUMERIC(14,4);
  v_uprice NUMERIC(12,4);
  v_lmode VARCHAR(15);
  v_line_ex NUMERIC(12,2);
  v_line_vat NUMERIC(12,2);
  v_line_inc NUMERIC(12,2);
  v_sub_ex NUMERIC(12,2) := 0;
  v_vat_sum NUMERIC(12,2) := 0;
  v_grand NUMERIC(12,2) := 0;
  v_vnorm TEXT;
  v_lkey TEXT;
  v_old_qty NUMERIC(14,4);
  v_new_avg NUMERIC(14,6);
  v_mismatch BOOLEAN := false;
  v_exp_status VARCHAR(25);
BEGIN
  SELECT * INTO v_branch FROM fnb.branches WHERE branch_code = p_receiving_branch_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบรหัสสาขาที่รับสินค้า');
  END IF;

  SELECT location_code INTO v_back_loc
  FROM fnb.storage_locations
  WHERE branch_code = p_receiving_branch_code AND zone_type = 'BACKROOM' AND is_active = true
  ORDER BY sort_order ASC LIMIT 1;

  IF p_tax_invoice_branch_code IS NOT NULL
     AND btrim(p_tax_invoice_branch_code) <> ''
     AND btrim(p_tax_invoice_branch_code) <> v_branch.vat_branch_code THEN
    v_mismatch := true;
  END IF;

  v_hdr_vat := CASE
    WHEN UPPER(btrim(COALESCE(p_vat_mode, ''))) IN ('EX_VAT', 'INC_VAT', 'EXEMPT', 'MIXED')
      THEN UPPER(btrim(p_vat_mode))
    ELSE 'EX_VAT'
  END;

  v_gr_no := 'FGR-' || to_char(COALESCE(p_received_date, CURRENT_DATE), 'YYMM') || '-'
             || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

  INSERT INTO fnb.goods_receipts (
    gr_no, receiving_branch_code, tax_invoice_branch_code, legal_entity_id,
    received_date, received_by_staff, vendor_name, vendor_tax_id,
    doc_tax_status, vendor_invoice_no, vendor_invoice_date, vat_mode,
    discount_coupon_amount, freight_amount, under_moq_surcharge,
    delivery_photo_urls, invoice_file_urls, branch_mismatch_warning,
    target_location_code, notes
  )
  VALUES (
    v_gr_no, p_receiving_branch_code, NULLIF(btrim(COALESCE(p_tax_invoice_branch_code, '')), ''),
    v_branch.legal_entity_id, COALESCE(p_received_date, CURRENT_DATE), p_received_by_staff,
    NULLIF(btrim(COALESCE(p_vendor_name, '')), ''), NULLIF(btrim(COALESCE(p_vendor_tax_id, '')), ''),
    COALESCE(p_doc_tax_status, 'PENDING_HQ_MATCH'),
    NULLIF(btrim(COALESCE(p_vendor_invoice_no, '')), ''), p_vendor_invoice_date,
    v_hdr_vat,
    COALESCE(p_discount_coupon_amount, 0), COALESCE(p_freight_amount, 0), COALESCE(p_under_moq_surcharge, 0),
    COALESCE(p_delivery_photo_urls, '{}'), COALESCE(p_invoice_file_urls, '{}'), v_mismatch,
    v_back_loc, p_notes
  )
  RETURNING id INTO v_gr_id;

  v_vnorm := lower(regexp_replace(COALESCE(p_vendor_name, ''), '[^a-zA-Z0-9ก-๙]+', '', 'g'));

  FOR v_line IN SELECT * FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb))
  LOOP
    SELECT * INTO v_item FROM fnb.items WHERE id = (v_line->>'item_id')::uuid;
    IF NOT FOUND THEN CONTINUE; END IF;

    v_qty := GREATEST(COALESCE((v_line->>'received_qty')::numeric, 0), 0);
    IF v_qty <= 0 THEN CONTINUE; END IF;

    v_recv_uom := COALESCE(
      NULLIF(btrim(v_line->>'received_uom'), ''),
      NULLIF(btrim(v_item.default_purchase_uom), ''),
      v_item.count_uom
    );
    v_conv_mult := NULL;

    -- UOM Identity & Ladder Guard:
    -- 1) Catch-weight produce keeps weighed grams-per-piece from prepareCatchWeightLines
    -- 2) Receiving in count_uom MUST equal recipe_per_count_uom (prevents stale recipe_per_purchase_uom drift)
    -- 3) Receiving in carton / active UOM ladder multiplies multiplier_to_count_uom * recipe_per_count_uom
    IF COALESCE(v_item.is_catch_weight_produce, false) = true
       AND COALESCE((v_line->>'recipe_qty_per_unit')::numeric, 0) > 0 THEN
      v_rqty_per_unit := (v_line->>'recipe_qty_per_unit')::numeric;
    ELSIF btrim(COALESCE(v_recv_uom, '')) <> ''
       AND btrim(v_recv_uom) = btrim(COALESCE(v_item.count_uom, ''))
       AND COALESCE(v_item.recipe_per_count_uom, 0) > 0 THEN
      v_rqty_per_unit := v_item.recipe_per_count_uom;
    ELSIF COALESCE(v_item.has_carton_uom, false) = true
       AND COALESCE(v_item.packs_per_carton, 0) >= 2
       AND COALESCE(v_item.recipe_per_count_uom, 0) > 0
       AND btrim(COALESCE(v_recv_uom, '')) = btrim(COALESCE(NULLIF(btrim(v_item.carton_uom_label), ''), 'ลัง')) THEN
      v_rqty_per_unit := round(v_item.packs_per_carton * v_item.recipe_per_count_uom, 4);
    ELSE
      SELECT u.multiplier_to_count_uom
      INTO v_conv_mult
      FROM fnb.item_uom_conversions u
      WHERE u.item_id = v_item.id
        AND u.is_active = true
        AND COALESCE(u.is_base_count_unit, false) = false
        AND (
          btrim(COALESCE(u.unit_short_name, '')) = btrim(COALESCE(v_recv_uom, ''))
          OR btrim(COALESCE(u.uom_label, '')) = btrim(COALESCE(v_recv_uom, ''))
        )
      ORDER BY (u.approval_status = 'APPROVED') DESC, u.sort_order ASC
      LIMIT 1;

      IF COALESCE(v_conv_mult, 0) > 0 AND COALESCE(v_item.recipe_per_count_uom, 0) > 0 THEN
        v_rqty_per_unit := round(v_conv_mult * v_item.recipe_per_count_uom, 4);
      ELSE
        v_rqty_per_unit := COALESCE(
          NULLIF((v_line->>'recipe_qty_per_unit')::numeric, 0),
          NULLIF(v_item.recipe_per_purchase_uom, 0),
          NULLIF(v_item.recipe_per_count_uom, 0),
          1
        );
      END IF;
    END IF;

    v_total_rqty := round(v_qty * v_rqty_per_unit, 4);
    v_uprice := GREATEST(COALESCE((v_line->>'unit_price')::numeric, 0), 0);

    v_lmode := CASE
      WHEN UPPER(btrim(COALESCE(v_line->>'line_vat_mode', ''))) IN ('EX_VAT', 'INC_VAT', 'EXEMPT')
        THEN UPPER(btrim(v_line->>'line_vat_mode'))
      WHEN v_hdr_vat IN ('EX_VAT', 'INC_VAT', 'EXEMPT')
        THEN v_hdr_vat
      WHEN UPPER(btrim(COALESCE(v_item.default_vat_mode, ''))) IN ('EX_VAT', 'INC_VAT', 'EXEMPT')
        THEN UPPER(btrim(v_item.default_vat_mode))
      ELSE 'EX_VAT'
    END;

    v_exp_status := CASE WHEN COALESCE(v_item.requires_expiry_tracking, true) THEN 'PENDING_UNPACK' ELSE 'NOT_REQUIRED' END;

    IF v_uprice > 0 THEN
      IF v_lmode = 'INC_VAT' THEN
        v_line_inc := round(v_qty * v_uprice, 2);
        v_line_ex := round(v_line_inc / 1.07, 2);
        v_line_vat := round(v_line_inc - v_line_ex, 2);
      ELSIF v_lmode = 'EXEMPT' THEN
        v_line_ex := round(v_qty * v_uprice, 2); v_line_vat := 0; v_line_inc := v_line_ex;
      ELSE
        v_line_ex := round(v_qty * v_uprice, 2);
        v_line_vat := round(v_line_ex * 0.07, 2);
        v_line_inc := v_line_ex + v_line_vat;
      END IF;
    ELSE
      v_line_ex := 0; v_line_vat := 0; v_line_inc := 0;
    END IF;

    v_sub_ex := v_sub_ex + v_line_ex;
    v_vat_sum := v_vat_sum + v_line_vat;

    INSERT INTO fnb.goods_receipt_lines (
      gr_id, item_id, item_description, received_qty, received_uom,
      recipe_qty_per_unit, total_recipe_qty, unit_price, line_vat_mode,
      line_net_ex_vat, line_vat_amount, line_total_inc_vat,
      expiry_tracking_status, allocated_lot_qty, target_location_code
    )
    VALUES (
      v_gr_id, v_item.id, COALESCE(NULLIF(btrim(v_line->>'raw_desc'), ''), v_item.name_th),
      v_qty, v_recv_uom,
      v_rqty_per_unit, v_total_rqty, v_uprice, v_lmode,
      v_line_ex, v_line_vat, v_line_inc,
      v_exp_status, 0, v_back_loc
    );

    IF v_line_ex > 0 AND v_total_rqty > 0 THEN
      SELECT GREATEST(COALESCE(sum(qty_delta), 0), 0) INTO v_old_qty
      FROM fnb.stock_ledger WHERE item_id = v_item.id;

      v_new_avg := round(
        ((v_old_qty * COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0)) + v_line_ex)
        / NULLIF(v_old_qty + v_total_rqty, 0), 6
      );

      UPDATE fnb.items
      SET moving_avg_cost_per_recipe_unit = COALESCE(v_new_avg, v_item.moving_avg_cost_per_recipe_unit),
          updated_at = now()
      WHERE id = v_item.id;
    ELSE
      v_new_avg := COALESCE(v_item.moving_avg_cost_per_recipe_unit, 0);
    END IF;

    INSERT INTO fnb.stock_ledger (
      branch_code, location_code, item_id, tx_date, tx_type, qty_delta,
      unit_cost_ex_vat, total_cost_ex_vat, ref_table, ref_id, notes, actor_name
    )
    VALUES (
      p_receiving_branch_code, v_back_loc, v_item.id, COALESCE(p_received_date, CURRENT_DATE), 'GR_IN', v_total_rqty,
      COALESCE(v_new_avg, 0),
      CASE WHEN v_line_ex > 0 THEN v_line_ex ELSE round(v_total_rqty * COALESCE(v_new_avg, 0), 2) END,
      'goods_receipts', v_gr_id,
      format('รับเข้าคลัง %s %s (%s)', v_qty, v_recv_uom, v_gr_no),
      p_received_by_staff
    );

    IF v_vnorm <> '' AND COALESCE(btrim(v_line->>'raw_desc'), '') <> '' THEN
      v_lkey := lower(regexp_replace(COALESCE(v_line->>'raw_code', '') || '|' || (v_line->>'raw_desc'), '\s+', '', 'g'));
      INSERT INTO fnb.vendor_item_mappings (
        brand_scope, vendor_name_norm, vendor_display_name, raw_vendor_code, raw_vendor_desc,
        lookup_key, item_id, default_received_uom, recipe_qty_per_unit, last_unit_price, last_vat_mode, updated_at
      )
      VALUES (
        v_item.brand_scope, v_vnorm, p_vendor_name, NULLIF(btrim(COALESCE(v_line->>'raw_code', '')), ''),
        btrim(v_line->>'raw_desc'), v_lkey, v_item.id,
        v_recv_uom,
        v_rqty_per_unit, v_uprice, v_lmode, now()
      )
      ON CONFLICT (vendor_name_norm, lookup_key) DO UPDATE
      SET item_id = EXCLUDED.item_id, default_received_uom = EXCLUDED.default_received_uom,
          recipe_qty_per_unit = EXCLUDED.recipe_qty_per_unit,
          last_unit_price = CASE WHEN EXCLUDED.last_unit_price > 0 THEN EXCLUDED.last_unit_price ELSE fnb.vendor_item_mappings.last_unit_price END,
          last_vat_mode = EXCLUDED.last_vat_mode, updated_at = now();
    END IF;
  END LOOP;

  v_grand := GREATEST(v_sub_ex + COALESCE(p_freight_amount, 0) + COALESCE(p_under_moq_surcharge, 0) + v_vat_sum - COALESCE(p_discount_coupon_amount, 0), 0);

  UPDATE fnb.goods_receipts
  SET sub_total_ex_vat = v_sub_ex, vat_amount = v_vat_sum, grand_total = v_grand, updated_at = now()
  WHERE id = v_gr_id;

  RETURN jsonb_build_object(
    'ok', true,
    'gr_id', v_gr_id,
    'gr_no', v_gr_no,
    'grand_total', v_grand,
    'branch_mismatch_warning', v_mismatch
  );
END;
$$;
