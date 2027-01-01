# System Blueprint: Supthavee & Unified Holding ERP SuperApp

Version: **Phase 35.1 / `rev213`** (01/01/2570 — Cloud Production Live ครบทั้ง 5+1 Schemas: Supthavee Retail POS + KTB Reconcile + 2D IAM/PDPA KYC + PIM/Procurement Rounding, Chatorn Tamot 3-Branch Complete Rollout + Overnight Base Carry + Wongnai Excel Importer, Scoped `FNB_EXECUTIVE` + Ghost LIFF Simulator, Jasmine Plus Daily Sales LINE Digest `#สรุปยอด` & `+30m` Closing SLA, Unified 12-Month Enterprise Operating Calendar, และ Media Studio Schema `media`)

Owner / Super Admin: คุณณัฐวัฒน์ ลิ่มวรวิวัฒน์ (พี่มะเส็ง)

---

## 0. กฎเหล็กสูงสุดในการดูแลระบบ Production (Surgical Fix & Pre-Opening Freeze Governance)
- พนักงานทั้งฝั่งทรัพย์ทวี (`public`) และร้านเครื่องดื่ม (`fnb` — Lucky Cup & ชาทรตะโหมด) ใช้งานระบบจริงในชีวิตประจำวันและคุ้นชินกับหน้าจอแล้ว
- ทุกการแก้ไขต้องทำแบบ **ผ่าตัดเฉพาะจุด (Surgical Fix)**: ดึงโค้ดไฟล์จริงมาตรวจ 100% ก่อนออกคำสั่ง กำหนด **Allowed File Whitelist** เข้มงวด ห้ามกระทบส่วนอื่นที่ใช้งานได้ดีอยู่แล้ว และวิเคราะห์แนวทางตามมาตรฐานสถาปัตยกรรม ERP สากลระดับหลายสาขาและ Unified Holding ERP เสมอ

---

## 1. ภาพรวมสถาปัตยกรรม 5+1 Schemas & ธีมสีประจำธุรกิจ (Zero-Disruption Multi-Schema)

ระบบรันบน Supabase Cloud Pro และ Vercel Pro โปรเจกต์เดียวกัน (~1,052 source files, 202 tables/views, 279 DB functions/RPCs, 123 triggers, 12 storage buckets):

1. **🔵 สีน้ำเงิน (`public` — `bg-blue-700`, 75 tables/views)**: บจก. ทรัพย์ทวี หาดใหญ่ จำกัด (`0905564000520`, สำนักงานใหญ่ `00000`) — เสื้อผ้า ชุดกีฬา งานปัก-สกรีน 6,000+ SKUs, Product Matrix PIM 3-Tier Color (`brand_color_dictionary`), Mobile Retail POS (`/sales/mobile-pos`), Smart KTB Statement Reconcile (`/sales/reconcile`), Multi-Page 120s Goods Receipt OCR + Spot-Buy LPP Shield + Whole-Baht Bill Rounding, 2D IAM Matrix (`store_pos`) & PDPA KYC Vault, ปฏิทินวันทำการบริษัท 12 เดือน (`/settings/company?tab=calendar`), และบอท LINE Hub `@hzr1801v`
2. **🔴 สีแดง (`fnb` — Lucky Cup `#DC2626` / ชาทรตะโหมด `#6B0F1A` Maroon, 98 tables/views)**: บจก. จัสมิน พลัส จำกัด (`0905569002377`, ยื่น ภ.พ.30 รวมทุกสาขา ดูแลโดยคุณจวงในบทบาท `FNB_EXECUTIVE`):
   - `LC-HDY` (`00001`, `BRANCH_OWN`, 07:00–20:00) & `LC-PSU` (`00002`, `BRANCH_OWN`, 08:00–21:00, Grand Opening 07–09/01/2570)
   - `CT-KLN` (`00003`, 07:30–18:00), `CT-BNP` (`00004`, เปิด 26/12/2569, 07:30–18:00), `CT-NMM` (`00005`, กำหนดเปิด 07/01/2570, 07:30–18:00) — ตั้ง `tax_billing_mode = 'HEAD_OFFICE'` (ออกบิลซื้อในนามสำนักงานใหญ่ `00000`)
