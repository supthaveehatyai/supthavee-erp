# Supthavee Media Plane 37.1

เครื่องตัดคลิปสั้นแนวตั้ง `1080x1920 @ 30fps` บน Windows เครื่องนี้เท่านั้น ไม่ถูกอัปโหลดขึ้น Vercel และไม่ถูกคอมไพล์ร่วมกับ Next.js

แบรนด์ในตัว: `POWEN_LAB` `#E6B655`, `SUPTHAVEE` `#38BDF8` / ป้าย `#1D4ED8`, `LUCKY_CUP` `#FF4D4D` / ป้าย `#DC2626`, `CHATORN` `#FDE047` / ป้าย `#6B0F1A`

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

ฟอนต์เริ่มต้นคือ `Leelawadee UI` ซึ่งมากับ Windows ถ้าต้องการฟอนต์ `Prompt` ให้วางไฟล์ `.ttf` ใน `tools\media-worker\assets\fonts\` แล้วตั้ง `font_name` ให้ตรงกับชื่อฟอนต์ในไฟล์ โลโก้วางใน `assets\brands\` แล้วชี้ `logo_path` เพลงวางใน `assets\bgm\` หรือข้างไฟล์คอนฟิก

## ตรวจเครื่อง

```powershell
python tools\media-worker\auto_editor.py --check-env
```

ต้องเห็น `FFmpeg OK`, `FFprobe OK` และฟิลเตอร์ `ass`, `xfade`, `sidechaincompress`, `loudnorm` ถ้ามี GPU CUDA จะขึ้น `cuda / float16` ไม่มีก็ใช้ `cpu / int8`

## ทดลองทั้งไปป์ไลน์โดยไม่ต้องมีฟุตเทจจริง

```powershell
python tools\media-worker\auto_editor.py --smoke-test
```

สคริปต์สร้างภาพนิ่ง 2 ฉาก คลิปจำลอง 1 ฉาก เสียงและ BGM สั้นๆ แล้วเรนเดอร์ Ken Burns, `xfade` 0.3 วินาที, ducking, ซับ `[คีย์เวิร์ด]` สีทองของ P'Owen Lab และป้ายหัวคลิป ไฟล์ผลอยู่ที่:

`tools\media-worker\output\smoke_test_powen_9x16.mp4`

โหมดนี้ไม่เรียก Whisper เพราะเสียงเป็นคลื่นสังเคราะห์ ใส่ `--keep-temp` ถ้าต้องการเปิดดู `subs.ass` ใน `_temp`

## เรนเดอร์ตอน 001-SkyBrightDark

```powershell
New-Item -ItemType Directory -Force tools\media-worker\episodes\001-SkyBrightDark\scenes | Out-Null
Copy-Item tools\media-worker\config.example.json tools\media-worker\episodes\001-SkyBrightDark\config.json
```

วางไฟล์เหล่านี้คู่กับ `config.json`:

- `voiceover.wav` เสียงพี่โอเว่น
- `bgm.mp3` ถ้ายังไม่มีเพลง ให้ลบคีย์ `bgm_path` หรือตั้งเป็น `null`
- `scenes\01-earth-turn.mp4` คลิป Veo (`keep_clip_audio` เป็น `false` อยู่แล้ว)
- `scenes\02-sun.png`, `scenes\03-day-sky.png`, `scenes\04-stars.png`

พาธในคอนฟิกคิดจากโฟลเดอร์ที่วางไฟล์ `config.json` ไม่ใช่จากโฟลเดอร์ที่รันคำสั่ง

```powershell
python tools\media-worker\auto_editor.py tools\media-worker\episodes\001-SkyBrightDark\config.json
```

ครั้งแรก Whisper จะดาวน์โหลดโมเดล `small` ลง `tools\media-worker\models\` ถ้ายังไม่ต้องการถอดเสียง:

```powershell
python tools\media-worker\auto_editor.py tools\media-worker\episodes\001-SkyBrightDark\config.json --no-whisper --keep-temp
```

ไฟล์ผลเริ่มต้นไปที่ `tools\media-worker\output\001-SkyBrightDark_powen_lab_9x16.mp4` ความยาวเท่ากับเสียงพากย์บวก `tail_hold_sec` (ค่าเริ่มต้น 1.2 วินาที)

คลิปหน้าร้านที่ต้องการเก็บเสียงช็อตกาแฟ ให้ตั้ง `keep_clip_audio` เป็น `true` และ `clip_audio_volume` เช่น `0.35` คลิป Veo ให้คง `false`

## คลิปโปรโมตเพลงอย่างเดียว 20 วินาที

ใช้ `config.bgm_promo.example.json` โหมด `BGM_ONLY` ของ Lucky Cup สี่ฉากฉากละ 4.7 วินาที รวม hold ท้าย 1.2 วินาทีเป็น 20 วินาทีพอดี ไม่มีเสียงพากย์และไม่เรียก Whisper

เปลี่ยน `brand_code` เป็น `CHATORN` หรือ `SUPTHAVEE` เพื่อสลับสีป้ายและสีคำไฮไลต์ตามพรีเซ็ต ใส่ `highlight_color`, `banner_bg`, `banner_border`, `banner_text_color`, `font_name`, `font_size`, `margin_l`, `margin_r`, `margin_v` เฉพาะตอนที่ต้องการทับค่าของแบรนด์

## สิ่งที่ขึ้น Git ได้

ขึ้นเฉพาะโค้ด `.py`, `requirements.txt`, `config*.example.json`, `README.md` และ `.gitkeep` โฟลเดอร์ `.venv`, `_temp`, `output`, `episodes`, `models`, ไฟล์ฟอนต์, เพลง, ฟุตเทจ และไฟล์ที่เรนเดอร์แล้วไม่ถูกคอมมิต
