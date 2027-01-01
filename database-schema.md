# Supthavee & Unified Holding ERP — Database Schema Reference (5+1 Schemas Verified)

อัปเดตล่าสุด: **01/01/2570 (1 มกราคม 2027 — Phase 35.1 / `rev213`)** — ครอบคลุม 202 ตาราง/วิว (`public` 75, `holding` 21, `fnb` 98, `media` 6, `prop` 1, `agri` 1), 279 ฟังก์ชัน/RPCs, 123 Triggers, 10 Enums, 12 Storage Buckets บน Supabase Cloud Production (`public`, `holding`, `fnb`, `prop`, `agri`, `media`)

CRITICAL INSTRUCTION FOR AI: STRICTLY use the exact schema names, table names, column names, constraints, triggers, and RPC functions verified below and in `Supabase_Snippet-SchemaDump.csv`. NEVER guess column names (e.g., use `holding.legal_entities.entity_name_th`, NEVER `legal_name`; use `holding.corporate_documents.legal_entity_id` and `doc_category`; use `holding.business_partner_bank_accounts`; in `public` always use `mst_bank_accounts`, NEVER `bank_accounts`; never insert/update `public.expenses.grand_total` because it is GENERATED ALWAYS; in `fnb.bar_wip_batches` use `batch_status`; in `fnb.bar_active_sauce_lots` `lot_status` only allows `'ACTIVE' | 'CONSUMED' | 'EXPIRED_DISCARDED' | 'EXPIRED_DUMPED' | 'REPLACED_RESET'`; in `holding.enterprise_calendar_days` & `fnb.wfm_brand_holidays` `compensation_policy` only allows `'EXTRA_PAY' | 'COMP_OFF_ONLY' | 'EXTRA_PAY_OR_COMP_OFF'`).

---

## STORAGE BUCKETS (12 Buckets on Production)
- **PUBLIC**: `company_assets` (5MB), `payment_qr_codes` (5MB), `product_assets` (5MB), `fnb_operations` (10MB), `procurement_bills` (10MB), `production_attachments` (10MB), `document_attachments` (unlimited), `expense_documents` (unlimited)
- **PRIVATE**: `hr_private_docs` (10MB — PDPA KYC ID cards & bank books), `corporate_vault` (20MB), `media_studio` (100MB — Phase 37 Media assets/renders), `financial_slips` (unlimited)

---

## PART A: SCHEMA `public` — บจก. ทรัพย์ทวี หาดใหญ่ จำกัด (75 Tables/Views — Theme: Blue)

1. **Master Data & 3-Tier Color PIM (`public`)**
   - `mst_bank_accounts` (`account_no`, `bank_name`, `account_name`, `qr_image_url`, `qr_storage_path`, `is_qr_customer_visible`, `is_primary_company`)
   - `mst_brands`, `mst_categories` (`parent_id`), `mst_colors` (`color_code`, `color_name`, `color_family`, `color_family_th`, `hex_code`, `hex_secondary`, `is_two_tone`, `is_system_slot`), `brand_color_dictionary` (`brand_id`, `brand_color_code`, `brand_color_name`, `master_color_id`, `color_family`, `color_family_th`, `sku_mode`, `swatch_hex`), `mst_sizes`, `mst_genders`, `mst_uom`, `mst_wht_rates`, `mst_carriers`, `mst_expense_categories`, `mst_asset_categories`, `mst_document_taxonomy`, `mst_bundle_kits`, `mst_bundle_slots`, `mst_bundle_slot_models`

2. **IAM, HR/Payroll, Contacts & System Settings (`public`)**
   - `system_settings` (`id = 1`, เก็บ `line_channel_access_token` ของ `@hzr1801v` และซิงก์สองทางกับ `holding.legal_entities` แถว `SUPTHAVEE`)
   - `app_roles` (`role_code` รวมถึง `store_pos` และ stub `fnb_executive` ที่ปิดสิทธิ์ทรัพย์ทวีเป็น `false` ล้วน, `role_name_th`, `accessible_modules` JSONB, `default_landing_path`)
   - `user_profiles` (`id`, `full_name`, `email`, `role_code`, `pin_code`, `data_access_scope`, `approval_limit`, `is_active`)
   - `mst_employees` (`user_id` UUID, `emp_code`, `title_th`, `full_name`, `first_name_en`, `last_name_en`, `nickname`, `citizen_id`, `birth_date`, `id_card_expiry_date`, `is_lifetime_id_card`, `id_card_storage_path`, `bank_book_storage_path`, `base_salary`, `is_sso_enrolled`, `sso_custom_rate`), `hr_payroll_periods`, `hr_payroll_items`
   - `contacts` (`vendor_tax_tier`, `default_doc_type`, `default_vat_mode`, `default_tax_invoice_status`, `default_freight_tax_mode`, `ocr_pattern_config` JSONB), `contact_bank_accounts`, `contact_persons`
   - `line_known_groups`, `line_notification_logs`, `line_webhook_events_log`, `system_parameters`, `parameter_change_requests`

