# System Blueprint: Supthavee ERP SuperApp

Version: 34.93 (17 ธันวาคม 2569 — สถานะล่าสุด FnBSystem rev119 เนื้อหาทรัพย์ทวี Phase 1–32.4, โฮลดิ้ง Phase 33, ปฏิบัติการ Lucky Cup ถึง Phase 34.23 และโต๊ะ fnb ถึง Phase 34.80 ด้านล่างคงเดิม)



Company: บริษัท ทรัพย์ทวี หาดใหญ่ จำกัด สำนักงานใหญ่ (Supthavee Hatyai Co., Ltd.) — เลขประจำตัวผู้เสียภาษี 0905564000520



Document Purpose: System Requirements, Business Logic, and Database Schema for AI Assistants (Gemini, Claude, Cursor)



1. System Overview (ภาพรวมระบบ)

ระบบ ERP แบบ Web Application สถาปัตยกรรม Full-Code ที่รันบน Supabase Cloud และ Vercel 100% ออกแบบมาเพื่อบริหารจัดการธุรกิจค้าปลีก-ค้าส่ง (เสื้อผ้า, ชุดกีฬา, ถ้วยรางวัล) และงานบริการสั่งทำ (งานปัก, สกรีน, งานเย็บ) ของบริษัท ทรัพย์ทวี หาดใหญ่ จำกัด ครอบคลุม:

- การรับเข้าบิลซื้อและค่าใช้จ่ายด้วย AI OCR (Shared 7-Model Gemini Pool โควตา 1,100 บิล/วัน)

- การแยกบัญชี 3 กลุ่มภาษี (`1.1 CORP_VAT`, `1.2 RECEIPT_1_2 / RCV-YYMM-XXXX`, `1.3 INTERNAL_1_3`)

- การรวบใบวางบิล (`BR`, `TB`, `BN`), ตัดจ่ายแบบกลุ่มความเร็วสูง (`settle_ap_invoices_bulk_fast`), และยิงสลิปแจ้งโอนเข้ากลุ่มคู่ค้าผ่าน LINE OA (`@hzr1801v`)

- ระบบบริหารพนักงาน เงินเดือน และประกันสังคมแบบ 2 มุมมอง (`CORPORATE_OFFICIAL` 4 ท่าน ส่งสำนักงานบัญชี vs `INTERNAL_PRIVATE` 1 ท่าน จ่ายส่วนตัว) พร้อมแนบสำเนาบัตรประชาชนพนักงานและใบเสร็จสำนักงานประกันสังคม (`202610_SSO.pdf`)

- ระบบขายครบวงจร ทั้งหน้าร้าน (บิลเขียนมือ -> ใบส่งของชั่วคราว -> ใบกำกับภาษีเต็มรูป/อย่างย่อ), E-Commerce (`Shopee SP` / `Lazada LZ`), และการกระทบยอดรายการเดินบัญชีธนาคารกรุงไทย (`202610_Statement.xls` บัญชี `902-0-74651-0`)



2. Tech Stack & Cloud Infrastructure

- Frontend & Hosting: Next.js 16 (App Router + Turbopack), React, Tailwind CSS, shadcn/ui บน Vercel Production

- Backend & Database: Supabase Cloud (PostgreSQL, Auth, Row Level Security, Storage Buckets, Edge Functions)

- AI OCR Engine: Shared `parseReceiptOcr` Engine หมุนเวียนโควตาอัตโนมัติ 7 โมเดล (`gemini-3.7-flash`, `3.8-Flash`, `3.6-Flash`, `3.5-Flash`, `3-Flash`, `3.5-Flash-Lite`, `3.1-Flash-Lite`)



3. Core Modules & Business Logic



Module A: Master Data, Products & Smart 2-Phase Matrix (5,923+ SKUs)

- รหัสสี 3 ตัวอักษร (`WHT`, `BLK`) และรหัสไซส์ 2 ตัวอักษร (`0S`, `XL`, `00` สำหรับวัตถุดิบ/บริการ)

- แยกสินค้าบริการ (`is_service = true` หรือ `is_service_item = true` ในบรรทัดบิล เช่น ค่าบล็อกสกรีน, ค่าปัก) ออกจากสินค้าตัดสต็อกคลัง



Module B: Smart Procurement, AP Billing Notes (`BR`/`TB`) & LINE OA Slip Automation

- จำแนกบิลซื้อเป็น 3 กลุ่ม (`1.1 VAT`, `1.2 ใบรับเงินแนบบัตรประชาชน รันเลข RCV-YYMM-XXXX`, `1.3 บิลภายใน noVAT`)

- ผูกบัญชีธนาคารรับโอนของคู่ค้า (`contact_bank_accounts`) แสดงปุ่มคัดลอกเลขบัญชีบนหน้าใบวางบิล

- เมื่อตัดจ่ายชำระหนี้และแนบสลิป (แสดงพรีวิวขนาดใหญ่ก่อนบันทึก) สามารถกดส่งข้อความแจ้งโอน 4 บรรทัดพร้อมรูปสลิปจาก Supabase CDN เข้ากลุ่ม LINE OA ของคู่ค้าได้ทันที พร้อมประทับป้าย `💬 ส่ง LINE แล้ว` (`line_notified_at`)



