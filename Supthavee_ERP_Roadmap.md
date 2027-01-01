# แผนการพัฒนาระบบ Supthavee & Unified Holding ERP SuperApp

อัปเดตล่าสุด: **Phase 35.1 / `rev213` (01/01/2570)** — Cloud Production Live ครบ 5+1 Schemas (`public`, `holding`, `fnb`, `prop`, `agri`, `media`) ภายใต้กฎเหล็ก **Surgical Fix 100%**

---

## Phase 1–32.5: Core Supthavee ERP, Finance, Kanban MTO, WHT 50 ทวิ, 6,000+ SKUs, TAS 2 Cost & LINE Sales Bot (`public`) — [✅ เสร็จสมบูรณ์ 100%]

## Phase 33–33.97 (`rev103–rev183`): Unified Holding Foundation, 2D IAM & PDPA KYC Core, 3-Tier PIM, Retail Mobile POS, KTB Smart Reconcile & Procurement Rounding/Spot-Buy (`public` & `holding`) — [✅ เสร็จสมบูรณ์ 100%]
- [✅] **Multi-Entity/Branch Master & Universal LINE OA Hub (`rev124–rev133`, `rev180`)**: ศูนย์ตั้งค่า 3 นิติบุคคล & 5 สาขาร้านน้ำ (`/holding/entities`), คำสั่ง LINE `#ออกใบกำกับภาษี`, `#ที่อยู่`, `#แผนที่`, `#เวลาทำการ`, `#qr`, `#โอนจ่าย` (`SYS-18`), และสวิตช์แปลแชท LINE ไทย–จีน (`allow_chat_translate`, `auto_translate_enabled`)
- [✅] **Mobile Storefront Retail POS & Smart KTB Statement Reconciliation (`rev172–rev173`)**: `/sales/mobile-pos` (ร่างบิล `ABB` + Soft Stock Reservation) และ `/sales/reconcile` (คำนวณย้อนกลับ WHT จากฐานก่อน VAT, จำบัญชีผู้โอน, พักยอด `SUSPENSE`)
- [✅] **2D Supthavee IAM Matrix, PDPA HR KYC Vault, 3-Tier PIM & Spot-Buy/Bill Rounding (`rev174–rev182`)**: ตารางสิทธิ์ 2 มิติ (`store_pos`), ถังนิรภัย `hr_private_docs` พิมพ์สำเนาบัตรตีลายน้ำขีดคร่อม, ระบบสี 3 ระดับชื่อไทยล้วน, Spot-Buy LPP Shield (`is_spot_purchase`), ปัดเศษท้ายบิลเต็มบาทผ่าน `computeReceiptFinancialSnapshot`, และ OCR บิลหลายหน้า 120s

## Phase 34–35.1 (`rev103–rev213`): Multi-Brand F&B Enterprise Operations (Lucky Cup & ชาทรตะโหมด), Cross-Business Daily Sales LINE Digest & Unified 12-Month Enterprise Calendar (`fnb` & `holding`) — [✅ Production Live — Code Freeze หน้างานพนักงานเพื่อรันงานจริง & เตรียมเปิด `CT-NMM` / Grand Opening `LC-PSU` 07–09/01/2570]
- [✅] **4-Tier Store Buffer & Single-Point Depletion (`rev130–rev183`)**: คลัง 4 ระดับ (`FRONT_DISPLAY`, `SUB_STOCK`, `BACKROOM`, `WAREHOUSE`), `PREP_BASE` & เลมอนตัดจุดเดียว, Catch-Weight หั่นผลไม้, สวิตช์แก้วชั่วคราวแทนโคน, Stock Void Maker-Checker (`FVR-...`), และ Governed Shift Takeover
- [✅] **Chatorn Tamot 3-Branch Complete Parity & Wongnai POS Importer (`rev194–rev206, rev208, rev211`)**: วัตถุดิบชาทร 60 รายการ + Par Levels 19 รายการหลัก, เบส 6 สูตร (บังคับหน่วย `'g'` สำหรับ `SJ` ซอสสตรอว์เบอร์รี่กวน & `PL` ต้มไข่มุก), ยกยอดเบสแช่เย็นและต้มบ่มข้ามคืน (`fnb.prep_base_carry_logs`), เช็กลิสต์เปิดร้าน 5 หมวด (หัวชงเดี่ยว 19g) & ปิดร้าน 3 หมวด, โหมดเข้ากะอิสระ/อยู่คนเดียวเต็มวัน, นำเข้าไฟล์ Excel Wongnai POS พร้อมการ์ดสรุปกระโดดข้ามหมวด, และแบนเนอร์งานปิดกะค้างย้อนหลัง 3 วันแบบหุบเริ่มต้น/พักเตือนชั่วคราว/ล้างรายการช่วงทดลอง
- [✅] **Scoped `FNB_EXECUTIVE` Role, PIN Reset Guard & Ghost LIFF Simulator (`rev207, rev209–rev210`)**: ป๊อปอัปยืนยันรีเซ็ต PIN 2 ชั้น, บทบาท `FNB_EXECUTIVE` เลือกเปิดดูแลรายแบรนด์ให้คุณจวง + ปลดล็อกงวดบัญชีพร้อม Tracing Audit 2 ตาราง, และปุ่ม `📱 จำลองหน้าจอมือถือพนักงาน LIFF` ในโหมดมนุษย์ล่องหน (`Server-Gateway Read-Only Shield`)
- [✅] **Automated Daily Sales LINE Digest, `+30m` Closing SLA Alert & `#สรุปยอด` (`rev212`)**: ยิงสรุปยอดขายประจำวัน + MTD เข้าห้อง `จัสมินพลัส-ระบบภายใน` ผ่าน LINE OA ทรัพย์ทวี (`@hzr1801v`) ทันทีที่คู่กะยืนยัน PIN ครบทุกสาขา, Vercel Cron เตือนกลุ่ม LINE สาขาหลังร้านปิด `+30 นาที`, และคำสั่ง `#สรุปยอด`
- [✅] **Unified 12-Month Enterprise Operating & Holiday Calendar (`rev213`)**: ปฏิทินกลาง `holding.enterprise_calendar_days` ใช้งานได้ทั้งฝั่งทรัพย์ทวี (`/settings/company?tab=calendar`, `/finance/payroll`) และฝั่งร้านน้ำ (`/fnb/schedule`) พร้อมสวิตช์อนุมัติจ่ายค่าแรงรายวันในวันหยุดประเพณี
- [🔄] **รายการเติมข้อมูลหน้างานจริงเมื่อพร้อม (ไม่ต้องแก้โค้ด)**: เติมเลขบัญชี + QR สาขา `CT-KLN`, ปักหมุด GPS สาขา `CT-NMM`, ผูก Token LINE OA `FNB_CHATORN` + กลุ่ม LINE พนักงานชาทร 3 สาขา + รูปป้ายเมนูรวม 4 ภาพ, ลงสต็อกตั้งต้น 4 โซน & คีย์บิลรับของจริงคำนวณต้นทุนเฉลี่ยชาทร

