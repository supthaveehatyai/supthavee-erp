# Supthavee ERP - Database Schema Reference

> แหล่งที่ยืนยันกับ Production ถึง Phase 31.2 คือไฟล์ราก [`database-schema.md`](../database-schema.md) คู่นี้เป็นสำเนาโครงเดิม ห้ามใช้ชื่อตารางจากไฟล์นี้ทับไฟล์ราก

**CRITICAL INSTRUCTION FOR AI:** STRICTLY use the table names listed below. DO NOT invent, assume, or create new tables. If a required table is not on this list, STOP and ask the user for clarification.

*(Note:* `bank_accounts` *is DEPRECATED. ALWAYS use* `mst_bank_accounts` *for bank data).*

## 1. Master Data (ตารางข้อมูลหลัก)
- `mst_bank_accounts` (สมุดบัญชีธนาคารบริษัท)
- `mst_carriers` (บริษัทขนส่งปลายทาง 12 เจ้า เชื่อม `contacts` — `carrier_id`, `carrier_code`, `carrier_name`, `contact_id`, `carrier_tier` `PRIMARY_MONTHLY` | `OCCASIONAL`, `requires_monthly_receipt`, `tax_id`, `branch_code`, `phone`, `address`, `default_wht_rate`, `sort_order`, `is_active`; สรุปรายเดือนผ่าน `vw_carrier_freight_summary`)
- `mst_brands` (แบรนด์สินค้า)
- `mst_categories` (หมวดหมู่สินค้า — `category_code`, `category_name`, `parent_id` nullable, `is_active` Soft Delete; Parent รหัส 1 ตัวอักษร / Child 2 ตัวอักษรตัวแรกสืบทอดจากแม่; จัดการผ่าน Master Data Hub `/settings/master-data?tab=categories`)
- `mst_colors` (สีมาตรฐาน - ล็อก 3 ตัวอักษรพิมพ์ใหญ่)
- `mst_expense_categories` (หมวดหมู่ค่าใช้จ่าย)
- `mst_wht_rates` (อัตราหัก ณ ที่จ่ายมาตรฐาน — `wht_name`, `wht_rate`, `is_active`; RLS: authenticated SELECT)
- `mst_asset_categories` (หมวดหมู่สินทรัพย์ถาวร — `category_code`, `useful_life_years`, `depreciation_rate`)
- `mst_genders` (เพศ/ทรงเสื้อ)
- `mst_sizes` (ไซส์มาตรฐาน Global Size รวมถึงไซส์บริการ — `size_code` สูงสุด 2 ตัวอักษร, `size_label`, `sort_order` Gap of 10, `is_active` Soft Delete; จัดการผ่าน Master Data Hub `/settings/master-data`)

## 2. Core Entities (องค์กร, ผู้ใช้, ตั้งค่า)
- `contacts` (คู่ค้า Multi-Role: `contact_roles` VARCHAR[] — `Customer` / `Vendor` / `Carrier` / `Technician` เท่านั้น — ไม่ใช้ `contact_type`)
- `contact_persons` (ผู้ติดต่อภายใต้คู่ค้า)
- `user_profiles` (โปรไฟล์พนักงาน/ผู้ใช้งาน — `data_access_scope` IN ('ALL','OWN'), `approval_limit`)
- `app_roles` (สิทธิ์การใช้งาน Dynamic RBAC — `accessible_modules` JSONB: sales, purchases, inventory, finance, settings; Phase 20 Report Center: หน้า `/finance/tax-reports` และ API `/api/finance/export-tax` อนุญาตเฉพาะ `role_code` ในกลุ่ม admin / finance / manager / accountant และบล็อกบทบาทหน้างาน sales / store / warehouse / ช่าง แม้โมดูล finance จะเป็น true)
- `system_settings` (ตั้งค่าระบบบริษัท Singleton)
- `system_parameters` (ค่า config ปัจจุบัน — `param_key` PK, `param_value` JSONB, `data_type`; RLS: authenticated SELECT, write ผ่าน service_role; `GEMINI_MODEL_VERSION` คือชื่อโมเดล OCR ถ้า 404 ระบบค้นหาโมเดล flash จาก Google API)
- `parameter_change_requests` (คำขอแก้ config แบบ Maker-Checker — `param_key` FK, `status` PENDING|APPROVED|REJECTED; RLS: service_role only)