Module C: Dual-Lens HR, Payroll & Social Security (`SSO`) Management (`/finance/payroll`)

- พนักงานในระบบบัญชี (`CORPORATE_OFFICIAL` 4 คน: ณัฐวัฒน์ 60,000 [ผู้บริหาร ไม่หัก ม.33], วรัญญา 15,000 [หัก สปส. 750], สิริพร 10,000 [หัก สปส. 500], ลลิดา 11,500 [หัก สปส. 575]): รวมเงินเดือน 96,500 บาท หัก สปส. พนักงาน 1,825 บาท โอนสุทธิ 94,675 บาท และบริษัทสมทบ 1,825 บาท (รวมนำส่ง สปส. 3,650 บาท)

- พนักงานจ่ายส่วนตัว (`INTERNAL_PRIVATE` 1 คน: มัณฑนา ไชยมิตร): บันทึกแยกในหมวด `INTERNAL_1_3` เพื่อคำนวณกำไรสุทธิจริง แต่กรองออกจากไฟล์ Excel ส่งสำนักงานบัญชีและ ภ.ง.ด.1 ก. 100%

- รองรับการแนบสำเนาบัตรประชาชนพนักงาน (`id_card_attachment_url`) และแนบใบเสร็จรับเงินประกันสังคม (`202610_SSO.pdf`) ในหน้าเงินเดือนพร้อมสร้างรายการค่าใช้จ่าย (`EXP-SSO-YYYYMM`) อัตโนมัติ



Module D: Zero-Draft Expense Management (`/expenses`)

- ใช้มาตรฐานเดียวกับหน้ารับเข้าเอกสารซื้อ: ลากวางไฟล์รูปหรือ PDF (มี Window Drag Guard ป้องกัน Chrome เปิดไฟล์ทับหน้าเว็บ) สแกนด้วย Shared 7-Model OCR Engine

- บันทึกออกเลขจริง `EXP-YYMM-XXXX` ทันทีในคลิกเดียวผ่าน `save_expense_direct_no_draft` (ไม่มี `DRAFT` ค้าง)

- แก้ไขหมวดหมู่และข้อมูลภาษีของบิลที่ออกแล้วได้ตลอดเวลาผ่าน `update_expense_direct`

- ตารางรายการ `/expenses` แสดงวันที่แบบสั้น (`DD/MM/YY`), คอลัมน์คู่ค้า/ผู้รับเงิน (`vendor_name`) พร้อมตัดคำอัตโนมัติ (`truncate`) และสลับสีบรรทัด (`Zebra Striping`)



Module E: Unified Sales, E-Commerce (`Shopee` / `Lazada`) & Bank Statement Reconciliation (Phase 24 — Completed)

- สถานะ: Completed — ฟอร์มขายย้อนหลัง/ชื่อเล่น/รายการบริการ/เลข ABB-SP-LZ, สแกนบิลเขียนมือ, นำเข้าออเดอร์ Shopee/Lazada, และชนยอด Statement กรุงไทยขึ้นระบบแล้ว

- ระยะที่ 1 (Phase 24.1 - Unified Sales Form & Handwritten Bill Workflow):

  - แยกบทบาทพนักงานขายหน้าร้าน (พี่ไก่, พี่นา เขียนบิลมือ) -> ผู้ช่วยขาย (น้องนก คีย์/สแกนเข้าเป็น `ใบส่งของชั่วคราว INV_DO` ค้นหาลูกค้าด้วย `ชื่อเล่น nickname` เช่น พี่ก๊ก, พี่รัตน์ และเพิ่มรายการ `ค่าทำบล็อกสกรีน` ได้ในบิลเดียวกัน) -> ผู้บริหาร (ตรวจและออกเลขใบกำกับภาษีเรียงตามวันที่ `Chronological Tax Sequencing` ไม่ให้เลขสลับวันแม้คีย์ย้อนหลัง)

  - ใช้แบบฟอร์ม `บิลเงินสด / ใบกำกับภาษีอย่างย่อ (ABB)` ฟอร์มเดียวสำหรับทั้งหน้าร้าน (`ABB-YYMM-XXXX`), Shopee (`SPMM/XX` เช่น `SP09/01`), และ Lazada (`LZMM/XX` เช่น `LZ08/01`)

- ระยะที่ 2 (Phase 24.2 - Handwritten Bill OCR & 1-Click Shopee/Lazada Auto-Converter):

  - ลากวางรูปบิลเขียนมือเพื่อแปลงเป็น `INV_DO` ด้วย AI OCR

  - ลากวางไฟล์ `Income.โอนเงินสำเร็จ.xlsx` + `Order.completed.xlsx` + `ShopeeAll.pdf` / `LazadaAll.pdf` + `Shopee-TIV.pdf` เพื่อสร้างบิลขาย `SPMM/XX` และ `LZMM/XX` ด้วยยอดขายเต็ม (Gross Sales ตาม TFRS 15), ดึงชื่อเต็มลูกค้าจากใบปะหน้าพัสดุ, บันทึกค่าใช้จ่ายค่าธรรมเนียมแพลตฟอร์มพร้อมเช็คบิล `TIV` ที่ตกหล่น, และส่งออกไฟล์ Excel รูปแบบเดียวกับที่ส่งสำนักงานบัญชีในคลิกเดียว