3. **Products, Procurement Spot-Buy/Rounding, Sales POS, Bank Reconcile & Finance (`public`)**
   - `product_models`, `product_model_color_images`, `products` (`sku`, `cost_price` TAS 2 ex-VAT, `last_invoice_unit_price`, `last_invoice_vat_mode`, `brand_color_code`, `brand_color_name`, `swatch_hex`), `v_storefront_catalog_models`
   - `vendor_product_mapping` (`vendor_id`, `internal_product_id`, `vendor_sku`, `last_invoice_unit_price`, `last_ex_vat_unit_cost`, `agreed_discount_text`, `agreed_net_unit_price`, `pricing_memory_mode`, `unit_rounding_override`)
   - `documents` (`sub_total`, `vat_type`, `vat_amount`, `grand_total`, `rounding_difference`, `tax_reported_base`, `tax_reported_vat`, `is_spot_purchase`, `accounting_tax_tier`, `tax_invoice_status`, `sales_channel`, `payment_channel`, `wht_amount`, `wht_rate`, `wht_status`), `document_items`, `doc_headers`, `doc_details`
   - `bank_statement_imports`, `bank_statement_lines` (`tx_code`, `channel`, `deposit_amount`, `withdrawal_amount`, `allocated_amount`, `remaining_amount`, `match_status`, `reconcile_status`, `payer_hint`), `bank_reconciliation_allocations`
   - `inventory_ledger` (`trans_type`, `qty`), `mst_material_categories`, `mst_materials`, `material_vendor_mappings`, `product_model_bom_materials`, `material_stock_ledger`, `product_boms`, `production_jobs`, `production_job_items`, `production_job_materials`, `production_job_operations`, `technician_rates`
   - `expenses` (`grand_total` GENERATED ALWAYS, `bank_account_id` -> `mst_bank_accounts.id`), `expense_items`, `expense_installments`, `document_allocations`, `payment_transactions`, `payment_allocations`, `billing_note_items`, `fixed_assets`, `asset_depreciation_ledger`, `depreciation_ledgers`, `accounting_periods`, `approval_logs`, `audit_logs`

---

## PART B: SCHEMA `holding` — ศูนย์โฮลดิ้ง, ปฏิทินกลาง 12 เดือน, IAM/KYC Audit & LINE Hub (21 Tables — Theme: Slate)

- `holding.legal_entities` (`entity_code`, **`entity_name_th`**, `tax_id`, `vat_branch_code`, `head_office_address`, `google_maps_url`, `map_image_url`, `line_aliases`, `is_hours_published`, `storefront_hours_json`, `holiday_override_*`)
- **`holding.enterprise_calendar_days` (`rev213` NEW)**:
  - `id` (UUID PK), `scope_code` (`'SUPTHAVEE'|'LUCKY_CUP'|'CHATORN'|'PROP'|'AGRI'`), `calendar_date` (DATE), `title_th` (VARCHAR 160), `operating_mode` (`'STORE_CLOSED'|'CUSTOM_HOURS'|'OPEN_HOLIDAY_RATE'`), `branch_codes` (`text[]` — `empty = all branches`), `custom_open_time` (VARCHAR 5), `custom_close_time` (VARCHAR 5), `daily_wage_paid_when_closed` (BOOLEAN DEFAULT `false`), `compensation_policy` (`'EXTRA_PAY'|'COMP_OFF_ONLY'|'EXTRA_PAY_OR_COMP_OFF'`), `ft_extra_pay_multiplier`, `pt_pay_multiplier`, `pt_flat_bonus_thb`, `notes`, `is_active`, `created_by`, `updated_by`, `created_at`, `updated_at` — `UNIQUE (scope_code, calendar_date)`
