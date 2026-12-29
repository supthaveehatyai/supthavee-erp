-- Phase rev185: Purchase Credit Note (AP_CN) support for Billing Note (BR)
-- and AP payment knock-off. Safe to re-run on Supabase Cloud SQL Editor.

-- 1) Allow all 29 public.document_type values on public.doc_headers.
ALTER TABLE public.doc_headers
  DROP CONSTRAINT IF EXISTS doc_headers_doc_type_check;

ALTER TABLE public.doc_headers
  ADD CONSTRAINT doc_headers_doc_type_check
  CHECK (
    (doc_type)::text = ANY (
      ARRAY[
        'QT'::text,
        'PO'::text,
        'ABB'::text,
        'DEP'::text,
        'INV_DO'::text,
        'REC'::text,
        'TAX_INV'::text,
        'INT_REC'::text,
        'SO'::text,
        'CS_TAX'::text,
        'DEP_IN'::text,
        'CN'::text,
        'AP_TAX'::text,
        'AP_INV'::text,
        'AP_CASH'::text,
        'DEP_OUT'::text,
        'PAY'::text,
        'REFUND'::text,
        'WRITE_OFF'::text,
        'AR_REFUND'::text,
        'AP_REFUND'::text,
        'AR_WRITEOFF'::text,
        'AP_WRITEOFF'::text,
        'TB'::text,
        'STK_OB'::text,
        'STK_ADJ'::text,
        'BR'::text,
        'BN'::text,
        'AP_CN'::text
      ]
    )
  );

-- 2) Backfill missing non-voided AP_CN mirrors (doc_headers.id = documents.id).
SELECT set_config('app.in_doc_mirror_sync', '1', true);

INSERT INTO public.doc_headers (
  id,
  created_at,
  doc_no,
  doc_type,
  doc_date,
  due_date,
  contact_id,
  sub_total,
  discount_amount,
  tax_rate,
  tax_amount,
  wht_rate,
  wht_amount,
  grand_total,
  deposit_deducted,
  payment_status,
  reference_no
)
SELECT
  d.id,
  d.created_at,
  d.doc_no,
  d.doc_type::text,
  d.doc_date,
  d.due_date,
  d.contact_id,
  d.sub_total,
  COALESCE(d.discount_amount, 0.00),
  COALESCE(d.tax_rate, 0.00),
  COALESCE(d.vat_amount, d.tax_amount, 0.00),
  COALESCE(d.wht_rate, 0.00),
  COALESCE(d.wht_amount, 0.00),
  d.grand_total,
  COALESCE(d.deposit_deducted, 0.00),
  COALESCE(d.payment_status, 'UNPAID'),
  d.reference_no
FROM public.documents d
WHERE d.doc_type = 'AP_CN'::public.document_type
  AND COALESCE(d.is_voided, false) = false
  AND COALESCE(d.status::text, '') <> 'VOID'
  AND d.contact_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public.doc_headers h
    WHERE h.id = d.id
       OR (
         h.contact_id = d.contact_id
         AND h.doc_no = d.doc_no
         AND h.doc_type = d.doc_type::text
       )
  )
ON CONFLICT (id) DO NOTHING;

SELECT set_config('app.in_doc_mirror_sync', '0', true);