3. **🟢 สีเขียว (`agri` — `bg-emerald-800`, 1 table)**: สวนยางพารา สงขลา (พะตง 800 ไร่) & สกลนคร ภายใต้ บจก. ลิ่มวรวิวัฒน์ จำกัด (`0905569008812`)
4. **🟤 สีน้ำตาล (`prop` — `bg-amber-950`, 1 table)**: บ้านเช่า 40 หลัง ที่ดินเช่า ทะเบียนกลุ่มโฉนด & ภาษีที่ดิน ภายใต้ บจก. ลิ่มวรวิวัฒน์ จำกัด
5. **⚫ สีกรมท่าเข้ม (`holding` — `bg-slate-900`, 21 tables & `media` — 6 tables)**: ศูนย์โฮลดิ้ง (`/holding/entities`, `/holding/partners`, `/holding/people`, `/holding/bank-accounts`, `/holding/vault`, `/holding/line-access`, `/holding/backup`), ปฏิทินวันทำการและวันหยุดกลางของเครือ (`holding.enterprise_calendar_days`), โมดูลกลางข้ามธุรกิจ `lib/system/*` & `components/shared/*`, และสตูดิโอผลิตสื่อ 4 แบรนด์ **`/holding/media-studio/*`** (`media` Schema + ถัง `media_studio`)

---

## 2. สถาปัตยกรรมระบบทรัพย์ทวี & โมดูลกลางข้ามธุรกิจ (`rev171–rev213`)

- **Unified 12-Month Enterprise Operating & Holiday Calendar (`rev213`)**:
  - ตารางกลาง `holding.enterprise_calendar_days` และคอมโพเนนต์ `EnterpriseAnnualCalendar` ใช้งานร่วมกันทั้งฝั่งทรัพย์ทวี (`/settings/company?tab=calendar` + แถบสรุปบน `/finance/payroll`) และฝั่งร้านเครื่องดื่ม (`/fnb/schedule` แท็บ `⭐ วันหยุดนักขัตฤกษ์`)
  - รองรับ 3 โหมดต่อวัน: `STORE_CLOSED` (ปิดทั้งบริษัท/แบรนด์ หรือเลือกเฉพาะบางสาขา + ช่องติ๊กอนุมัติจ่ายค่าแรงรายวันวันหยุดประเพณี), `CUSTOM_HOURS` (เวลาเปิด–ปิดพิเศษ), และ `OPEN_HOLIDAY_RATE` (เปิดขายปกติพร้อมตัวคูณค่าแรง `EXTRA_PAY | COMP_OFF_ONLY | EXTRA_PAY_OR_COMP_OFF` ซิงก์สองทางกับ `fnb.wfm_brand_holidays`)
  - ดึงวันหยุดมาตรฐานไทยและวันหยุดชดเชยประจำปีในคลิกเดียว คัดลอกวันหยุดข้ามนิติบุคคล/แบรนด์ได้ และซิงก์อัตโนมัติไปยังบอท LINE `#เวลาทำการ`, รายงาน `#สรุปยอด`, Cron เตือน `+30 นาที`, กระดาน `/fnb/operations`, แบนเนอร์ทวงงานค้าง 3 วัน, หน้าเข้ากะ LIFF, และระบบคำนวณเงินเดือน
- **Cross-Business LINE OA Hub (`SUPTHAVEE_MAIN` / `@hzr1801v` — `rev180, rev212–rev213`)**:
  - รองรับคำสั่ง `#รูป/#สต็อก/#แคตตาล็อก/#ไซส์`, `#ออกใบกำกับภาษี`, `#ที่อยู่`, `#แผนที่`, `#เวลาทำการ` (อ่านวันปิดร้านจากปฏิทินกลาง), `#เมนู`, `#qr`, `#โอนจ่าย` (`SYS-18`), แปลแชท ไทย–จีน (`allow_chat_translate`, `auto_translate_enabled`), และคำสั่งผู้บริหาร **`#สรุปยอด`** เฉพาะห้อง `จัสมินพลัส-ระบบภายใน` (`Cc599ced56932fa8e8a56b61febcbd38e`)