- ระยะที่ 3 (Phase 24.3 - Smart Krungthai Statement Reconciliation):

  - ลากวางไฟล์ `202610_Statement.xls` (ถอดรหัสผ่านเลขผู้เสียภาษี `0905564000520` ของบัญชีกรุงไทย `902-0-74651-0` อัตโนมัติ)

  - จับคู่ยอดเงินโอนเข้ากับบิลขายค้างชำระจาก: 1. ประวัติเลขบัญชีลูกค้าที่โอนมา (เช่น `014-7272061729` = พี่รัตน์), 2. ยอดเงินตรงเป๊ะ (`16,659.90`), หรือ 3. ยอดหลังหัก ณ ที่จ่าย 1% / 3% พร้อมตัดบิลย้อนหลังตามวัน-เวลาที่โอนจริงใน Statement
  - ค่าขนส่งฝากส่งอยู่ที่ `documents.shipping_fee` และไม่เข้าฐาน VAT ใบ 50 ทวิย้อนหลังใช้ `attach_sales_document_wht_certificate`

Module F: Purchase Credit Note, OCR Quota, Contact Succession & Receipt Voucher (Phase 25–28 — Completed)

- เอกสาร `AP_CN` หักเจ้าหนี้คงค้างและปรับปรุงภาษีซื้อกับสต็อก
- โควตา Gemini Vision OCR รีเซ็ตรายวัน 14:00 น. เมื่อโมเดลหลักเต็ม `20/20` ให้ข้ามไป Flash-Lite โควตา `500/วัน`
- นิติบุคคลรับช่วงต่อใช้ `contacts.succeeded_by_contact_id` และ `contacts.successor_note` เอกสารของบริษัทเดิมคงอยู่ และโคลน `vendor_product_mapping` กับ `contact_persons` ไปยังนิติบุคคลใหม่
- เลขผู้เสียภาษีและบัตรประชาชนต้องครบ 13 หลัก
- กลุ่ม 1.2 ใช้เลข `RCV-YYMM-XXXX` ไม่ถอด VAT 7% เทียม RPC `get_ap_doc_settlement_modes` คืน `'โอน'` หรือ `'สด'` และ Trigger `trg_enforce_ap_inv_non_vat_on_insert` ล็อก `AP_INV` เป็น Non-VAT

Module G: Factory Materials (Phase 29–30 — Completed)

- ทะเบียนแยกจาก SKU เสื้อ: `mst_material_categories`, `mst_materials`, `material_vendor_mappings.lookup_key`, `product_model_bom_materials`, `material_stock_ledger`
- บรรทัดเอกสารใช้ `document_items.material_id`, `item_nature`, `skip_stock_ledger` และไม่ลง `inventory_ledger`
- `BOM_BACKFLUSH` รับเข้าด้วย `record_material_purchase_inbound` และตัดเมื่อผลิตเสร็จด้วย `backflush_bom_for_production`
- `SHOP_FLOOR_ISSUE` เบิกหน้าเครื่อง `DIRECT_CONSUMABLE` ตัดต้นทุนทันทีเมื่อซื้อ และเตือนเมื่อเกิน `reference_purchase_price`
- จับคู่รหัสผู้ขายวัตถุดิบด้วย `upsert_material_vendor_mapping`

Module H: TAS 2 Bill Price vs Stock Cost & Financial KPI (Phase 31–31.2 — Completed)

- `products.last_invoice_unit_price` + `last_invoice_vat_mode` + `is_inc_vat_cost_normalized` เก็บราคาตามบิลรวม VAT (เช่น 43.00 / 48.00 / 53.00) สำหรับ Prefill หน้าคีย์เท่านั้น
- `products.cost_price` เก็บทุนก่อน VAT (เช่น 40.19 / 44.86 / 49.53) สำหรับสต็อกและกำไรเท่านั้น ห้ามปะปนสองตัวแปรนี้
- `recover_inc_vat_unit_price` ใช้เมื่อยังไม่มีราคาตามบิล ห้ามคูณ 7% ทับ `last_invoice_unit_price`
- `document_items.unit_cost_ex_vat` ถูกเติมโดย Trigger `trg_snapshot_sales_item_tas2_cost`
- RPC `get_erp_financial_kpis_and_profit(p_start_date, p_end_date)` เป็นแหล่งเดียวของ Executive Dashboard และรายงานการเงิน รวม `CS_TAX` บวกฐานมัดจำตาม TFRS 15 หัก `CN` และ `AP_CN` หักต้นทุนเสื้อ วัตถุดิบ BOM วัสดุสิ้นเปลือง ค่าแรงบริการ และ OPEX แสดงสกุลเงิน `฿`
- หน้า `/purchases/manual-receipt` เป็นกริด 50:50 ของ Smart SKU Picker กับ Material Combobox และแถวรับเข้าเหลือ 2 บรรทัด

