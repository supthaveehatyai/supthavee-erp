-- =============================================================================
-- rev204 — Chatorn red-bag addon, due-resignation check-in guard
-- Additive / idempotent. Safe to re-run on Supabase Cloud.
-- NEVER add NOT NULL columns on existing fnb tables.
-- =============================================================================

BEGIN;

SELECT fnb.enforce_due_scheduled_resignations();

INSERT INTO fnb.menus (
  brand_code, menu_code, menu_name_th, pos_menu_name, menu_category, pos_cat_code,
  cup_size, temperature, retail_price, is_active, is_bom_pending, bom_approval_status,
  pos_aliases, line_search_keywords
) VALUES (
  'CHATORN', 'CT-TOP-02', 'ถุงแดง (ถุงเก็บความเย็น)', 'ถุงแดง',
  'ท็อปปิ้ง & อื่นๆ', 'CT_TOPPING_ADDON',
  'SINGLE', 'READY', 5.00, true, false, 'APPROVED',
  ARRAY['ถุงแดง', 'ถุงกระดาษ', 'ถุงเก็บความเย็น', 'ถุงฟอยล์']::text[],
  ARRAY['ถุงแดง', 'ถุงเก็บความเย็น']::text[]
)
ON CONFLICT (brand_code, menu_code) DO UPDATE SET
  menu_name_th = EXCLUDED.menu_name_th,
  pos_menu_name = EXCLUDED.pos_menu_name,
  menu_category = EXCLUDED.menu_category,
  pos_cat_code = EXCLUDED.pos_cat_code,
  cup_size = EXCLUDED.cup_size,
  temperature = EXCLUDED.temperature,
  retail_price = EXCLUDED.retail_price,
  is_active = true,
  is_bom_pending = false,
  bom_approval_status = 'APPROVED',
  pos_aliases = EXCLUDED.pos_aliases,
  line_search_keywords = EXCLUDED.line_search_keywords,
  updated_at = now();

DELETE FROM fnb.menu_bom_lines bl
USING fnb.menus m
WHERE bl.menu_id = m.id
  AND m.brand_code = 'CHATORN'
  AND m.menu_code = 'CT-TOP-02';

INSERT INTO fnb.menu_bom_lines (
  menu_id, brand_code, component_type, item_id, prep_base_code, utility_code,
  usage_qty, usage_uom, line_tolerance_pct, is_packaging, is_user_customized, sort_order
)
SELECT
  m.id, 'CHATORN', 'RAW_ITEM', i.id, NULL, NULL,
  1.00, 'pcs', 5, true, false, 10
FROM fnb.menus m
JOIN fnb.items i ON i.brand_scope = 'CHATORN' AND i.short_code = 'PBAG-SET'
WHERE m.brand_code = 'CHATORN' AND m.menu_code = 'CT-TOP-02';

INSERT INTO fnb.pos_menu_aliases (
  brand_code, learned_from_branch, slip_raw_text, normalized_key, cup_size, pos_cat_code,
  target_type, menu_id, item_id, default_unit_price, updated_at
)
SELECT
  'CHATORN', NULL, s.slip_raw_text, s.normalized_key, '', 'CT_TOPPING_ADDON',
  'MENU', m.id, NULL, 5.00, now()
FROM fnb.menus m
CROSS JOIN (
  VALUES
    ('ถุงแดง', 'ถุงแดง'),
    ('ถุงกระดาษ', 'ถุงกระดาษ'),
    ('ถุงเก็บความเย็น', 'ถุงเก็บความเย็น'),
    ('ถุงฟอยล์', 'ถุงฟอยล์')
) AS s(slip_raw_text, normalized_key)
WHERE m.brand_code = 'CHATORN' AND m.menu_code = 'CT-TOP-02'
ON CONFLICT (brand_code, normalized_key, cup_size) DO UPDATE
SET
  slip_raw_text = EXCLUDED.slip_raw_text,
  pos_cat_code = EXCLUDED.pos_cat_code,
  target_type = 'MENU',
  menu_id = EXCLUDED.menu_id,
  default_unit_price = EXCLUDED.default_unit_price,
  updated_at = now();