## Phase 35.2: FnB Enterprise Management Accounting & ROI Pack (`fnb` & `holding`) — [📋 แผนต่อยอดบัญชีบริหารระดับ Enterprise 3 ส่วน — เริ่มเมื่อธุรกรรมหน้าร้านนิ่ง]
- [ ] **1. FnB Bank Statement & Delivery Platform GP/Payout Reconciliation (`FnB Bank & Delivery Payout Reconcile`)**:
  - ต่อยอดต้นแบบ `/sales/reconcile` ของทรัพย์ทวีสู่สมุดบัญชีธนาคารของ บจก. จัสมิน พลัส จำกัด เพื่ออัปโหลด Statement ธนาคาร กระทบยอดเงินสดนำฝาก `7-Eleven` รายกะ ยอดรับโอน `THAI QR` และยอดโอนสุทธิจากแพลตฟอร์ม `LINE MAN` / `GrabFood` หลังหักค่า GP และค่าโฆษณาเทียบกับ `fnb.shift_closings` อัตโนมัติ ลดภาระตรวจมือของคุณจวง
- [ ] **2. Branch Pre-Opening CAPEX Wallet & Payback Period / ROI Tracker (`Branch CAPEX & Payback ROI`)**:
  - กระเป๋าคุมงบลงทุนเปิดสาขาใหม่รายสาขา (`LC-PSU`, `CT-BNP`, `CT-NMM`, และสาขาขยายในอนาคต) แยกเก็บค่าก่อสร้าง/ตกแต่ง ค่ามัดจำสัญญาเช่า และค่าเครื่องชง/อุปกรณ์ตั้งต้น ออกจากค่าใช้จ่ายดำเนินงานรายวัน (OPEX) เพื่อวัดจุดคุ้มทุน (Break-Even) และระยะเวลาคืนทุนจริง (Payback Period / ROI) รายสาขาบนแดชบอร์ดผู้บริหาร
- [ ] **3. Automated Par-Level Replenishment & Supplier Order Sheet (`Par-Level Replenishment Sheet`)**:
  - ต่อยอดจากจุดเตือนของใกล้หมด (`fnb.branch_item_par_levels`) และอัตราใช้เฉลี่ยรายวัน (`avg_daily_count_qty`) เพื่อรวบยอดวัตถุดิบและบรรจุภัณฑ์ที่ต่ำกว่าเกณฑ์ขั้นต่ำของทุกสาขา ออกเป็นใบสรุปรายการสั่งซื้อเติมคลังแยกตามซัพพลายเออร์และหน่วยลัง (`cartonSuggest`) ในคลิกเดียว

## Phase 37: Multi-Brand Media & Content Studio (`media` Schema + `/holding/media-studio/*` + `tools/media-worker/`) — [🚀 Schema & Web Control Plane Deployed (`Phase 37.2`)]
- [✅] สร้าง Schema `media` 6 ตาราง + ถัง `media_studio` + หน้า `/holding/media-studio/*` เรียบร้อย
- [🔄] พัฒนาและปรับจูน Local Python Worker (`auto_editor.py` / `worker.py`) สำหรับผลิตคลิปสั้น 9:16 4 แบรนด์ (`P'Owen Lab`, `Supthavee`, `Lucky Cup`, `ชาทรตะโหมด`)

## Phase 35 (`prop` บ้านเช่า 40 หลัง & ภาษีที่ดิน) & Phase 36 (`agri` สวนยางพารา 800 ไร่) — [Queued Expansion]
