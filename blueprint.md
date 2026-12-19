# System Blueprint: Supthavee & Unified Holding ERP SuperApp

Version: 34.95 / `FnBSystem rev133` -> **Opening Phase 37** (18/12/2569 — Production Live ทั้ง Supthavee Phase 32.5, Holding Enterprise Master & LINE Command Hub Phase 33–34.95, FnB Multi-Branch Enterprise ~70% Ready รอให้พนักงานชาทรลงมือใช้งานจริง + **เปิดเฟสพัฒนา Phase 37 Multi-Brand Media & Content Studio**)

Owner / Super Admin: คุณณัฐวัฒน์ ลิ่มวรวิวัฒน์ (พี่มะเส็ง)

---

## 1. ภาพรวมสถาปัตยกรรม 5 ห้องฐานข้อมูลใช้งานจริง + ห้องที่ 6 `media` (Active Phase 37) & ธีม 4 สีประจำธุรกิจ (Zero-Disruption Multi-Schema)

ระบบทำงานบน Supabase Cloud Pro และ Vercel Pro โปรเจกต์เดียวกัน โดยแยกฐานข้อมูลระดับ PostgreSQL Schema เพื่อรับประกันว่าระบบของ **บริษัท ทรัพย์ทวี หาดใหญ่ จำกัด (`public`)** และหน้าจอมือถือพนักงานร้านน้ำ (`fnb`) ที่ใช้งานจริงทุกวันจะไม่ถูกกระทบ:

1. **🔵 สีน้ำเงิน (`public` — `bg-blue-700`)**: ธุรกิจเสื้อผ้า ชุดกีฬา งานปัก-สกรีน — บจก. ทรัพย์ทวี หาดใหญ่ จำกัด (`0905564000520`, สำนักงานใหญ่ `00000`, `234-235 ถ.เพชรเกษม... 90110`, เวลาทำการ จันทร์–เสาร์ `08:30–18:30 น.` หยุดวันอาทิตย์) สินค้า 5,923+ SKUs, Factory Materials (`mst_materials`), แคตตาล็อกรูปแยกสี `/sales/catalog`, และบอท LINE `@hzr1801v`
2. **🔴 สีแดง (`fnb` — Lucky Cup `#DC2626` / ชาทรตะโหมด `#6B0F1A` Maroon)**: ธุรกิจร้านเครื่องดื่ม 2 แบรนด์รวม 5 สาขา ภายใต้ บจก. จัสมิน พลัส จำกัด (`0905569002377`, สำนักงานใหญ่ `235 ถ.เพชรเกษม... 90110` ยื่น ภ.พ.30 รวมทุกสาขาในใบเดียวโดยคุณจวง):
   - `LC-HDY` (Lucky Cup สาขาหาดใหญ่ เพชรเกษม): สาขาที่ `00001` (`tax_billing_mode = 'BRANCH_OWN'`), เปิดทุกวัน อา.–ส. `07:00–20:00 น.`
   - `LC-PSU` (Lucky Cup สาขา ม.อ. ทุ่งรี): สาขาที่ `00002` (`tax_billing_mode = 'BRANCH_OWN'`), เปิดทุกวัน อา.–ส. `08:00–21:00 น.`
   - `CT-KLN` (ชาทรตะโหมด สาขาคลองแงะ `90170` สาขาที่ `00003`), `CT-BNP` (สาขาบ้านพรุ `90250` สาขาที่ `00004` สถานะ `PRE_OPENING` กำหนดเปิด `26/12/2569`), `CT-NMM` (สาขานาหม่อม `90310` สาขาที่ `00005` สถานะ `PIPELINE`) — ทั้ง 3 สาขาชาทรตั้ง `tax_billing_mode = 'HEAD_OFFICE'` (ออกใบกำกับภาษีซื้อในนามสำนักงานใหญ่ `00000`)
3. **🟢 สีเขียว (`agri` — `bg-emerald-800`)**: ธุรกิจสวนยางพารา 2 ภูมิภาค (สงขลา ตำบลพะตง 800 ไร่ + สกลนคร 4 โซน + ดึงราคากลาง `thainr.com`) ภายใต้ บจก. ลิ่มวรวิวัฒน์ จำกัด (`0905569008812`)
4. **🟤 สีน้ำตาล (`prop` — `bg-amber-950`)**: ธุรกิจบ้านเช่า ห้องเช่า ที่ดินเช่า 40 หลังและแปลงที่ดิน (สงขลา & กทม.), ทะเบียนกลุ่มโฉนดที่ดิน (`Land Estate Grouping`) และภาษีที่ดิน (ภ.ด.ส.) ภายใต้ บจก. ลิ่มวรวิวัฒน์ จำกัด
5. **⚫ สีกรมท่าเข้ม (`holding` — `bg-slate-900`)**: ศูนย์ผู้บริหารโฮลดิ้ง, ทะเบียนนิติบุคคลและสาขา 2 แท็บ (`/holding/entities` ซิงก์สองทางกับ `/settings/company`), ทะเบียนคู่ค้ากลางข้ามธุรกิจ (`/holding/partners`), ศูนย์บุคลากรรวม (`/holding/people`), สมุดบัญชีและ QR (`/holding/bank-accounts`), คลังเอกสารบริษัท PDF (`/holding/vault`), ศูนย์คำสั่ง LINE OA & Google Drive Slip Archiver (`/holding/line-access` `SYS-17` & `SYS-18`), สำรองข้อมูล 5 Schemas (`/holding/backup`), และโมดูลที่เปิดเฟสพัฒนาใหม่ **Multi-Brand Media & Content Studio (`/holding/media-studio/*` บน Schema ห้องที่ 6 `media`)**

