# Supthavee Media Plane 37.1b

เครื่องตัดคลิปสั้นแนวตั้ง `1080x1920 @ 30fps` บน Windows เครื่องนี้เท่านั้น ไม่ถูกอัปโหลดขึ้น Vercel และไม่ถูกคอมไพล์ร่วมกับ Next.js

แบรนด์ในตัว:

| รหัส | slug | ชื่อ | สีไฮไลต์ | ป้าย |
|---|---|---|---|---|
| `OWEN108` | `owen108` | Owen108 | `#E6B655` | `#1E293B` |
| `SUPTHAVEE` | `supthavee` | ทรัพย์ทวี หาดใหญ่ | `#38BDF8` | `#1D4ED8` |
| `LUCKY_CUP` | `lucky_cup` | Lucky Cup | `#FF4D4D` | `#DC2626` |
| `CHATORN` | `chatorn` | ชาทรตะโหมด | `#FDE047` | `#6B0F1A` |

รหัสเก่า `POWEN_LAB` ยังเปิดได้ และถูกแปลงเป็น `OWEN108` พร้อมข้อความ `[NOTE]`

## ติดตั้งครั้งแรก

ใช้ Python 3.11 หรือ 3.12 ถ้าเครื่องมี 3.14 อยู่แล้ว ให้ลง 3.12 คู่ขนาน อย่าถอดของเดิม

```powershell
winget install -e --id Python.Python.3.12
winget install -e --id Gyan.FFmpeg
```

ปิดแล้วเปิด PowerShell ใหม่ จากนั้นที่รากโปรเจกต์:

```powershell
cd C:\STV_ERP\supthavee-erp
py -3.12 -m venv tools\media-worker\.venv
.\tools\media-worker\.venv\Scripts\Activate.ps1
python -m pip install -r tools\media-worker\requirements.txt
$env:PYTHONIOENCODING = "utf-8"
```

## คลังสื่อ 4 แบรนด์

```powershell
python tools\media-worker\auto_editor.py --init-workspace
```

ค่าเริ่มต้นคือ `C:\STV_MEDIA` จะได้โฟลเดอร์นี้ทุกแบรนด์:

```text
C:\STV_MEDIA\_shared\fonts\
C:\STV_MEDIA\_scratch\
C:\STV_MEDIA\owen108\_brand_kit\
C:\STV_MEDIA\owen108\projects\
C:\STV_MEDIA\owen108\exports\
```

