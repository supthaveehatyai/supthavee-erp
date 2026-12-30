-- =============================================================================
-- rev195 — Official AR Receipt Date Dialog, Allocation External Ref Guard
-- Replaces public.issue_receipt_for_tax_invoice so REC issuance uses real
-- document_items columns, WHT net cash, and Bangkok receipt dates.
-- Also repairs stale net_received_amount on open-period sales docs with WHT.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.issue_receipt_for_tax_invoice(
  p_source_doc_id uuid,
  p_receipt_date date DEFAULT CURRENT_DATE
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_src RECORD;
  v_existing_rec RECORD;
  v_rec_date DATE;
  v_yymm TEXT;
  v_prefix TEXT;
  v_seq INT;
  v_new_doc_no TEXT;
  v_new_doc_id UUID;
  v_settled_grand NUMERIC(15, 2);
  v_wht_amount NUMERIC(15, 2);
  v_rounding_diff NUMERIC(15, 2);
  v_net_cash NUMERIC(15, 2);
  v_slip_url TEXT;
BEGIN
  PERFORM set_config('app.allow_direct_header_edit', 'true', true);
  PERFORM set_config('app.allow_tax_resequence', 'true', true);

  SELECT *
    INTO v_src
  FROM public.documents
  WHERE id = p_source_doc_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ไม่พบเอกสารต้นทางที่ต้องการออกใบเสร็จรับเงิน (%)', p_source_doc_id;
  END IF;

  IF COALESCE(v_src.is_voided, false) = true
     OR UPPER(COALESCE(v_src.status::TEXT, '')) IN ('VOID', 'CANCELLED', 'DRAFT') THEN
    RAISE EXCEPTION 'ไม่สามารถออกใบเสร็จรับเงินจากเอกสารร่างหรือเอกสารที่ยกเลิกแล้วได้ (%)', v_src.doc_no;
  END IF;

  IF v_src.doc_type::TEXT NOT IN ('TAX_INV', 'INV_DO', 'SO') THEN
    RAISE EXCEPTION 'สามารถออกใบเสร็จรับเงิน (REC) ตามหลังได้เฉพาะใบกำกับภาษี/ใบส่งของ (TAX_INV), ใบแจ้งหนี้ (INV_DO) หรือใบสั่งขาย (SO) เท่านั้น';
  END IF;

  SELECT d.id, d.doc_no, d.doc_date
    INTO v_existing_rec
  FROM public.documents d
  WHERE d.doc_type::TEXT = 'REC'
    AND UPPER(COALESCE(d.status::TEXT, '')) NOT IN ('VOID', 'CANCELLED')
    AND COALESCE(d.is_voided, false) = false
    AND (
      d.ref_document_id = p_source_doc_id
      OR d.ref_doc_id = p_source_doc_id
      OR EXISTS (
        SELECT 1
        FROM public.document_allocations da
        WHERE da.receipt_doc_id = d.id
          AND da.invoice_doc_id = p_source_doc_id
      )
    )
  ORDER BY d.created_at DESC
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'id', v_existing_rec.id,
      'doc_no', v_existing_rec.doc_no,
      'doc_date', v_existing_rec.doc_date,
      'source_doc_no', v_src.doc_no,
      'already_existed', true
    );
  END IF;

  v_rec_date := COALESCE(
    p_receipt_date,
    v_src.last_payment_date,
    (now() AT TIME ZONE 'Asia/Bangkok')::DATE
  );

  IF public.is_period_closed(v_rec_date) THEN
    RAISE EXCEPTION 'งวดบัญชีของวันที่ % ปิดแล้ว กรุณาเลือกวันที่ใบเสร็จรับเงินในงวดที่เปิดอยู่', v_rec_date;
  END IF;

  v_new_doc_no := public.generate_document_no('REC', v_rec_date);
  IF v_new_doc_no IS NULL OR BTRIM(v_new_doc_no) = '' THEN
    v_yymm := TO_CHAR(v_rec_date, 'YYMM');
    v_prefix := 'REC-' || v_yymm || '-';
    SELECT COALESCE(
      MAX(
        NULLIF(
          REGEXP_REPLACE(SUBSTRING(doc_no FROM LENGTH(v_prefix) + 1), '[^0-9]', '', 'g'),
          ''
        )::INT
      ),
      0
    ) + 1
      INTO v_seq
    FROM public.documents
    WHERE doc_no LIKE v_prefix || '%';
    v_new_doc_no := 'REC-' || TO_CHAR(v_rec_date, 'YYMM') || '-' || LPAD(v_seq::TEXT, 4, '0');
  END IF;

  v_settled_grand := GREATEST(
    0,
    ROUND(
      COALESCE(v_src.grand_total, 0)
      - CASE WHEN v_src.doc_type::TEXT = 'SO' THEN COALESCE(v_src.deposit_deducted, 0) ELSE 0 END,
      2
    )
  );
  v_wht_amount := ROUND(COALESCE(v_src.wht_amount, 0), 2);
  v_rounding_diff := ROUND(COALESCE(v_src.rounding_difference, 0), 2);
  v_net_cash := GREATEST(0, ROUND(v_settled_grand - v_wht_amount + v_rounding_diff, 2));
  v_slip_url := COALESCE(
    NULLIF(BTRIM(v_src.original_receipt_url), ''),
    NULLIF(BTRIM(v_src.attachment_url), ''),
    NULLIF(BTRIM(v_src.attached_file_url), '')
  );

  INSERT INTO public.documents (
    doc_no,
    doc_type,
    status,
    doc_date,
    last_payment_date,
    contact_id,
    contact_person_id,
    sales_channel,
    vat_type,
    vat_rate,
    tax_rate,
    sub_total,
    total_amount,
    discount_amount,
    net_before_vat,
    vat_amount,
    tax_amount,
    grand_total,
    rounding_difference,
    wht_rate,
    wht_amount,
    net_received_amount,
    wht_attachment_url,
    wht_status,
    paid_amount,
    payment_status,
    payment_channel,
    bank_account_id,
    receiving_bank_label,
    is_swept_to_company,
    reference_no,
    handwritten_doc_ref,
    original_receipt_url,
    attachment_url,
    attached_file_url,
    ref_document_id,
    ref_doc_id,
    notes,
    remark
  )
  VALUES (
    v_new_doc_no,
    'REC'::public.document_type,
    'ISSUED'::public.document_status,
    v_rec_date,
    COALESCE(v_src.last_payment_date, v_rec_date),
    v_src.contact_id,
    v_src.contact_person_id,
    v_src.sales_channel,
    'NONE'::public.vat_calculation_type,
    0,
    0,
    v_net_cash,
    v_net_cash,
    0,
    v_net_cash,
    0,
    0,
    v_settled_grand,
    v_rounding_diff,
    COALESCE(v_src.wht_rate, 0),
    v_wht_amount,
    v_net_cash,
    v_src.wht_attachment_url,
    COALESCE(v_src.wht_status, 'NONE'),
    v_net_cash,
    'PAID',
    COALESCE(v_src.payment_channel, 'COMPANY_BANK'),
    v_src.bank_account_id,
    v_src.receiving_bank_label,
    COALESCE(v_src.is_swept_to_company, true),
    v_src.reference_no,
    v_src.handwritten_doc_ref,
    v_slip_url,
    v_slip_url,
    v_slip_url,
    v_src.id,
    v_src.id,
    v_src.notes,
    v_src.remark
  )
  RETURNING id INTO v_new_doc_id;

  INSERT INTO public.document_allocations (
    receipt_doc_id,
    invoice_doc_id,
    allocated_amount,
    wht_amount,
    adjustment_amount,
    adjustment_reason
  )
  VALUES (
    v_new_doc_id,
    v_src.id,
    v_settled_grand,
    v_wht_amount,
    v_rounding_diff,
    CASE WHEN v_rounding_diff <> 0 THEN 'ROUNDING_DIFF' ELSE NULL END
  );

  WITH item_map AS (
    SELECT di.*, gen_random_uuid() AS new_item_id
    FROM public.document_items di
    WHERE di.document_id = v_src.id
  )
  INSERT INTO public.document_items (
    id,
    document_id,
    product_id,
    description,
    qty,
    uom_used,
    unit_price,
    unit_cost_price,
    unit_cost_ex_vat,
    discount_text,
    discount_amount,
    line_total,
    sort_order,
    mockup_image_url,
    is_service_item,
    bundle_kit_id,
    parent_item_id,
    is_bundle_header,
    is_bundle_component,
    material_id,
    item_nature,
    material_category_code,
    skip_stock_ledger
  )
  SELECT
    m.new_item_id,
    v_new_doc_id,
    m.product_id,
    m.description,
    m.qty,
    m.uom_used,
    m.unit_price,
    COALESCE(m.unit_cost_price, 0),
    m.unit_cost_ex_vat,
    m.discount_text,
    COALESCE(m.discount_amount, 0),
    COALESCE(m.line_total, 0),
    COALESCE(m.sort_order, 0),
    m.mockup_image_url,
    COALESCE(m.is_service_item, false),
    m.bundle_kit_id,
    pm.new_item_id,
    COALESCE(m.is_bundle_header, false),
    COALESCE(m.is_bundle_component, false),
    m.material_id,
    COALESCE(m.item_nature, 'STOCK_ITEM'),
    m.material_category_code,
    true
  FROM item_map m
  LEFT JOIN item_map pm ON pm.id = m.parent_item_id
  ORDER BY COALESCE(m.is_bundle_component, false) ASC, COALESCE(m.sort_order, 0) ASC, m.created_at ASC;

  IF UPPER(COALESCE(v_src.payment_status, '')) <> 'PAID'
     AND NOT public.is_period_closed(v_src.doc_date) THEN
    UPDATE public.documents
       SET payment_status = 'PAID',
           paid_amount = v_settled_grand,
           last_payment_date = COALESCE(last_payment_date, v_rec_date),
           updated_at = now()
     WHERE id = v_src.id;
  END IF;

  RETURN jsonb_build_object(
    'id', v_new_doc_id,
    'doc_no', v_new_doc_no,
    'doc_date', v_rec_date,
    'source_doc_no', v_src.doc_no,
    'already_existed', false
  );
