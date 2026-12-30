-- =============================================================================
-- rev196 — Preserve Full Settled Invoice Total on REC Header Edit & Print Summary
-- Keeps update_sales_document_direct 17-parameter signature.
-- REC header edits lock grand_total to document_allocations and keep net cash.
-- Non-REC document types stay on the original ELSE branch.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.update_sales_document_direct(
  p_document_id uuid,
  p_doc_date date DEFAULT NULL::date,
  p_notes text DEFAULT NULL::text,
  p_remark text DEFAULT NULL::text,
  p_reference_no text DEFAULT NULL::text,
  p_payment_channel text DEFAULT NULL::text,
  p_receiving_bank_label text DEFAULT NULL::text,
  p_bank_account_id uuid DEFAULT NULL::uuid,
  p_slip_url text DEFAULT NULL::text,
  p_discount_amount numeric DEFAULT NULL::numeric,
  p_shipping_fee numeric DEFAULT NULL::numeric,
  p_shipping_method text DEFAULT NULL::text,
  p_shipping_tracking_no text DEFAULT NULL::text,
  p_shipping_vat_mode text DEFAULT NULL::text,
  p_rounding_difference numeric DEFAULT NULL::numeric,
  p_handwritten_doc_ref text DEFAULT NULL::text,
  p_vat_type text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_doc RECORD;
  v_target_date DATE;
  v_old_doc_no TEXT;
  v_new_doc_no TEXT;
  v_doc_prefix TEXT;
  v_current_yymm TEXT;
  v_target_yymm TEXT;
  v_clean_ref TEXT := NULLIF(BTRIM(COALESCE(p_reference_no, '')), '');
  v_clean_handwritten TEXT := NULLIF(BTRIM(COALESCE(p_handwritten_doc_ref, '')), '');
  v_channel TEXT := UPPER(BTRIM(COALESCE(p_payment_channel, '')));
  v_label TEXT := NULLIF(BTRIM(COALESCE(p_receiving_bank_label, '')), '');
  v_bank_id UUID := p_bank_account_id;
  v_clean_slip TEXT := NULLIF(BTRIM(COALESCE(p_slip_url, '')), '');
  v_clean_tracking TEXT := NULLIF(BTRIM(COALESCE(p_shipping_tracking_no, '')), '');
  v_is_swept BOOLEAN;
  v_items_sum NUMERIC(15, 2);
  v_alloc_count INT := 0;
  v_alloc_net_settled NUMERIC(15, 2) := 0;
  v_subtotal NUMERIC(15, 2);
  v_discount NUMERIC(15, 2);
  v_shipping NUMERIC(15, 2);
  v_ship_method VARCHAR(40);
  v_ship_vat_mode VARCHAR(20);
  v_dep_deducted NUMERIC(15, 2);
  v_dep_net_deducted NUMERIC(15, 2);
  v_goods_after_disc NUMERIC(15, 2);
  v_taxable_goods NUMERIC(15, 2);
  v_net_before_vat NUMERIC(15, 2);
  v_vat_amount NUMERIC(15, 2);
  v_grand_total NUMERIC(15, 2);
  v_rounding NUMERIC(15, 2);
  v_net_received NUMERIC(15, 2);
  v_requested_vat TEXT := NULLIF(UPPER(BTRIM(COALESCE(p_vat_type, ''))), '');
  v_vat_type TEXT;
  v_vat_col_val public.documents.vat_type%TYPE;
  v_has_active_tax_child BOOLEAN := false;
BEGIN
  PERFORM set_config('app.allow_direct_header_edit', 'true', true);
  PERFORM set_config('app.allow_tax_resequence', 'true', true);

  SELECT *
    INTO v_doc
  FROM public.documents
  WHERE id = p_document_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ไม่พบเอกสารที่ต้องการแก้ไข (%)', p_document_id;
  END IF;

  IF v_requested_vat IS NOT NULL
     AND v_requested_vat <> UPPER(COALESCE(v_doc.vat_type::TEXT, 'INCLUSIVE'))
     AND v_doc.doc_type::TEXT = 'SO' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.documents ch
      WHERE ch.ref_document_id = p_document_id
        AND ch.doc_type::TEXT IN ('CS_TAX', 'TAX_INV', 'ABB', 'INV_DO')
        AND UPPER(COALESCE(ch.status::TEXT, '')) NOT IN ('VOID', 'CANCELLED')
        AND COALESCE((to_jsonb(ch)->>'is_voided')::BOOLEAN, false) = false
    ) INTO v_has_active_tax_child;

    IF v_has_active_tax_child THEN
      RAISE EXCEPTION 'ไม่สามารถเปลี่ยนประเภทภาษีของใบสั่งขายนี้ได้ เนื่องจากมีการออกใบกำกับภาษีต่อยอดไปแล้ว';
    END IF;
  END IF;

  v_target_date := COALESCE(p_doc_date, v_doc.doc_date);
  v_old_doc_no := v_doc.doc_no;
  v_new_doc_no := v_doc.doc_no;
  v_target_yymm := TO_CHAR(v_target_date, 'YYMM');

  IF v_old_doc_no ~ '^(SP|LZ)[0-9]{4}-[0-9]+$' THEN
    v_doc_prefix := SUBSTRING(v_old_doc_no FROM 1 FOR 2);
    v_current_yymm := SUBSTRING(v_old_doc_no FROM 3 FOR 4);
    IF v_current_yymm <> v_target_yymm THEN
      v_new_doc_no := public.generate_abb_channel_doc_no(v_doc_prefix, v_target_date);
    END IF;
  ELSIF v_old_doc_no ~ '^[A-Z]+-[0-9]{4}-[0-9]+$' THEN
    v_doc_prefix := SPLIT_PART(v_old_doc_no, '-', 1);
    v_current_yymm := SPLIT_PART(v_old_doc_no, '-', 2);
    IF v_current_yymm <> v_target_yymm THEN
      v_new_doc_no := public.generate_document_no(v_doc_prefix, v_target_date);
    END IF;
  END IF;

  IF v_channel = 'CASH' THEN
    v_is_swept := false;
    v_bank_id := NULL;
    v_label := 'เงินสดหน้าร้าน';
  ELSIF v_bank_id IS NOT NULL THEN
    SELECT
      CONCAT(
        BTRIM(COALESCE(to_jsonb(b)->>'bank_name', '')),
        ' ',
        BTRIM(COALESCE(to_jsonb(b)->>'account_no', to_jsonb(b)->>'account_number', '')),
        ' — ',
        BTRIM(COALESCE(to_jsonb(b)->>'account_name', ''))
      ),
      COALESCE(to_jsonb(b)->>'account_channel', 'OTHER_BANK')
    INTO v_label, v_channel
    FROM public.mst_bank_accounts b
    WHERE b.id = v_bank_id;

    v_is_swept := (v_channel = 'COMPANY_BANK');
  ELSIF v_channel = 'COMPANY_BANK' THEN
    SELECT
      b.id,
      CONCAT(
        BTRIM(COALESCE(to_jsonb(b)->>'bank_name', '')),
        ' ',
        BTRIM(COALESCE(to_jsonb(b)->>'account_no', to_jsonb(b)->>'account_number', '')),
        ' — ',
        BTRIM(COALESCE(to_jsonb(b)->>'account_name', ''))
      )
    INTO v_bank_id, v_label
    FROM public.mst_bank_accounts b
    WHERE COALESCE((to_jsonb(b)->>'is_active')::BOOLEAN, true) = true
      AND BTRIM(COALESCE(to_jsonb(b)->>'account_no', '')) LIKE '%9020746510%'
    LIMIT 1;

    v_is_swept := true;
    v_label := COALESCE(v_label, 'กรุงไทย 9020746510 — บจ.ทรัพย์ทวี หาดใหญ่');
  ELSIF v_channel = 'OTHER_BANK' THEN
    v_is_swept := false;
    v_label := COALESCE(v_label, 'โอนเข้าบัญชีอื่น (รอโอนเข้าบริษัท)');
  END IF;

  -- ==========================================================================
  -- SETTLEMENT VOUCHER GUARD: เอกสารใบเสร็จรับเงิน (REC) ยึดยอดเต็มตามบิลที่ตัดชำระ
  -- (document_allocations) ห้ามนำ SUM(document_items.line_total) ก่อน VAT มาทับ!
  -- ==========================================================================
  IF v_doc.doc_type::TEXT = 'REC' THEN
    SELECT
      COUNT(*),
      ROUND(COALESCE(SUM(
        CASE
          WHEN inv.doc_type::TEXT IN ('CN', 'DEP_IN', 'DEP_OUT') THEN -COALESCE(da.allocated_amount, 0)
          ELSE COALESCE(da.allocated_amount, 0)
        END
      ), 0), 2)
      INTO v_alloc_count, v_alloc_net_settled
    FROM public.document_allocations da
    LEFT JOIN public.documents inv ON inv.id = da.invoice_doc_id
    WHERE da.receipt_doc_id = p_document_id;

    v_vat_type := 'NONE';
    EXECUTE format('SELECT %L::%s', 'NONE', pg_typeof(v_doc.vat_type)) INTO v_vat_col_val;

    v_grand_total := CASE
      WHEN v_alloc_count > 0 AND v_alloc_net_settled > 0 THEN v_alloc_net_settled
      ELSE COALESCE(v_doc.grand_total, 0)
    END;
    v_rounding := ROUND(COALESCE(p_rounding_difference, v_doc.rounding_difference, 0), 2);
    v_net_received := GREATEST(
      0,
      ROUND(
        v_grand_total
        - COALESCE(v_doc.wht_amount, 0)
        - COALESCE(v_doc.platform_fee_amount, 0)
        + v_rounding,
        2
      )
    );
    v_subtotal := v_net_received;
    v_net_before_vat := v_net_received;
    v_vat_amount := 0;
    v_discount := 0;
    v_shipping := 0;
    v_ship_method := NULL;
    v_ship_vat_mode := 'NONE';
    v_dep_deducted := COALESCE(v_doc.deposit_deducted, 0);
  ELSE
    SELECT ROUND(COALESCE(SUM(di.line_total), 0), 2)
      INTO v_items_sum
    FROM public.document_items di
    WHERE di.document_id = p_document_id
      AND COALESCE((to_jsonb(di)->>'is_bundle_component')::BOOLEAN, false) = false;

    v_subtotal := COALESCE(
      NULLIF(v_items_sum, 0),
      NULLIF(v_doc.total_amount, 0),
      NULLIF(v_doc.sub_total, 0),
      v_doc.grand_total - COALESCE(v_doc.shipping_fee, 0) + COALESCE(v_doc.discount_amount, 0)
    );
    v_discount := GREATEST(0, COALESCE(p_discount_amount, v_doc.discount_amount, 0));
    v_shipping := GREATEST(0, COALESCE(p_shipping_fee, v_doc.shipping_fee, 0));
    v_ship_method := COALESCE(
      NULLIF(BTRIM(COALESCE(p_shipping_method, '')), ''),
      NULLIF(v_doc.shipping_method, 'NONE'),
      CASE WHEN v_shipping > 0 THEN 'VAN' ELSE NULL END
    );
    v_ship_vat_mode := CASE
      WHEN v_shipping = 0 THEN 'NONE'
      ELSE UPPER(COALESCE(NULLIF(BTRIM(COALESCE(p_shipping_vat_mode, '')), ''), v_doc.shipping_vat_mode, 'NONE'))
    END;
    v_dep_deducted := COALESCE(v_doc.deposit_deducted, 0);
    v_dep_net_deducted := CASE
      WHEN v_dep_deducted <= 0 THEN 0
      WHEN COALESCE(v_doc.deposit_net_deducted, 0) > 0 THEN ROUND(v_doc.deposit_net_deducted, 2)
      ELSE ROUND(v_dep_deducted / 1.07, 2)
    END;

    IF v_requested_vat IN ('INCLUSIVE', 'EXCLUSIVE', 'NONE') THEN
      v_vat_type := v_requested_vat;
      EXECUTE format('SELECT %L::%s', v_vat_type, pg_typeof(v_doc.vat_type)) INTO v_vat_col_val;
    ELSE
      v_vat_type := UPPER(COALESCE(v_doc.vat_type::TEXT, 'INCLUSIVE'));
      v_vat_col_val := v_doc.vat_type;
    END IF;

    v_goods_after_disc := GREATEST(0, v_subtotal - v_discount);

    IF v_doc.doc_type::TEXT IN ('ABB', 'CS_TAX', 'TAX_INV', 'INV_DO') THEN
      IF v_vat_type = 'EXCLUSIVE' THEN
        v_taxable_goods := GREATEST(0, v_goods_after_disc - v_dep_net_deducted);
      ELSE
        v_taxable_goods := GREATEST(0, v_goods_after_disc - v_dep_deducted);
      END IF;
    ELSE
      v_taxable_goods := v_goods_after_disc;
    END IF;

    IF v_requested_vat IS NOT NULL
       OR p_discount_amount IS NOT NULL
       OR p_shipping_fee IS NOT NULL
       OR p_shipping_vat_mode IS NOT NULL THEN
      IF v_vat_type = 'EXCLUSIVE' THEN
        IF v_ship_vat_mode = 'TAXABLE' THEN
          v_net_before_vat := ROUND(v_taxable_goods + v_shipping, 2);
          v_vat_amount := ROUND(v_net_before_vat * 0.07, 2);
          v_grand_total := ROUND(v_net_before_vat + v_vat_amount, 2);
        ELSE
          v_net_before_vat := ROUND(v_taxable_goods, 2);
          v_vat_amount := ROUND(v_net_before_vat * 0.07, 2);
          v_grand_total := ROUND(v_net_before_vat + v_vat_amount + v_shipping, 2);
        END IF;
      ELSIF v_vat_type = 'NONE' THEN
        v_net_before_vat := ROUND(v_taxable_goods, 2);
        v_vat_amount := 0;
        v_grand_total := ROUND(v_taxable_goods + v_shipping, 2);
      ELSE
        IF v_ship_vat_mode = 'TAXABLE' THEN
          v_grand_total := ROUND(v_taxable_goods + v_shipping, 2);
          v_net_before_vat := ROUND(v_grand_total / 1.07, 2);
          v_vat_amount := ROUND(v_grand_total - v_net_before_vat, 2);
        ELSE
          v_net_before_vat := ROUND(v_taxable_goods / 1.07, 2);
          v_vat_amount := ROUND(v_taxable_goods - v_net_before_vat, 2);
          v_grand_total := ROUND(v_taxable_goods + v_shipping, 2);
        END IF;
      END IF;
    ELSE
      v_net_before_vat := v_doc.net_before_vat;
      v_vat_amount := COALESCE(v_doc.vat_amount, v_doc.tax_amount, 0);
      v_grand_total := v_doc.grand_total;
    END IF;

    v_rounding := ROUND(COALESCE(p_rounding_difference, v_doc.rounding_difference, 0), 2);
    v_net_received := GREATEST(
      0,
      ROUND(
        v_grand_total
        - COALESCE(CASE WHEN v_doc.doc_type::TEXT = 'SO' THEN v_dep_deducted ELSE 0 END, 0)
        - COALESCE(v_doc.wht_amount, 0)
        - COALESCE(v_doc.platform_fee_amount, 0)
        + v_rounding,
        2
      )
    );
  END IF;

  UPDATE public.documents
     SET doc_no = v_new_doc_no,
         doc_date = v_target_date,
         last_payment_date = CASE
           WHEN doc_type::TEXT = 'REC' THEN v_target_date
           ELSE last_payment_date
         END,
         vat_type = v_vat_col_val,
         vat_rate = CASE WHEN v_vat_type = 'NONE' THEN 0 ELSE COALESCE(NULLIF(vat_rate, 0), 7) END,
         tax_rate = CASE WHEN v_vat_type = 'NONE' THEN 0 ELSE COALESCE(NULLIF(tax_rate, 0), 7) END,
         notes = COALESCE(p_notes, notes),
         remark = COALESCE(p_remark, p_notes, remark),
         reference_no = CASE
           WHEN v_channel = 'CASH' AND p_reference_no IS NOT NULL AND v_clean_ref IS NULL THEN NULL
           WHEN p_reference_no IS NOT NULL THEN v_clean_ref
           ELSE reference_no
         END,
         handwritten_doc_ref = CASE
           WHEN p_handwritten_doc_ref IS NOT NULL THEN v_clean_handwritten
           ELSE handwritten_doc_ref
         END,
         sub_total = v_subtotal,
         total_amount = v_subtotal,
         discount_amount = v_discount,
         shipping_fee = v_shipping,
         shipping_method = v_ship_method,
         shipping_vat_mode = v_ship_vat_mode,
         shipping_tracking_no = COALESCE(v_clean_tracking, shipping_tracking_no),
         net_before_vat = v_net_before_vat,
         vat_amount = v_vat_amount,
         tax_amount = v_vat_amount,
         grand_total = v_grand_total,
         rounding_difference = v_rounding,
         net_received_amount = v_net_received,
         paid_amount = CASE
           WHEN doc_type::TEXT = 'REC' THEN v_net_received
           WHEN doc_type::TEXT IN ('ABB', 'CS_TAX', 'DEP_IN') THEN v_grand_total
           WHEN doc_type::TEXT = 'SO' AND UPPER(COALESCE(payment_status::TEXT, '')) = 'PAID'
             THEN GREATEST(0, ROUND(v_grand_total - v_dep_deducted, 2))
           ELSE paid_amount
         END,
         payment_channel = CASE
           WHEN v_channel IN ('COMPANY_BANK', 'CASH', 'OTHER_BANK') THEN v_channel
           ELSE payment_channel
         END,
         bank_account_id = CASE
           WHEN v_channel = 'CASH' THEN NULL
           ELSE COALESCE(v_bank_id, bank_account_id)
         END,
         receiving_bank_label = COALESCE(v_label, receiving_bank_label),
         is_swept_to_company = COALESCE(v_is_swept, is_swept_to_company),
         swept_to_company_at = CASE
           WHEN v_is_swept = false THEN NULL
           ELSE swept_to_company_at
         END,
         swept_batch_ref = CASE
           WHEN v_is_swept = false THEN NULL
           ELSE swept_batch_ref
         END,
         original_receipt_url = COALESCE(v_clean_slip, original_receipt_url),
         updated_at = now()
   WHERE id = p_document_id;

  RETURN jsonb_build_object(
    'id', p_document_id,
    'old_doc_no', v_old_doc_no,
    'doc_no', v_new_doc_no,
    'resequenced', (v_old_doc_no <> v_new_doc_no),
    'doc_date', v_target_date,
    'vat_type', v_vat_type,
    'net_before_vat', v_net_before_vat,
    'vat_amount', v_vat_amount,
    'grand_total', v_grand_total,
    'rounding_difference', v_rounding,
    'net_received_amount', v_net_received
  );