- `holding.business_units`, `holding.business_partners`, `holding.business_partner_bank_accounts`, `holding.bank_accounts`, `holding.corporate_documents` (`legal_entity_id`, `doc_category`, `file_storage_path`), `holding.document_sequences`
- `holding.user_workspace_grants` (`workspace_role` รองรับ `'SUPER_ADMIN'|'SUPTHAVEE_STAFF'|'SUPTHAVEE_HR'|'PROP_MANAGER'|'AGRI_MANAGER'|'FNB_%'` รวมถึง `'FNB_EXECUTIVE'`, `hr_allowed_brand_codes` เก็บขอบเขตแบรนด์ของ `FNB_EXECUTIVE`), `holding.iam_hr_audit_logs`, `holding.liff_user_registrations`, `holding.backup_logs`
- `holding.system_integrations` (รวมคีย์ `'FNB_DAILY_SALES_LINE_DIGEST'` ชี้ไปห้อง `จัสมินพลัส-ระบบภายใน` `Cc599ced56932fa8e8a56b61febcbd38e` บน `SUPTHAVEE_MAIN`)
- `holding.line_channels`, `holding.line_oa_commands` (รวมคำสั่ง `สรุปยอด` / `FNB_DAILY_SALES_SUMMARY` `INTERNAL_ONLY`), `holding.line_group_routings` (`allow_chat_translate`, `auto_translate_enabled`, `translate_brand_scope`), `holding.line_operator_bindings`, `holding.translation_glossaries`, `holding.line_pending_media_buffers`, `holding.line_payment_slip_drafts`, `holding.line_webhook_logs`
- Key RPCs (`holding`): `get_user_access_context` (อัปเกรด `rev207` ขยายสาขาตามแบรนด์ที่ `FNB_EXECUTIVE` ได้รับมอบหมาย), `resolve_login_identifier`, `record_login_attempt`, `generate_unique_username`, `next_document_no`, `sync_supthavee_entity_and_system_settings`

---

## PART C: SCHEMA `fnb` — ร้านเครื่องดื่ม Lucky Cup & ชาทรตะโหมด (98 Tables — Theme: Red/Maroon)

