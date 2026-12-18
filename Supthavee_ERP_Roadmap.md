# แผนการพัฒนาระบบ Supthavee & Unified Holding ERP SuperApp

อัปเดตล่าสุด: Phase 34.95 / `FnBSystem rev133` -> **เปิดเฟสพัฒนา Phase 37** (18/12/2569) — Cloud Production Live (Supthavee + Holding Enterprise Master + Multi-Branch FnB ~70% Ready) & เริ่มพัฒนา Multi-Brand Media & Content Studio

---

## Phase 1–32.5: Core Supthavee ERP, Finance, Kanban MTO, WHT 50 ทวิ, High-Volume 5,923+ SKUs, TAS 2 Cost & LINE Sales Bot (`public`) — [✅ เสร็จสมบูรณ์ 100%]

## Phase 33–33.5: Unified Holding Foundation, Multi-Entity/Branch Tax & Map/Hours Master, Central Partners & Universal LINE OA Command Hub (`holding` — `rev103–rev133`) — [✅ เสร็จสมบูรณ์ 100%]
- [✅] โครงสร้าง PostgreSQL Multi-Schema 5 ห้อง (`public`, `holding`, `fnb`, `prop`, `agri`) + ปุ่มสลับธุรกิจ 4 สีเฉพาะ Super Admin + `corporate_vault` + `/holding/people` + `/holding/partners` + `SYS-17` & `#โอนจ่าย` Google Drive Slip Archiver (`SYS-18` / `rev124`)
- [✅] ศูนย์ตั้งค่าข้อมูล 3 นิติบุคคล & 5 สาขาร้านน้ำครบวงจร (`/holding/entities` — `rev132–rev133`): ซิงก์สองทางกับ `/settings/company`, กติกา `tax_billing_mode` (`00001–00002` ตามสาขา / `00003–00005` ออกในนามสำนักงานใหญ่ `00000`), รูปแผนที่ `.jpg` + Google Maps, เวลาทำการหน้าร้าน + `Last Order` + วันหยุดพิเศษหมดอายุอัตโนมัติ + ลิงก์เดลิเวอรี และคำสั่ง LINE OA `#ออกใบกำกับภาษี`, `#ที่อยู่`, `#แผนที่`, `#เวลาทำการ` (Real-Time Open/Closed)

## Phase 34 (34.1–34.95 / `FnBSystem rev133`): Multi-Brand F&B Enterprise Operations, Single-Point Depletion & Maker-Checker Stock Governance (`fnb`) — [✅ Core ~70% Ready — ใช้งานจริงที่ Lucky Cup & รอให้พนักงานชาทรลงมือใช้งานจริงเพื่อปรับจูนอีก ~30%]
- [✅] 4-Tier Store Buffer (`SUB_STOCK` ใต้เคาน์เตอร์ `rev106`), Dual-Timestamp SLA (`rev104`), POS PDF OCR (`rev107–rev108`), Single-Point Depletion & Idempotent Afternoon POS Menu Deduction (`rev130`), และ Dual-Path Maker-Checker Stock Void Governance + Shortage PIN Poka-Yoke (`rev131`)

---

## [🚀 ACTIVE DEVELOPMENT PHASE — เริ่มพัฒนาทันทีในแชทใหม่]

## Phase 37: Multi-Brand Media & Content Studio (`/holding/media-studio/*` + Schema `media` + Local Python `tools/media-worker/`) — [🚀 เปิดเฟสเริ่มพัฒนา]
- **Step 37.1 — Local Windows Python Media Plane PoC (`tools/media-worker/auto_editor.py`)**:
  รันทดสอบในเครื่อง Windows ของพี่มะเส็งล้วนๆ โดยไม่แตะ Vercel หรือ Supabase ของพนักงานหน้าร้าน (Python 3.12 + `.venv` + FFmpeg + `faster-whisper`: Audio `silenceremove` / `loudnorm -16 LUFS` / Sidechain Auto-Ducking, Visual `1080×1920 @ 30fps` Supersample `2160×3840` Ken Burns กันภาพสั่น + `xfade 0.3s`, ซับ `.ass` ภาษาไทยไฮไลต์สี `[คีย์เวิร์ด]` แยกแบรนด์ `P'Owen Lab` `#E6B655` / `Supthavee` / `Lucky Cup` `#DC2626` / `ชาทรตะโหมด` `#6B0F1A`) ทดสอบกับตอนปฐมฤกษ์ `001-SkyBrightDark`
- **Step 37.2 — Schema ห้องที่ 6 `media` + ถัง `media_studio` + Web Studio Control Plane (`/holding/media-studio/*` — Super Admin Only)**
- **Step 37.3 — Queue Worker (`tools/media-worker/worker.py`) & Multi-Brand Preview Gate**

---

## [QUEUED NEXT PHASES — รอเก็บ Feedback หน้างานชาทร & ขยายครบ 4 ขาธุรกิจ]

## Phase 34.96+: FnB Remaining ~30% Real-World Refinement (รอพนักงานชาทรใช้งานจริง), `CT-BNP` Launch (26/12/2569) & Back-Office Accounting Loop
- [ ] ให้พนักงานร้านชาทรตะโหมดลงมือใช้งานจริงแล้วปรับจูน Workflow / Wongnai POS / BOM / UOM ให้เหมาะกับหน้างานชาทร
- [ ] อัปเดตเลขบัญชีจริงของชาทร 3 สาขา (`CT-KLN`, `CT-BNP`, `CT-NMM`) ใน `holding.bank_accounts` แทน `"รอระบุเลขบัญชี"` และเตรียมความพร้อมหน้าร้าน `CT-BNP` ก่อนเปิด 26/12/2569
- [ ] เชื่อมลูป `#โอนจ่าย` -> หน้าตรวจบิลรับของ/ค่าใช้จ่ายของคุณจวง (`/fnb/procurement?slip_draft=...`) และรายงาน Variance & Food Cost รายสาขา

## Phase 35: Property Rental 40 Houses, Land Estate Grouping & Land Tax (`prop` — โหมดสีน้ำตาล)
## Phase 36: Rubber Plantation 800 Rai Weighing OCR, Profit Sharing & `thainr.com` Benchmark (`agri` — โหมดสีเขียว)