Module I: Colorway Visual Catalog & LINE Group Sales Bot (Phase 32 / 32.4 — Completed)

- หน้า `/sales/catalog` เมนู «แคตตาล็อกรูป & สต็อก» ค้นรุ่นกับสี กรอง Color Family และหมวดหมู่ และสต็อกพร้อมส่ง
- In-App Catalog Cropper ตัดรูปแยกสี ใบ Catalog และตารางขนาดจากโปสเตอร์ในเว็บ โหมด Free มีมือจับ 8 จุดและกรอบเริ่ม «📏 กรอบตารางขนาด (Free)» เวลาตัดตารางขนาดให้เผื่อขอบบนและล่างของตารางไว้ในกรอบ เพื่อให้ตัวเลขรอบอกและความยาวไม่ชิดขอบรูปเมื่อซูมใน LINE
- ถ้าสียังไม่มีรูปแยก ระบบใช้ `display_image_url` ของโปสเตอร์รวมรุ่น และป้ายบนการ์ดเป็น «โปสเตอร์รวม» เมื่อมีรูปสีแล้วป้ายเป็น «รูปเฉพาะสี»
- B2B Data Masking: ข้อความบอท LINE ไม่แสดง `vendor_id`, `cost_price`, `last_invoice_unit_price` หรือ `wholesale_price` หน้าเว็บพนักงานยังเห็นช่วงราคาปลีกและราคาส่ง
- บอท LINE OA `@hzr1801v` ตอบเฉพาะข้อความที่ขึ้นต้นด้วย `#` เช่น `#รูป ...`, `#พร้อมส่ง ...`, `#แคตตาล็อก ...`, `#ไซส์ ...` ผ่าน Reply Token ข้อความลูกค้า สลิป และแชทบัญชีที่ไม่มี `#` นำหน้าถูกเพิกเฉย 100% จึงไม่ล้างจุดเขียว Unread บน LINE OA Manager
- Phase 32.4: `#รูป <query>` เป็นโหมดส่งลูกค้า (`inStockOnly = false`) ดึงทุกรุ่นรวมสต็อก 0 และแสดงเฉพาะชื่อไซส์ `ไซส์: S M L...` โดยไม่ใส่จำนวน `#สต็อก` / `#พร้อมส่ง` / `#เช็ค` เป็นโหมดภายใน (`inStockOnly = true`) แสดง `พร้อมส่ง: S(qty)...` `#คู่มือ` / `#คำสั่ง` / `#help` ส่งโพยคำสั่ง
- `LineBotCommandGuideCard` เป็นคู่มือ `#` ที่คัดลอกคำสั่งได้ อยู่ที่มาตรฐานเอกสาร กล่องสถานะบอทบน `/sales/catalog` และท้ายหน้าตั้งค่าระบบ

4. Unified Holding ERP — 5 Schemas on Supabase Cloud Pro (Phase 33 — Completed)

โฮสต์คู่ภูมิภาคโตเกียว: Supabase Cloud Pro ที่ `ap-northeast-1` (Tokyo, Micro Compute) อยู่คู่ Vercel Pro ที่ Function Region `hnd1` (Tokyo, Standard 1 vCPU / 2 GB) สคีมา `public` ของทรัพย์ทวีหาดใหญ่ยังเป็นระบบที่รันอยู่ ห้าม DROP ห้ามเปลี่ยนชื่อ และห้ามเพิ่มคอลัมน์ `NOT NULL` ให้ตารางเดิม

- 5-Schema Isolation และ 4-Color Workspace: `public` สีน้ำเงิน `bg-blue-700` (เสื้อผ้า ปัก-สกรีน), `fnb` สีแดง เส้นทาง `/fnb/*`, `/liff/luckycup`, `/liff/chatorn`, `/liff/fnb/*`, `agri` สีเขียว `bg-emerald-700` เส้นทาง `/plantation/*` และ `/liff/agri/*`, `prop` สีน้ำตาล `bg-amber-900` เส้นทาง `/property/*` และ `/liff/prop/*`, `holding` ศูนย์บัญชาการเส้นทาง `/holding/*` ตัวสลับ 4 สีใน `app/app-shell.tsx` เห็นได้เฉพาะ Super Admin `ณัฐวัฒน์ ลิ่มวรวิวัฒน์`
- Multi-entity และภาษี: ทรัพย์ทวีหาดใหญ่ `0905564000520` อยู่ใน `public` จัสมิน พลัส `0905569002377` ยื่น ภ.พ.30 รวมทุกสาขาในใบเดียว แต่แยกรายงานภาษีซื้อ-ขายและแยกสมุดบัญชีธนาคารรายสาขาด้วยรหัสสาขา `00000` / `00001` / `00002` ลิ่มวรวิวัฒน์บังคับ `business_unit_code` และรองรับบัญชีบุคคลธรรมดาช่วงเปลี่ยนผ่าน ชื่อนิติบุคคลอยู่ที่ `holding.legal_entities.entity_name_th`
- Corporate Document Vault เก็บ PDF และรูปต่อบริษัทผ่าน Private Storage และ Signed URL บัญชีรับเงินลูกค้าอยู่ที่ `holding.bank_accounts` (`qr_image_url`, `promptpay_id`, `business_unit_code`) คอลัมน์ nullable ที่อนุมัติแล้วบน `public.mst_bank_accounts` คือ `qr_image_url` และ `promptpay_note`
- LINE ของธุรกิจใหม่เข้า `/api/line/holding/[channel_code]/webhook` แยกจาก `/api/line/webhook` ของ OA `@hzr1801v` เดิม
- Property (`prop.land_estates`) และสวนยาง (`agri.plantation_zones`) เปิดโครงหน้า Super Admin แล้ว งานปฏิบัติการเต็มชุดอยู่เฟสถัดไป

