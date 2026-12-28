# Supthavee & Unified Holding ERP — Database Schema Reference (Phase 33–34.102 Multi-Schema Verified + Phase 37 Active Spec)

อัปเดตล่าสุด: 18/12/2569 (18 ธันวาคม 2026 — `FnBSystem rev133`) — ครอบคลุมทั้ง 5 Schemas ที่ใช้งานจริงบน Supabase Cloud Production (`public`, `holding`, `fnb`, `prop`, `agri`) พร้อมข้อกำหนดผังห้องที่ 6 `media` สำหรับ Phase 37 ที่เปิดเฟสพัฒนาแล้ว

อัปเดตเพิ่ม: 28/12/2569 (28 ธันวาคม 2026 — **Phase 34.102 / `rev182`**) — คงรายการตารางและคอลัมน์เดิมทั้งหมด แล้วบันทึกคอลัมน์/สถานะที่เพิ่มในช่วง `rev172–rev182` จาก Schema Dump และโค้ดจริง

CRITICAL INSTRUCTION FOR AI: STRICTLY use the exact schema names, table names, column names, constraints, triggers, and RPC functions listed below. DO NOT invent or guess column names (e.g., use `holding.legal_entities.entity_name_th`, NEVER `legal_name`; use `holding.corporate_documents.legal_entity_id` and `doc_category`, NEVER `entity_id` or `category`; in `public` always use `mst_bank_accounts`, NEVER `bank_accounts`; in `fnb.bar_wip_batches` always use `batch_status`, NEVER `status`; in `fnb.bar_active_sauce_lots` `lot_status` only allows `'ACTIVE' | 'CONSUMED' | 'EXPIRED_DISCARDED' | 'EXPIRED_DUMPED' | 'REPLACED_RESET'` — NEVER `'VOIDED'`; in `fnb.items` keep `recipe_uom` strictly `'g' | 'ml' | 'pcs'` and NEVER send `shelf_life_value = 0`).

---

## PART A: SCHEMA `public` — บจก. ทรัพย์ทวี หาดใหญ่ จำกัด (Theme: Blue — ห้ามแก้ตารางเดิมโดยพลการ)

1. Master Data (`public`)
- `mst_bank_accounts` (PK: `id`, UNIQUE: `account_no` เช่น `902-0-74651-0`, `bank_name`, `account_name`, `branch_name`, `is_active`, `account_channel`, `is_primary_company`, `sort_order`, `qr_image_url`, `qr_storage_path`, `promptpay_note`, `qr_label`, `is_qr_customer_visible`)
- `mst_brands`, `mst_categories` (Self-FK `parent_id`), `mst_colors`, `mst_expense_categories`, `mst_asset_categories` (`depreciation_rate` = GENERATED ALWAYS), `mst_genders`, `mst_sizes`, `mst_uom`, `mst_wht_rates`, `mst_carriers`, `mst_document_taxonomy`, `mst_bundle_kits`, `mst_bundle_slots`, `mst_bundle_slot_models`

2. Core Entities, System Settings Sync, LINE OA & HR/Payroll (`public`)
- `system_settings` (Singleton `id = 1` — มี Trigger `trg_sync_system_settings_to_holding` ซิงก์สองทางอัตโนมัติกับ `holding.legal_entities` แถว `SUPTHAVEE`)
- `contacts`, `contact_bank_accounts`, `contact_persons`, `mst_employees`, `hr_payroll_periods`, `hr_payroll_items`, `line_known_groups`, `line_notification_logs`, `line_webhook_events_log`, `user_profiles`, `app_roles`, `system_parameters`, `parameter_change_requests`

