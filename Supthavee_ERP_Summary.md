# สรุปความคืบหน้า Supthavee & Unified Holding ERP

อัปเดตถึง Phase 34.95 (`FnBSystem rev133`) & **เปิดเฟสพัฒนา Phase 37** — 18/12/2569 (18 ธันวาคม 2026)

- **ภาพรวม**: Multi-Schema 5 ห้องใช้งานจริง (`public`, `holding`, `fnb`, `prop`, `agri`) บน Supabase Cloud Pro & Vercel Pro + เปิดเฟสพัฒนาห้องที่ 6 `media` (Phase 37 Multi-Brand Media & Content Studio)
- **ทรัพย์ทวี (`public` สีน้ำเงิน)**: Phase 1–32.5 เสร็จสมบูรณ์ 100% (5,923+ SKUs, TAS 2 Cost, 3-Tier AP Tax, Dual-Lens Payroll, Shopee/Lazada/KTB Reconcile, Factory Materials, `/sales/catalog`, บอท LINE `@hzr1801v`)
- **โฮลดิ้ง & ร้านเครื่องดื่ม (`holding` & `fnb` สีแดง — คืบหน้า ~70%)**:
  - `rev103–rev129`: Unified Scope Bar, Dual-Timestamp SLA `DD/MM/2569 · HH:mm น.`, 4-Tier Store Buffer (`SUB_STOCK` ใต้เคาน์เตอร์), POS PDF OCR Normalizer (Lazy `sharp` + Pure `zlib`), ทะเบียนคู่ค้ากลาง `/holding/partners`, โพยคำสั่ง LINE `SYS-17` & `#โอนจ่าย` Google Drive Slip Archiver `SYS-18`
  - `rev130`: Single-Point Depletion (`PREP_BASE` ไม่ตัดซ้ำตอนขาย), Smart Source-Zone Cascade สำหรับ `OPEN_ITEM`, และแยก `menuPeriodScope` ปิดกะบ่ายหักลบแก้วกะเช้าอัตโนมัติพร้อม Idempotent Ledger Reset
  - `rev131`: สร้าง `fnb.stock_void_requests` (`FVR-YYMMDD-XXXXX`) บังคับอนุมัติยกเลิกใบบาร์/ย้ายคลังผ่านผู้จัดการกะหรือ Super Admin, แก้ RPC กลับรายการครบ 2 ขา + `REPLACED_RESET`, และเพิ่ม Pop-up เช็กสต็อกสด + ยืนยัน PIN 6 หลักก่อนแจ้ง/ยกเลิกของหมดคลัง
  - `rev132–rev133`: ศูนย์ตั้งค่า 3 นิติบุคคล & 5 สาขาร้านน้ำใน `/holding/entities` ซิงก์สองทางกับ `/settings/company`, สวิตช์ `tax_billing_mode` (`CT-KLN/BNP/NMM` ออกบิลสำนักงานใหญ่ `00000`), รูปแผนที่ `.jpg` + Google Maps, ตารางเวลาทำการหน้าร้าน + `Last Order` + วันหยุดพิเศษหมดอายุอัตโนมัติ + ลิงก์เดลิเวอรี และคำสั่ง LINE OA `#ออกใบกำกับภาษี`, `#ที่อยู่`, `#แผนที่`, `#เวลาทำการ` (Real-Time Open/Closed)
  - **ส่วนที่เหลือของ FnB (~30%)**: รอให้พนักงานชาทรตะโหมดลงมือใช้งานจริงเพื่อปรับจูนเข้ากับงานฝั่งชาทร, อัปเดตเลขบัญชีจริงชาทร 3 สาขา, เตรียมเปิดสาขาบ้านพรุ `CT-BNP` (26/12/2569), เชื่อมร่าง `#โอนจ่าย` เข้า `/fnb/procurement` ของคุณจวง และรายงาน Variance & Food Cost
- **เฟสปัจจุบันที่เริ่มพัฒนาทันที (Phase 37)**: Multi-Brand Media & Content Studio (`P'Owen Lab` + `Supthavee` + `Lucky Cup` + `ชาทรตะโหมด`) เริ่มจาก Step 37.1 Local Windows Python PoC (`tools/media-worker/auto_editor.py`) โดยไม่แตะระบบหน้าร้าน