5. F&B Lucky Cup Live Operations through Phase 34.23 (Completed)

สองแบรนด์ในสคีมา `fnb` แยกโทนสี: Lucky Cup `#DC2626` และชาทรตะโหมด `#6B0F1A` พนักงานล็อกอินแล้วเช็คอินสาขาสองขั้น และเข้ากะได้ 2 ที่นั่งต่อกะ กะเช้าเป็นสีอำพัน `☀️` กะบ่ายเป็นสีฟ้า `🌤️` หัวหน้าสาขาแก้ที่นั่งได้เมื่อระบุเหตุผล และสลับคนกลางกะผ่าน `swap_shift_crew_seat`

กล้องบน iOS และ LINE In-App Browser ไม่ส่งไฟล์รูปผ่าน Server Action อัปโหลด JPEG ไป `POST /api/fnb/upload-photo` พร้อม `AbortController` 12 วินาที ลองใหม่อัตโนมัติหนึ่งครั้ง และปล่อยแรมแคนวาสทันที (`canvas.width = 0`, `URL.revokeObjectURL`) การบันทึกทันทีของทั้ง 7 เวิร์กโฟลว์หน้าร้านไป `POST /api/fnb/instant-save` ซึ่งเรียก `upsert_cleaning_spot_log`, `save_single_display_count_instant`, `upsert_single_daily_waste_item` และ `save_shift_closing_draft_instant` พาธในถัง `fnb_operations` เป็น ASCII เท่านั้น เช่น `ops/{สาขา}/{yyyyMMdd}/{เวลา}-{สุ่ม}.jpg`

เงินสดระหว่างกะเป็นลายเซ็นดิจิทัลสองฝ่าย: ผู้ส่งกะเช้ากับผู้รับกะบ่ายผ่าน `acknowledge_morning_cash_handover` ปิดวันฝาก 7-Eleven ครั้งเดียว ค่าธรรมเนียม `15.00 ฿` แยกเป็นฐาน `14.02` บวก VAT `0.98` และตั้งเบิกคืนคุณจวงอัตโนมัติ สลิป POS อ่านด้วย Gemini Vision 5 ช่องทาง พร้อมส่วนลดคูปอง ตารางเมนูที่แก้ได้ หักยอดสะสมของกะบ่ายออกจากทั้งวัน และเปิดเมนูใหม่ที่เครื่อง POS เพิ่งเจอ ยกเลิกแบตช์หน้าบาร์ใช้ไดอะล็อกสีแดงและ RPC `void_bar_wip_batch_with_reversal` (`VOID_RETURN_IN`) ชงผิดรายกะตัด BOM ผ่าน `record_shift_drink_remake` แยก `MORNING` กับ `AFTERNOON`

ผลไม้สดใช้ `is_catch_weight_produce` สลับหน่วย `ลูก` กับ `g` และ `prep_yield_pct` สำหรับเลมอนและแอปเปิลในอนาคต เมนู Lucky Cup 71 รายการมี BOM พร้อม `usage_tolerance_pct` และพยากรณ์เบิกจาก `get_bom_usage_variance_and_forecast` วันผลิตแบบจีน `วัน/เดือน/ปี` คำนวณวันหมดอายุอัตโนมัติแล้วแตกหลายล็อตใน `inventory_expiry_lots` ผ่าน `default_date_stamp_mode`, `shelf_life_value` และ `shelf_life_unit` ข้อจำกัด `items_display_sub_group_check` ถูกถอดแล้วเพื่อไม่ให้รหัสกลุ่มโชว์ไปบล็อกรายการมาสเตอร์

