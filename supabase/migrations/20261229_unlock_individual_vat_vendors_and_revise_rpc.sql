-- Phase rev186: unlock VAT-registered individual/shop suppliers and upgrade
-- Admin Revise / convert purchase tax-mode RPCs. Safe to re-run on Cloud SQL Editor.
-- Does not ALTER TABLE ... DISABLE TRIGGER USER.

CREATE OR REPLACE FUNCTION public.admin_revise_purchase_vat_mode(
  p_doc_no text,
  p_new_vat_mode text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_doc public.documents%ROWTYPE;
  v_vendor_tier text;
  v_vendor_tax_status text;
  v_normalized_mode text;
  v_target_vat_type public.vat_calculation_type;
  v_new_doc_type public.document_type;
  v_new_doc_no text;
  v_new_rate numeric(5,2);
  v_new_tier varchar(30);
  v_new_tax_status varchar(30);
  v_raw_lines_sum numeric := 0;
  v_origin_freight numeric := 0;
  v_freight_in_tax_base numeric := 0;
  v_freight_separate numeric := 0;
  v_new_sub_total numeric(15,2);
  v_new_pre_vat numeric(15,2);
  v_new_vat numeric(15,2);
  v_new_grand_total numeric(15,2);
  v_old_cost_divisor numeric := 1.00;
  v_new_cost_divisor numeric := 1.00;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'เฉพาะผู้บริหาร (Admin) เท่านั้นที่สามารถปรับปรุงประเภทภาษีของเอกสารที่ออกแล้วได้';
  END IF;

  IF upper(btrim(p_new_vat_mode)) IN ('INC_VAT', 'INCLUSIVE', 'INC') THEN
    v_normalized_mode := 'INC_VAT';
    v_target_vat_type := 'INCLUSIVE'::public.vat_calculation_type;
    v_new_rate := 7.00;
    v_new_cost_divisor := 1.07;
  ELSIF upper(btrim(p_new_vat_mode)) IN ('EXC_VAT', 'EXCLUSIVE', 'EXC') THEN
    v_normalized_mode := 'EXC_VAT';
    v_target_vat_type := 'EXCLUSIVE'::public.vat_calculation_type;
    v_new_rate := 7.00;
    v_new_cost_divisor := 1.00;
  ELSIF upper(btrim(p_new_vat_mode)) IN ('NONE', 'NO_VAT', 'NON_VAT', 'EXEMPT') THEN
    v_normalized_mode := 'NONE';
    v_target_vat_type := 'NONE'::public.vat_calculation_type;
    v_new_rate := 0.00;
    v_new_cost_divisor := 1.00;
  ELSE
    RAISE EXCEPTION 'ประเภทภาษีไม่ถูกต้อง: %', p_new_vat_mode;
  END IF;

  SELECT * INTO v_doc
  FROM public.documents d
  WHERE d.doc_no = btrim(p_doc_no)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ไม่พบเลขที่เอกสาร % ในระบบ', p_doc_no;
  END IF;

  IF v_doc.vat_type = 'INCLUSIVE'::public.vat_calculation_type THEN
    v_old_cost_divisor := 1.07;
  END IF;

  SELECT c.vendor_tax_tier, c.default_tax_invoice_status
  INTO v_vendor_tier, v_vendor_tax_status
  FROM public.contacts c
  WHERE c.id = v_doc.contact_id;

  SELECT COALESCE(SUM(COALESCE(di.line_total, 0)), 0)
  INTO v_raw_lines_sum
  FROM public.document_items di
  WHERE di.document_id = v_doc.id;

  IF v_raw_lines_sum = 0 THEN
    SELECT COALESCE(SUM(COALESCE(dd.line_total, 0)), 0)
    INTO v_raw_lines_sum
    FROM public.doc_details dd
    WHERE dd.doc_header_id = v_doc.id;
  END IF;

  v_origin_freight := COALESCE(v_doc.freight_cost, 0);
  IF COALESCE(v_doc.freight_tax_mode, 'INCLUDED_IN_TAX') = 'SEPARATE_NON_VAT' THEN
    v_freight_in_tax_base := 0;
    v_freight_separate := v_origin_freight;
  ELSE
    v_freight_in_tax_base := v_origin_freight;
    v_freight_separate := 0;
  END IF;

  IF v_raw_lines_sum = 0 THEN
    v_raw_lines_sum := GREATEST(0, COALESCE(v_doc.sub_total, 0) - v_origin_freight);
  END IF;

  v_new_sub_total := ROUND(v_raw_lines_sum + v_origin_freight, 2);

  IF v_normalized_mode = 'INC_VAT' THEN
    v_new_grand_total := ROUND(v_raw_lines_sum + v_freight_in_tax_base + v_freight_separate, 2);
    v_new_pre_vat     := ROUND((v_raw_lines_sum + v_freight_in_tax_base) / 1.07, 2);
    v_new_vat         := ROUND((v_raw_lines_sum + v_freight_in_tax_base) - v_new_pre_vat, 2);
  ELSIF v_normalized_mode = 'EXC_VAT' THEN
    v_new_pre_vat     := ROUND(v_raw_lines_sum + v_freight_in_tax_base, 2);
    v_new_vat         := ROUND(v_new_pre_vat * 0.07, 2);
    v_new_grand_total := ROUND(v_new_pre_vat + v_new_vat + v_freight_separate, 2);
  ELSE
    v_new_pre_vat     := ROUND(v_raw_lines_sum + v_freight_in_tax_base, 2);
    v_new_vat         := 0.00;
    v_new_grand_total := ROUND(v_raw_lines_sum + v_origin_freight, 2);
  END IF;

  v_new_doc_type := v_doc.doc_type;
  v_new_doc_no   := v_doc.doc_no;

  IF v_normalized_mode IN ('EXC_VAT', 'INC_VAT') THEN
    v_new_tier := 'CORP_VAT';
    IF v_doc.doc_type = 'AP_INV'::public.document_type THEN
      v_new_doc_type := 'AP_TAX'::public.document_type;
      IF v_doc.doc_no LIKE 'API-%' THEN
        v_new_doc_no := public.generate_document_no('APT', v_doc.doc_date);
      END IF;
    END IF;
    v_new_tax_status := CASE
      WHEN v_doc.tax_invoice_status IN ('TAX_READY', 'PENDING_TAX_INVOICE', 'CONSOLIDATED_CHILD')
        THEN v_doc.tax_invoice_status
      WHEN COALESCE(v_doc.reference_no, '') ILIKE 'ORNC%'
        THEN 'PENDING_TAX_INVOICE'
      WHEN v_vendor_tax_status IN ('TAX_READY', 'PENDING_TAX_INVOICE')
        THEN v_vendor_tax_status
      ELSE 'TAX_READY'
    END;
  ELSE
    v_new_tier := CASE
      WHEN v_vendor_tier = 'INDIVIDUAL_ID_1_2' THEN 'RECEIPT_1_2'
      WHEN v_vendor_tier = 'INTERNAL_NO_ID_1_3' THEN 'INTERNAL_1_3'
      ELSE COALESCE(NULLIF(v_doc.accounting_tax_tier, ''), 'CORP_VAT')
    END;
    IF v_doc.doc_type = 'AP_TAX'::public.document_type THEN
      v_new_doc_type := 'AP_INV'::public.document_type;
      IF v_doc.doc_no LIKE 'APT-%' THEN
        v_new_doc_no := public.generate_document_no('API', v_doc.doc_date);
      END IF;
    END IF;
    v_new_tax_status := 'NONE';
  END IF;

  PERFORM set_config('app.in_doc_mirror_sync', '1', true);

  UPDATE public.documents
  SET
    doc_no = v_new_doc_no,
    doc_type = v_new_doc_type,
    vat_type = v_target_vat_type,
    vat_rate = v_new_rate,
    tax_rate = v_new_rate,
    sub_total = v_new_sub_total,
    net_before_vat = v_new_pre_vat,
    pre_vat_amount = v_new_pre_vat,
    total_amount = CASE WHEN v_normalized_mode = 'INC_VAT' THEN v_new_grand_total ELSE v_new_pre_vat END,
    vat_amount = v_new_vat,
    tax_amount = v_new_vat,
    grand_total = v_new_grand_total,
    billing_note_eligible_amount = v_new_grand_total,
    accounting_tax_tier = v_new_tier,
    tax_invoice_status = v_new_tax_status,
    tax_invoice_no = CASE WHEN v_normalized_mode = 'NONE' THEN NULL ELSE tax_invoice_no END,
    tax_invoice_date = CASE WHEN v_normalized_mode = 'NONE' THEN NULL ELSE tax_invoice_date END,
    tax_reported_base = CASE WHEN v_normalized_mode = 'NONE' THEN NULL ELSE tax_reported_base END,
    tax_reported_vat = CASE WHEN v_normalized_mode = 'NONE' THEN NULL ELSE tax_reported_vat END,
    updated_at = now()
  WHERE id = v_doc.id;

  UPDATE public.doc_headers
  SET
    doc_no = CASE WHEN doc_no = v_doc.doc_no THEN v_new_doc_no ELSE doc_no END,
    doc_type = v_new_doc_type::text,
    sub_total = v_new_sub_total,
    tax_rate = v_new_rate,
    tax_amount = v_new_vat,
    grand_total = v_new_grand_total
  WHERE id = v_doc.id;

  UPDATE public.billing_note_items
  SET billed_amount = v_new_grand_total
  WHERE invoice_id = v_doc.id;

  IF v_old_cost_divisor <> v_new_cost_divisor THEN
    UPDATE public.document_items
    SET unit_cost_price = ROUND((unit_cost_price * v_old_cost_divisor / v_new_cost_divisor)::numeric, 4)
    WHERE document_id = v_doc.id;

    UPDATE public.doc_details
    SET unit_cost_price = ROUND((unit_cost_price * v_old_cost_divisor / v_new_cost_divisor)::numeric, 4)
    WHERE doc_header_id = v_doc.id;

    UPDATE public.inventory_ledger
    SET unit_cost = ROUND((unit_cost * v_old_cost_divisor / v_new_cost_divisor)::numeric, 4)
    WHERE document_id = v_doc.id OR doc_header_id = v_doc.id;
  END IF;

  PERFORM set_config('app.in_doc_mirror_sync', '0', true);

  RETURN jsonb_build_object(
    'doc_no', v_new_doc_no,
    'old_doc_no', v_doc.doc_no,
    'new_doc_no', v_new_doc_no,
    'new_doc_type', v_new_doc_type::text,
    'old_vat_mode', v_doc.vat_type::text,
    'new_vat_mode', v_target_vat_type::text,
    'new_sub_total_before_vat', v_new_pre_vat,
    'new_vat_amount', v_new_vat,
    'new_grand_total', v_new_grand_total
  );
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('app.in_doc_mirror_sync', '0', true);
  RAISE;
END;
$$;

CREATE OR REPLACE FUNCTION public.convert_purchase_bill_tax_mode(
  p_document_id uuid,
  p_target_tier character varying
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_doc public.documents%ROWTYPE;
  v_raw_lines_sum NUMERIC(15,2);
  v_new_doc_type public.document_type;
  v_new_doc_no VARCHAR(50);
  v_new_sub_total NUMERIC(15,2);
  v_new_pre_vat NUMERIC(15,2);
  v_new_tax_rate NUMERIC(5,2);
  v_new_tax_amt NUMERIC(15,2);
  v_new_grand_total NUMERIC(15,2);
  v_old_cost_divisor NUMERIC := 1.00;
  v_new_cost_divisor NUMERIC := 1.00;
BEGIN
  SELECT * INTO v_doc FROM public.documents WHERE id = p_document_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ไม่พบเอกสารที่ต้องการปรับสถานะภาษี';
  END IF;

  IF v_doc.vat_type = 'INCLUSIVE'::public.vat_calculation_type THEN
    v_old_cost_divisor := 1.07;
  END IF;

  SELECT COALESCE(SUM(COALESCE(di.line_total, 0)), 0)
  INTO v_raw_lines_sum
  FROM public.document_items di
  WHERE di.document_id = v_doc.id;

  IF v_raw_lines_sum = 0 THEN
    v_raw_lines_sum := CASE
      WHEN v_doc.vat_type = 'INCLUSIVE'::public.vat_calculation_type AND COALESCE(v_doc.vat_rate, 0) > 0
        THEN ROUND(COALESCE(v_doc.net_before_vat, v_doc.grand_total / 1.07), 2)
      ELSE COALESCE(NULLIF(v_doc.net_before_vat, 0), v_doc.sub_total, v_doc.grand_total)
    END;
  END IF;

  v_new_doc_no := v_doc.doc_no;
  v_new_doc_type := v_doc.doc_type;

  PERFORM set_config('app.in_doc_mirror_sync', '1', true);

  IF p_target_tier IN ('RECEIPT_1_2', 'INTERNAL_1_3') THEN
    v_new_pre_vat := ROUND(v_raw_lines_sum, 2);
    v_new_sub_total := ROUND(v_raw_lines_sum + COALESCE(v_doc.freight_cost, 0), 2);
    v_new_tax_rate := 0;
    v_new_tax_amt := 0;
    v_new_grand_total := v_new_sub_total;
    v_new_cost_divisor := 1.00;
    IF v_doc.doc_type = 'AP_TAX'::public.document_type THEN
      v_new_doc_type := 'AP_INV'::public.document_type;
      IF v_doc.doc_no LIKE 'APT-%' THEN
        v_new_doc_no := public.generate_document_no('API', v_doc.doc_date);
      END IF;
    END IF;

    UPDATE public.documents
    SET
      doc_no = v_new_doc_no,
      doc_type = v_new_doc_type,
      vat_type = 'NONE'::public.vat_calculation_type,
      vat_rate = 0,
      tax_rate = 0,
      sub_total = v_new_sub_total,
      net_before_vat = v_new_pre_vat,
      pre_vat_amount = v_new_pre_vat,
      vat_amount = 0,
      tax_amount = 0,
      grand_total = v_new_grand_total,
      total_amount = v_new_grand_total,
      billing_note_eligible_amount = v_new_grand_total,
      accounting_tax_tier = p_target_tier,
      tax_invoice_status = 'NONE',
      tax_invoice_no = NULL,
      tax_invoice_date = NULL,
      tax_reported_base = NULL,
      tax_reported_vat = NULL,
      updated_at = now()
    WHERE id = p_document_id;
  ELSE
    v_new_pre_vat := ROUND(v_raw_lines_sum + CASE WHEN COALESCE(v_doc.freight_tax_mode, 'INCLUDED_IN_TAX') = 'SEPARATE_NON_VAT' THEN 0 ELSE COALESCE(v_doc.freight_cost, 0) END, 2);
    v_new_sub_total := ROUND(v_raw_lines_sum + COALESCE(v_doc.freight_cost, 0), 2);
    v_new_tax_rate := 7;
    v_new_tax_amt := ROUND(v_new_pre_vat * 0.07, 2);
    v_new_grand_total := ROUND(v_new_sub_total + v_new_tax_amt, 2);
    v_new_cost_divisor := 1.00;
    IF v_doc.doc_type = 'AP_INV'::public.document_type THEN
      v_new_doc_type := 'AP_TAX'::public.document_type;
      IF v_doc.doc_no LIKE 'API-%' THEN
        v_new_doc_no := public.generate_document_no('APT', v_doc.doc_date);
      END IF;
    END IF;

    UPDATE public.documents
    SET
      doc_no = v_new_doc_no,
      doc_type = v_new_doc_type,
      vat_type = 'EXCLUSIVE'::public.vat_calculation_type,
      vat_rate = 7,
      tax_rate = 7,
      sub_total = v_new_sub_total,
      net_before_vat = v_new_pre_vat,
      pre_vat_amount = v_new_pre_vat,
      vat_amount = v_new_tax_amt,
      tax_amount = v_new_tax_amt,
      grand_total = v_new_grand_total,
      total_amount = v_new_pre_vat,
      billing_note_eligible_amount = v_new_grand_total,
      accounting_tax_tier = 'CORP_VAT',
      tax_invoice_status = CASE
        WHEN COALESCE(reference_no, '') ILIKE 'ORNC%' THEN 'PENDING_TAX_INVOICE'
        WHEN tax_invoice_status IN ('TAX_READY', 'PENDING_TAX_INVOICE', 'CONSOLIDATED_CHILD') THEN tax_invoice_status
        ELSE 'TAX_READY'
      END,
      updated_at = now()
    WHERE id = p_document_id;
  END IF;

  UPDATE public.doc_headers
  SET
    doc_no = CASE WHEN doc_no = v_doc.doc_no THEN v_new_doc_no ELSE doc_no END,
    doc_type = v_new_doc_type::text,
    sub_total = v_new_sub_total,
    tax_rate = v_new_tax_rate,
    tax_amount = v_new_tax_amt,
    grand_total = v_new_grand_total
  WHERE id = p_document_id;

  UPDATE public.billing_note_items
  SET billed_amount = v_new_grand_total
  WHERE invoice_id = p_document_id;

  IF v_old_cost_divisor <> v_new_cost_divisor THEN
    UPDATE public.document_items
    SET unit_cost_price = ROUND((unit_cost_price * v_old_cost_divisor / v_new_cost_divisor)::numeric, 4)
    WHERE document_id = v_doc.id;

    UPDATE public.doc_details
    SET unit_cost_price = ROUND((unit_cost_price * v_old_cost_divisor / v_new_cost_divisor)::numeric, 4)
    WHERE doc_header_id = v_doc.id;

    UPDATE public.inventory_ledger
    SET unit_cost = ROUND((unit_cost * v_old_cost_divisor / v_new_cost_divisor)::numeric, 4)
    WHERE document_id = v_doc.id OR doc_header_id = v_doc.id;
  END IF;

  PERFORM set_config('app.in_doc_mirror_sync', '0', true);

  RETURN jsonb_build_object(
    'success', true,
    'document_id', p_document_id,
    'doc_no', v_new_doc_no,
    'old_doc_no', v_doc.doc_no,
    'new_doc_no', v_new_doc_no,
    'accounting_tax_tier', p_target_tier,
    'new_grand_total', v_new_grand_total
  );
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('app.in_doc_mirror_sync', '0', true);
  RAISE;
END;
$$;