## 3. Products, Inventory & Production (สินค้า, คลัง, ผลิต)
- `product_models` (รุ่นสินค้า - Phase 1 ของการสร้าง Matrix — มี `is_service`, `is_raw_material`, `is_manufactured` Make vs Buy, `base_uom_id`, `purchasing_uom_id` หน่วยซื้อ bulk, `uom_conversion_factor` อัตราแปลง 1 หน่วยซื้อ → N หน่วยฐาน; Hard Delete รุ่นได้เฉพาะเมื่อ SKU ย่อยยังไม่ถูกใช้ใน `inventory_ledger` / `document_items` — ถ้ามีการเดินรายการแล้วให้ปิดใช้งาน `is_active` แทน)
- `products` (สินค้า SKU ย่อย - Phase 2)
- `mst_uom` (หน่วยนับรับเข้า — `uom_code`, `uom_name`, `default_multiplier`, `allow_custom_multiplier`, `sort_order`, `is_active`)
- `vendor_product_mapping` (การผูกรหัสสินค้าซัพพลายเออร์ — เก็บ `purchase_uom_code` และ `conversion_factor` ตอน Confirm Mapping)
- `inventory_ledger` (สมุดบัญชีคลังสินค้า - ควบคุมการเข้าออกสต็อก)
- `production_jobs` (ใบสั่งผลิต / งาน MTO — `finished_model_id` nullable, `target_quantity`, `estimated_completion_date`, `ref_document_id` → documents, `ref_document_item_id` → document_items.id สำหรับแยกการ์ดตามบรรทัดบริการ, `mockup_image_url`, `remark`; สถานะ Kanban: PLANNED / IN_PROGRESS / QA / COMPLETED; Phase 14 Tiered Storage: `storage_tier`)
- `production_job_items` (รายการ SKU/ไซส์ ต่อใบสั่งผลิต — `job_id`, `product_id`, `quantity`)
- `production_job_materials` (BOM Snapshot ต่อใบสั่งผลิต — `job_id`, `raw_material_model_id`, `uom_id`, `planned_qty`, `cost_price_snapshot`)
- `production_job_operations` (ขั้นตอนการผลิตและค่าแรง In-house Routing / SAP Yield Confirmation — `job_id` → production_jobs, `operation_name`, `technician_id` → contacts, `confirmed_qty` ยอดยืนยัน, `unit_wage` ค่าแรงต่อหน่วยจาก Rate Card, `wage_cost` = confirmed_qty × unit_wage, `remark` เหตุผลเมื่อ override unit_wage, `technician_bill_id` โยง TB, `status` PENDING|COMPLETED — แยกจาก Service Assignment บน document_items)
- `product_boms` (สูตรการผลิต — `finished_model_id`, `raw_material_model_id`, `uom_id`, `quantity_required`, `waste_percent`)
- `service_tracking` (ติดตามสถานะงานบริการ)
- `technician_rates` (เรตค่าแรงช่าง — FK `service_model_id` → `product_models.id`, `technician_id` → `contacts.id`)

## 4. Documents & Financials (เอกสารและการเงิน)
- **Document Conversion Lineage:** `QT` → `SO` → `INV_DO / TAX_INV / CS_TAX / ABB` → `REC` (ห้ามข้าม SO เด็ดขาด)
- **SO (ใบสั่งขาย):** ใช้ยืนยันคำสั่งซื้อ, จองสต็อก (Soft Allocation / ATP), และส่งงานผลิต (MTO)
- **Soft Allocation (ATP):** `Available Stock = Physical Stock (Σ inventory_ledger) − Committed Stock (Σ SO ISSUED qty ที่ยังไม่ออกบิล)`
- **Inventory Adjustments:** `STK_OB` (ยอดยกมา · Prefix **SOB-YYMM-XXXX**) และ `STK_ADJ` (ปรับปรุงสต็อก · Prefix **SAD-YYMM-XXXX**) บันทึกผ่าน `inventory_ledger` และสร้าง Audit Trail เสมอ
- **Period Closing:** ฟังก์ชัน `is_period_closed(doc_date)` — หากงวดถูกปิด (`accounting_periods.is_closed = true`) ห้าม INSERT/UPDATE/DELETE เอกสารและค่าใช้จ่ายในเดือนนั้น
- `documents` / `doc_headers` / `doc_details` (เอกสารหลัก — `doc_type` รวม `TB` สรุปวางบิลช่าง; มี `approval_status`, `approved_by`, `approved_at`, `created_by`, `remark` TEXT เหตุผลการยกเลิกเมื่อ `status = VOID`; Phase 19 One-Time Customer: `sales_channel` VARCHAR(50) เช่น SHOPEE/LAZADA/TIKTOK/STORE/DIRECT, `ecommerce_order_no` VARCHAR(100), `ecommerce_buyer_name` VARCHAR(255), `tracking_no` VARCHAR(100), `one_time_address` TEXT — คอลัมน์เหล่านี้เป็น NULL ได้เพื่อไม่กระทบเอกสาร B2B เดิม)
- `document_items` (รายการสินค้าในเอกสาร — งานบริการเก็บ `technician_id`, `wage_cost`, `technician_bill_id`; MTO ใช้ `production_status` = NONE / IN_PRODUCTION / COMPLETED; Phase 17: `mockup_image_url` รูป Mockup รายบรรทัดใน bucket `production_attachments`, `is_sent_to_production` BOOLEAN หลังกดส่งงานผลิต)
- `document_allocations` (การจัดสรรเอกสาร เช่น ตัดมัดจำ)
- `billing_note_items` (รายการใบวางบิล)
- `expenses` (บิลค่าใช้จ่าย / OPEX — มี `approval_status`, `approved_by`, `approved_at`, `is_installment`, `total_interest_amount`, `remark` TEXT เหตุผลการยกเลิกเมื่อ `status = VOID`)
- `expense_installments` (งวดผ่อนชำระ — `expense_id`, `installment_period`, `due_date`, `principal_amount`, `interest_amount`, `total_installment`, `is_paid`)
- `approval_logs` (Phase 14 Maker-Checker — ประวัติอนุมัติ/ปฏิเสธ: `document_id`, `expense_id`, `action`, `actor_id`, `comments`, `created_at` — RLS: service_role only)
- `accounting_periods` (งวดบัญชีรายเดือน — Period Closing: `period_year`, `period_month`, `is_closed`, `closed_at`, `closed_by`)
- `fixed_assets` (ทะเบียนสินทรัพย์ถาวร — `asset_code`, `asset_name`, `category_id`, `location`, `acquisition_date`, `acquisition_cost`, `salvage_value`, `useful_life_months`, `accumulated_depreciation`, `net_book_value`, `status`, `expense_id`, `warranty_expiry_date`, `attachment_urls`)
- `asset_depreciation_ledger` (สมุดค่าเสื่อมรายเดือน — `asset_id`, `period_id` → `accounting_periods`, `depreciation_date`, `depreciation_amount`, `accumulated_depreciation`, `net_book_value`, `is_prorated`)
- `payment_transactions` (ธุรกรรมการรับ/จ่าย)
- `payment_allocations` (การตัดยอดหนี้ Knock-off)
- `payment_slips` (สลิปโอนเงิน — Phase 14 Tiered Storage: `storage_tier` ENUM `storage_tier_type` ('CLOUD','NAS') default CLOUD, `nas_archive_url`)