- `fnb.branches` (`branch_code`, `brand_code`, `vat_branch_code`, `tax_billing_mode` `'BRANCH_OWN'|'HEAD_OFFICE'`, `is_hours_published`, `storefront_hours_json`, `branch_status`, `target_open_date`, `closing_time`, `shift_2_end`, `branch_line_group_id`, `branch_line_channel_code`, **`roster_free_checkin_enabled`**, **`gps_checkin_enabled`**, **`gps_latitude`**, **`gps_longitude`**, **`gps_radius_meters`**, **`require_checkin_photo`**)
- `fnb.storage_locations` (`FRONT_DISPLAY`, `SUB_STOCK`, `BACKROOM`, `WAREHOUSE`), `fnb.branch_storage_zones`, `fnb.store_ops_policies` (**`brand_menu_poster_urls`**, **`pause_overdue_backfill_alert`** `rev211`), `fnb.branch_item_par_levels` (ตั้งค่าครบ 19 รายการหลักของชาทร `rev208`)
- `fnb.mst_uoms`, `fnb.items` (`recipe_uom` `'g'|'ml'|'pcs'`, `base_uom_label`, `image_urls`, `reorder_point_count_qty`), `fnb.item_uom_conversions`, `fnb.item_vendor_packs`, `fnb.item_master_proposals`, `fnb.item_open_shelf_life_rules`
- `fnb.prep_bases`, `fnb.prep_base_lines`, **`fnb.prep_base_carry_logs`** (`branch_code`, `work_date`, `base_code`, `opening_available_ml`, `midday_brewed_ml`, `leftover_good_ml`, `discarded_expired_ml`, `brewed_tonight_ml`, `carry_to_tomorrow_ml`, `implied_consumed_ml`, `closing_photo_urls`, `recorded_by_name`, `notes` — ยกยอดเบสแช่เย็นและต้มบ่มข้ามคืนของชาทร)
- `fnb.menus` (`image_urls`, `image_captions`, `image_visibilities`, `line_search_keywords`), `fnb.menu_bom_lines`, `fnb.store_menu_proposals`, `fnb.pos_slip_categories` (`poster_image_urls`, `line_search_keywords`), `fnb.pos_menu_aliases`, `fnb.pos_unmapped_menu_queue`
- `fnb.bar_sauce_configs`, `fnb.bar_active_sauce_lots` (`lot_status`), `fnb.bar_wip_batches` (`batch_status` + Trigger **`trg_chatorn_weight_base_uom`** บังคับหน่วย `'g'` สำหรับ `SJ` และ `PL` `rev211`), `fnb.branch_daily_shortages`, `fnb.stock_void_requests` (`FVR-YYMMDD-XXXXX`)
- `fnb.shift_crew_rosters`, `fnb.shift_closings` (`verification_status` `'PENDING_CO_WORKER'|'PENDING_MANAGER_SOLO'|'VERIFIED_BY_CO_WORKER'`, **`is_late_backfill`**, **`late_backfill_hours`**, **`late_reason_category`**, **`late_reason_text`**, **`late_exec_ack_status`**, **`late_exec_ack_by_user_id`**, **`late_exec_ack_by_name`**, **`late_exec_ack_at`**, **`late_exec_ack_note`**), `fnb.shift_menu_sales`, `fnb.shift_drink_remake_logs`
- **`fnb.overdue_backfill_dismissals` (`rev211` NEW)**: `id`, `brand_code`, `branch_code`, `work_date`, `task_key` (`UNIQUE`), `dismissed_by_user_id`, `dismissed_by_name`, `reason`, `created_at`
- **`fnb.daily_sales_digest_dispatches` (`rev212` NEW)**: `id`, `work_date`, `dispatch_kind` (`'ALL_VERIFIED'`), `target_channel_code`, `target_group_id`, `expected_branch_codes`, `verified_branch_codes`, `total_net_sales`, `payload_summary_json`, `delivery_status`, `triggered_by`, `error_message`, `sent_at`, `created_at` — `UNIQUE (work_date, dispatch_kind)`
- **`fnb.branch_closing_sla_alerts` (`rev212` NEW)**: `id`, `work_date`, `branch_code`, `brand_code`, `alert_kind` (`'CLOSING_PLUS_30M'`), `closing_time_local`, `missing_stage`, `target_channel_code`, `target_group_id`, `delivery_status`, `error_message`, `sent_at`, `created_at` — `UNIQUE (work_date, branch_code, alert_kind)`
- `fnb.daily_openings`, `fnb.daily_eod_waste_items`, `fnb.daily_waste_logs`, `fnb.item_write_offs`, `fnb.stock_ledger`, `fnb.zone_stock_counts`, `fnb.zone_stock_count_lots`, `fnb.inventory_expiry_lots`, `fnb.display_chiller_lots`, `fnb.internal_zone_transfers`, `fnb.goods_receipts`, `fnb.goods_receipt_lines`, `fnb.store_reimbursements`, `fnb.branch_stock_requests`, `fnb.inter_branch_transfers`
- `fnb.employees` (`system_role` รองรับ `'FNB_EXECUTIVE'`, `scheduled_last_work_date`), `fnb.employee_employment_spells`, `fnb.employee_onboarding_links`, `fnb.role_permissions` (มี `FNB_EXECUTIVE` ครบทั้ง `LUCKY_CUP` & `CHATORN` `rev207`), `fnb.payroll_periods`, `fnb.payroll_items`, `fnb.wfm_*`, `fnb.sop_*`, `fnb.audit_export_profiles` (`QA_STANDARD` ครบทั้ง 2 แบรนด์ `rev208`), `fnb.accounting_audit_periods`, `fnb.audit_logs`
- Key RPCs (`fnb`): `set_fnb_monthly_period_lock` (อัปเกรด `rev207` รองรับ `FNB_EXECUTIVE` ตามแบรนด์และเขียนลง `fnb.audit_logs` + `holding.iam_hr_audit_logs`), `normalize_chatorn_weight_base_uom_trg` (`rev211`), `execute_governed_shift_takeover`, `reconcile_showcase_front_ledger_atomic`, `reconcile_ice_cream_two_zones_atomic`, `rollover_negative_bar_containers_atomic`, `issue_catch_weight_produce_slice`, `record_internal_zone_replenishment`, `void_bar_wip_batch_with_reversal`

---

## PART D: SCHEMAS `prop` & `agri` (Phase 35 & Phase 36 Skeleton)
- `prop.land_estates`, `agri.plantation_zones`

---

## PART E: SCHEMA `media` — Multi-Brand Media & Content Studio (6 Live Tables — Phase 37.2)
- `media.brand_kits`, `media.master_assets`, `media.episodes`, `media.episode_scenes`, `media.render_jobs`, `media.social_posts`
