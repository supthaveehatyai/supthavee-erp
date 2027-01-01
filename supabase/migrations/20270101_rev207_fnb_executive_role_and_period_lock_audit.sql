-- ============================================================================
-- SURGICAL MIGRATION (rev207 — FNB_EXECUTIVE SCOPED ROLE & PERIOD UNLOCK AUDIT)
-- 1) Seed FNB_EXECUTIVE ('ผู้บริหารร้านเครื่องดื่ม') in public.app_roles (Supthavee FALSE)
--    and fnb.role_permissions for both LUCKY_CUP & CHATORN (all 10 modules + cost/approve)
-- 2) Upgrade holding.get_user_access_context so FNB_EXECUTIVE expands allowed_branch_codes
--    across their authorized FnB brand(s) (assigned_brand_code + hr_allowed_brand_codes)
--    while keeping is_super_admin = false and confining workspace strictly to 'fnb'
-- 3) Upgrade fnb.set_fnb_monthly_period_lock to allow FNB_EXECUTIVE on their authorized
--    brand(s) and write full Tracing Audit into fnb.audit_logs + holding.iam_hr_audit_logs
-- ============================================================================

BEGIN;

-- 1. Stub fnb_executive in public.app_roles (zero access to Supthavee public modules)
INSERT INTO public.app_roles (role_code, role_name_th, description, accessible_modules)
VALUES (
  'fnb_executive',
  'ผู้บริหารร้านเครื่องดื่ม',
  'เปิดดู แก้ไข อนุมัติ และล็อก/ปลดล็อกงวดบัญชีได้ทุกส่วนเฉพาะในธุรกิจร้านเครื่องดื่มตามแบรนด์ที่ได้รับมอบหมาย',
  '{"sales": false, "finance": false, "settings": false, "inventory": false, "purchases": false}'::jsonb
)
ON CONFLICT (role_code) DO NOTHING;

-- 2. Seed FNB_EXECUTIVE in fnb.role_permissions for LUCKY_CUP and CHATORN
INSERT INTO fnb.role_permissions (
  brand_code, role_code, app_role_code, role_name_th, description,
  is_system_builtin, sort_order, is_active, module_permissions, guardrail_permissions, updated_at
)
VALUES
  (
    'LUCKY_CUP', 'FNB_EXECUTIVE', 'fnb_executive', 'ผู้บริหารร้านเครื่องดื่ม',
    'บริหารจัดการ เปิดดู แก้ไข อนุมัติขั้นสุดท้าย และจัดการงวดบัญชีได้ทุกส่วนในแบรนด์ร้านเครื่องดื่มที่ได้รับมอบหมาย',
    true, 60, true,
    '{"store_portal": true, "goods_receipt_expiry": true, "branch_inventory_transfer": true, "own_branch_menu_sales": true, "hq_tax_reimburse": true, "master_items_bom": true, "sop_shift_settings": true, "people_payroll": true, "all_branch_analytics": true, "tax_accounting_reports": true}'::jsonb,
    '{"can_view_cost_price": true, "enforce_blind_count": false, "can_approve_financial_edits": true}'::jsonb,
    now()
  ),
  (
    'CHATORN', 'FNB_EXECUTIVE', 'fnb_executive', 'ผู้บริหารร้านเครื่องดื่ม',
    'บริหารจัดการ เปิดดู แก้ไข อนุมัติขั้นสุดท้าย และจัดการงวดบัญชีได้ทุกส่วนในแบรนด์ร้านเครื่องดื่มที่ได้รับมอบหมาย',
    true, 60, true,
    '{"store_portal": true, "goods_receipt_expiry": true, "branch_inventory_transfer": true, "own_branch_menu_sales": true, "hq_tax_reimburse": true, "master_items_bom": true, "sop_shift_settings": true, "people_payroll": true, "all_branch_analytics": true, "tax_accounting_reports": true}'::jsonb,
    '{"can_view_cost_price": true, "enforce_blind_count": false, "can_approve_financial_edits": true}'::jsonb,
    now()
  )
ON CONFLICT (brand_code, role_code) DO UPDATE SET
  app_role_code = EXCLUDED.app_role_code,
  role_name_th = EXCLUDED.role_name_th,
  description = EXCLUDED.description,
  is_system_builtin = true,
  is_active = true,
  updated_at = now();