หน้า `/fnb/inventory` เรียงแบบเดียวกับบัตรสต็อกทรัพย์ทวี: 7 หมวดกางไว้ตั้งแต่แรก (`วัตถุดิบชง`, `เบเกอรี่`, `ไอศกรีมและโคน`, `บรรจุภัณฑ์`, `สินค้าพรีเมียม`, `น้ำยาและของใช้สิ้นเปลือง`, `อุปกรณ์ประจำร้าน`) รายการที่ไม่มีกลุ่มย่อยไม่ถูกทิ้ง และรายการว่างกลุ่มไปอยู่ `อื่นๆ` ป้ายจุดเก็บสั้นคือ `ตู้หน้า` / `ชั้น2` / `ด้านหลัง` / `โกดัง` จาก `storage_locations.short_label` วันที่สั้น `dd/mm/yy` รหัสกับชื่อสองบรรทัด สไลด์ขวาของบัตรสต็อกและส่งออก `.xlsx` หน้า `/fnb/sop-settings` มี 4 แท็บ หมวดเททิ้งปิดร้านกางได้สองชั้นจาก `fnb.get_eod_waste_detailed_breakdown` แสดงปริมาณ `ml`/`g` เปอร์เซ็นต์เทียบของที่เตรียมวันนี้ รูปชั่ง และสูตร Reverse-BOM ทีละบาท `fnb.shift_closings.cash_variance` เป็นคอลัมน์ `GENERATED ALWAYS` ห้ามเขียนตรง

6. สิ่งที่ยังไม่เปิดในเฟสนี้

- Phase 34B: ชาทรตะโหมดก่อนเปิดร้าน 26 ธันวาคม 2569, ตัวนำเข้า Excel `堂食订单` ของ Lucky Cup, จับคู่ภาษีซื้อสำนักงานคุณจวง, และเงินเดือน F&B
- Phase 35: บ้านเช่า ห้องเช่า ที่ดิน และ Land Estate Grouping (หลายโฉนดต่อกลุ่ม, ภ.ด.ส., รายงาน MAT, LIFF สลิปลูกบ้าน)
- Phase 36: สวนยางน้ำยางสด สงขลา และขี้ยางสกลนคร พร้อมราคากลางรายวันจาก `thainr.com`
- Phase 37: Multi-Brand Media & Content Studio — ดูหัวข้อ 9 แผนนี้ยังไม่มีโค้ด

7. F&B Desk, Catalog, Audit และหน่วยนับ 3 ระดับ ถึง Phase 34.71 (08 ธันวาคม 2569 — Completed)

แถบแบรนด์และสาขาด้านบนจำสาขาไว้เฉพาะหน้าปฏิบัติการรายสาขา หน้ากำกับดูแลรวม `/fnb/approvals`, `/fnb/audit`, `/fnb/analytics`, `/fnb/procurement` และ `/fnb/people` เปิดที่ `ALL` ทุกสาขาเสมอ วันที่ที่คนอ่านใช้รูปแบบ พ.ศ. 4 หลัก `DD/MM/2569` ผ่าน `formatFnbDateTH` ส่วนค่าในช่อง `<input type="date">` ยังเป็น `YYYY-MM-DD` โต๊ะยืมระหว่างสาขาซิงก์คำค้นสินค้าให้อัตโนมัติ ยกเลิกคำขอได้ก่อนตัดสต็อก และเมื่อผู้บริหารกดรับทราบ สถานะ `branch_stock_requests.governance_status` เป็น `EXEC_ACKNOWLEDGED` พร้อมแบนเนอร์สีเขียว

หน้า `/fnb/audit` เป็นบันทึกตรวจสอบ 2 ชั้นที่อ่านเป็นภาษาธุรกิจ จังหวะที่ระบบคำนวณเองภายใน 15 วินาทีถูกรวมเป็นบรรทัดสรุปเดียว แถวว่าง `—` ถูกตัดทิ้ง UUID ถูกแปลเป็นชื่อสินค้า โซน หรือกะภาษาไทย เวลาอยู่ 2 บรรทัด และใบตรวจรายละเอียดพับรูปหลักฐานไว้ให้เปิดได้ ส่วน JSON ดิบอยู่ล่างสุด

หน่วยนับเลือกจาก `fnb.mst_uoms` เท่านั้น ปุ่มเพิ่มหน่วยมาตรฐานใหม่เปิดให้ Super Admin คำขอสินค้าจากร้านกรอกเฉพาะช่องที่จำเป็น และส่ง `shelf_life_value = NULL` เมื่อไม่ระบุวันหมดอายุ หน้า `/fnb/items` เป็นแคตตาล็อกภาพพร้อมแผงแก้แบบสไลด์ 3 แท็บ กรอบรูป 96×96 มุมซ้ายบน รูปจริงยึด `image_urls` เป็นแหล่งเดียว ทุกครั้งที่บันทึกจะซิงก์ `image_url` กับ `image_storage_path` พร้อมกัน รหัส PIN 6 หลักคู่กะผ่าน `FnbPinInput` แสดงเป็น `******` มีปุ่มดวงตาที่ซ่อนกลับใน 4 วินาที ไม่ให้ iOS Safari Keychain จำรหัสเพื่อนร่วมกะ และล้างรหัสทันทีหลังกดยืนยัน