3. Products, Factory Materials, Inventory, Production & Financials (`public`)
- `product_models`, `product_model_color_images`, `products` (~6,042 rows: `cost_price` = ทุนก่อน VAT TAS 2; `last_invoice_unit_price` = ราคาตามบิลสำหรับ Prefill), `vendor_product_mapping` (~6,357 rows), `sales_item_mappings`, `inventory_ledger` (`trans_type`, `qty`, `document_id`, `tx_date`), `product_boms`, `production_jobs`, `production_job_items`, `production_job_materials`, `production_job_operations`, `technician_rates`, `mst_material_categories`, `mst_materials`, `material_vendor_mappings`, `product_model_bom_materials`, `material_stock_ledger`
- `documents` (`sub_total`, `vat_type` ENUM `vat_calculation_type`), `doc_headers`, `document_items`, `expenses` (**`grand_total` = GENERATED ALWAYS — ห้ามส่งค่าเข้า Insert/Update**, FK `bank_account_id` -> `mst_bank_accounts.id`), `expense_items`, `expense_installments`, `bank_statement_imports`, `bank_statement_lines`, `bank_reconciliation_allocations`, `document_allocations`, `billing_note_items`, `payment_transactions`, `fixed_assets`, `asset_depreciation_ledger`, `accounting_periods`, `approval_logs`, `audit_logs`

---

## PART B: SCHEMA `holding` — ศูนย์โฮลดิ้ง, นิติบุคคล/แผนที่/เวลาทำการ, คู่ค้ากลาง, สมุดบัญชี/QR, LINE Command Hub & สิทธิ์ (`rev133`)

Storage Buckets: `company_assets` (PUBLIC, 5MB, เก็บโลโก้และรูปแผนที่ `maps/<ascii>-<ts>.jpg`), `payment_qr_codes` (PUBLIC, 5MB), `corporate_vault` (PRIVATE, 20MB), `hr_private_docs` (PRIVATE, 10MB), `fnb_operations` (10MB)

ตารางหลักใน `holding`:
- `holding.legal_entities` (**Updated `rev132–rev133`**): `id`, `entity_code`, `entity_type`, **`entity_name_th`**, `entity_name_en`, `tax_id`, `vat_branch_code` (`'00000'`), `vat_status`, `pp30_filing_mode`, `head_office_address`, `phone`, `email`, `logo_url`, `google_maps_url`, `map_image_url`, `map_image_storage_path`, `landmark_note`, `line_aliases` TEXT[], `is_hours_published` BOOLEAN (`SUPTHAVEE` = `true` จ.–ส. `08:30–18:30`), `storefront_hours_json` JSONB, `last_order_before_close_min`, `holiday_override_start/end/mode/open/close/note`, `lineman_url`, `grabfood_url`, `signatory_condition`, `governance_notes`, `primary_workspace`, `is_active`, `sort_order` + Trigger `trg_sync_supthavee_to_system_settings`
- `holding.business_units`, `holding.business_partners` & `holding.partner_bank_accounts`, `holding.bank_accounts` (สมุดบัญชีชาทร 3 สาขายังเป็น `"รอระบุเลขบัญชี"` รออัปเดตเลขจริง), `holding.corporate_documents` (`legal_entity_id`, `doc_category`, `file_storage_path`), `holding.user_workspace_grants`, `holding.line_channels`, `holding.line_oa_commands` (`SYS-17`), `holding.line_group_routings`, `holding.line_payment_slip_drafts`, `holding.system_integrations` (`SYS-18`), `holding.liff_user_registrations`, `holding.line_webhook_logs`, `holding.iam_hr_audit_logs`, `holding.backup_logs`
- Key RPCs (`holding`): `get_user_access_context`, `resolve_login_identifier`, `record_login_attempt`, `generate_unique_username`, `sync_supthavee_entity_and_system_settings`

---

## PART C: SCHEMA `fnb` — ธุรกิจร้านเครื่องดื่ม 2 แบรนด์ Lucky Cup & ชาทรตะโหมด (`rev133`)