-- 3. Upgrade holding.get_user_access_context to support brand-scoped FNB_EXECUTIVE cleanly
CREATE OR REPLACE FUNCTION holding.get_user_access_context(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
AS $function$
DECLARE
  v_prof public.user_profiles%ROWTYPE;
  v_grant holding.user_workspace_grants%ROWTYPE;
  v_emp fnb.employees%ROWTYPE;
  v_fnb_perm fnb.role_permissions%ROWTYPE;
  v_is_owner BOOLEAN;
  v_eff_role TEXT;
  v_lookup_brand VARCHAR(20);
  v_exec_brands TEXT[];
  v_merged_branches TEXT[];
  v_actor_nick TEXT;
  v_super_modules JSONB := '{
    "store_portal": true, "goods_receipt_expiry": true, "branch_inventory_transfer": true,
    "own_branch_menu_sales": true, "hq_tax_reimburse": true, "master_items_bom": true,
    "sop_shift_settings": true, "people_payroll": true, "all_branch_analytics": true,
    "tax_accounting_reports": true
  }'::jsonb;
  v_super_guardrails JSONB := '{
    "can_view_cost_price": true, "enforce_blind_count": false, "can_approve_financial_edits": true
  }'::jsonb;
  v_mod JSONB := '{}'::jsonb;
  v_grd JSONB := '{"can_view_cost_price": false, "enforce_blind_count": true, "can_approve_financial_edits": false}'::jsonb;