-- 3) Unbilled AP vendor queue includes AP_CN as a negative outstanding amount.
CREATE OR REPLACE FUNCTION public.get_unbilled_ap_vendor_queue()
RETURNS TABLE (
  contact_id uuid,
  company_name character varying,
  contact_name character varying,
  unbilled_count bigint,
  invoice_count bigint,
  total_unbilled_amount numeric,
  total_outstanding numeric
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH candidate_docs AS (
    SELECT
      d.id,
      d.contact_id,
      c.company_name,
      CASE
        WHEN d.doc_type = 'AP_CN'::public.document_type
          THEN -ROUND(GREATEST(0.00, ABS(d.grand_total) - ABS(COALESCE(d.paid_amount, 0.00))), 2)
        ELSE ROUND(GREATEST(0.00, d.grand_total - COALESCE(d.paid_amount, 0.00)), 2)
      END AS signed_open
    FROM public.documents d
    JOIN public.contacts c ON c.id = d.contact_id
    WHERE d.doc_type IN (
        'AP_TAX'::public.document_type,
        'AP_INV'::public.document_type,
        'AP_CN'::public.document_type
      )
      AND d.status = 'ISSUED'::public.document_status
      AND COALESCE(d.is_voided, false) = false
      AND UPPER(COALESCE(d.payment_status, '')) NOT IN ('PAID')
      AND ROUND(ABS(d.grand_total) - ABS(COALESCE(d.paid_amount, 0.00)), 2) > 0.02
      AND NOT EXISTS (
        SELECT 1
        FROM public.billing_note_items bni
        JOIN public.doc_headers bn ON bn.id = bni.billing_note_id
        LEFT JOIN public.doc_headers inv_dh ON inv_dh.id = bni.invoice_id
        WHERE bn.doc_type IN ('BN', 'BR')
          AND UPPER(COALESCE(bn.payment_status, 'PENDING')) IN ('PENDING', 'UNPAID', 'PARTIAL')
          AND (
            bni.invoice_id = d.id
            OR (
              inv_dh.contact_id = d.contact_id
              AND inv_dh.doc_no = d.doc_no
              AND inv_dh.doc_type = d.doc_type::text
            )
          )
      )
  )
  SELECT
    cd.contact_id,
    cd.company_name,
    cd.company_name AS contact_name,
    COUNT(cd.id) AS unbilled_count,
    COUNT(cd.id) AS invoice_count,
    ROUND(SUM(cd.signed_open), 2) AS total_unbilled_amount,
    ROUND(SUM(cd.signed_open), 2) AS total_outstanding
  FROM candidate_docs cd
  GROUP BY cd.contact_id, cd.company_name
  HAVING ABS(ROUND(SUM(cd.signed_open), 2)) > 0.02
  ORDER BY ROUND(SUM(cd.signed_open), 2) DESC, cd.company_name ASC;
$$;

-- 4) Period summary includes AP_CN with negative outstanding_amount.
CREATE OR REPLACE FUNCTION public.get_unbilled_ap_summary_by_period(
  p_from_date date,
  p_to_date date,
  p_contact_id uuid
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH open_bills AS (
    SELECT
      COALESCE(dh_match.id, d.id) AS id,
      d.id AS document_id,
      d.contact_id,
      c.company_name,
      COALESCE(NULLIF(c.default_credit_days, 0), NULLIF(c.credit_days, 0), 30) AS credit_days,
      d.doc_no,
      d.doc_type::text AS doc_type,
      d.doc_date,
      d.due_date,
      d.reference_no,
      COALESCE(d.tax_invoice_no, d.reference_no) AS tax_invoice_no,
      CASE
        WHEN d.doc_type = 'AP_CN'::public.document_type
          THEN -ROUND(GREATEST(0.00, ABS(d.grand_total) - ABS(COALESCE(d.paid_amount, 0.00))), 2)
        ELSE ROUND(GREATEST(0.00, d.grand_total - COALESCE(d.paid_amount, 0.00)), 2)
      END AS outstanding_amount
    FROM public.documents d
    JOIN public.contacts c ON c.id = d.contact_id
    LEFT JOIN LATERAL (
      SELECT dh.id
      FROM public.doc_headers dh
      WHERE dh.contact_id = d.contact_id
        AND dh.doc_no = d.doc_no
        AND dh.doc_type = d.doc_type::text
      ORDER BY (dh.id = d.id) DESC
      LIMIT 1
    ) dh_match ON true
    WHERE d.doc_type IN (
        'AP_TAX'::public.document_type,
        'AP_INV'::public.document_type,
        'AP_CN'::public.document_type
      )
      AND d.status = 'ISSUED'::public.document_status
      AND COALESCE(d.is_voided, false) = false
      AND UPPER(COALESCE(d.payment_status, '')) NOT IN ('PAID')
      AND ROUND(ABS(d.grand_total) - ABS(COALESCE(d.paid_amount, 0.00)), 2) > 0.02
      AND (p_contact_id IS NULL OR d.contact_id = p_contact_id)
      AND (p_from_date IS NULL OR d.doc_date >= p_from_date)
      AND (p_to_date IS NULL OR d.doc_date <= p_to_date)
      AND NOT EXISTS (
        SELECT 1
        FROM public.billing_note_items bi
        JOIN public.doc_headers bn ON bn.id = bi.billing_note_id
        LEFT JOIN public.doc_headers inv_dh ON inv_dh.id = bi.invoice_id
        WHERE bn.doc_type IN ('BN', 'BR')
          AND UPPER(COALESCE(bn.payment_status, 'PENDING')) IN ('PENDING', 'UNPAID', 'PARTIAL')
          AND (
            bi.invoice_id = d.id
            OR (
              inv_dh.contact_id = d.contact_id
              AND inv_dh.doc_no = d.doc_no
              AND inv_dh.doc_type = d.doc_type::text
            )
          )
      )
  )
  SELECT COALESCE(jsonb_agg(vendor ORDER BY (vendor->>'total_outstanding')::numeric DESC), '[]'::jsonb)
  FROM (
    SELECT jsonb_build_object(
      'contact_id', contact_id,
      'contact_name', company_name,
      'company_name', company_name,
      'credit_days', credit_days,
      'invoice_count', COUNT(*),
      'first_doc_date', MIN(doc_date),
      'earliest_doc_date', MIN(doc_date),
      'last_doc_date', MAX(doc_date),
      'latest_doc_date', MAX(doc_date),
      'total_outstanding', ROUND(SUM(outstanding_amount), 2),
      'total_outstanding_amount', ROUND(SUM(outstanding_amount), 2),
      'invoices', jsonb_agg(
        jsonb_build_object(
          'id', id,
          'document_id', document_id,
          'doc_no', doc_no,
          'doc_type', doc_type,
          'doc_date', doc_date,
          'due_date', due_date,
          'reference_no', reference_no,
          'tax_invoice_no', tax_invoice_no,
          'outstanding_amount', outstanding_amount
        ) ORDER BY doc_date ASC, doc_no ASC
      )
    ) AS vendor
    FROM open_bills
    GROUP BY contact_id, company_name, credit_days
    HAVING ABS(ROUND(SUM(outstanding_amount), 2)) > 0.02
  ) grouped;
$$;

-- 5) Billing note edit writes AP_CN / CN billed_amount as a negative open balance.
CREATE OR REPLACE FUNCTION public.update_billing_note_transaction(
  p_billing_note_id uuid,
  p_doc_date date,
  p_due_date date,
  p_notes text,
  p_invoice_ids uuid[],
  p_auto_renumber_if_month_changed boolean,
  p_actor_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_bn RECORD;
  v_new_doc_no VARCHAR;
  v_target_yymm TEXT;
  v_current_yymm TEXT;
  v_prefix TEXT;
  v_max_seq INT;
  v_new_total NUMERIC(14,2) := 0.00;
BEGIN
  SELECT id, doc_no, doc_type, doc_date, due_date, grand_total, payment_status, contact_id
  INTO v_bn
  FROM public.doc_headers
  WHERE id = p_billing_note_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ไม่พบเอกสารใบวางบิลที่ต้องการแก้ไข';
  END IF;

  IF UPPER(COALESCE(v_bn.payment_status, '')) = 'PAID' THEN
    RAISE EXCEPTION 'ไม่สามารถแก้ไขใบวางบิล % ได้ เนื่องจากรับ/จ่ายชำระเงินแล้ว', v_bn.doc_no;
  END IF;

  IF p_doc_date IS NULL OR p_due_date IS NULL THEN
    RAISE EXCEPTION 'กรุณาระบุวันที่เอกสารและวันครบกำหนดให้ครบถ้วน';
  END IF;

  IF p_due_date < p_doc_date THEN
    RAISE EXCEPTION 'วันครบกำหนดชำระ (%) ต้องไม่ย้อนหลังกว่าวันที่เอกสารวางบิล (%)', p_due_date, p_doc_date;
  END IF;

  v_new_doc_no := v_bn.doc_no;
  v_prefix := split_part(v_bn.doc_no, '-', 1);
  v_current_yymm := split_part(v_bn.doc_no, '-', 2);
  v_target_yymm := to_char(p_doc_date, 'YYMM');

  IF p_auto_renumber_if_month_changed AND v_target_yymm <> v_current_yymm AND v_prefix IN ('BR', 'BN', 'TB') THEN
    SELECT COALESCE(MAX(NULLIF(regexp_replace(split_part(doc_no, '-', 3), '[^0-9]', '', 'g'), '')::INT), 0)
    INTO v_max_seq
    FROM public.doc_headers
    WHERE doc_no LIKE v_prefix || '-' || v_target_yymm || '-%';

    v_new_doc_no := v_prefix || '-' || v_target_yymm || '-' || LPAD((v_max_seq + 1)::TEXT, 4, '0');
  END IF;

  IF p_invoice_ids IS NOT NULL AND array_length(p_invoice_ids, 1) > 0 THEN
    PERFORM set_config('app.in_doc_mirror_sync', '1', true);
    INSERT INTO public.doc_headers (
      id, created_at, doc_no, doc_type, doc_date, due_date, contact_id,
      sub_total, discount_amount, tax_rate, tax_amount, wht_rate, wht_amount,
      grand_total, deposit_deducted, payment_status
    )
    SELECT
      d.id, d.created_at, d.doc_no, d.doc_type::TEXT, d.doc_date, d.due_date, d.contact_id,
      d.sub_total, COALESCE(d.discount_amount, 0.00), COALESCE(d.tax_rate, 0.00),
      COALESCE(d.vat_amount, d.tax_amount, 0.00), COALESCE(d.wht_rate, 0.00), COALESCE(d.wht_amount, 0.00),
      d.grand_total, COALESCE(d.deposit_deducted, 0.00), COALESCE(d.payment_status, 'UNPAID')
    FROM public.documents d
    WHERE d.id = ANY(p_invoice_ids)
      AND d.contact_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.doc_headers dh
        WHERE dh.id = d.id
           OR (dh.contact_id = d.contact_id AND dh.doc_no = d.doc_no AND dh.doc_type = d.doc_type::TEXT)
      )
    ON CONFLICT (id) DO NOTHING;
    PERFORM set_config('app.in_doc_mirror_sync', '0', true);

    DELETE FROM public.billing_note_items
    WHERE billing_note_id = p_billing_note_id;

    INSERT INTO public.billing_note_items (billing_note_id, invoice_id, billed_amount)
    SELECT
      p_billing_note_id,
      resolved.header_id,
      CASE
        WHEN resolved.doc_type IN ('AP_CN', 'CN')
          THEN -ROUND(GREATEST(0.00, ABS(resolved.grand_total) - ABS(resolved.paid_amount)), 2)
        ELSE ROUND(GREATEST(0.00, resolved.grand_total - resolved.paid_amount), 2)
      END
    FROM (
      SELECT DISTINCT ON (COALESCE(dh.id, dh_by_doc.id))
        COALESCE(dh.id, dh_by_doc.id) AS header_id,
        COALESCE(d.doc_type::TEXT, dh.doc_type) AS doc_type,
        COALESCE(d.grand_total, dh.grand_total, 0.00) AS grand_total,
        COALESCE(d.paid_amount, 0.00) AS paid_amount
      FROM unnest(p_invoice_ids) AS req_id
      LEFT JOIN public.doc_headers dh ON dh.id = req_id
      LEFT JOIN public.documents d
        ON d.id = req_id
        OR (dh.id IS NOT NULL AND d.contact_id = dh.contact_id AND d.doc_no = dh.doc_no AND d.doc_type::TEXT = dh.doc_type)
      LEFT JOIN public.doc_headers dh_by_doc
        ON dh.id IS NULL
       AND d.id IS NOT NULL
       AND dh_by_doc.contact_id = d.contact_id
       AND dh_by_doc.doc_no = d.doc_no
       AND dh_by_doc.doc_type = d.doc_type::TEXT
      WHERE COALESCE(dh.id, dh_by_doc.id) IS NOT NULL
    ) resolved;

    SELECT COALESCE(ROUND(SUM(billed_amount), 2), 0.00)
    INTO v_new_total
    FROM public.billing_note_items
    WHERE billing_note_id = p_billing_note_id;

    IF v_new_total <= 0.00 THEN
      RAISE EXCEPTION 'ยอดรวมใบวางบิลหลังหักใบลดหนี้ต้องมากกว่า 0.00 บาท';
    END IF;
  ELSE
    v_new_total := v_bn.grand_total;
  END IF;

  ALTER TABLE public.documents DISABLE TRIGGER USER;
  ALTER TABLE public.doc_headers DISABLE TRIGGER USER;

  UPDATE public.doc_headers
  SET
    doc_no = v_new_doc_no,
    doc_date = p_doc_date,
    due_date = p_due_date,
    sub_total = v_new_total,
    grand_total = v_new_total
  WHERE id = p_billing_note_id;

  UPDATE public.documents
  SET
    doc_no = v_new_doc_no,
    doc_date = p_doc_date,
    due_date = p_due_date,
    sub_total = v_new_total,
    grand_total = v_new_total,
    total_amount = v_new_total,
    notes = COALESCE(p_notes, notes),
    updated_at = now()
  WHERE id = p_billing_note_id;

  ALTER TABLE public.doc_headers ENABLE TRIGGER USER;
  ALTER TABLE public.documents ENABLE TRIGGER USER;

  RETURN jsonb_build_object(
    'success', true,
    'billing_note_id', p_billing_note_id,
    'old_doc_no', v_bn.doc_no,
    'new_doc_no', v_new_doc_no,
    'doc_date', p_doc_date,
    'due_date', p_due_date,
    'grand_total', v_new_total
  );
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('app.in_doc_mirror_sync', '0', true);
  ALTER TABLE public.doc_headers ENABLE TRIGGER USER;
  ALTER TABLE public.documents ENABLE TRIGGER USER;
  RAISE;
END;
$$;
