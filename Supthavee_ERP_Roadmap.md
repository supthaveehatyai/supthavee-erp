# แผนการพัฒนาระบบ Supthavee & Unified Holding ERP SuperApp

อัปเดตล่าสุด: Phase 34.95 / `FnBSystem rev133` -> **เปิดเฟสพัฒนา Phase 37** (18/12/2569) — Cloud Production Live (Supthavee + Holding Enterprise Master + Multi-Branch FnB ~70% Ready) & เริ่มพัฒนา Multi-Brand Media & Content Studio

อัปเดตเพิ่ม: **Phase 34.102 / `rev182`** (28/12/2569 — 28 ธันวาคม 2026) — งานทรัพย์ทวี `rev172–rev182` เสร็จและขึ้น Production แล้ว โดยคงแผน Phase 37 และคิว Phase 35–36 ด้านล่างทั้งหมด

---

## Phase 1–32.5: Core Supthavee ERP, Finance, Kanban MTO, WHT 50 ทวิ, High-Volume 5,923+ SKUs, TAS 2 Cost & LINE Sales Bot (`public`) — [✅ เสร็จสมบูรณ์ 100%]

## Phase 33–33.5: Unified Holding Foundation, Multi-Entity/Branch Tax & Map/Hours Master, Central Partners & Universal LINE OA Command Hub (`holding` — `rev103–rev133`) — [✅ เสร็จสมบูรณ์ 100%]
- [✅] โครงสร้าง PostgreSQL Multi-Schema 5 ห้อง (`public`, `holding`, `fnb`, `prop`, `agri`) + ปุ่มสลับธุรกิจ 4 สีเฉพาะ Super Admin + `corporate_vault` + `/holding/people` + `/holding/partners` + `SYS-17` & `#โอนจ่าย` Google Drive Slip Archiver (`SYS-18` / `rev124`)
- [✅] ศูนย์ตั้งค่าข้อมูล 3 นิติบุคคล & 5 สาขาร้านน้ำครบวงจร (`/holding/entities` — `rev132–rev133`): ซิงก์สองทางกับ `/settings/company`, กติกา `tax_billing_mode` (`00001–00002` ตามสาขา / `00003–00005` ออกในนามสำนักงานใหญ่ `00000`), รูปแผนที่ `.jpg` + Google Maps, เวลาทำการหน้าร้าน + `Last Order` + วันหยุดพิเศษหมดอายุอัตโนมัติ + ลิงก์เดลิเวอรี และคำสั่ง LINE OA `#ออกใบกำกับภาษี`, `#ที่อยู่`, `#แผนที่`, `#เวลาทำการ` (Real-Time Open/Closed)

## Phase 34 (34.1–34.95 / `FnBSystem rev133`): Multi-Brand F&B Enterprise Operations, Single-Point Depletion & Maker-Checker Stock Governance (`fnb`) — [✅ Core ~70% Ready — ใช้งานจริงที่ Lucky Cup & รอให้พนักงานชาทรลงมือใช้งานจริงเพื่อปรับจูนอีก ~30%]
- [✅] 4-Tier Store Buffer (`SUB_STOCK` ใต้เคาน์เตอร์ `rev106`), Dual-Timestamp SLA (`rev104`), POS PDF OCR (`rev107–rev108`), Single-Point Depletion & Idempotent Afternoon POS Menu Deduction (`rev130`), และ Dual-Path Maker-Checker Stock Void Governance + Shortage PIN Poka-Yoke (`rev131`)

