# Supthavee & Unified Holding ERP — Document & Governance Standards

มาตรฐานเอกสารและการควบคุมภายในอ้างอิงตาม GAAP/TFRS และหลัก ERP สากล อัปเดตถึง **Phase 35.1 / `rev213` (01/01/2570)**

1. **ฝั่งทรัพย์ทวี (`public` — Sales POS, Reconcile, Procurement Rounding/Spot-Buy & TAS 2 Controls)**
   - **รหัสเอกสารขาย/ลูกหนี้**: `QT`, `SO`, `INV_DO`, `TAX_INV`, `CS_TAX`/`ABB` (หน้าร้าน `ABB-YYMM-XXXX`, Shopee `SPYYMM-XXXX`/`SPMM/XX`, Lazada `LZYYMM-XXXX`/`LZMM/XX`), `BN`, `REC`, `DEP_IN`, `AR_REFUND` (`SRF`), `AR_WRITEOFF` (`SWO`), `CN`
   - **ธรรมาภิบาล Mobile Retail POS (`rev172`)**: พนักงานหน้าร้านใช้ `/sales/mobile-pos` บันทึกขายปลีก แสดง QR และตรวจสลิป OCR เพื่อสร้าง **ร่างบิล `ABB` พร้อมจองสต็อกชั่วคราว (Soft Reservation)** เท่านั้น การออกเลขเอกสารภาษี `ABB` จริงต้องผ่านการกดอนุมัติจากผู้บริหาร (Segregation of Duties)
   - **ธรรมาภิบาลการชนยอด Statement กรุงไทย (`rev173`)**: คำนวณย้อนกลับภาษีหัก ณ ที่จ่าย (WHT) จากยอดฐานก่อน VAT (`pre-VAT base`) เสมอ; จำเลขบัญชีผู้โอนใน `contact_bank_accounts`; ยอดเงินฝากไร้สลิปต้องพักเข้าสถานะ `SUSPENSE`
   - **รหัสเอกสารซื้อ/เจ้าหนี้/คลัง/ค่าใช้จ่าย**: `PO`, `AP_CASH`, `AP_INV` (`vat_amount = 0`), `AP_TAX`, `BR`, `PAY`, `DEP_OUT`, `AP_REFUND` (`PRF`), `AP_WRITEOFF` (`PWO`), `AP_CN`, `STK_OB`, `STK_ADJ`, `MTO`, `TB`, `EXP` (Zero-Draft)
   - **Spot-Buy LPP Shield & Whole-Baht Bill Rounding (`rev178–rev182`)**:
     - บิลซื้อเฉพาะกิจจากแหล่งอื่น (`documents.is_spot_purchase = true`) ห้ามเขียนทับราคาตั้งต้นคู่ค้าหลักบน Master SKU (LPP Shield) แต่แยกจำประวัติราคาตามคู่ค้าใน `vendor_product_mapping`
     - การปัดเศษยอดรวมท้ายบิลเป็นจำนวนเต็มบาทซิงก์ผ่าน `computeReceiptFinancialSnapshot` ตรงกันทั้งตารางตรวจ OCR, `SaveToLedgerDialog`, และพรีวิวรับสินค้ามือ