CREATE OR REPLACE FUNCTION fnb.check_in_shift_crew_with_roster_sync(p_branch_code character varying, p_work_date date, p_shift_slot character varying, p_user_id uuid, p_staff_name text, p_workspace_role character varying DEFAULT 'FNB_STORE_STAFF'::character varying, p_deviation_type character varying DEFAULT NULL::character varying, p_replaced_employee_id uuid DEFAULT NULL::uuid, p_swap_return_date date DEFAULT NULL::date, p_deviation_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'fnb', 'holding', 'public'
AS $function$
DECLARE
  v_slot VARCHAR(20) := CASE WHEN UPPER(btrim(COALESCE(p_shift_slot, ''))) = 'SHIFT_2' THEN 'SHIFT_2' ELSE 'SHIFT_1' END;
  v_other_slot VARCHAR(20) := CASE WHEN UPPER(btrim(COALESCE(p_shift_slot, ''))) = 'SHIFT_2' THEN 'SHIFT_1' ELSE 'SHIFT_2' END;
  v_branch fnb.branches%ROWTYPE;
  v_roster_free BOOLEAN := false;
  v_emp fnb.employees%ROWTYPE;
  v_replaced_emp fnb.employees%ROWTYPE;
  v_has_emp BOOLEAN := false;
  v_matched_assign RECORD;
  v_slot_roster_count INTEGER := 0;
  v_source_assign RECORD;
  v_swap_target_id UUID := NULL;
  v_seat_res JSONB;
  v_ym VARCHAR(4);
  v_seq INTEGER;
  v_req_no VARCHAR(30);
  v_req_id UUID := NULL;
  v_dev_type VARCHAR(30) := NULLIF(UPPER(btrim(COALESCE(p_deviation_type, ''))), '');
  v_reason TEXT := btrim(COALESCE(p_deviation_reason, ''));
  v_other_branch_same_slot VARCHAR(30);
  v_already_other_slot BOOLEAN := false;
  v_extra_authorized BOOLEAN := false;
  v_owner_already_in BOOLEAN := false;
  v_bkk_today DATE := (now() AT TIME ZONE 'Asia/Bangkok')::date;
  v_bkk_time TIME := (now() AT TIME ZONE 'Asia/Bangkok')::time;
  v_cover_actor TEXT;
BEGIN
  PERFORM fnb.enforce_due_scheduled_resignations();

  SELECT * INTO v_branch FROM fnb.branches WHERE branch_code = p_branch_code;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบข้อมูลสาขา'); END IF;

  v_roster_free := COALESCE(v_branch.roster_free_checkin_enabled, false);

  SELECT * INTO v_emp FROM fnb.employees WHERE user_id = p_user_id LIMIT 1;
  v_has_emp := FOUND;

  IF v_has_emp AND (
    UPPER(COALESCE(v_emp.employment_status, '')) <> 'ACTIVE'
    OR COALESCE(v_emp.is_active, true) = false
    OR (v_emp.scheduled_last_work_date IS NOT NULL AND v_emp.scheduled_last_work_date < GREATEST(p_work_date, v_bkk_today))
  ) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'บัญชีผู้ใช้นี้สิ้นสุดสัญญาปฏิบัติงานแล้ว ไม่สามารถลงชื่อเข้ากะได้'
    );
  END IF;

  SELECT scr.branch_code INTO v_other_branch_same_slot
  FROM fnb.shift_crew_rosters scr
  WHERE scr.work_date = p_work_date
    AND scr.shift_slot = v_slot
    AND scr.branch_code <> p_branch_code
    AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(scr.crew_members_json, '[]'::jsonb)) elem
      WHERE elem->>'user_id' = p_user_id::text
    )
  LIMIT 1;

  IF v_other_branch_same_slot IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', format('คุณลงชื่อเข้า%sที่สาขา %s อยู่แล้ว ไม่สามารถเข้ากะช่วงเวลาเดียวกันซ้อนข้ามสาขาได้ (หากเลือกผิดให้กดออกจากกะเดิมก่อน)',
        CASE WHEN v_slot = 'SHIFT_2' THEN 'กะบ่าย' ELSE 'กะเช้า' END, v_other_branch_same_slot)
    );
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM fnb.shift_crew_rosters scr
    WHERE scr.work_date = p_work_date
      AND scr.shift_slot = v_other_slot
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(scr.crew_members_json, '[]'::jsonb)) elem
        WHERE elem->>'user_id' = p_user_id::text
      )
  ) INTO v_already_other_slot;

  IF v_has_emp AND NOT v_roster_free THEN
    SELECT COUNT(*) INTO v_slot_roster_count
    FROM fnb.wfm_roster_assignments ra
    WHERE ra.branch_code = p_branch_code AND ra.work_date = p_work_date AND ra.assignment_status NOT IN ('CANCELLED')
      AND (CASE WHEN EXTRACT(HOUR FROM ra.start_time) >= 11 OR UPPER(ra.shift_code) LIKE '%AFTERNOON%' OR UPPER(ra.shift_code) LIKE '%NOON%' OR UPPER(ra.shift_code) LIKE '%2%' THEN 'SHIFT_2' ELSE 'SHIFT_1' END) = v_slot;

    SELECT ra.* INTO v_matched_assign
    FROM fnb.wfm_roster_assignments ra
    WHERE ra.branch_code = p_branch_code AND ra.work_date = p_work_date
      AND COALESCE(ra.actual_employee_id, ra.planned_employee_id) = v_emp.id
      AND ra.assignment_status NOT IN ('CANCELLED', 'ON_LEAVE', 'ABSENT', 'VACANT_RESIGNED')
      AND (CASE WHEN EXTRACT(HOUR FROM ra.start_time) >= 11 OR UPPER(ra.shift_code) LIKE '%AFTERNOON%' OR UPPER(ra.shift_code) LIKE '%NOON%' OR UPPER(ra.shift_code) LIKE '%2%' THEN 'SHIFT_2' ELSE 'SHIFT_1' END) = v_slot
    ORDER BY ra.slot_no ASC LIMIT 1;

    SELECT (
      v_slot_roster_count >= 3
      OR EXISTS (
        SELECT 1 FROM fnb.wfm_monthly_rosters mr
        WHERE mr.branch_code = p_branch_code
          AND mr.roster_year = EXTRACT(YEAR FROM p_work_date)::INT
          AND mr.roster_month = EXTRACT(MONTH FROM p_work_date)::INT
          AND p_work_date = ANY(COALESCE(mr.extra_slots_enabled_dates, '{}'::date[]))
      )
      OR EXISTS (
        SELECT 1 FROM fnb.wfm_marketing_campaigns mc
        WHERE mc.brand_code = v_branch.brand_code
          AND mc.is_active = true
          AND mc.requires_extra_staff = true
          AND p_work_date BETWEEN mc.start_date AND mc.end_date
          AND (COALESCE(array_length(mc.branch_codes, 1), 0) = 0 OR p_branch_code = ANY(mc.branch_codes))
      )
    ) INTO v_extra_authorized;

    IF v_slot_roster_count > 0 AND v_matched_assign.id IS NULL THEN
      IF v_already_other_slot AND v_slot = 'SHIFT_2' AND p_work_date = v_bkk_today AND v_bkk_time < '11:00:00'::time THEN
        RETURN jsonb_build_object(
          'ok', false,
          'error', 'ยังไม่ถึงเวลาลงชื่อควบกะบ่ายนอกตาราง (เปิดให้กดลงชื่อควบกะบ่ายได้ตั้งแต่ 11:00 น. เป็นต้นไป เพื่อป้องกันการแย่งที่นั่งเจ้าของกะบ่าย)'
        );
      END IF;

      IF v_dev_type IS NULL OR v_dev_type NOT IN ('SHIFT_SWAP', 'SHIFT_COVER', 'EXTRA_SHIFT_ADD') THEN
        RETURN jsonb_build_object('ok', false, 'needs_deviation_confirm', true, 'error', 'ชื่อของคุณไม่อยู่ในตารางกะช่วงเวลานี้ กรุณากดยืนยันรูปแบบการมาแทนเพื่อน/ควบกะก่อนเริ่มงาน');
      END IF;

      IF v_dev_type = 'EXTRA_SHIFT_ADD' AND NOT v_extra_authorized THEN
        RETURN jsonb_build_object(
          'ok', false,
          'needs_deviation_confirm', true,
          'error', 'วันนี้ไม่ได้เปิดโควตากะเสริมพิเศษ (จำกัด 2 คน/กะ) กรุณาเลือก "มาขึ้นกะแทนเพื่อน" และแตะชื่อเพื่อนที่ลาหยุด'
        );
      END IF;

      IF v_already_other_slot AND v_dev_type = 'SHIFT_SWAP' AND (p_swap_return_date IS NULL OR p_swap_return_date = p_work_date) THEN
        v_dev_type := 'SHIFT_COVER';
      END IF;

      IF v_dev_type IN ('SHIFT_SWAP', 'SHIFT_COVER') AND p_replaced_employee_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'needs_deviation_confirm', true, 'error', 'กรุณาแตะเลือกรายชื่อเพื่อนเจ้าของกะเดิมที่มาเข้าแทน');
      END IF;

      IF v_dev_type IN ('SHIFT_SWAP', 'SHIFT_COVER') AND p_replaced_employee_id IS NOT NULL THEN
        SELECT * INTO v_replaced_emp FROM fnb.employees WHERE id = p_replaced_employee_id;
        SELECT (
          EXISTS (
            SELECT 1 FROM fnb.wfm_attendance_checkins ac
            WHERE ac.branch_code = p_branch_code AND ac.work_date = p_work_date AND ac.shift_slot = v_slot AND ac.employee_id = p_replaced_employee_id
          )
          OR (
            v_replaced_emp.user_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM fnb.shift_crew_rosters scr,
                LATERAL jsonb_array_elements(COALESCE(scr.crew_members_json, '[]'::jsonb)) elem
              WHERE scr.branch_code = p_branch_code AND scr.work_date = p_work_date AND scr.shift_slot = v_slot
                AND elem->>'user_id' = v_replaced_emp.user_id::text
            )
          )
        ) INTO v_owner_already_in;

        IF v_owner_already_in THEN
          RETURN jsonb_build_object(
            'ok', false,
            'needs_deviation_confirm', true,
            'error', format('ไม่สามารถกดเข้าแทน "%s" ได้ เนื่องจาก %s เช็กอินเข้าปฏิบัติงานในกะนี้ไปแล้ว', COALESCE(v_replaced_emp.nickname, 'พนักงาน'), COALESCE(v_replaced_emp.nickname, 'เจ้าตัว'))
          );
        END IF;
      END IF;

      IF char_length(v_reason) < 2 THEN
        RETURN jsonb_build_object('ok', false, 'needs_deviation_confirm', true, 'error', 'กรุณาระบุสาเหตุสั้นๆ เช่น ควบกะแทนเพื่อนลา / สลับเวร');
      END IF;

      IF v_dev_type = 'EXTRA_SHIFT_ADD' AND v_extra_authorized THEN
        INSERT INTO fnb.shift_crew_rosters (branch_code, work_date, shift_slot, max_crew_seats, crew_members_json)
        VALUES (p_branch_code, p_work_date, v_slot, GREATEST(COALESCE(v_branch.max_staff_per_shift, 2), 3), '[]'::jsonb)
        ON CONFLICT (branch_code, work_date, shift_slot) DO UPDATE
        SET max_crew_seats = GREATEST(fnb.shift_crew_rosters.max_crew_seats, 3), updated_at = now();
      END IF;
    END IF;
  END IF;

  v_seat_res := fnb.check_in_shift_crew_seat(p_branch_code, p_work_date, v_slot, p_user_id, p_staff_name, p_workspace_role);
  IF COALESCE((v_seat_res->>'ok')::boolean, false) = false THEN
    IF COALESCE((v_seat_res->>'shift_full')::boolean, false) = true AND v_has_emp AND NOT v_roster_free AND v_matched_assign.id IS NOT NULL THEN
      SELECT ac.staff_name INTO v_cover_actor
      FROM fnb.wfm_attendance_checkins ac
      WHERE ac.branch_code = p_branch_code AND ac.work_date = p_work_date AND ac.shift_slot = v_slot AND ac.replaced_employee_id = v_emp.id
      ORDER BY ac.checked_in_at DESC LIMIT 1;
      IF v_cover_actor IS NOT NULL THEN
        RETURN v_seat_res || jsonb_build_object(
          'error', format('กะนี้มีผู้ลงชื่อครบแล้ว โดย "%s" กดลงชื่อเข้าแทนชื่อของคุณ — หากเป็นการกดผิด กรุณาให้ผู้จัดการสาขากดปุ่ม "เปลี่ยนตัวผู้ปฏิบัติงานในกะ"', v_cover_actor)
        );
      END IF;
    END IF;
    RETURN v_seat_res;
  END IF;

  IF v_has_emp THEN
    IF v_roster_free OR v_slot_roster_count = 0 THEN
      INSERT INTO fnb.wfm_attendance_checkins (
        brand_code, branch_code, work_date, shift_slot, employee_id, user_id, staff_name,
        checked_in_at, match_status, approval_status, updated_at
      ) VALUES (
        v_branch.brand_code, p_branch_code, p_work_date, v_slot, v_emp.id, p_user_id, COALESCE(v_emp.nickname, p_staff_name),
        now(), 'NO_ROSTER_CONFIGURED', 'AUTO_VERIFIED', now()
      ) ON CONFLICT (branch_code, work_date, shift_slot, employee_id) DO UPDATE SET updated_at = now();

    ELSIF v_matched_assign.id IS NOT NULL THEN
      UPDATE fnb.wfm_roster_assignments
      SET actual_check_in_at = COALESCE(actual_check_in_at, now()), check_in_mode = COALESCE(check_in_mode, 'ON_ROSTER'), updated_at = now()
      WHERE id = v_matched_assign.id;

      INSERT INTO fnb.wfm_attendance_checkins (
        brand_code, branch_code, work_date, shift_slot, employee_id, user_id, staff_name,
        checked_in_at, match_status, matched_assignment_id, approval_status, updated_at
      ) VALUES (
        v_branch.brand_code, p_branch_code, p_work_date, v_slot, v_emp.id, p_user_id, COALESCE(v_emp.nickname, p_staff_name),
        now(), 'MATCHED_ROSTER', v_matched_assign.id, 'AUTO_VERIFIED', now()
      ) ON CONFLICT (branch_code, work_date, shift_slot, employee_id) DO UPDATE SET updated_at = now();

    ELSE
      IF p_replaced_employee_id IS NOT NULL THEN
        SELECT ra.* INTO v_source_assign
        FROM fnb.wfm_roster_assignments ra
        WHERE ra.branch_code = p_branch_code AND ra.work_date = p_work_date
          AND (ra.actual_employee_id = p_replaced_employee_id OR ra.planned_employee_id = p_replaced_employee_id)
          AND (CASE WHEN EXTRACT(HOUR FROM ra.start_time) >= 11 OR UPPER(ra.shift_code) LIKE '%AFTERNOON%' OR UPPER(ra.shift_code) LIKE '%NOON%' OR UPPER(ra.shift_code) LIKE '%2%' THEN 'SHIFT_2' ELSE 'SHIFT_1' END) = v_slot
        ORDER BY ra.slot_no ASC LIMIT 1;
      END IF;

      IF v_dev_type = 'SHIFT_SWAP' AND (NOT v_already_other_slot OR (p_swap_return_date IS NOT NULL AND p_swap_return_date <> p_work_date)) THEN
        SELECT ra.id INTO v_swap_target_id
        FROM fnb.wfm_roster_assignments ra
        WHERE ra.work_date = COALESCE(p_swap_return_date, p_work_date)
          AND (v_source_assign.id IS NULL OR ra.id <> v_source_assign.id)
          AND COALESCE(ra.actual_employee_id, ra.planned_employee_id) = v_emp.id
          AND ra.assignment_status NOT IN ('CANCELLED', 'ON_LEAVE', 'ABSENT', 'VACANT_RESIGNED')
        ORDER BY ra.start_time ASC LIMIT 1;
      END IF;

      SELECT linked_request_id INTO v_req_id
      FROM fnb.wfm_attendance_checkins
      WHERE branch_code = p_branch_code AND work_date = p_work_date AND shift_slot = v_slot AND employee_id = v_emp.id LIMIT 1;

      IF v_req_id IS NULL THEN
        v_ym := to_char(p_work_date, 'YYMM');
        PERFORM pg_advisory_xact_lock(hashtext('fnb_wfm_req_' || v_ym));
        SELECT COALESCE(MAX(NULLIF(regexp_replace(request_no, '^FSR-' || v_ym || '-', ''), '')::INT), 0) + 1
        INTO v_seq FROM fnb.wfm_shift_requests WHERE request_no LIKE 'FSR-' || v_ym || '-%';
        v_req_no := 'FSR-' || v_ym || '-' || lpad(v_seq::TEXT, 4, '0');

        INSERT INTO fnb.wfm_shift_requests (
          request_no, brand_code, branch_code, request_type, requester_employee_id,
          source_assignment_id, target_date, target_end_date, source_shift_code,
          swap_with_employee_id, swap_target_assignment_id, leave_days_count, reason, status,
          origin_source, check_in_shift_slot, actual_check_in_at, check_in_actor_employee_id, created_by
        ) VALUES (
          v_req_no, v_branch.brand_code, p_branch_code, v_dev_type,
          CASE WHEN v_dev_type IN ('SHIFT_SWAP', 'SHIFT_COVER') AND p_replaced_employee_id IS NOT NULL THEN p_replaced_employee_id ELSE v_emp.id END,
          v_source_assign.id, p_work_date, COALESCE(p_swap_return_date, p_work_date),
          COALESCE(v_source_assign.shift_code, CASE WHEN v_slot = 'SHIFT_2' THEN 'AFTERNOON' ELSE 'MORNING' END),
          CASE WHEN v_dev_type IN ('SHIFT_SWAP', 'SHIFT_COVER') AND p_replaced_employee_id IS NOT NULL THEN v_emp.id ELSE NULL END,
          v_swap_target_id, 0,
          format('[เช็กอินหน้าร้าน%s %s น.] %s', CASE WHEN v_already_other_slot THEN ' · ควบกะ' ELSE '' END, to_char(now() AT TIME ZONE 'Asia/Bangkok', 'HH24:MI'), v_reason),
          'PENDING', 'CHECKIN_DEVIATION', v_slot, now(), v_emp.id, p_user_id
        ) RETURNING id INTO v_req_id;
      END IF;

      INSERT INTO fnb.wfm_attendance_checkins (
        brand_code, branch_code, work_date, shift_slot, employee_id, user_id, staff_name,
        checked_in_at, match_status, matched_assignment_id, replaced_employee_id,
        deviation_type, linked_request_id, deviation_reason, approval_status, updated_at
      ) VALUES (
        v_branch.brand_code, p_branch_code, p_work_date, v_slot, v_emp.id, p_user_id, COALESCE(v_emp.nickname, p_staff_name),
        now(), 'UNROSTERED_DEVIATION', v_source_assign.id, p_replaced_employee_id,
        v_dev_type, v_req_id, v_reason, 'PENDING_MANAGER', now()
      ) ON CONFLICT (branch_code, work_date, shift_slot, employee_id) DO UPDATE
      SET deviation_type = EXCLUDED.deviation_type, replaced_employee_id = EXCLUDED.replaced_employee_id,
          linked_request_id = COALESCE(fnb.wfm_attendance_checkins.linked_request_id, EXCLUDED.linked_request_id),
          deviation_reason = EXCLUDED.deviation_reason, updated_at = now();
    END IF;
  END IF;

  RETURN v_seat_res || jsonb_build_object('linked_request_id', v_req_id, 'provisional_deviation', (v_req_id IS NOT NULL));
END;
$function$;

COMMIT;