## Phase 34.96–34.102: Supthavee Storefront POS, KTB Smart Match, IAM/KYC, Product Matrix, Spot-Buy, Bill Rounding & OCR Resilience (`public` / `holding` — `rev172–rev182`) — [✅ เสร็จสมบูรณ์บน Production 28/12/2569]
- [✅] **`rev172` `SupthaveeMobileRetailPos`**: `/sales/mobile-pos` สำหรับพี่ไก่และพี่นา ล็อกราคาป้าย ซ่อนต้นทุน ลดราคาเฉพาะท้ายบิล โชว์ QR เต็มจอ สแกนตรวจยอดสลิป Soft Reservation เก็บ `MOBILE_POS_META` ใน `documents.attachments` และคิวอนุมัติออกเลข `ABB-YYMM-XXXX` เรียงตามเวลาโดยไม่แยกหัวเอกสาร ABO
- [✅] **`rev173` `SupthaveeKtbReconcileSmartMatch`**: แยกคอลัมน์ `tx_code` กับ `channel` ของ Statement กรุงไทย, dual `row_hash` + `legacy_row_hash`, คำนวณย้อนกลับ WHT 1/2/3/5% จากฐานก่อน VAT, จำบัญชีผู้โอน `CUSTOMER_PAYER`, เชื่อมร่างบิลมือถือกับ QR ถุงเงิน และสถานะ `SUSPENSE`
- [✅] **SQL Phase 34.98 + `rev174` `SupthaveeIamRoleMatrixAndUsers`**: ตารางสิทธิ์ 2 มิติ 16 หน้าจอย่อย + 7 Guardrails, บทบาท `store_pos`, ขอบเขต `ALL` / `TEAM` / `OWN`, `app_roles.default_landing_path` / `sort_order` / `is_system_builtin`, `holding.user_workspace_grants.default_landing_path`, `mst_employees.user_id`
- [✅] **SQL Phase 34.99 + `rev175` `SupthaveeUnifiedIamKycCore`**: `lib/system/iam/*` และ `components/shared/kyc/*`, ถัง `hr_private_docs`, สำเนาขีดคร่อมลายน้ำ PDPA, เชื่อม `/settings/users` `/finance/payroll` `/fnb/people` และคอลัมน์ KYC บน `mst_employees`
- [✅] **`rev176–rev177` Product Matrix PIM/MDM Safeguards**: ยึดตารางวัดรอบอกตอนสแกนไซส์ Catalog, ซิงก์ติ๊กไซส์สองทาง, ดัก Enter, ปุ่ม `+ เพิ่มไซส์สีนี้` และล็อกชื่อป้ายสีเดิมไม่ให้ `brand_color_dictionary` เขียนทับ
- [✅] **SQL Phase 34.100 + `rev178` `SupthaveeSpotBuyAndVendorTaxPriority`**: `documents.is_spot_purchase` และจำราคารายผู้ขายบน `vendor_product_mapping` (`last_invoice_unit_price`, `last_invoice_vat_mode`, `last_ex_vat_unit_cost`, `last_purchased_at`)
- [✅] **`rev179` & `rev182`**: ปัดยอดรวมท้ายบิลเต็มบาท (`BILL_TOTAL_ROUNDING_RULES`, `ADJUST_TAX_BASE` | `PAYABLE_ONLY`, เพดาน ±1.00 บาท) จำใน `contacts.ocr_pattern_config` และสูตรกลาง `computeReceiptFinancialSnapshot` ให้หน้าตรวจรับ `SaveToLedgerDialog` และพรีวิวคีย์มือตรงกัน
- [✅] **`rev180` `SupthaveeLineTranslateCheckboxUI`**: `holding.line_group_routings.allow_chat_translate` และ `auto_translate_enabled` บน `/holding/line-access`
- [✅] **`rev181` `SupthaveeGoodsReceiptOcrResilience`**: บีบอัดรูปบิล `<= 1850px` JPEG `0.86`, REST `/api/procurement/ocr` `maxDuration = 120`, สถานะ `dead_models` / `exhausted_models` และ Timeout รายโมเดล

---

## [🚀 ACTIVE DEVELOPMENT PHASE — เริ่มพัฒนาทันทีในแชทใหม่]