`supthavee`, `lucky_cup`, `chatorn` ได้โครงเดียวกัน ฟอนต์ที่ใช้ร่วมกันวางที่ `_shared\fonts` โลโก้ชื่อ `logo.png` และเพลงของแบรนด์วางที่ `<slug>\_brand_kit\` ถ้าคอนฟิกหาไฟล์ข้างตัวเองไม่เจอ จะค้นต่อใน `_brand_kit` อัตโนมัติ ตั้ง `"logo_path": "none"` เมื่อไม่ต้องการแปะโลโก้แม้มี `logo.png`

ตั้งที่อยู่คลังอื่นได้ด้วย `--init-workspace D:\Media` หรือตัวแปร `STV_MEDIA_ROOT` ถ้าวางคอนฟิกที่ `<workspace>\<slug>\projects\<episode>\config.json` ระบบรู้ workspace เอง ไฟล์ชั่วคราวไปที่ `_scratch` และไฟล์จบไปที่ `<slug>\exports\<episode>_<slug>_9x16.mp4` เมื่อไม่ได้กำหนด `output_path`

## ตรวจเครื่อง

```powershell
python tools\media-worker\auto_editor.py --check-env
```

ต้องเห็น `FFmpeg OK`, `FFprobe OK` และฟิลเตอร์ `ass`, `xfade`, `sidechaincompress`, `loudnorm` ถ้ามี GPU CUDA จะขึ้น `cuda / float16` ไม่มีก็ใช้ `cpu / int8`

## ทดลองทั้งไปป์ไลน์โดยไม่ต้องมีฟุตเทจจริง

```powershell
python tools\media-worker\auto_editor.py --smoke-test
```

สคริปต์สร้างภาพนิ่ง 2 ฉาก คลิปจำลอง 1 ฉาก เสียงและ BGM สั้นๆ แล้วเรนเดอร์ Ken Burns, `xfade` 0.3 วินาที, ducking, ซับ `[คีย์เวิร์ด]` สีทองของ Owen108 และป้ายหัวคลิป ไฟล์ผลอยู่ที่:

`tools\media-worker\output\smoke_test_owen108_9x16.mp4`

โหมดนี้ไม่เรียก Whisper เพราะเสียงเป็นคลื่นสังเคราะห์ ใส่ `--keep-temp` ถ้าต้องการเปิดดู `subs.ass`

## เรนเดอร์ตอน 001-SkyBrightDark

```powershell
python tools\media-worker\auto_editor.py --init-workspace
New-Item -ItemType Directory -Force C:\STV_MEDIA\owen108\projects\001-SkyBrightDark\scenes | Out-Null
Copy-Item tools\media-worker\config.example.json C:\STV_MEDIA\owen108\projects\001-SkyBrightDark\config.json
```

วางไฟล์เหล่านี้คู่กับ `config.json` หรือใน `C:\STV_MEDIA\owen108\_brand_kit\`:

- `voiceover.wav` เสียงพี่โอเว่น
- `bgm.mp3` ถ้ายังไม่มีเพลง ให้ลบคีย์ `bgm_path` หรือตั้งเป็น `null`
- `scenes\01-earth-turn.mp4` คลิป Veo (`keep_clip_audio` เป็น `false` อยู่แล้ว)
- `scenes\02-sun.png`, `scenes\03-day-sky.png`, `scenes\04-stars.png`

```powershell
python tools\media-worker\auto_editor.py C:\STV_MEDIA\owen108\projects\001-SkyBrightDark\config.json
```

เมื่อไม่ได้ใส่ `--no-whisper` ระบบถอดเวลาคำจากเสียงมาสเตอร์ครั้งเดียว แล้วเลื่อนจุดตัดภาพไปที่กึ่งกลางระหว่างคำสุดท้ายของฉากนี้กับคำแรกของฉากถัดไป ซับใช้เวลาชุดเดียวกัน ฉากที่ใส่ `duration_sec` ยังล็อกตามค่านั้น ฉากละอย่างน้อย 1 วินาที

ถ้ายังไม่ต้องการถอดเสียง:

```powershell
python tools\media-worker\auto_editor.py C:\STV_MEDIA\owen108\projects\001-SkyBrightDark\config.json --no-whisper --keep-temp
```

โหมดนี้แบ่งเวลาฉากที่ไม่ได้ล็อกตาม `weight` ถ้ามี ไม่มีจึงใช้ความยาวตัวอักษร ซับรายฉากใส่ได้ที่ `scenes[].captions` เป็นอาเรย์ข้อความ ป้ายเปิดคลิปยาวตาม `hook_duration_sec` (ค่าเริ่มต้น 3.8 วินาที) ป้ายปิดอยู่ด้านบนโซนเดียวกับป้ายเปิด เพื่อไม่ทับซับด้านล่าง

ตัดความเงียบกลางไฟล์ได้เมื่อตั้ง `trim_silence` และ `trim_internal_silence` เป็น `true` พร้อม `silence_min_duration`, `silence_threshold_db`, `keep_pause_sec` ถ้า FFmpeg ไม่มี `leave_silence` ระบบตัดเฉพาะหัวท้ายให้เอง

คลิปหน้าร้านที่ต้องการเก็บเสียงช็อตกาแฟ ให้ตั้ง `keep_clip_audio` เป็น `true` และ `clip_audio_volume` เช่น `0.35` คลิป Veo ให้คง `false`

## คลิปโปรโมตเพลงอย่างเดียว 20 วินาที

ใช้ `config.bgm_promo.example.json` โหมด `BGM_ONLY` ของ Lucky Cup สี่ฉากฉากละ 4.7 วินาที รวม hold ท้าย 1.2 วินาทีเป็น 20 วินาทีพอดี ไม่มีเสียงพากย์และไม่เรียก Whisper

เปลี่ยน `brand_code` เป็น `CHATORN`, `SUPTHAVEE` หรือ `OWEN108` เพื่อสลับสีป้ายและสีคำไฮไลต์ตามพรีเซ็ต

## สิ่งที่ขึ้น Git ได้

ขึ้นเฉพาะโค้ด `.py`, `requirements.txt`, `config*.example.json`, `README.md` และ `.gitkeep` โฟลเดอร์ `.venv`, `_temp`, `output`, `episodes`, `models`, ไฟล์ฟอนต์, เพลง, ฟุตเทจ และไฟล์ที่เรนเดอร์แล้วไม่ถูกคอมมิต คลัง `C:\STV_MEDIA` อยู่นอกโปรเจกต์