- `fnb.branches` (**Updated `rev132–rev133`**): `branch_code` (`LC-HDY`, `LC-PSU`, `CT-KLN`, `CT-BNP`, `CT-NMM`), `brand_code`, `branch_name_th`, `legal_entity_id`, `business_unit_code`, `vat_branch_code` (`00001`..`00005`), **`tax_billing_mode` (`'BRANCH_OWN' | 'HEAD_OFFICE'`)**, `tax_invoice_address_override`, `address`, `phone`, `landmark_note`, `google_maps_url`, `map_image_url`, `map_image_storage_path`, `line_aliases` TEXT[], **`is_hours_published` BOOLEAN** (`LC-HDY` `07:00–20:00`, `LC-PSU` `08:00–21:00`; ชาทร `false`), `storefront_hours_json` JSONB, `last_order_before_close_min`, `holiday_override_start/end/mode/open/close/note`, `lineman_url`, `grabfood_url`, `branch_status` (`ACTIVE` | `PRE_OPENING` | `PIPELINE` | `INACTIVE`), `target_open_date` (`CT-BNP` = `2026-12-26`), `opening_time`, `closing_time`, `shift_1_start/end`, `shift_2_start/end`, `branch_line_group_id/label/channel_code`
- `fnb.storage_locations` (`FRONT_DISPLAY`, `SUB_STOCK`, `BACKROOM`, `WAREHOUSE`), `fnb.branch_storage_zones`, `fnb.mst_uoms`, `fnb.items` (`recipe_uom` `'g'|'ml'|'pcs'`, `base_uom_label`, `image_urls`)
- `fnb.prep_bases`, `fnb.prep_base_lines`, `fnb.menus`, `fnb.menu_bom_lines`, `fnb.store_menu_proposals`, `fnb.proposal_activity_logs`, `fnb.pos_slip_categories`, `fnb.pos_menu_aliases`, `fnb.pos_unmapped_menu_queue`
- `fnb.bar_sauce_configs`, `fnb.bar_active_sauce_lots` (**`lot_status` CHECK: `'ACTIVE' | 'CONSUMED' | 'EXPIRED_DISCARDED' | 'EXPIRED_DUMPED' | 'REPLACED_RESET'`**), `fnb.bar_sauce_lot_logs`, `fnb.branch_daily_shortages`, `fnb.bar_wip_batches` (`batch_status`)
- **`fnb.stock_void_requests` (`rev131` — RLS Enabled + `service_role`)**: `id`, `request_no` (`FVR-YYMMDD-XXXXX`), `brand_code`, `branch_code`, `work_date`, `target_type` (`'BAR_WIP_BATCH' | 'INTERNAL_ZONE_TRANSFER'`), `target_id`, `item_label`, `movement_detail`, `photo_url`, `reason`, `status` (`'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED'`), `approval_method`, `requested_by_user_id/name`, `reviewed_by_user_id/name`, `review_note`, `reversal_summary`
- `fnb.shift_closings`, `fnb.shift_menu_sales` (`full_day_slip_qty`, `morning_subtracted_qty`, `qty_sold`, `is_bom_deducted`), `fnb.shift_drink_remake_logs`, `fnb.daily_eod_waste_items`, `fnb.daily_waste_logs`, `fnb.item_write_offs`, `fnb.stock_ledger`, `fnb.zone_stock_counts`, `fnb.inventory_expiry_lots`, `fnb.display_chiller_lots`, `fnb.internal_zone_transfers`, `fnb.goods_receipts`, `fnb.goods_receipt_lines`, `fnb.store_reimbursements`, `fnb.branch_stock_requests`, `fnb.employees`, `fnb.wfm_*`, `fnb.operation_change_requests`, `fnb.audit_logs`, `fnb.accounting_audit_periods`
- Key RPCs (`fnb`): `issue_bar_wip_batch` (Smart Source-Zone Cascade), `void_bar_wip_batch_with_reversal` (Double-Entry Reversal + `REPLACED_RESET`), `void_internal_zone_transfer_with_reversal` (`rev131`), `record_internal_zone_replenishment`, `get_executive_inventory_overview`, `get_branch_live_snapshot_fast`, `sync_zone_count_to_stock_ledger`

---

## PART D: SCHEMAS `prop` & `agri` (Skeleton Master Tables — Phase 35 & Phase 36)
- `prop.land_estates`, `agri.plantation_zones`

---

## PART E: ACTIVE PHASE 37 SCHEMA `media` — Multi-Brand Media & Content Studio (`[✅ 37.1 เสร็จ] [📝 37.2A migration พร้อมตรวจทาน ยังไม่รันบน Cloud]`)