END;
$function$;

DO $$
BEGIN
  PERFORM set_config('app.allow_direct_header_edit', 'true', true);

  UPDATE public.documents d
     SET vat_type = 'NONE'::public.vat_calculation_type,
         vat_rate = 0,
         tax_rate = 0,
         grand_total = s.alloc_net,
         sub_total = s.net_received,
         total_amount = s.net_received,
         net_before_vat = s.net_received,
         vat_amount = 0,
         tax_amount = 0,
         discount_amount = 0,
         shipping_fee = 0,
         shipping_method = NULL,
         shipping_vat_mode = 'NONE',
         net_received_amount = s.net_received,
         paid_amount = s.net_received,
         last_payment_date = COALESCE(d.last_payment_date, d.doc_date),
         updated_at = now()
    FROM (
      SELECT
        rec.id,
        ROUND(COALESCE(SUM(
          CASE
            WHEN inv.doc_type::TEXT IN ('CN', 'DEP_IN', 'DEP_OUT') THEN -COALESCE(da.allocated_amount, 0)
            ELSE COALESCE(da.allocated_amount, 0)
          END
        ), 0), 2) AS alloc_net,
        GREATEST(
          0,
          ROUND(
            ROUND(COALESCE(SUM(
              CASE
                WHEN inv.doc_type::TEXT IN ('CN', 'DEP_IN', 'DEP_OUT') THEN -COALESCE(da.allocated_amount, 0)
                ELSE COALESCE(da.allocated_amount, 0)
              END
            ), 0), 2)
            - COALESCE(rec.wht_amount, 0)
            - COALESCE(rec.platform_fee_amount, 0)
            + COALESCE(rec.rounding_difference, 0),
            2
          )
        ) AS net_received
      FROM public.documents rec
      JOIN public.document_allocations da ON da.receipt_doc_id = rec.id
      LEFT JOIN public.documents inv ON inv.id = da.invoice_doc_id
      WHERE rec.doc_type::TEXT = 'REC'
        AND COALESCE(rec.is_voided, false) = false
        AND UPPER(COALESCE(rec.status::TEXT, '')) NOT IN ('VOID', 'CANCELLED', 'DRAFT')
        AND NOT public.is_period_closed(rec.doc_date)
      GROUP BY rec.id, rec.wht_amount, rec.platform_fee_amount, rec.rounding_difference
    ) s
   WHERE d.id = s.id
     AND s.alloc_net > 0
     AND (
       d.grand_total IS DISTINCT FROM s.alloc_net
       OR d.net_received_amount IS DISTINCT FROM s.net_received
       OR d.sub_total IS DISTINCT FROM s.net_received
       OR COALESCE(d.paid_amount, 0) IS DISTINCT FROM s.net_received
     );
END $$;

COMMIT;