BEGIN
  SELECT * INTO v_prof FROM public.user_profiles WHERE id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false, 'is_active', false);
  END IF;

  v_is_owner := (lower(btrim(v_prof.email)) = 'nuttawat.lim@gmail.com');
  SELECT * INTO v_grant FROM holding.user_workspace_grants WHERE user_id = p_user_id;
  SELECT * INTO v_emp FROM fnb.employees WHERE user_id = p_user_id LIMIT 1;

  v_eff_role := COALESCE(v_emp.system_role, v_grant.workspace_role);
  v_lookup_brand := COALESCE(v_emp.brand_code, v_grant.assigned_brand_code, 'LUCKY_CUP');
  v_actor_nick := COALESCE(NULLIF(btrim(v_emp.nickname), ''), NULLIF(btrim(v_grant.staff_nickname), ''), v_prof.full_name);

  IF v_eff_role = 'FNB_EXECUTIVE' THEN
    v_exec_brands := ARRAY(
      SELECT DISTINCT br
      FROM unnest(
        COALESCE(v_grant.hr_allowed_brand_codes, '{}')
        || CASE WHEN v_lookup_brand IS NOT NULL THEN ARRAY[v_lookup_brand::text] ELSE '{}' END
      ) AS br
      WHERE br IN ('LUCKY_CUP', 'CHATORN')
    );
    SELECT COALESCE(array_agg(DISTINCT b.branch_code), '{}')
      INTO v_merged_branches
      FROM fnb.branches b
     WHERE b.brand_code = ANY(v_exec_brands)
       AND b.branch_status <> 'INACTIVE';
  ELSE
    v_exec_brands := COALESCE(v_grant.hr_allowed_brand_codes, '{}');
    v_merged_branches := ARRAY(
      SELECT DISTINCT b
      FROM unnest(
        COALESCE(v_grant.allowed_branch_codes, '{}')
        || COALESCE(v_emp.allowed_branch_codes, '{}')
        || CASE WHEN v_emp.primary_branch_code IS NOT NULL THEN ARRAY[v_emp.primary_branch_code] ELSE '{}' END
      ) AS b
      WHERE b IS NOT NULL AND btrim(b) <> ''
    );
  END IF;

  IF v_emp.id IS NULL AND v_grant.user_id IS NULL THEN
    RETURN jsonb_build_object(
      'found', true, 'user_id', v_prof.id, 'email', v_prof.email,
      'username', CASE WHEN v_is_owner THEN 'nuttawat.lim' ELSE v_prof.email END,
      'full_name', v_prof.full_name, 'display_actor_name', v_actor_nick,
      'role_code', v_prof.role_code, 'is_active', COALESCE(v_prof.is_active, true),
      'must_change_pin', false, 'is_super_admin', v_is_owner,
      'primary_workspace', CASE WHEN v_prof.role_code LIKE 'fnb_%' THEN 'fnb' ELSE 'supthavee' END,
      'workspace_role', CASE WHEN v_is_owner THEN 'SUPER_ADMIN' ELSE 'SUPTHAVEE_STAFF' END,
      'allowed_workspaces', CASE WHEN v_is_owner THEN jsonb_build_array('supthavee','fnb','agri','prop','holding') ELSE jsonb_build_array('supthavee') END,
      'assigned_brand_code', v_emp.brand_code,
      'allowed_branch_codes', to_jsonb(v_merged_branches),
      'can_view_fnb_reports', v_is_owner, 'can_view_cost_price', v_is_owner,
      'is_hr_manager', v_is_owner,
      'hr_allowed_workspaces', CASE WHEN v_is_owner THEN jsonb_build_array('supthavee','fnb','agri','prop','holding') ELSE '[]'::jsonb END,
      'hr_allowed_entity_ids', '[]'::jsonb,
      'hr_allowed_brand_codes', CASE WHEN v_is_owner THEN jsonb_build_array('LUCKY_CUP','CHATORN') ELSE '[]'::jsonb END,
      'hr_can_prepare_payroll', v_is_owner, 'hr_can_view_exec_private_pay', v_is_owner,
      'fnb_module_permissions', CASE WHEN v_is_owner THEN v_super_modules ELSE '{}'::jsonb END,
      'fnb_guardrail_permissions', CASE WHEN v_is_owner THEN v_super_guardrails ELSE v_grd END
    );
  END IF;

  IF COALESCE(v_grant.is_super_admin, false) OR v_is_owner THEN
    v_mod := v_super_modules;
    v_grd := v_super_guardrails;
  ELSIF v_eff_role LIKE 'FNB_%' THEN
    SELECT * INTO v_fnb_perm
    FROM fnb.role_permissions
    WHERE brand_code = v_lookup_brand
      AND role_code = v_eff_role
      AND is_active = true;
    IF FOUND THEN
      v_mod := COALESCE(v_fnb_perm.module_permissions, '{}'::jsonb);
      v_grd := v_grd || COALESCE(v_fnb_perm.guardrail_permissions, '{}'::jsonb);
    ELSIF v_eff_role = 'FNB_EXECUTIVE' THEN
      v_mod := v_super_modules;
      v_grd := v_super_guardrails;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'found', true, 'user_id', v_prof.id, 'email', v_prof.email,
    'username', COALESCE(v_emp.username, v_grant.username, v_prof.email),
    'full_name', v_prof.full_name,
    'display_actor_name', v_actor_nick,
    'role_code', v_prof.role_code,
    'is_active', (COALESCE(v_prof.is_active, true) AND COALESCE(v_grant.is_active, true) AND COALESCE(v_emp.employment_status = 'ACTIVE', true)),
    'must_change_pin', COALESCE(v_grant.must_change_pin, false),
    'is_super_admin', (COALESCE(v_grant.is_super_admin, false) OR v_is_owner),
    'primary_workspace', COALESCE(v_grant.primary_workspace, 'fnb'),
    'workspace_role', v_eff_role,
    'allowed_workspaces', to_jsonb(COALESCE(v_grant.allowed_workspaces, ARRAY['fnb'])),
    'assigned_brand_code', v_lookup_brand,
    'allowed_branch_codes', to_jsonb(v_merged_branches),
    'can_view_fnb_reports', (COALESCE(v_grant.is_super_admin, false) OR v_is_owner OR v_eff_role = 'FNB_EXECUTIVE' OR COALESCE((v_mod->>'all_branch_analytics')::boolean, false)),
    'can_view_cost_price', (COALESCE(v_grant.is_super_admin, false) OR v_is_owner OR v_eff_role = 'FNB_EXECUTIVE' OR COALESCE((v_grd->>'can_view_cost_price')::boolean, false)),
    'is_hr_manager', (COALESCE(v_grant.is_super_admin, false) OR v_is_owner OR v_eff_role = 'FNB_EXECUTIVE' OR COALESCE(v_grant.is_hr_manager, false) OR COALESCE((v_mod->>'people_payroll')::boolean, false)),
    'hr_allowed_workspaces', to_jsonb(CASE WHEN v_eff_role = 'FNB_EXECUTIVE' AND COALESCE(array_length(v_grant.hr_allowed_workspaces, 1), 0) = 0 THEN ARRAY['fnb'] ELSE COALESCE(v_grant.hr_allowed_workspaces, '{}') END),
    'hr_allowed_entity_ids', to_jsonb(COALESCE(v_grant.hr_allowed_entity_ids, '{}')),
    'hr_allowed_brand_codes', to_jsonb(v_exec_brands),
    'hr_can_prepare_payroll', (COALESCE(v_grant.is_super_admin, false) OR v_is_owner OR v_eff_role = 'FNB_EXECUTIVE' OR COALESCE(v_grant.hr_can_prepare_payroll, false)),
    'hr_can_view_exec_private_pay', (COALESCE(v_grant.is_super_admin, false) OR v_is_owner OR COALESCE(v_grant.hr_can_view_exec_private_pay, false)),
    'fnb_module_permissions', v_mod,
    'fnb_guardrail_permissions', v_grd
  );