ผู้บริหารระงับสินค้าชั่วคราวหรือลบถาวรได้หลังตรวจยอด `stock_ledger` ทุกสาขาและสูตร BOM ช่องกรอกซ้าย-ขวาอยู่ระนาบเดียวกัน หมวดใน `/fnb/items` และ `/fnb/inventory` หุบไว้เป็นค่าเริ่มต้น ล็อตวันหมดอายุรวมแบบ FEFO ทุกช่องทาง พร้อมชื่อผู้บันทึก ป้ายขวดซอสที่เปิดใช้หน้าบาร์ และชื่อเมนูไทยแทน UUID โครงสร้างหน่วยนับ 3 ระดับใช้ `items.base_uom_label` กับ `mst_uoms.allow_as_base_uom` กรอกเป็นบันไดคูณทีละขั้นในฟอร์มเดียวทุกหมวด โดย `recipe_uom` ยังเป็น `g` | `ml` | `pcs` สรุปใบนับใต้ชื่อสินค้าในบัตรสต็อกเป็นภาษาไทยสั้น ๆ ชื่อโซนเช่น ตู้หน้า ด้านหลัง โกดัง และไม่โชว์ผลต่างเทียมจากสถานะตรวจเริ่มต้น

Phase 34.69–34.70 เพิ่มกระดาษสิ้นเปลืองและไส้กรองน้ำ Lucky Cup 5 รายการ `X410034`, `X410035`, `X360003`, `X360006`, `X360007` และบรรจุภัณฑ์กับวัสดุสิ้นเปลืองจากใบกำกับภาษีอาณาจักรเบเกอรี่ 12 รายการ โหมด `INC_VAT` พร้อมแพ็กผู้ขายและหน่วยลัง Phase 34.71 ดึงบันได `ลัง` ↔ `แพ็ค` ↔ `ม้วน`/`ใบ` จาก `base_uom_label` เข้า Dropdown ของ `ZoneCountDesk` อัตโนมัติ ค่าเริ่มต้นของโซนหน้าบาร์ยังเป็น `count_uom` พนักงานเลือกนับเศษหน่วยย่อยที่หน้าบาร์ได้ทันที RPC `fnb.sync_zone_count_to_stock_ledger` รักษาจำนวนหน่วยย่อยเป็นจำนวนเต็มเป๊ะ และป้ายโซนในบัตรสต็อกแสดงเศษนั้นตามจริง เช่น `ตู้หน้า 3 ม้วน`

8. F&B Operations ถึง Phase 34.80 / FnBSystem rev108 (16 ธันวาคม 2569 — Completed)

Phase 34.72–34.80 คือชุด `rev82` ถึง `rev108` ที่ต่อจาก Phase 34.71 โดยไม่เปลี่ยนปุ่มและลำดับงานที่พนักงานคุ้นบนมือถือ

`rev82`–`rev103` เปิดตารางกะ WFM บนมือถือ การเช็กอินนอกตารางสร้างใบคำขออัตโนมัติ และแจ้งเตือน LINE ได้ทั้งแชท 1-on-1 กับกลุ่ม สุ่มตรวจสลิปรวมทั้งวันด้วย AI ผ่าน `runFullDaySlipAuditSpotCheckAction` หน้าล็อกอิน PIN จำลิงก์สาขาและ LIFF ปลายทางไว้ให้กลับเข้าที่เดิม เลขบิล Shopee และ Lazada ใช้ซีรีส์ `SPYYMM-XXXX` กับ `LZYYMM-XXXX`

`rev104` กำหนดเวลามาตรฐานของคำขอและการอนุมัติเป็น `DD/MM/2569 · HH:mm น.` ผ่าน `formatFnbDateTimeTH` ฟังก์ชันนี้ห้ามใช้ `Date.now()` สร้างเวลาหลอกเมื่อต้นทางว่าง ป้ายอายุงานค้าง SLA มาจาก `formatFnbAgeBadgeTH` และโชว์ครบ 9 หมวดใน `/fnb/approvals` พร้อมแบนเนอร์โอนหรือยืมค้าง และตารางคำขอกะกับลา

`rev105` ล็อกซอสหน้าบาร์ที่ `fnb.bar_active_sauce_lots` ด้วย Partial Unique Index `uq_bar_active_sauce_one_active_per_item` วันหมดอายุคำนวณผ่าน `correctOpenedExpiry` จุดเดียว การแจ้งของหมดคลังลง `fnb.branch_daily_shortages` แบบ `.upsert` และปิดขวดซอส `ACTIVE` เดิมเป็น `CONSUMED` อัตโนมัติ

`rev106` จัดจุดเก็บ 4 ระดับเรียง `FRONT_DISPLAY` แล้ว `SUB_STOCK` ชื่อไทย "ใต้เคาน์เตอร์" เช่น `LC-PSU-MID` ที่ `sort_order = 15`, `prefer_carton_input = false`, `allow_open_pack_weight = true` จากนั้น `BACKROOM` และ `WAREHOUSE` ทุกครั้งที่แก้จุดเก็บต้องซิงก์ `mapped_location_code` และการโอนย้ายทำได้ระหว่างทุกโซนแบบ Dynamic