---

## 2. รายละเอียดโมดูลทรัพย์ทวี (`public` — Phase 1 ถึง Phase 32.5) & Universal LINE OA Command Hub (`holding` — `rev109–rev133`)

- **Core Supthavee Accounting & Operations (`public`)**: Shared Gemini Flash OCR Pool, 3-Tier AP Tax (`1.1 CORP_VAT`, `1.2 RECEIPT_1_2` `RCV-YYMM-XXXX`, `1.3 INTERNAL_1_3`), Zero-Draft Expenses (`save_expense_direct_no_draft`), Dual-Lens HR/Payroll & SSO, Unified Sales & E-Commerce ABB Series (`ABB-YYMM-XXXX`, `SPYYMM-XXXX`/`SPMM/XX`, `LZYYMM-XXXX`/`LZMM/XX`) ชนยอด Statement กรุงไทย `902-0-74651-0`, Factory Materials (`mst_materials`), แยก `last_invoice_unit_price` ออกจาก `cost_price` ตาม TAS 2, และแคตตาล็อก `/sales/catalog`
- **Universal Multi-Channel LINE OA Commands (`rev124–rev133`)**:
  - ใช้ได้บนทุก LINE OA ในระบบ (`@hzr1801v`, `@118gyhwh` Lucky Cup, OA ชาทรตะโหมด ฯลฯ):
    - `#ออกใบกำกับภาษี [ชื่อย่อ]` (Pure Copy-Ready Bubble คัดลอกไปเปิดบิลได้ทันที)
    - `#ที่อยู่ [ชื่อย่อ]` (ส่งที่อยู่จัดส่งพร้อมรหัสไปรษณีย์ครบทุกสาขา เบอร์โทร จุดสังเกต และลิงก์แผนที่)
    - `#แผนที่ [ชื่อร้าน]` (ส่งรูปแผนที่ `.jpg` จากถัง `company_assets/maps/` แปลงผ่าน `lib/holding/map-image-jpeg.ts` + LINE Flex Card ปุ่มนำทาง Google Maps และโทรออก)
    - `#เวลาทำการ [ชื่อร้าน]` (คำนวณป้ายสถานะเปิด–ปิดสด Real-Time `Asia/Bangkok` ผ่าน `lib/holding/storefront-hours.ts`, รองรับ `Last Order`, ประกาศวันหยุดพิเศษแบบหมดอายุอัตโนมัติ, ป้ายนับถอยหลังสาขา `PRE_OPENING`, และปุ่มสั่ง `LINE MAN` / `GrabFood`)
    - `#qr [ชื่อบัญชี/สาขา]` และ `#โอนจ่าย` (สกัดสลิปโอนเงินหลายใบ สร้างร่าง `SLIP-...` แยกนิติบุคคล/สาขา และซิงก์ขึ้น Google Drive Folder ID คุณจวง `SYS-18`)

---

## 3. รายละเอียดโมดูลร้านเครื่องดื่มระดับองค์กร (`fnb` — โหมดสีแดง — Phase 34.1 ถึง 34.95 / `rev133` — ~70% Ready)

1. **Unified Scope Bar, มาตรฐานวันที่/เวลา พ.ศ. 4 หลัก (`DD/MM/2569 · HH:mm น.`) & SLA Aging Badges (`rev103–rev104`)**
2. **Single-Point Depletion & Idempotent Daily Cumulative POS Deduction (`rev130`)**:
   - `OPEN_ITEM` = ย้ายคลังเข้า `ตู้หน้า` สุทธิสาขา `= 0` พร้อม Smart Source-Zone Cascade (`SUB_STOCK -> BACKROOM -> WAREHOUSE`)
   - `PREP_BASE` = ตัดสต็อกวัตถุดิบตั้งต้น (`BAR_ISSUE_OUT`) จุดเดียวตอนต้มหม้อเบสตาม `%` ที่เลือกจริง ไม่ตัดซ้ำใน `POS_SALE_OUT`
   - ปิดกะบ่ายแยก `menuPeriodScope` ออกจาก `periodScope` หักลบจำนวนแก้วกะเช้าอัตโนมัติทั้งโหมด AI OCR และคีย์มือ พร้อม Idempotent Ledger Reset ใน `deductApprovedShift`