- **Mobile Storefront Retail POS & Smart KTB Statement Reconciliation (`rev172–rev173`)**:
  - `/sales/mobile-pos` สร้างร่างบิล `ABB` พร้อม Soft Stock Reservation รอผู้บริหารอนุมัติออกเลขจริง; `/sales/reconcile` ชนยอด Statement กรุงไทย คำนวณย้อนกลับ WHT จากฐานก่อน VAT จำเลขบัญชีผู้โอนลูกค้า และพักยอดไร้สลิปเป็น `SUSPENSE`
- **2D IAM Matrix, PDPA HR KYC Vault & PIM/Procurement Safeguards (`rev174–rev182`)**:
  - ตารางสิทธิ์ 2 มิติ (`store_pos`), คลังนิรภัย `hr_private_docs` (`lib/system/iam/*`) พิมพ์สำเนาบัตรตีลายน้ำขีดคร่อม, สี 3 ระดับชื่อไทยล้วน, Spot-Buy LPP Shield (`is_spot_purchase`), ปัดเศษท้ายบิลเต็มบาทผ่าน `computeReceiptFinancialSnapshot`, และ OCR หลายหน้าผ่าน `/api/procurement/ocr` (120s)

---

## 3. สถาปัตยกรรมร้านเครื่องดื่มหลายสาขา (`fnb` — `rev184–rev213`)

- **Scoped `FNB_EXECUTIVE` Role & 2-Step PIN Reset Guard (`rev207`)**:
  - ป๊อปอัปยืนยัน 2 ชั้นก่อนรีเซ็ต PIN พนักงานเป็น `555555`
  - บทบาท `FNB_EXECUTIVE` (`ผู้บริหารร้านเครื่องดื่ม` — คุณจวง) เลือกเปิดดูแลรายแบรนด์ (`LUCKY_CUP` และ/หรือ `CHATORN`) มีสิทธิ์ดูราคาทุน แก้ไขมาสเตอร์ อนุมัติขั้นสุดท้าย และล็อก/ปลดล็อกงวดบัญชีรายเดือนพร้อมบันทึก Tracing Audit 2 ตาราง โดยถูกจำกัดขอบเขตไว้ในห้อง `fnb` เท่านั้น
- **Invisible Ghost LIFF Simulator & Server-Gateway Read-Only Shield (`rev207, rev209–rev210`)**:
  - ปุ่ม `📱 จำลองหน้าจอมือถือพนักงาน LIFF` บน `FnbBrandBar` (และโหมดล่องหนอัตโนมัติเมื่อผู้บริหารเปิด `/liff/*` บนมือถือจริง) ทะลุกะที่เต็ม `2/2` คนโดยไม่แย่งที่นั่งพนักงานจริง และกางเกราะป้องกันการเขียนข้อมูลที่ท่อฐานข้อมูลกลาง (`lib/holding/schema-db.ts` & `lib/fnb/rpc.ts` ตรวจ Header `x-fnb-ghost-readonly: 1`)