END;
$$;

DO $$
BEGIN
  PERFORM set_config('app.allow_direct_header_edit', 'true', true);

  UPDATE public.documents d
     SET net_received_amount = GREATEST(
           0,
           ROUND(
             COALESCE(d.grand_total, 0)
             - CASE WHEN d.doc_type::TEXT = 'SO' THEN COALESCE(d.deposit_deducted, 0) ELSE 0 END
             - COALESCE(d.wht_amount, 0)
             + COALESCE(d.rounding_difference, 0),
             2
           )
         ),
         updated_at = now()
   WHERE d.doc_type::TEXT IN ('SO', 'INV_DO', 'TAX_INV', 'CS_TAX', 'ABB', 'REC')
     AND COALESCE(d.is_voided, false) = false
     AND UPPER(COALESCE(d.status::TEXT, '')) NOT IN ('VOID', 'CANCELLED', 'DRAFT')
     AND COALESCE(d.wht_amount, 0) > 0
     AND NOT public.is_period_closed(d.doc_date)
     AND d.net_received_amount IS DISTINCT FROM GREATEST(
           0,
           ROUND(
             COALESCE(d.grand_total, 0)
             - CASE WHEN d.doc_type::TEXT = 'SO' THEN COALESCE(d.deposit_deducted, 0) ELSE 0 END
             - COALESCE(d.wht_amount, 0)
             + COALESCE(d.rounding_difference, 0),
             2
           )
         );
END $$;

COMMIT;