2. **ฝั่งโฮลดิ้ง (`holding` — Unified IAM, PDPA KYC Vault, Enterprise Calendar & Multi-Channel LINE Governance `rev174–rev213`)**
   - **Scoped Executive RBAC (`FNB_EXECUTIVE` — `rev207`)**: ผู้บริหารสายธุรกิจเครื่องดื่มได้รับสิทธิ์เต็มภายในห้อง `fnb` ตามแบรนด์ที่ระบุใน `hr_allowed_brand_codes` โดย `is_super_admin` ต้องเป็น `false` เสมอ (ไม่เห็นปุ่มสลับข้ามไปทรัพย์ทวี สวนยาง บ้านเช่า หรือศูนย์โฮลดิ้ง และแก้ไขตาราง Role Matrix ไม่ได้) การปลดล็อกงวดบัญชีรายเดือนต้องระบุเหตุผลอย่างน้อย 3 ตัวอักษรและบันทึก Tracing Audit ลงทั้ง `holding.iam_hr_audit_logs` และ `fnb.audit_logs`
   - **2-Step Destructive Action Guard (`rev207`)**: การรีเซ็ตรหัส PIN พนักงานเป็น `555555` ต้องผ่านป๊อปอัปยืนยันแสดงชื่อและ `Username` เป้าหมายก่อนเสมอ
   - **Unified Enterprise Operating Calendar (`rev213`)**: ปฏิทินกลาง `holding.enterprise_calendar_days` เป็น Single Source of Truth ของวันปิดร้าน วันเปิดเวลาพิเศษ และวันหยุดนักขัตฤกษ์ทั้งฝั่ง `SUPTHAVEE`, `LUCKY_CUP`, และ `CHATORN` สำหรับพนักงานรายวัน (`DAILY_WAGE`) วันปิดร้าน (`STORE_CLOSED`) มีค่าเริ่มต้นเป็นไม่จ่ายค่าแรงรายวัน ยกเว้นวันที่ผู้บริหารติ๊กอนุมัติ `daily_wage_paid_when_closed = true` เป็นรายครั้ง
   - **PDPA HR KYC Vault (`rev175`)**: รูปบัตรประชาชนและสมุดบัญชีพนักงานทุกสายธุรกิจต้องเก็บในถังส่วนตัว `hr_private_docs` และเปิดดู/พิมพ์สำเนาผ่าน Viewer ที่ตีลายน้ำขีดคร่อมอัตโนมัติ
   - **Multi-Entity Tax Billing Mode**: แยกที่อยู่จัดส่งออกจากหัวใบกำกับภาษีด้วย `fnb.branches.tax_billing_mode` (`'BRANCH_OWN'` สำหรับ `LC-HDY 00001`, `LC-PSU 00002` vs `'HEAD_OFFICE'` สำหรับชาทร `00003–00005` ออกในนามสำนักงานใหญ่ `00000`)
   - **Cross-Business LINE Sales Digest & Confidentiality (`rev212`)**: รายงานสรุปยอดขายประจำวันของ บจก. จัสมิน พลัส ยิงอัตโนมัติผ่าน `SUPTHAVEE_MAIN` (`@hzr1801v`) เข้าเฉพาะห้อง `จัสมินพลัส-ระบบภายใน` หลังคู่กะทุกสาขาที่เปิดขายจริงในวันนั้นกดยืนยันรหัส PIN 6 หลักครบถ้วน (`VERIFIED_BY_CO_WORKER` หรือกะเดี่ยว `PENDING_MANAGER_SOLO`) และคำสั่ง `#สรุปยอด` จำกัดสิทธิ์เฉพาะห้องภายในของผู้บริหารเท่านั้น

3. **ฝั่งเครื่องดื่มหลายสาขา (`fnb` — Stock Integrity, Ghost QA Isolation & Closing SLA `rev130–rev213`)**
   - **รหัสเอกสาร**: `FGR-YYMM-XXXX`, `FRM-YYMM-XXXX`, `FBL-YYMMDD-XXXX`, `FBT-YYMMDD-XXXX`, `ZTR-YYMMDD-XXXXX`, `WIP-YYMMDD-XXXXX`, `FVR-YYMMDD-XXXXX` (`fnb.stock_void_requests`), `IMP-YYMMDD-XXXXX`, `FCR-YYMM-XXXXXX`
   - **Server-Gateway Ghost Read-Only Shield (`rev209–rev210`)**: การเข้าสำรวจหน้าจอมือถือพนักงาน LIFF ของผู้บริหาร (`👻 โหมดมนุษย์ล่องหน`) ห้ามเพิ่มชื่อลงในที่นั่งกะจริง ห้ามเขียน `localStorage` และต้องบล็อกคำสั่งเขียนข้อมูลทุกชนิดที่ท่อฐานข้อมูลกลาง (`x-fnb-ghost-readonly: 1` ใน `lib/holding/schema-db.ts` & `lib/fnb/rpc.ts`)
   - **กฎหน่วยตวงและตัดสต็อกจุดเดียว**: `PREP_BASE` และเลมอนไม่ตัดซ้ำตอนขาย; ซอสสตรอว์เบอร์รี่กวน (`SJ`) และไข่มุกต้ม (`PL`) ของชาทรใช้หน่วยกรัม (`g`) เสมอ (`trg_chatorn_weight_base_uom`) โดย `PL` เคลียร์สิ้นวันไม่ยกยอดแช่เย็นข้ามคืน; การนำเข้าไฟล์ `ยอดขายตามตัวเลือก` คู่กับ `ยอดขายตามสินค้า` ของ Wongnai POS ต้องดึงเฉพาะจำนวนท็อปปิ้งมาตัดสต็อกโดยไม่บวกยอดเงินขายซ้ำ; และสาขาที่ยังไม่ยืนยัน PIN หลังเวลาปิดร้าน `+30 นาที` จะได้รับแจ้งเตือนเข้ากลุ่ม LINE สาขาสูงสุดวันละ 1 ครั้ง