- **Chatorn Tamot End-to-End Parity (`rev194–rev211`)**:
  - วัตถุดิบ 60 รายการ + Par Levels 19 รายการหลัก, โซนที่ 1 ชื่อ `หน้าบาร์ชงเครื่องดื่ม`, แม่แบบรายงานตรวจคุณภาพ `QA_STANDARD`, เช็กลิสต์เปิดร้าน 5 หมวด (หัวชงเดี่ยว SKG 19g) & ปิดร้าน 3 หมวด
  - ระบบยกยอดเบสแช่เย็นและต้มบ่มข้ามคืน (`fnb.prep_base_carry_logs`), Trigger บังคับหน่วยกรัม (`g`) สำหรับซอสสตรอว์เบอร์รี่กวน (`SJ`) และไข่มุกต้ม (`PL`), โหมดเข้ากะอิสระและอยู่คนเดียวเต็มวัน, ตัวนำเข้าไฟล์ Excel Wongnai POS พร้อมการ์ดสรุปกระโดดข้ามหมวด, และแบนเนอร์งานปิดกะค้างย้อนหลัง 3 วันแบบหุบเริ่มต้น/พักเตือนชั่วคราว/ล้างรายการช่วงทดลอง (`fnb.overdue_backfill_dismissals`)
- **Automated Daily Sales LINE Digest & `+30m` Branch Closing SLA (`rev212`)**:
  - ยิงการ์ดสรุปยอดขายประจำวัน + MTD เข้าห้อง `จัสมินพลัส-ระบบภายใน` อัตโนมัติทันทีที่คู่กะกดยืนยัน PIN ครบทุกสาขาที่เปิดขายจริงในวันนั้น (`fnb.daily_sales_digest_dispatches`)
  - Vercel Cron `/api/cron/fnb-closing-sla-monitor` (`*/15 10-16 * * *` UTC) ตรวจทุก 15 นาทีช่วง `17:00–23:45 น.` ยิงเตือนเข้ากลุ่ม LINE พนักงานสาขาวันละ 1 ครั้งเมื่อเลยเวลาปิดร้าน `+30 นาที` แล้วยังไม่ปิดยอดหรือยังไม่ยืนยัน PIN (`fnb.branch_closing_sla_alerts`)

---

## 4. แผนต่อยอดบัญชีบริหารร้านน้ำ (Phase 35.2 — Management Accounting Expansion) & โมดูลถัดไป

1. **FnB Bank Statement & Delivery Platform GP/Payout Reconciliation (`FnB Bank & Delivery Payout Reconcile`)**:
   - นำสถาปัตยกรรม `/sales/reconcile` ของทรัพย์ทวีมาต่อยอดให้สมุดบัญชีธนาคารของ บจก. จัสมิน พลัส เพื่ออัปโหลด Statement กระทบยอดเงินสดนำฝาก `7-Eleven` รายกะ ยอดโอน `THAI QR` และยอดโอนสุทธิจาก `LINE MAN` / `GrabFood` หลังหักค่า GP & ค่าโฆษณาเทียบกับ `fnb.shift_closings` อัตโนมัติ
2. **Branch Pre-Opening CAPEX Wallet & Payback / ROI Tracker (`Branch CAPEX & Payback ROI`)**:
   - กระเป๋าเก็บงบลงทุนเปิดสาขาใหม่รายสาขา (`LC-PSU`, `CT-BNP`, `CT-NMM`, และสาขาถัดไป) แยกค่าก่อสร้าง/ตกแต่ง ค่ามัดจำสัญญาเช่า และค่าเครื่องชง/อุปกรณ์ตั้งต้น ออกจากค่าใช้จ่ายดำเนินงานรายวัน (OPEX) เพื่อคำนวณจุดคุ้มทุนและระยะเวลาคืนทุนจริงบนหน้าผู้บริหาร
3. **Automated Par-Level Replenishment & Supplier Order Sheet (`Par-Level Replenishment Sheet`)**:
   - รวบยอดวัตถุดิบและบรรจุภัณฑ์ที่ต่ำกว่าจุดสั่งซื้อ (`fnb.branch_item_par_levels`) เทียบอัตราใช้เฉลี่ยรายวัน ออกเป็นใบสรุปรายการสั่งซื้อแยกตามซัพพลายเออร์และหน่วยลังในคลิกเดียว
4. **Phase 37 (`media` Studio Local Python Worker)**, **Phase 35 (`prop` บ้านเช่า 40 หลัง)**, และ **Phase 36 (`agri` สวนยางพารา 800 ไร่)**