## Phase 37: Multi-Brand Media & Content Studio (`/holding/media-studio/*` + Schema `media` + Local Python `tools/media-worker/`) — [✅ 37.1 เสร็จ · 📝 37.2A รอตรวจทาน]
- [✅] **Step 37.1 — Local Windows Python Media Plane (`tools/media-worker/auto_editor.py` MediaWorker rev03) + คลัง `C:\STV_MEDIA\`**:
  รันบนเครื่องพี่มะเส็งเท่านั้น ไม่แตะ Vercel หรือ Supabase ของพนักงานหน้าร้าน แบรนด์คือ `OWEN108` (Owen108, โฟลเดอร์ `owen108`, `#E6B655`), `SUPTHAVEE` (`supthavee`), `LUCKY_CUP` (`lucky_cup`, `#DC2626`), `CHATORN` (`chatorn`, `#6B0F1A`) ไม่ใช้รหัส `POWEN_LAB` / `P'Owen Lab` ตอน `001-SkyBrightDark` เรนเดอร์จริงแล้ว เสียงพูด 0.00–77.46 วินาที ไฟล์จบ 79.27 วินาที
- [📝] **Step 37.2A — Schema ห้องที่ 6**: ไฟล์ `supabase/migrations/20261219_phase37_2_media_studio_schema.sql` มี 6 ตาราง (`media.brand_kits`, `media.master_assets`, `media.episodes`, `media.episode_scenes`, `media.render_jobs`, `media.social_posts`), RLS ของ `service_role`, ถัง private `media_studio` 100MB และซีด 4 แบรนด์พร้อมมาสเตอร์พี่โอเว่น (`Owen-D.jpeg`, `Under_the_Softened_Sky.mp3`) กับ 9 ฉากของ `001-SkyBrightDark` (`calibrated_chars_per_sec` 11.68) ยังไม่รันบน Supabase Cloud
- [ ] **Step 37.2B — Web Studio Control Plane (`/holding/media-studio/*` — Super Admin Only)**: AI Storyboard Generator, Read-Only ERP Product Bridge, Web Teleprompter พากย์เสียงสด, Copy Prompt Pack, Hybrid Dropzone
- [ ] **Step 37.3 — Queue Daemon & Preview Gate**: `tools/media-worker/worker.py` ดึงคิวเรนเดอร์แล้วเปิดประตูพรีวิวก่อนไฟล์ออกอากาศ
- [ ] **Step 37.4 — Social Publishing Hub**: YouTube Shorts, Facebook Reels, TikTok แบบ `PULL_FROM_URL`, X API v2

---

## [QUEUED NEXT PHASES — รอเก็บ Feedback หน้างานชาทร & ขยายครบ 4 ขาธุรกิจ]

## Phase 34.96+: FnB Remaining ~30% Real-World Refinement (รอพนักงานชาทรใช้งานจริง), `CT-BNP` Launch (26/12/2569) & Back-Office Accounting Loop
- [ ] ให้พนักงานร้านชาทรตะโหมดลงมือใช้งานจริงแล้วปรับจูน Workflow / Wongnai POS / BOM / UOM ให้เหมาะกับหน้างานชาทร
- [ ] อัปเดตเลขบัญชีจริงของชาทร 3 สาขา (`CT-KLN`, `CT-BNP`, `CT-NMM`) ใน `holding.bank_accounts` แทน `"รอระบุเลขบัญชี"` และเตรียมความพร้อมหน้าร้าน `CT-BNP` ก่อนเปิด 26/12/2569
- [ ] เชื่อมลูป `#โอนจ่าย` -> หน้าตรวจบิลรับของ/ค่าใช้จ่ายของคุณจวง (`/fnb/procurement?slip_draft=...`) และรายงาน Variance & Food Cost รายสาขา

## Phase 35: Property Rental 40 Houses, Land Estate Grouping & Land Tax (`prop` — โหมดสีน้ำตาล)
## Phase 36: Rubber Plantation 800 Rai Weighing OCR, Profit Sharing & `thainr.com` Benchmark (`agri` — โหมดสีเขียว)