END;
$function$;

-- 4. Upgrade fnb.set_fnb_monthly_period_lock to permit brand-authorized FNB_EXECUTIVE & write Tracing Audit to fnb.audit_logs
CREATE OR REPLACE FUNCTION fnb.set_fnb_monthly_period_lock(
  p_actor_user_id uuid,
  p_brand_code character varying,
  p_period_year integer,
  p_period_month integer,
  p_lock boolean,
  p_reason_or_note text DEFAULT NULL::text,
  p_summary_snapshot jsonb DEFAULT '{}'::jsonb
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'fnb', 'holding', 'public'
AS $function$
DECLARE
  v_actor RECORD;
  v_emp fnb.employees%ROWTYPE;
  v_brand VARCHAR(20) := CASE WHEN upper(btrim(COALESCE(p_brand_code, ''))) = 'CHATORN' THEN 'CHATORN' ELSE 'LUCKY_CUP' END;
  v_note TEXT := btrim(COALESCE(p_reason_or_note, ''));
  v_eff_role TEXT;
  v_allowed_brands TEXT[];
  v_is_authorized BOOLEAN := false;
  v_prev_locked BOOLEAN := false;
  v_period_id UUID;
  v_actor_label TEXT;
BEGIN
  SELECT
    up.full_name,
    up.email,
    COALESCE(up.is_active, true) AS prof_active,
    COALESCE(g.is_super_admin, false) AS is_super_admin,
    COALESCE(g.is_active, true) AS grant_active,
    g.workspace_role,
    g.assigned_brand_code,
    g.hr_allowed_brand_codes,
    g.staff_nickname
  INTO v_actor
  FROM public.user_profiles up
  LEFT JOIN holding.user_workspace_grants g ON g.user_id = up.id
  WHERE up.id = p_actor_user_id;

  IF NOT FOUND OR NOT v_actor.prof_active OR NOT v_actor.grant_active THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ไม่พบบัญชีผู้ใช้งานที่เปิดใช้งานอยู่');
  END IF;

  SELECT * INTO v_emp FROM fnb.employees WHERE user_id = p_actor_user_id LIMIT 1;
  v_eff_role := COALESCE(v_emp.system_role, v_actor.workspace_role, '');
  v_actor_label := COALESCE(NULLIF(btrim(v_emp.nickname), ''), NULLIF(btrim(v_actor.staff_nickname), ''), v_actor.full_name, v_actor.email);

  IF v_actor.is_super_admin OR lower(btrim(v_actor.email)) = 'nuttawat.lim@gmail.com' THEN
    v_is_authorized := true;
  ELSIF v_eff_role = 'FNB_EXECUTIVE' AND COALESCE(v_emp.employment_status, 'ACTIVE') = 'ACTIVE' THEN
    v_allowed_brands := COALESCE(v_actor.hr_allowed_brand_codes, '{}')
      || CASE WHEN v_emp.brand_code IS NOT NULL THEN ARRAY[v_emp.brand_code::text] ELSE '{}' END
      || CASE WHEN v_actor.assigned_brand_code IS NOT NULL THEN ARRAY[v_actor.assigned_brand_code::text] ELSE '{}' END;
    v_is_authorized := (v_brand = ANY(v_allowed_brands));
  END IF;

  IF NOT v_is_authorized THEN
    RETURN jsonb_build_object('ok', false, 'error', 'เฉพาะผู้บริหารสูงสุด หรือผู้บริหารร้านเครื่องดื่มของแบรนด์นี้เท่านั้นที่สามารถล็อกหรือปลดล็อกงวดประจำเดือนได้');
  END IF;

  IF NOT COALESCE(p_lock, true) AND char_length(v_note) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'กรุณาระบุสาเหตุการปลดล็อกงวดประจำเดือน (อย่างน้อย 3 ตัวอักษร) เพื่อบันทึกใน Tracing Audit Log');
  END IF;

  SELECT id, COALESCE(is_locked, false)
    INTO v_period_id, v_prev_locked
    FROM fnb.accounting_audit_periods
   WHERE brand_code = v_brand
     AND period_year = p_period_year
     AND period_month = p_period_month
   LIMIT 1;

  INSERT INTO fnb.accounting_audit_periods (
    brand_code, period_year, period_month, is_locked,
    locked_at, locked_by_user_id, locked_by_name, lock_note,
    summary_snapshot_json, updated_at
  )
  VALUES (
    v_brand, p_period_year, p_period_month, COALESCE(p_lock, true),
    CASE WHEN COALESCE(p_lock, true) THEN now() ELSE NULL END,
    p_actor_user_id, v_actor_label, NULLIF(v_note, ''),
    COALESCE(p_summary_snapshot, '{}'::jsonb), now()
  )
  ON CONFLICT (brand_code, period_year, period_month) DO UPDATE
  SET
    is_locked = EXCLUDED.is_locked,
    locked_at = CASE WHEN EXCLUDED.is_locked THEN now() ELSE fnb.accounting_audit_periods.locked_at END,
    locked_by_user_id = CASE WHEN EXCLUDED.is_locked THEN p_actor_user_id ELSE fnb.accounting_audit_periods.locked_by_user_id END,
    locked_by_name = CASE WHEN EXCLUDED.is_locked THEN v_actor_label ELSE fnb.accounting_audit_periods.locked_by_name END,
    lock_note = CASE WHEN EXCLUDED.is_locked THEN COALESCE(NULLIF(v_note, ''), fnb.accounting_audit_periods.lock_note) ELSE fnb.accounting_audit_periods.lock_note END,
    unlocked_at = CASE WHEN NOT EXCLUDED.is_locked THEN now() ELSE fnb.accounting_audit_periods.unlocked_at END,
    unlocked_by_name = CASE WHEN NOT EXCLUDED.is_locked THEN v_actor_label ELSE fnb.accounting_audit_periods.unlocked_by_name END,
    last_unlock_reason = CASE WHEN NOT EXCLUDED.is_locked THEN v_note ELSE fnb.accounting_audit_periods.last_unlock_reason END,
    summary_snapshot_json = CASE WHEN EXCLUDED.is_locked THEN EXCLUDED.summary_snapshot_json ELSE fnb.accounting_audit_periods.summary_snapshot_json END,
    updated_at = now()
  RETURNING id INTO v_period_id;

  -- Record in holding.iam_hr_audit_logs
  INSERT INTO holding.iam_hr_audit_logs (
    workspace_key, action_type, actor_user_id, actor_name, target_name, details_json
  )
  VALUES (
    'fnb',
    CASE WHEN COALESCE(p_lock, true) THEN 'LOCK_FNB_PERIOD' ELSE 'UNLOCK_FNB_PERIOD' END,
    p_actor_user_id,
    v_actor_label,
    format('%s:%s-%s', v_brand, p_period_year, lpad(p_period_month::text, 2, '0')),
    jsonb_build_object('is_locked', COALESCE(p_lock, true), 'previous_locked', v_prev_locked, 'reason', v_note, 'actor_role', CASE WHEN v_actor.is_super_admin THEN 'SUPER_ADMIN' ELSE v_eff_role END)
  );

  -- Record in fnb.audit_logs so it appears directly in FnB Tracing Audit Log (/fnb/audit)
  INSERT INTO fnb.audit_logs (
    brand_code, branch_code, module_code, table_name, record_id, record_label,
    action, changed_by, changed_by_name, old_data, new_data
  )
  VALUES (
    v_brand,
    NULL,
    'PERIOD_LOCK',
    'accounting_audit_periods',
    COALESCE(v_period_id::text, format('%s-%s-%s', v_brand, p_period_year, p_period_month)),
    format('งวดบัญชี %s/%s (%s)', lpad(p_period_month::text, 2, '0'), p_period_year + 543, CASE WHEN v_brand = 'CHATORN' THEN 'ชาทรตะโหมด' ELSE 'Lucky Cup' END),
    CASE WHEN COALESCE(p_lock, true) THEN 'LOCK_PERIOD' ELSE 'UNLOCK_PERIOD' END,
    p_actor_user_id,
    v_actor_label,
    jsonb_build_object('is_locked', v_prev_locked),
    jsonb_build_object('is_locked', COALESCE(p_lock, true), 'reason', v_note, 'actor_role', CASE WHEN v_actor.is_super_admin THEN 'SUPER_ADMIN' ELSE v_eff_role END)
  );

  RETURN jsonb_build_object('ok', true, 'is_locked', COALESCE(p_lock, true));
END;
$function$;

COMMIT;