`rev107`–`rev108` แยกตัวแปลง PDF สลิปไว้ที่ `lib/fnb/pdf-raster-extract.ts` เป็นโมดูล `server-only` ห้ามมี static top-level `import sharp` ในสาย Server Action เด็ดขาด ให้โหลด `sharp` แบบ Lazy Dynamic Import และเมื่อโหลดไม่ได้ให้เข้ารหัสสำรองด้วย Pure Node.js `node:zlib` เป็น PNG ขาวดำ 8-bit OCR สลิปใช้ `gemini-2.5-flash` โหมด `fastOcr` ที่ `thinkingBudget: 0` ปุ่มสแกนฝั่ง Client มี Timeout 45 วินาที ปุ่มยกเลิก และเตือนเมื่อวันที่บนสลิปไม่ตรงวันทำงาน RPC `fnb.get_branch_live_snapshot_fast` กรอง `w.batch_status = 'ACTIVE'` รูปปฏิบัติการแคช Signed URL 45 นาทีแล้วยิง `createSignedUrls` ทีละชุด และการซิงก์พื้นหลังพักเมื่อผู้ใช้พับแท็บ

Phase 34.81–34.93 / FnBSystem rev109–rev119 (17 ธันวาคม 2569 — Completed)

คลังกลาง `lib/system/*` รวม 18 System Functions ของ Shared Kernel หน้าทะเบียนคู่ค้ากลางอยู่ที่ `/holding/partners` โพยคำสั่ง LINE OA ทุกธุรกิจอยู่ที่ `holding.line_oa_commands` คำสั่ง `#โอนจ่าย` และ `#จ่ายค่าใช้จ่าย` สร้างร่างซื้อหรือค่าใช้จ่ายจากสลิปแล้วเก็บไฟล์เข้า Google Drive โฟลเดอร์ `สลิปโอนจ่าย` ผ่าน `holding.line_payment_slip_drafts` โดยไม่สร้างแถวว่างใน `public.documents` หรือ `public.expenses` ศูนย์สำรองข้อมูลอ่าน 5 สคีมา คิด SHA-256 และแพ็กรายเดือนให้สำนักงานบัญชีที่ `/holding/backup`

ชาทรตะโหมด 3 สาขาอยู่ภายใต้ บจก. จัสมิน พลัส จำกัด คู่กับ Lucky Cup โดยแยกสมุดบัญชีธนาคาร QR รับเงิน การโอนจ่ายจริง และเลขสาขาใบกำกับภาษี `00001` กับ `00002` ของ Lucky Cup และ `00003`–`00005` ของชาทรที่ยังรอเซ็นสัญญา หน้า `/fnb` มีแผงเช็กลิสต์ความพร้อมเปิดร้านชาทร พรีวิว Excel ใบสั่งของกรองวัตถุดิบตามแบรนด์ และแพ็กรายเดือนจัสมินพลัสมีชีตเงินเดือนแยกสมุดบัญชีสาขา

9. Phase 37: Multi-Brand Media & Content Studio — [PLANNED IN ROADMAP ONLY — สถานะโค้ด 0% ยังไม่เริ่มพัฒนา ห้ามเขียนโค้ดตอนนี้]

แผนนี้อยู่ต่อคิวหลังงานที่เปิดอยู่ ยังไม่มีเส้นทาง ไม่มีสคีมา และไม่มีเครื่องตัดต่อในรีโป ห้ามสร้างไฟล์หรือตารางของเฟสนี้จนกว่าจะมีคำสั่งเปิดเฟส

สตูดิโออยู่ใต้ `/holding/media-studio/*` และเปิดเฉพาะ `is_super_admin = true` ซ่อนจากพนักงานและ LIFF 100% รองรับ 4 แบรนด์: (1) `P'Owen Lab` สี `#E6B655` โทน 3D Storybook Low-Stimulation ความยาว 60–65 วินาที (2) `Supthavee` อ่านอย่างเดียวจาก `public.products` (3) `Lucky Cup` สี `#DC2626` อ่านอย่างเดียวจาก `fnb.items.image_urls` (4) `ชาทรตะโหมด` สี `#6B0F1A` อ่านอย่างเดียวจาก `fnb.items.image_urls`

ห้อง PostgreSQL ที่ 6 ชื่อ `media` มีตารางแผน `brand_kits`, `episodes`, `episode_scenes`, `render_jobs`, `social_posts` คู่ถัง `media_studio` ที่พาธเป็น ASCII เท่านั้น เครื่องตัดต่ออัตโนมัติเป็น Python บน Windows ในเครื่อง ที่ `tools/media-worker/` มี `auto_editor.py` กับ `worker.py` เสียงปรับที่ `-16 LUFS` พร้อม Sidechain Auto-Ducking ภาพออก `1080x1920` ที่ 30fps โดยเรนเดอร์ขยาย `2160x3840` แล้วทำ Ken Burns กับ `xfade` 0.3 วินาที คำบรรยายใช้ `faster-whisper` เป็นไฟล์ `.ass` พร้อม Brand Overlay โฟลเดอร์นี้ต้องถูกตัดออกใน `.gitignore`, `.vercelignore` และ `tsconfig.json` เพื่อไม่ให้เข้า `npm run build` บน Vercel