อัปเดต 19/12/2569 — Step 37.1 (`tools/media-worker/auto_editor.py` **MediaWorker rev03** + คลัง `C:\STV_MEDIA\`) เสร็จแล้ว ไฟล์ SQL คือ `supabase/migrations/20261219_phase37_2_media_studio_schema.sql` ยังไม่ถูกนำไปรันบน Supabase ช่วงหน้าร้านเปิด รหัสแบรนด์คือ `OWEN108` (Owen108, โฟลเดอร์ `owen108`) ไม่ใช้ `POWEN_LAB` / `P'Owen Lab` อีก ตัวตัดคลิปยังรับ alias เก่าแล้วแปลงเป็น `OWEN108`

- Schema `media` แยกจาก `public` และ `fnb` ทั้งสิ้น RLS เปิดและมี policy เฉพาะ `service_role`
- Storage bucket `media_studio` เป็น PRIVATE ขนาด 100MB (`104857600` bytes) พาธ ASCII เท่านั้น ไม่มี policy ให้ `anon` หรือ `authenticated`
- ตาราง 6 ตาราง:
  - `media.brand_kits` (`brand_code` UNIQUE: `OWEN108` slug `owen108` display `Owen108` highlight `#E6B655` outline `#2B1E16` และ `legacy_alias = POWEN_LAB`; `SUPTHAVEE` slug `supthavee`; `LUCKY_CUP` slug `lucky_cup`; `CHATORN` slug `chatorn`)
  - `media.master_assets` (`asset_role` = `CHARACTER_STILL` | `BGM` | `LOGO` | `FONT` | `OTHER`) ซีดพี่โอเว่น: `Owen-D.jpeg`, `Under_the_Softened_Sky.mp3` ที่ `owen108/_brand_kit/`
  - `media.episodes` (`episode_code`, `voice_align_start_sec`, `voice_align_end_sec`, `output_duration_sec`, `calibrated_chars_per_sec`, `pipeline_revision`)
  - `media.episode_scenes` (`scene_no`, `captions` JSONB, `align_start_sec`, `align_end_sec`, `duration_sec`)
  - `media.render_jobs` (`job_status` = `QUEUED` | `RUNNING` | `PREVIEW_READY` | `APPROVED` | `FAILED` | `CANCELLED`)
  - `media.social_posts` (`platform` = `YOUTUBE_SHORTS` | `FACEBOOK_REELS` | `TIKTOK` | `X`; TikTok บังคับ `publish_mode = PULL_FROM_URL`)
- ตอนอ้างอิง `001-SkyBrightDark` สถานะ `RENDERED` / `MediaWorker rev03`: เสียงพูดเรียงฉาก 0.00–77.46 วินาที (9 ฉากต่อเนื่อง), ไฟล์จบ 79.27 วินาที, `calibrated_chars_per_sec = 11.68`
- หน้าเว็บ `/holding/media-studio` ยังไม่ถูกสร้างในขั้นนี้ ขอบเขตที่เหลือของ Step 37.2 คือ AI Storyboard Generator, Read-Only ERP Product Bridge, Web Teleprompter พากย์เสียงสด, Copy Prompt Pack, Hybrid Dropzone (เฉพาะ Super Admin) จากนั้น Step 37.3 คือ `tools/media-worker/worker.py` Queue Daemon และ Preview Gate และ Step 37.4 คือ Social Publishing Hub (YouTube Shorts, Facebook Reels, TikTok `PULL_FROM_URL`, X API v2)

---

## PART F: PHASE 34.96–34.102 / `rev172–rev182` — คอลัมน์และสถานะที่เพิ่มบน Cloud (Additive)

อัปเดต 28/12/2569 — ไม่ลบรายการ PART A–E ด้านบน ใช้ชื่อคอลัมน์ตาม Schema Dump และโค้ดจริงเท่านั้น

### F1. ขายปลีกมือถือและชนยอดกรุงไทย (`rev172–rev173`)
- `documents.attachments` JSONB เก็บก้อน `MOBILE_POS_META` ของร่างขายปลีกมือถือ `/sales/mobile-pos` ก่อนออกเลข `ABB-YYMM-XXXX`
- `bank_statement_lines.tx_code`, `bank_statement_lines.channel`, `bank_statement_lines.row_hash` — ตัวแกะ Statement แยกคอลัมน์รายการกับช่องทาง ฝั่งแอปคำนวณ dual hash (`row_hash` + `legacy_row_hash`) เพื่อจับคู่ไฟล์เก่า
- `contact_bank_accounts.account_category = 'CUSTOMER_PAYER'` สำหรับจำเลขบัญชีผู้โอนของลูกค้า
- สถานะพักเงินรับรอพิสูจน์ผู้โอน: `bank_statement_lines.reconcile_status = 'SUSPENSE'`, `match_status = 'SUSPENSE'`, `match_type = 'SUSPENSE_UNIDENTIFIED'` และหมายเหตุขึ้นต้น `[SUSPENSE]`
- คำนวณย้อนกลับภาษีหัก ณ ที่จ่าย 1/2/3/5% จากฐานก่อน VAT ของเอกสาร (`net_before_vat` / ฐานก่อน VAT) ไม่ถอดจากยอดรวมหลัง VAT

### F2. IAM 2 มิติและ KYC ส่วนตัว (`rev174–rev175` / SQL Phase 34.98–34.99)
- `public.app_roles`: `default_landing_path`, `sort_order`, `is_system_builtin` และบทบาท `store_pos` ที่ลงจอด `/sales/mobile-pos`
- `public.user_profiles.data_access_scope` = `ALL` | `TEAM` | `OWN`
- `holding.user_workspace_grants.default_landing_path`
- `public.mst_employees.user_id` ผูกบัญชีผู้ใช้กับทะเบียนพนักงาน
- `public.mst_employees` คอลัมน์ KYC: `title_th`, `first_name_en`, `last_name_en`, `phone`, `id_card_expiry_date`, `is_lifetime_id_card`, `id_card_storage_path`, `bank_book_storage_path`
- ถังส่วนตัว `hr_private_docs` (`public = false`) เก็บรูปบัตรประชาชนและสมุดบัญชี สำเนาพิมพ์มีเส้นขีดคร่อมและลายน้ำ PDPA
- ตารางสิทธิ์ทรัพย์ทวี 16 หน้าจอย่อย: `dashboard_overview`, `profit_analysis`, `sales_mobile_pos`, `sales_catalog`, `sales_documents`, `contacts_master`, `products_master`, `purchases_gr`, `inventory_ledger`, `production_kanban`, `sales_reconcile`, `finance_customer_deposits`, `finance_ap_ar`, `finance_tax_periods`, `finance_payroll`, `settings_system`
- Guardrails 7 ข้อ: `can_view_cost_price`, `can_issue_official_doc`, `can_void_issued_doc`, `can_edit_price_discount`, `can_approve_within_limit`, `can_export_accounting`, `can_manage_users_roles`

### F3. ซื้อแก้ขัด จำราคาผู้ขาย และปัดเศษท้ายบิล (`rev178–rev179` / `rev182` / SQL Phase 34.100)
- `documents.is_spot_purchase` — โหมดซื้อแก้ขัดข้ามเจ้า ปกป้องราคามาตรฐานโรงงานหลัก
- `public.vendor_product_mapping`: `last_invoice_unit_price`, `last_invoice_vat_mode`, `last_ex_vat_unit_cost`, `last_purchased_at`
- `contacts.ocr_pattern_config` JSONB จำเกณฑ์ปัดเศษรายหน่วยและยอดรวมท้ายบิลประจำผู้ขาย (`BILL_TOTAL_ROUNDING_RULES`, `ADJUST_TAX_BASE` | `PAYABLE_ONLY`)
- สูตรกลาง `computeReceiptFinancialSnapshot` ใน `lib/utils/vendor-calc-mode.ts` เป็นแหล่งยอด TAS 2 / VAT / Grand Total ชุดเดียวของหน้าตรวจรับ, `SaveToLedgerDialog` และพรีวิวคีย์มือ

### F4. LINE แปลภาษาและ OCR รับสินค้า (`rev180–rev181`)
- `holding.line_group_routings.allow_chat_translate`, `holding.line_group_routings.auto_translate_enabled`
- REST `/api/procurement/ocr` (`maxDuration = 120`) รับรูปบิลที่บีบอัดฝั่งเบราว์เซอร์ไม่เกินด้านยาว 1850px JPEG 0.86 และบันทึกโควตาโมเดล `dead_models` / `exhausted_models`