3. **Dual-Path Maker-Checker Stock Void Governance & Shortage PIN Poka-Yoke (`rev131`)**:
   - `fnb.stock_void_requests` (`FVR-YYMMDD-XXXXX`) บังคับอนุมัติยกเลิกใบบาร์และใบย้ายคลังผ่าน `/fnb/approvals` หรือ PIN 6 หลักของผู้จัดการกะ พร้อม Double-Entry Reversal ครบทั้งขาบวกและขาลบและใช้สถานะ `REPLACED_RESET`
   - Pop-up แสดงสต็อกคงเหลือสด + ยืนยันรหัส PIN 6 หลักก่อนแจ้งของหมดคลัง และปุ่มยกเลิกแจ้งของหมดที่กู้คืนขวดซอสหน้าบาร์เดิมอัตโนมัติ
4. **คลังสาขา 4 ระดับ (`SUB_STOCK` `rev106`), Universal POS PDF OCR (`rev107–rev108`), 3-Tier Controlled UOM & WFM LINE 1-on-1**

---

## 4. เฟสที่เปิดพัฒนาปัจจุบัน (ACTIVE PHASE) & แผนงานต่อเนื่อง

### 4.1 🚀 ACTIVE PHASE — Phase 37: Multi-Brand Media & Content Studio (`/holding/media-studio/*` + Schema `media` + Local Python `tools/media-worker/`)
- **เป้าหมายและสิทธิ์**: ระบบผลิตคลิปสั้นแนวตั้ง 9:16 สำหรับ **OWEN108** (Owen108, โฟลเดอร์ `owen108`, `#E6B655` คลิปวิทยาศาสตร์เด็ก 3D Storybook Low-Stimulation ของพี่โอเว่น + คุนคุน & วีวี่), **Supthavee** (โฟลเดอร์ `supthavee`), **Lucky Cup** (โฟลเดอร์ `lucky_cup`, `#DC2626`), และ **ชาทรตะโหมด** (โฟลเดอร์ `chatorn`, `#6B0F1A`) ภายใต้ `/holding/media-studio/*` (เฉพาะ Super Admin ซ่อนจากพนักงานและ LIFF) รหัสเก่า `POWEN_LAB` / `P'Owen Lab` ไม่ใช้เป็นรหัสแบรนด์แล้ว
- **ลำดับการพัฒนา**:
  - **Step 37.1 — เสร็จสมบูรณ์ (`MediaWorker rev03`)**: `tools/media-worker/auto_editor.py` บนเครื่องพี่มะเส็งเท่านั้น ไม่แตะ Vercel หรือ Supabase ของหน้าร้าน คลังสื่ออยู่ที่ `C:\STV_MEDIA\` แยก `_shared`, `_scratch` และโฟลเดอร์ `owen108` / `supthavee` / `lucky_cup` / `chatorn` ตอนปฐมฤกษ์ `001-SkyBrightDark` เรนเดอร์แล้ว: เสียงพูด 0.00–77.46 วินาที, ไฟล์จบ 79.27 วินาที, `calibrated_chars_per_sec` 11.68
  - **Step 37.2 — Schema ห้องที่ 6 + หน้าสตูดิโอ**: ไฟล์ `supabase/migrations/20261219_phase37_2_media_studio_schema.sql` เตรียมครบ 6 ตาราง (`media.brand_kits`, `media.master_assets`, `media.episodes`, `media.episode_scenes`, `media.render_jobs`, `media.social_posts`) พร้อม RLS ของ `service_role` และถัง private `media_studio` 100MB ยังไม่รันบน Cloud ช่วงหน้าร้านเปิด หน้าเว็บ `/holding/media-studio` ที่ยังต้องสร้างคือ AI Storyboard Generator, Read-Only ERP Product Bridge, Web Teleprompter พากย์เสียงสด, Copy Prompt Pack และ Hybrid Dropzone
  - **Step 37.3 — Queue Daemon & Preview Gate**: `tools/media-worker/worker.py` ดึงคิว `media.render_jobs` มาเรนเดอร์บนเครื่อง แล้วเปิดประตูพรีวิวก่อนไฟล์ออกอากาศ
  - **Step 37.4 — Social Publishing Hub**: ส่ง YouTube Shorts และ Facebook Reels, TikTok แบบ `PULL_FROM_URL`, และ X ผ่าน X API v2

### 4.2 แผนงานคู่ขนานและเฟสถัดไป
- **FnB Remaining ~30% Real-World Tuning & `CT-BNP` Launch (`26/12/2569`)**: ให้พนักงานชาทรลงมือใช้งานจริงแล้วปรับจูนให้เหมาะกับงานฝั่งชาทร, อัปเดตเลขบัญชีจริงชาทร 3 สาขาใน `holding.bank_accounts`, ความพร้อมเปิดร้าน `CT-BNP`, เชื่อมร่าง `#โอนจ่าย` เข้า `/fnb/procurement?slip_draft=...` ของคุณจวง และรายงาน Variance & Food Cost
- **Phase 35 (`prop` บ้านเช่า 40 หลัง & ภาษีที่ดิน)** และ **Phase 36 (`agri` สวนยางพารา 800 ไร่)**
