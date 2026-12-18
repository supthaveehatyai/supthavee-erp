# Supthavee & Unified Holding ERP — Document & Governance Standards

มาตรฐานเอกสารและการควบคุมภายในอ้างอิงตาม GAAP/TFRS อัปเดตถึง Phase 34.95 / `FnBSystem rev133` (18/12/2569)

1. **ฝั่งทรัพย์ทวี (`public` — Document Taxonomy & TAS 2 / TFRS 15 Controls)**
   - รหัสเอกสารขาย/ลูกหนี้: `QT`, `SO`, `INV_DO`, `TAX_INV`, `CS_TAX`/`ABB` (`ABB-YYMM-XXXX`, Shopee `SPYYMM-XXXX`/`SPMM/XX`, Lazada `LZYYMM-XXXX`/`LZMM/XX`), `BN`, `REC`, `DEP_IN`, `AR_REFUND` (`SRF`), `AR_WRITEOFF` (`SWO`), `CN`
   - รหัสเอกสารซื้อ/เจ้าหนี้/คลัง/ค่าใช้จ่าย: `PO`, `AP_CASH`, `AP_INV` (ล็อก `vat_amount = 0`), `AP_TAX`, `BR`, `PAY`, `DEP_OUT`, `AP_REFUND` (`PRF`), `AP_WRITEOFF` (`PWO`), `AP_CN`, `STK_OB`, `STK_ADJ`, `MTO`, `TB`, `EXP` (Zero-Draft)
   - 3-Tier AP Tax: `1.1 CORP_VAT`, `1.2 RECEIPT_1_2` (`RCV-YYMM-XXXX`), `1.3 INTERNAL_1_3`; แยก `last_invoice_unit_price` ออกจาก `cost_price` (TAS 2); ใช้ RPC `get_erp_financial_kpis_and_profit` เป็นแหล่งคำนวณกำไรเดียว

2. **ฝั่งโฮลดิ้ง (`holding` — Multi-Entity Tax Billing Mode & Universal LINE OA Standards `rev132–rev133`)**
   - คลังเอกสาร `holding.corporate_documents` ในถังส่วนตัว `corporate_vault` (Signed URL 1 ชม.) และ Trigger ซิงก์สองทางระหว่าง `holding.legal_entities` (`SUPTHAVEE`) กับ `public.system_settings` (`id = 1`)
   - แยกที่อยู่จัดส่งหน้าร้าน (`Ship-To`) ออกจากโปรไฟล์ใบกำกับภาษี (`Bill-To`) ด้วย `fnb.branches.tax_billing_mode`: `'BRANCH_OWN'` (`LC-HDY 00001`, `LC-PSU 00002`) vs `'HEAD_OFFICE'` (`CT-KLN 00003`, `CT-BNP 00004`, `CT-NMM 00005` ออกในนาม บจก. จัสมิน พลัส สำนักงานใหญ่ `00000`)
   - คำสั่ง LINE OA มาตรฐานข้ามธุรกิจ: `#ออกใบกำกับภาษี` (Pure Copy-Ready Bubble), `#ที่อยู่`, `#แผนที่` (รูป `.jpg`/`.png` HTTPS ASCII Path + การ์ดนำทาง Google Maps), `#เวลาทำการ` (แสดงเฉพาะ `is_hours_published = true` พร้อมป้ายสถานะสด `Asia/Bangkok` และวันหยุดพิเศษหมดอายุอัตโนมัติ), `#qr`, `#โอนจ่าย` (`SYS-18`)

3. **ฝั่งเครื่องดื่มหลายสาขา (`fnb` — Single-Point Depletion & Maker-Checker Governance `rev130–rev131`)**
   - รหัสเอกสาร: `FGR-YYMM-XXXX` (รับของซ่อนทุน), `FRM-YYMM-XXXX` (เบิกสำรองจ่าย), `FBL-YYMMDD-XXXX` / `FBT-YYMMDD-XXXX` (ยืม/โอนขาดแบรนด์เดียวกัน), `ZTR-YYMMDD-XXXXX` (ย้ายโซนในร้าน), `WIP-YYMMDD-XXXXX` (ใบบาร์), **`FVR-YYMMDD-XXXXX` (`fnb.stock_void_requests` ใบขอยกเลิกเบิก/ย้ายคลัง)**, `IMP-YYMMDD-XXXXX`, `FCR-YYMM-XXXXXX`
   - กฎตัดสต็อกจุดเดียว: `OPEN_ITEM` ย้ายเข้า `FRONT_DISPLAY` สุทธิ `= 0` (Smart Source-Zone Cascade) แล้วตัดตอนขาย `POS_SALE_OUT`; `PREP_BASE` ตัดตอนกดต้มตาม `%` จุดเดียว ไม่ตัดซ้ำใน `POS_SALE_OUT`; ปิดกะบ่ายหักลบแก้วกะเช้าผ่าน `menuPeriodScope` พร้อม Idempotent Reset
   - กฎยกเลิกและแจ้งของหมด: การยกเลิกใบบาร์และย้ายคลังต้องอนุมัติผ่าน `/fnb/approvals` หรือ PIN 6 หลักของผู้จัดการกะ กลับรายการครบทั้งขาบวกและขาลบ (`bar_active_sauce_lots` ใช้ `'REPLACED_RESET'` ห้ามใช้ `'VOIDED'`); การแจ้งและยกเลิกแจ้งของหมดต้องยืนยัน PIN 6 หลักเสมอ