## 5. System & Auditing (ระบบและการตรวจสอบ)
- `audit_logs` (ประวัติการเปลี่ยนแปลงข้อมูล JSONB)

## 6. Database Views (มุมมองข้อมูลสำหรับ Report)
- `vw_monthly_profit_summary` (`product_cogs`, `wage_cogs`, `cogs` = เสื้อเปล่า + ค่าแรง)
- `vw_sales_profit_analysis` (กำไรต่อบิล — `product_cogs` + `document_items.wage_cost` = `total_cogs`)
- **Phase 19 VAT Ledger / Report Center:** รายงานภาษีขายดึงจาก `documents` ที่ `doc_type` IN (`TAX_INV`, `CS_TAX`, `ABB`) และรายงานภาษีซื้อจาก `AP_TAX` (สถานะ ISSUED/PAID) — ไม่มีตารางแยก ใช้ `contacts.tax_id` / `contacts.branch_code` และ `ecommerce_buyer_name` เมื่อเป็นลูกค้าแพลตฟอร์ม; ทะเบียนเอกสารเพิ่มเติม: `INV_DO` จาก `documents`, `EXP` จาก `expenses` (`expense_date`, `vendor_id` → `contacts`), `PAY` จาก `documents.doc_type = PAY` (ใบสำคัญจ่าย — `payment_transactions` เป็นรายการย่อยของเอกสาร PAY)
- **Phase 19 CPD One-Time Customer:** บิล E-Commerce (`SHOPEE`/`LAZADA`/`TIKTOK`) หรือเงินสดหน้าร้าน (`ABB`/`CS_TAX`) ที่ไม่ระบุ `contact_id` ให้ stamp Dummy Contact จาก `SYSTEM_CONTACTS` (`CASH_STORE` / `SHOPEE` / `LAZADA`) — ไม่สร้าง Contact ใหม่; `TAX_INV` + `STORE` บังคับ Master Data จริง; พิมพ์บิลใช้ `ecommerce_buyer_name` / `one_time_address` แทนชื่อและที่อยู่จาก Master เมื่อมีค่า

## 7. Holding และ FnB ที่เพิ่มถึง FnBSystem rev119

นิยามเต็มอยู่ที่ [`database-schema.md`](../database-schema.md) รายการนี้คือตารางและคอลัมน์ที่โค้ดเรียกเพิ่ม

- `holding.document_sequences`, `holding.line_group_routings` (`group_label`, `default_branch_code`, คู่ `channel_code, group_id`), `holding.line_oa_commands`, `holding.system_integrations` (`config_json`), `holding.line_pending_media_buffers`, `holding.line_payment_slip_drafts`, `holding.business_partners`, `holding.business_partner_bank_accounts`
- `holding.backup_logs` เพิ่ม `checksum_sha256`, `legal_entity_id`
- `fnb.branches.vat_branch_status`
- `fnb.goods_receipts` เพิ่ม `paid_from_bank_account_id`, `paid_at`, `payment_slip_url` คู่กับ `paid_bank_account_id` เดิม
- `fnb.store_reimbursements.paid_from_bank_account_id` คู่กับ `paid_from_bank_id`
- `fnb.payroll_items.paid_from_bank_account_id`
