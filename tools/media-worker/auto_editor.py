#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Phase 37.1b local Windows 9:16 auto editor.

This file stays inside ``tools/media-worker/`` and must never be imported by
the Next.js app. It shells out to FFmpeg for picture, loudness, ducking, and
ASS burn-in. ``faster-whisper`` is imported only when a real voiceover render
asks for alignment.
"""

from __future__ import annotations

import argparse
import difflib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
PIPELINE_VERSION = "37.1b"
DEFAULT_MEDIA_ROOT = Path(r"C:\STV_MEDIA")
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp"}
VIDEO_EXT = {".mp4", ".mov", ".mkv", ".webm"}
REQUIRED_FILTERS = (
    "ass",
    "xfade",
    "sidechaincompress",
    "loudnorm",
    "zoompan",
    "tpad",
    "overlay",
    "afade",
    "amix",
    "silenceremove",
    "atempo",
    "scale",
)
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class PipelineError(Exception):
    """User-facing render error. Message is already bilingual."""


@dataclass(frozen=True)
class BrandPreset:
    code: str
    slug: str
    display_name: str
    highlight: str
    banner_bg: str
    banner_border: str
    banner_text: str
    default_atempo: float
    tail_hold_sec: float
    outline: str = "#000000"


BRAND_PRESETS: dict[str, BrandPreset] = {
    "OWEN108": BrandPreset(
        "OWEN108",
        "owen108",
        "Owen108",
        "#E6B655",
        "#1E293B",
        "#E6B655",
        "#F8FAFC",
        1.0,
        1.2,
        "#2B1E16",
    ),
    "SUPTHAVEE": BrandPreset(
        "SUPTHAVEE",
        "supthavee",
        "ทรัพย์ทวี หาดใหญ่",
        "#38BDF8",
        "#1D4ED8",
        "#BFDBFE",
        "#F8FAFC",
        1.0,
        1.0,
    ),
    "LUCKY_CUP": BrandPreset(
        "LUCKY_CUP",
        "lucky_cup",
        "Lucky Cup",
        "#FF4D4D",
        "#DC2626",
        "#FFFFFF",
        "#FFFFFF",
        1.0,
        1.0,
    ),
    "CHATORN": BrandPreset(
        "CHATORN",
        "chatorn",
        "ชาทรตะโหมด",
        "#FDE047",
        "#6B0F1A",
        "#FDE047",
        "#FDE047",
        1.0,
        1.0,
    ),
}
BRAND_ALIASES = {"POWEN_LAB": "OWEN108"}
BRAND_SLUGS = {preset.slug for preset in BRAND_PRESETS.values()}


@dataclass
class Scene:
    visual_path: Path
    script_text: str
    duration_sec: float | None
    motion: str
    fit_mode: str
    keep_clip_audio: bool
    clip_audio_volume: float
    short_clip_strategy: str
    voiceover_path: Path | None
    captions: list[str] | None = None
    weight: float | None = None


@dataclass
class Episode:
    brand_code: str
    brand_slug: str
    display_name: str
    workspace_root: Path | None
    episode_code: str
    title: str
    hook_title: str
    outro_badge_text: str
    audio_mode: str
    scenes: list[Scene]
    master_voiceover: Path | None
    trim_silence: bool
    atempo: float
    bgm_path: Path | None
    bgm_volume: float
    xfade_sec: float
    tail_hold_sec: float
    fps: int
    width: int
    height: int
    font_name: str
    font_size: int
    margin_l: int
    margin_r: int
    margin_v: int
    hook_margin_v: int
    outro_margin_v: int
    hook_duration_sec: float
    trim_internal_silence: bool
    silence_min_duration: float
    silence_threshold_db: float
    keep_pause_sec: float
    logo_disabled: bool
    highlight_hex: str
    banner_bg_hex: str
    banner_border_hex: str
    banner_text_hex: str
    outline_hex: str
    logo_path: Path | None
    whisper_model: str
    initial_prompt: str | None
    captions: list[str] | None
    output_path: Path
    voice_cleanup: str


@dataclass
class Timeline:
    fps: int
    target_frames: list[int]
    xfade_frames: int
    tail_frames: int

    @property
    def scene_count(self) -> int:
        return len(self.target_frames)

    def render_frames(self, index: int) -> int:
        use_xfade = self.scene_count > 1 and self.xfade_frames > 0
        if index == self.scene_count - 1:
            extra = self.tail_frames
        elif use_xfade:
            extra = self.xfade_frames
        else:
            extra = 0
        return self.target_frames[index] + extra

    def seconds(self, frames: int) -> float:
        return frames / self.fps

    def target_start(self, index: int) -> float:
        return self.seconds(sum(self.target_frames[:index]))

    def voice_bed(self) -> float:
        return self.seconds(sum(self.target_frames))

    def output_frames(self) -> int:
        total = sum(self.render_frames(i) for i in range(self.scene_count))
        if self.scene_count > 1 and self.xfade_frames > 0:
            total -= self.xfade_frames * (self.scene_count - 1)
        return total

    def output_seconds(self) -> float:
        return self.seconds(self.output_frames())


@dataclass
class PreparedVoice:
    raw_path: Path | None
    durations: list[float]
    notes: list[str]


def configure_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None:
            continue
        try:
            reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def log(message: str) -> None:
    print(message, flush=True)


def hex_to_ass_bgr(hex_color: str) -> str:
    """Convert ``#RRGGBB`` to ASS ``&H00BBGGRR&`` (alpha 00 = opaque)."""
    raw = hex_color.strip()
    if raw.startswith("#"):
        raw = raw[1:]
    if not re.fullmatch(r"[0-9A-Fa-f]{6}", raw):
        raise PipelineError(
            f"รหัสสีไม่ถูกต้อง '{hex_color}' ต้องเป็น #RRGGBB | "
            f"Invalid hex color '{hex_color}', expected #RRGGBB"
        )
    red, green, blue = raw[0:2], raw[2:4], raw[4:6]
    return f"&H00{blue}{green}{red}&".upper()


def ass_escape(text: str) -> str:
    return text.replace("\\", r"\\").replace("{", r"\{").replace("}", r"\}")


def ass_time(seconds: float) -> str:
    total_cs = int(round(max(0.0, seconds) * 100))
    hours, rem = divmod(total_cs, 360000)
    minutes, rem = divmod(rem, 6000)
    secs, cs = divmod(rem, 100)
    return f"{hours}:{minutes:02d}:{secs:02d}.{cs:02d}"


def char_weight(text: str) -> int:
    spoken = re.sub(r"\[([^\]]*)\]", r"\1", text)
    spoken = re.sub(r"\s+", "", spoken)
    return max(len(spoken), 1)


def distribute_ms(total_ms: int, weights: list[int]) -> list[int]:
    if total_ms < 0:
        raise PipelineError("ระยะเวลาติดลบ | Negative duration")
    if not weights:
        return []
    safe = [max(1, int(weight)) for weight in weights]
    if total_ms == 0:
        return [0] * len(safe)
    weight_sum = sum(safe)
    raw = [total_ms * weight / weight_sum for weight in safe]
    floors = [int(math.floor(value)) for value in raw]
    leftover = total_ms - sum(floors)
    order = sorted(range(len(safe)), key=lambda i: (raw[i] - floors[i], safe[i]), reverse=True)
    for step in range(leftover):
        floors[order[step % len(order)]] += 1
    return floors


def plan_scene_durations(
    locks: list[float | None],
    scripts: list[str],
    voice_duration: float | None,
    audio_mode: str,
    weights: list[float | None] | None = None,
) -> tuple[list[float], list[str]]:
    """Return per-scene seconds that sum to the voice bed when a master VO is used."""
    if len(locks) != len(scripts):
        raise PipelineError(
            "จำนวน duration ไม่ตรงกับจำนวนฉาก | Duration list does not match the scene count"
        )
    notes: list[str] = []
    if audio_mode.upper() == "BGM_ONLY":
        if any(item is None or item <= 0 for item in locks):
            raise PipelineError(
                "โหมด BGM_ONLY ต้องกำหนด duration_sec > 0 ทุกฉาก | "
                "BGM_ONLY requires duration_sec > 0 on every scene"
            )
        return [float(item) for item in locks if item is not None], notes

    if voice_duration is None or voice_duration <= 0:
        raise PipelineError(
            "โหมด VOICEOVER ต้องมีเสียงพากย์ที่ยาวกว่า 0 วินาที | "
            "VOICEOVER requires a voice track longer than 0s"
        )
    voice_ms = int(round(voice_duration * 1000))
    parsed: list[int | None] = []
    for item in locks:
        if item is None:
            parsed.append(None)
        elif item <= 0:
            raise PipelineError("duration_sec ต้องมากกว่า 0 | duration_sec must be > 0")
        else:
            parsed.append(int(round(float(item) * 1000)))

    unlocked = [index for index, item in enumerate(parsed) if item is None]
    locked_total = sum(item for item in parsed if item is not None)
    if not unlocked:
        result = [int(item) for item in parsed if item is not None]
        gap = voice_ms - sum(result)
        if gap > 0:
            result[-1] += gap
            notes.append(
                "ยืดฉากสุดท้ายให้คลุมเสียงพากย์ที่เหลือ | "
                "Extended the last scene to cover the remaining voiceover"
            )
        elif gap < 0:
            notes.append(
                "ผลรวม duration_sec ยาวกว่าเสียงพากย์ จะเติมความเงียบท้ายแทร็ก | "
                "Locked durations exceed the voiceover; silence will pad the audio"
            )
        return [ms / 1000.0 for ms in result], notes

    remain = voice_ms - locked_total
    min_each = 400
    share_weights: list[int] = []
    used_explicit_weight = False
    for index in unlocked:
        explicit = None if weights is None else weights[index]
        if explicit is not None and explicit > 0:
            share_weights.append(max(1, int(round(explicit * 1000))))
            used_explicit_weight = True
        else:
            share_weights.append(char_weight(scripts[index]))
    if remain < min_each * len(unlocked):
        remain = min_each * len(unlocked)
        notes.append(
            "เวลาที่เหลือสั้นกว่าฉากที่ยังไม่ล็อก จึงให้ขั้นต่ำ 0.4 วินาทีต่อฉากและเติมความเงียบในเสียง | "
            "Remaining voice time was short; unlocked scenes get at least 0.4s and the audio is padded"
        )
    elif used_explicit_weight:
        notes.append(
            "แบ่งเวลาฉากที่ไม่ได้ล็อกตาม weight | Unlocked scenes share the remaining time by weight"
        )
    else:
        notes.append(
            "แบ่งเวลาฉากที่ไม่ได้ล็อกตามสัดส่วนตัวอักษรให้ครบความยาวเสียง | "
            "Unlocked scenes share the remaining time by script length"
        )
    parts = distribute_ms(remain, share_weights)
    result = [0] * len(parsed)
    for index, duration in enumerate(parsed):
        if duration is not None:
            result[index] = duration
    for index, part in zip(unlocked, parts):
        result[index] = part
    drift = (locked_total + remain) - sum(result)
    if drift != 0:
        result[unlocked[-1]] += drift
    if any(ms <= 0 for ms in result):
        raise PipelineError(
            "คำนวณความยาวฉากไม่ได้ | Could not compute a positive duration for every scene"
        )
    return [ms / 1000.0 for ms in result], notes


def build_timeline(durations: list[float], *, fps: int, xfade_sec: float, tail_sec: float) -> Timeline:
    if fps <= 0:
        raise PipelineError("fps ต้องมากกว่า 0 | fps must be > 0")
    if not durations:
        raise PipelineError("ไม่มีฉากให้เรนเดอร์ | No scenes to render")
    target_frames = [max(1, int(round(duration * fps))) for duration in durations]
    desired = max(len(target_frames), int(round(sum(durations) * fps)))
    target_frames[-1] = max(1, target_frames[-1] + (desired - sum(target_frames)))
    xfade_frames = 0 if xfade_sec <= 0 else max(1, int(round(xfade_sec * fps)))
    tail_frames = max(0, int(round(tail_sec * fps)))
    return Timeline(fps, target_frames, xfade_frames, tail_frames)


def _flush_wrap(buf: list[str], lines: list[str]) -> tuple[list[str], int]:
    chunk = "".join(buf).strip()
    if chunk:
        lines.append(chunk)
    return [], 0


def thai_base_len(text: str) -> int:
    """Count columns without Thai vowels or tone marks stacked on the same cell."""
    width = 0
    for ch in text:
        code = ord(ch)
        if unicodedata.category(ch) == "Mn":
            continue
        if code == 0x0E31 or 0x0E34 <= code <= 0x0E3A or 0x0E47 <= code <= 0x0E4E:
            continue
        width += 1
    return width


def _token_width(token: str) -> int:
    if len(token) >= 2 and token.startswith("[") and token.endswith("]"):
        return thai_base_len(token[1:-1])
    return thai_base_len(token)


def _thai_atoms(text: str) -> list[str]:
    atoms: list[str] = []
    index = 0
    while index < len(text):
        if text[index] == "[":
            end = text.find("]", index + 1)
            if end == -1:
                atoms.append(text[index])
                index += 1
                continue
            atoms.append(text[index : end + 1])
            index = end + 1
            continue
        if text[index].isspace():
            end = index + 1
            while end < len(text) and text[end].isspace():
                end += 1
            atoms.append(text[index:end])
            index = end
            continue
        end = index + 1
        while end < len(text) and not text[end].isspace() and text[end] != "[":
            end += 1
        atoms.append(text[index:end])
        index = end
    return atoms


def wrap_thai_line_safe(text: str, limit: int) -> str:
    """Keep authored line breaks. Add a break only at a space or a [keyword] edge."""
    normalized = text.replace("\\n", "\n").strip()
    if limit <= 0 or not normalized:
        return normalized
    lines: list[str] = []
    for paragraph in normalized.split("\n"):
        if not paragraph.strip():
            continue
        buf: list[str] = []
        width = 0
        pending_space = ""
        for atom in _thai_atoms(paragraph):
            if atom.isspace():
                pending_space = atom
                continue
            atom_width = _token_width(atom)
            space_width = thai_base_len(pending_space) if pending_space else 0
            if buf and width + space_width + atom_width > limit:
                lines.append("".join(buf).strip())
                buf = [atom]
                width = atom_width
                pending_space = ""
                continue
            if pending_space and buf:
                buf.append(pending_space)
                width += space_width
            buf.append(atom)
            width += atom_width
            pending_space = ""
        if buf:
            lines.append("".join(buf).strip())
    return "\n".join(lines) if lines else normalized


def wrap_paragraph(text: str, limit: int) -> str:
    return wrap_thai_line_safe(text, limit)


def soft_wrap(text: str, limit: int) -> str:
    return wrap_thai_line_safe(text, limit)


def convert_keywords(text: str, highlight_ass: str, reset: str) -> str:
    parts = re.split(r"(\[[^\]]+\])", text)
    output: list[str] = []
    for part in parts:
        if not part:
            continue
        match = re.fullmatch(r"\[([^\]]+)\]", part)
        if match:
            inner = ass_escape(match.group(1))
            output.append(f"{{\\c{highlight_ass}}}{inner}{reset}")
        else:
            output.append(ass_escape(part))
    return "".join(output)


def script_to_ass_text(text: str, highlight_ass: str, *, wrap_at: int, reset: str) -> str:
    wrapped = soft_wrap(text, wrap_at)
    if not wrapped:
        return ""
    return "\\N".join(
        convert_keywords(line, highlight_ass, reset) for line in wrapped.split("\n") if line
    )


def extract_keywords(lines: list[str]) -> list[str]:
    found: list[str] = []
    seen: set[str] = set()
    for line in lines:
        for word in re.findall(r"\[([^\]]+)\]", line):
            cleaned = word.strip()
            if cleaned and cleaned not in seen:
                seen.add(cleaned)
                found.append(cleaned)
    return found


def spoken_text(line: str) -> str:
    return re.sub(r"[^\u0E00-\u0E7Fa-zA-Z0-9]", "", re.sub(r"\[([^\]]+)\]", r"\1", line))


def run_cmd(cmd: list[str], *, cwd: Path | None = None) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            cmd,
            cwd=str(cwd) if cwd else None,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
            creationflags=_NO_WINDOW,
        )
    except FileNotFoundError as exc:
        raise PipelineError(
            f"ไม่พบโปรแกรม '{cmd[0]}' ใน PATH | Program not found on PATH: {cmd[0]}"
        ) from exc


def run_ffmpeg(args: list[str], *, cwd: Path | None = None) -> None:
    proc = run_cmd(["ffmpeg", "-y", "-nostdin", "-hide_banner", *args], cwd=cwd)
    if proc.returncode != 0:
        detail = proc.stderr or proc.stdout or ""
        tail = "\n".join(detail.splitlines()[-30:])
        raise PipelineError(f"FFmpeg ล้มเหลว | FFmpeg failed (exit {proc.returncode}):\n{tail}")


def probe_duration(path: Path) -> float:
    proc = run_cmd(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ]
    )
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip()
        raise PipelineError(
            f"อ่านความยาวไฟล์ไม่ได้: {path} | Could not read duration: {path}\n{detail}"
        )
    try:
        return float((proc.stdout or "").strip())
    except ValueError as exc:
        raise PipelineError(
            f"ค่าความยาวไม่ใช่ตัวเลข: {path} | Duration is not a number: {path}"
        ) from exc


def _has_stream(path: Path, kind: str) -> bool:
    proc = run_cmd(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v" if kind == "video" else "a",
            "-show_entries",
            "stream=index",
            "-of",
            "csv=p=0",
            str(path),
        ]
    )
    return proc.returncode == 0 and bool((proc.stdout or "").strip())


def require_file(path: Path, what: str) -> None:
    if not path.is_file():
        raise PipelineError(f"ไม่พบ{what}: {path} | Missing {what}: {path}")


def ffmpeg_filter_names() -> set[str]:
    proc = run_cmd(["ffmpeg", "-hide_banner", "-filters"])
    names: set[str] = set()
    blob = f"{proc.stdout or ''}\n{proc.stderr or ''}"
    for line in blob.splitlines():
        parts = line.split()
        if len(parts) >= 2 and re.fullmatch(r"[A-Z.]{2,6}", parts[0]):
            names.add(parts[1])
    return names


def tool_version(program: str) -> str:
    proc = run_cmd([program, "-version"])
    lines = (proc.stdout or proc.stderr or "").splitlines()
    return lines[0].strip() if lines else "unknown"


def detect_whisper_device() -> tuple[str, str, str]:
    try:
        import ctranslate2
    except Exception as exc:
        return "cpu", "int8", f"ctranslate2 ยังไม่พร้อม ({exc}) | ctranslate2 is not installed"
    try:
        count = int(ctranslate2.get_cuda_device_count())
    except Exception as exc:
        return "cpu", "int8", f"ตรวจ CUDA ไม่ได้ ({exc}) จะใช้ CPU int8 | CUDA probe failed, using CPU int8"
    if count > 0:
        return "cuda", "float16", f"พบ GPU CUDA {count} ตัว จะใช้ float16 | CUDA devices: {count}, using float16"
    return "cpu", "int8", "ไม่พบ CUDA จะใช้ CPU int8 | No CUDA device, using CPU int8"


def package_version(module_name: str) -> str | None:
    try:
        module = __import__(module_name)
    except Exception:
        return None
    version = getattr(module, "__version__", None)
    return str(version) if version else "installed"


def check_env() -> int:
    log(f"Supthavee Media Plane {PIPELINE_VERSION} — environment")
    major, minor = sys.version_info[:2]
    python_ok = (major, minor) in {(3, 11), (3, 12)}
    python_state = "OK  " if python_ok else "WARN"
    log(f"Python     {python_state} {sys.version.split()[0]}  {sys.executable}")
    if not python_ok:
        log("           สเปก Step 37.1 คือ Python 3.11 หรือ 3.12 | Spec wants Python 3.11 or 3.12")
        log("           ติดตั้งคู่ขนานได้ด้วย: winget install -e --id Python.Python.3.12")

    ffmpeg_path = shutil.which("ffmpeg")
    ffprobe_path = shutil.which("ffprobe")
    if ffmpeg_path:
        log(f"FFmpeg     OK   {tool_version('ffmpeg')}")
        log(f"           {ffmpeg_path}")
    else:
        log("FFmpeg     MISS ไม่พบใน PATH | not on PATH")
        log("           ติดตั้งแล้วเปิดเทอร์มินัลใหม่: winget install -e --id Gyan.FFmpeg")
    if ffprobe_path:
        log(f"FFprobe    OK   {tool_version('ffprobe')}")
        log(f"           {ffprobe_path}")
    else:
        log("FFprobe    MISS ไม่พบใน PATH | not on PATH")

    missing: list[str] = []
    if ffmpeg_path:
        present = ffmpeg_filter_names()
        missing = [name for name in REQUIRED_FILTERS if name not in present]
        if missing:
            log("Filters    MISS " + ", ".join(missing))
        else:
            log("Filters    OK   ass, xfade, sidechaincompress, loudnorm, zoompan, tpad")
    else:
        log("Filters    MISS ข้ามเพราะยังไม่มี FFmpeg | skipped because FFmpeg is missing")
        missing = list(REQUIRED_FILTERS)

    pillow = package_version("PIL")
    whisper = package_version("faster_whisper")
    log(f"Pillow     {'OK  ' if pillow else 'WARN'} {pillow or 'ยังไม่ติดตั้ง | not installed'}")
    log(f"Whisper    {'OK  ' if whisper else 'WARN'} {whisper or 'ยังไม่ติดตั้ง faster-whisper | not installed'}")
    device, compute, detail = detect_whisper_device()
    log(f"Device     {device} / {compute}")
    log(f"           {detail}")
    log("Brands")
    for preset in BRAND_PRESETS.values():
        log(
            f"  {preset.code:<12} {preset.slug:<12} {preset.highlight} -> {hex_to_ass_bgr(preset.highlight)}  "
            f"banner {preset.banner_bg}"
        )
    log("Alias      POWEN_LAB -> OWEN108")
    blockers = (not ffmpeg_path) or (not ffprobe_path) or bool(missing)
    if blockers:
        log("Result     NOT READY  ยังเรนเดอร์ไม่ได้จนกว่าจะมี FFmpeg ครบฟิลเตอร์ | render blocked")
        return 1
    if not python_ok or not pillow or not whisper:
        log("Result     READY WITH WARNINGS  FFmpeg พร้อมแล้ว แต่ควรใช้ Python 3.12 และติดตั้ง requirements")
        return 0
    log("Result     READY")
    return 0


def ensure_runtime() -> None:
    if shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None:
        raise PipelineError(
            "ยังไม่มี ffmpeg/ffprobe ใน PATH | ffmpeg/ffprobe are not on PATH. "
            "Install: winget install -e --id Gyan.FFmpeg แล้วเปิดเทอร์มินัลใหม่"
        )
    missing = [name for name in REQUIRED_FILTERS if name not in ffmpeg_filter_names()]
    if missing:
        raise PipelineError(
            "FFmpeg บิลด์นี้ขาดฟิลเตอร์: "
            + ", ".join(missing)
            + " | This FFmpeg build is missing filters: "
            + ", ".join(missing)
        )


def atempo_filter(speed: float) -> str:
    if speed <= 0:
        raise PipelineError("atempo ต้องมากกว่า 0 | atempo must be > 0")
    if abs(speed - 1.0) < 0.001:
        return ""
    parts: list[str] = []
    remaining = speed
    while remaining > 2.0 + 1e-6:
        parts.append("atempo=2.0")
        remaining /= 2.0
    while remaining < 0.5 - 1e-6:
        parts.append("atempo=0.5")
        remaining /= 0.5
    parts.append(f"atempo={remaining:.5f}")
    return ",".join(parts)


def voice_cleanup_filters(mode: str) -> list[str]:
    if mode == "off":
        return []
    if mode == "strong_deroom":
        return [
            "highpass=f=95,lowpass=f=12000",
            "afftdn=nr=14:nf=-30",
            "equalizer=f=270:t=q:w=1.2:g=-5.5,equalizer=f=470:t=q:w=1.4:g=-3.5,equalizer=f=850:t=q:w=1.8:g=-1.8,equalizer=f=3300:t=q:w=1.2:g=2.2",
            "agate=threshold=0.022:ratio=2.6:range=0.16:attack=8:release=150",
            "acompressor=threshold=0.09:ratio=2.8:attack=12:release=150:makeup=1.35",
        ]
    return [
        "highpass=f=85",
        "lowpass=f=12500",
        "afftdn=nr=10:nf=-32",
        "equalizer=f=280:t=q:w=1.4:g=-3.8,equalizer=f=480:t=q:w=1.6:g=-2.2,equalizer=f=3200:t=q:w=1.2:g=1.8",
        "agate=threshold=0.016:ratio=2.0:range=0.28:attack=10:release=190",
        "acompressor=threshold=0.10:ratio=2.4:attack=15:release=160:makeup=1.25",
    ]


def _voice_loudness_chain(atempo: float, loudness_i: float, voice_cleanup: str = "off") -> str:
    filters: list[str] = []
    filters.extend(voice_cleanup_filters(voice_cleanup))
    tempo = atempo_filter(atempo)
    if tempo:
        filters.append(tempo)
    filters.append(f"aresample=48000:ochl=stereo,loudnorm=I={loudness_i}:TP=-1.5:LRA=11")
    return ",".join(filters)


def _head_tail_silence_filter() -> str:
    return (
        "areverse,"
        "silenceremove=start_periods=1:start_duration=0.20:start_threshold=-48dB:start_silence=0.18,"
        "areverse,"
        "silenceremove=start_periods=1:start_duration=0.20:start_threshold=-48dB:start_silence=0.18"
    )


def _silence_option_missing(exc: PipelineError) -> bool:
    text = str(exc).lower()
    return any(
        token in text
        for token in ("leave_silence", "no option", "option not found", "error parsing", "unknown option")
    )


def render_voice_file(
    src: Path,
    dest: Path,
    *,
    trim_silence: bool,
    atempo: float,
    loudness_i: float,
    trim_internal_silence: bool = False,
    silence_min_duration: float = 0.55,
    silence_threshold_db: float = -38.0,
    keep_pause_sec: float = 0.25,
    voice_cleanup: str = "de_room",
) -> None:
    cleanup = voice_cleanup_filters(voice_cleanup)
    if cleanup:
        log(f"[AUDIO] ปรับคุณภาพเสียงพากย์อัตโนมัติ (voice_cleanup={voice_cleanup})")

    def _render(chain_tail: str) -> None:
        if trim_silence and trim_internal_silence:
            internal = (
                "silenceremove="
                "start_periods=1:start_duration=0.15:"
                "start_threshold=-48dB:"
                "start_silence=0.18:"
                "stop_periods=-1:"
                f"stop_duration={silence_min_duration:.3f}:"
                f"stop_threshold={silence_threshold_db:.1f}dB:"
                f"stop_silence={keep_pause_sec:.3f}"
            )
            try:
                run_ffmpeg(["-i", str(src), "-af", internal + "," + chain_tail, "-c:a", "pcm_s16le", str(dest)])
                log("[AUDIO] ตัดความเงียบกลางไฟล์แบบนุ่ม | trimmed internal silence, keeping a short pause")
                return
            except PipelineError as exc:
                if not _silence_option_missing(exc):
                    raise
                log(
                    "[WARN] FFmpeg ไม่รองรับ leave_silence จะตัดเฉพาะหัว-ท้าย | "
                    "leave_silence is unavailable, falling back to head-tail trim"
                )
        filters: list[str] = []
        if trim_silence:
            filters.append(_head_tail_silence_filter())
        filters.append(chain_tail)
        run_ffmpeg(["-i", str(src), "-af", ",".join(filters), "-c:a", "pcm_s16le", str(dest)])

    cleaned_tail = _voice_loudness_chain(atempo, loudness_i, voice_cleanup)
    try:
        _render(cleaned_tail)
    except PipelineError:
        if not cleanup:
            raise
        log(
            "[WARN] ฟิลเตอร์ซ่อมเสียงใช้กับไฟล์นี้ไม่ได้ จะถอยไปใช้ loudnorm มาตรฐาน | "
            "voice cleanup filters failed, falling back to standard loudnorm"
        )
        _render(_voice_loudness_chain(atempo, loudness_i, "off"))


def fit_duration(src: Path, dest: Path, duration: float) -> None:
    if duration <= 0:
        raise PipelineError("ความยาวเป้าหมายต้องมากกว่า 0 | Target duration must be > 0")
    run_ffmpeg(
        [
            "-i",
            str(src),
            "-af",
            f"apad=pad_dur={duration + 1:.3f},atrim=0:{duration:.6f}",
            "-t",
            f"{duration:.6f}",
            "-c:a",
            "pcm_s16le",
            str(dest),
        ]
    )


def concat_audio(pieces: list[Path], dest: Path) -> None:
    inputs: list[str] = []
    labels: list[str] = []
    for index, piece in enumerate(pieces):
        inputs.extend(["-i", str(piece)])
        labels.append(f"[{index}:a]")
    graph = "".join(labels) + f"concat=n={len(pieces)}:v=0:a=1[a]"
    run_ffmpeg([*inputs, "-filter_complex", graph, "-map", "[a]", "-c:a", "pcm_s16le", str(dest)])


def _voice_kwargs(ep: Episode) -> dict[str, float | bool | str]:
    return {
        "trim_silence": ep.trim_silence,
        "atempo": ep.atempo,
        "loudness_i": -16,
        "trim_internal_silence": ep.trim_internal_silence,
        "silence_min_duration": ep.silence_min_duration,
        "silence_threshold_db": ep.silence_threshold_db,
        "keep_pause_sec": ep.keep_pause_sec,
        "voice_cleanup": ep.voice_cleanup,
    }


def prepare_voice(ep: Episode, job_dir: Path, *, skip_master_plan: bool = False) -> PreparedVoice:
    scene_weights = [scene.weight for scene in ep.scenes]
    if ep.audio_mode == "BGM_ONLY":
        durations, notes = plan_scene_durations(
            [scene.duration_sec for scene in ep.scenes],
            [scene.script_text for scene in ep.scenes],
            None,
            "BGM_ONLY",
            scene_weights,
        )
        return PreparedVoice(None, durations, notes)

    per_scene = [scene.voiceover_path for scene in ep.scenes]
    has_per_scene = any(path is not None for path in per_scene)
    if ep.master_voiceover is not None:
        notes = []
        if has_per_scene:
            notes.append(
                "พบทั้ง master_voiceover_path และเสียงรายฉาก จึงใช้ไฟล์มาสเตอร์ | "
                "Both master and per-scene voiceovers are set; using the master file"
            )
        require_file(ep.master_voiceover, "ไฟล์เสียงพากย์มาสเตอร์ | master voiceover")
        raw = job_dir / "voice_raw.wav"
        log("[AUDIO] ปรับเสียงพากย์มาสเตอร์ | normalizing master voiceover")
        render_voice_file(ep.master_voiceover, raw, **_voice_kwargs(ep))
        if skip_master_plan:
            notes.append("รอจังหวะคำจาก Whisper ก่อนล็อกความยาวฉาก | Waiting for Whisper before locking scene lengths")
            return PreparedVoice(raw, [], notes)
        durations, plan_notes = plan_scene_durations(
            [scene.duration_sec for scene in ep.scenes],
            [scene.script_text for scene in ep.scenes],
            probe_duration(raw),
            "VOICEOVER",
            scene_weights,
        )
        return PreparedVoice(raw, durations, notes + plan_notes)

    if not has_per_scene or any(path is None for path in per_scene):
        raise PipelineError(
            "โหมด VOICEOVER ต้องมี master_voiceover_path หรือ voiceover_path ครบทุกฉาก | "
            "VOICEOVER needs a master voiceover or a voiceover_path on every scene"
        )
    pieces: list[Path] = []
    durations: list[float] = []
    for index, scene in enumerate(ep.scenes):
        source = scene.voiceover_path
        assert source is not None
        require_file(source, f"เสียงพากย์ฉาก {index + 1} | scene {index + 1} voiceover")
        raw = job_dir / f"vo_{index:02d}.wav"
        render_voice_file(source, raw, **_voice_kwargs(ep))
        natural = probe_duration(raw)
        target = scene.duration_sec if scene.duration_sec is not None else natural
        if target <= 0:
            raise PipelineError(
                f"ความยาวฉาก {index + 1} ต้องมากกว่า 0 | Scene {index + 1} duration must be > 0"
            )
        fitted = job_dir / f"vo_fit_{index:02d}.wav"
        fit_duration(raw, fitted, target)
        pieces.append(fitted)
        durations.append(target)
        log(f"[AUDIO] ฉาก {index + 1} เสียง {target:.2f}s | scene {index + 1} voice {target:.2f}s")
    merged = job_dir / "voice_raw.wav"
    concat_audio(pieces, merged)
    return PreparedVoice(
        merged,
        durations,
        ["ต่อเสียงพากย์รายฉากตามไฟล์ที่ส่งมา | Concatenated per-scene voiceovers"],
    )


def media_kind(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in IMAGE_EXT:
        return "image"
    if ext in VIDEO_EXT or _has_stream(path, "video"):
        return "video"
    raise PipelineError(
        f"ไม่รู้จักชนิดไฟล์ภาพ: {path} | Unsupported visual file: {path}"
    )


def motion_exprs(motion: str, frames: int) -> tuple[str, str, str]:
    last = max(frames - 1, 1)
    center_x = "(iw-iw/zoom)/2"
    center_y = "(ih-ih/zoom)/2"
    if motion == "zoom_in":
        return "min(1+0.0010*on,1.18)", center_x, center_y
    if motion == "zoom_out":
        return "max(1.18-0.0009*on,1.00)", center_x, center_y
    if motion == "pan_up":
        return "1.10", center_x, f"(ih-ih/zoom)*(1-on/{last})"
    if motion == "pan_down":
        return "1.10", center_x, f"(ih-ih/zoom)*(on/{last})"
    if motion == "static":
        return "1", center_x, center_y
    raise PipelineError(
        f"motion ไม่รู้จัก '{motion}' | Unknown motion '{motion}'. "
        "Use zoom_in, zoom_out, pan_up, pan_down, or static"
    )


def h264_silent(fps: int, crf: int) -> list[str]:
    return [
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        str(crf),
        "-pix_fmt",
        "yuv420p",
        "-r",
        str(fps),
        "-an",
    ]


def video_time_filter(clip_dur: float, render_seconds: float, strategy: str) -> str:
    if clip_dur + 0.03 >= render_seconds:
        return f"trim=start=0:end={render_seconds:.6f},setpts=PTS-STARTPTS"
    if strategy == "slow_stretch":
        factor = render_seconds / max(clip_dur, 0.001)
        if factor <= 1.25:
            return f"setpts={factor:.6f}*PTS"
        pad = max(0.0, render_seconds - (clip_dur * 1.25))
        return f"setpts=1.25*PTS,tpad=stop_mode=clone:stop_duration={pad:.6f}"
    pad = max(0.0, render_seconds - clip_dur)
    return f"tpad=stop_mode=clone:stop_duration={pad:.6f}"


def render_scene(ep: Episode, scene: Scene, index: int, timeline: Timeline, dest: Path) -> None:
    frames = timeline.render_frames(index)
    render_seconds = timeline.seconds(frames)
    require_file(scene.visual_path, f"ไฟล์ภาพฉาก {index + 1} | scene {index + 1} visual")
    kind = media_kind(scene.visual_path)
    log(
        f"[SCENE] {index + 1}/{timeline.scene_count} {kind} {render_seconds:.2f}s | "
        f"{scene.visual_path.name}"
    )
    if kind == "image":
        z_expr, x_expr, y_expr = motion_exprs(scene.motion, frames)
        super_w = ep.width * 2
        super_h = ep.height * 2
        video_filter = (
            f"scale={super_w}:{super_h}:force_original_aspect_ratio=increase:flags=lanczos,"
            f"crop={super_w}:{super_h},format=rgb24,"
            f"zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d={frames}:s={super_w}x{super_h}:fps={ep.fps},"
            f"scale={ep.width}:{ep.height}:flags=lanczos,"
            f"fps={ep.fps},setsar=1,settb=1/{ep.fps},format=yuv420p"
        )
        run_ffmpeg(
            [
                "-i",
                str(scene.visual_path),
                "-vf",
                video_filter,
                "-frames:v",
                str(frames),
                *h264_silent(ep.fps, 18),
                str(dest),
            ]
        )
        return

    clip_dur = probe_duration(scene.visual_path)
    time_filter = video_time_filter(clip_dur, render_seconds, scene.short_clip_strategy)
    width, height, fps = ep.width, ep.height, ep.fps
    if scene.fit_mode == "contain":
        graph = (
            f"[0:v]split=2[fg][bg];"
            f"[bg]scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,"
            f"crop={width}:{height},boxblur=24:2[bgb];"
            f"[fg]scale={width}:{height}:force_original_aspect_ratio=decrease:flags=lanczos[fgs];"
            f"[bgb][fgs]overlay=(W-w)/2:(H-h)/2,setsar=1,{time_filter},"
            f"fps={fps},settb=1/{fps},format=yuv420p[v]"
        )
    else:
        graph = (
            f"[0:v]scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,"
            f"crop={width}:{height},setsar=1,{time_filter},fps={fps},settb=1/{fps},format=yuv420p[v]"
        )
    run_ffmpeg(
        [
            "-i",
            str(scene.visual_path),
            "-filter_complex",
            graph,
            "-map",
            "[v]",
            "-frames:v",
            str(frames),
            *h264_silent(ep.fps, 18),
            str(dest),
        ]
    )


def concat_scenes(files: list[Path], timeline: Timeline, dest: Path) -> None:
    inputs: list[str] = []
    for file in files:
        inputs.extend(["-i", str(file)])
    xfade_sec = timeline.seconds(timeline.xfade_frames) if timeline.xfade_frames else 0.0

    def graph_for(transition: float) -> str:
        parts: list[str] = []
        if timeline.scene_count == 1:
            prev = "[0:v]"
        elif timeline.xfade_frames == 0 or transition <= 0:
            labels = "".join(f"[{index}:v]" for index in range(timeline.scene_count))
            parts.append(f"{labels}concat=n={timeline.scene_count}:v=1:a=0[cat]")
            prev = "[cat]"
        else:
            planned = [timeline.seconds(timeline.render_frames(index)) for index in range(timeline.scene_count)]
            acc = planned[0]
            prev = "[0:v]"
            for index in range(1, timeline.scene_count):
                offset = max(0.0, acc - transition)
                out = f"[x{index}]"
                parts.append(
                    f"{prev}[{index}:v]xfade=transition=fade:duration={transition:.6f}:offset={offset:.6f}{out}"
                )
                prev = out
                acc = acc + planned[index] - transition
        fade_d = min(0.45, max(0.2, timeline.output_seconds() / 5))
        fade_st = max(0.0, timeline.output_seconds() - fade_d)
        parts.append(f"{prev}fade=t=out:st={fade_st:.6f}:d={fade_d:.6f},format=yuv420p[vout]")
        return ";".join(parts)

    args = [
        *inputs,
        "-filter_complex",
        graph_for(xfade_sec),
        "-map",
        "[vout]",
        *h264_silent(timeline.fps, 18),
        str(dest),
    ]
    try:
        run_ffmpeg(args)
    except PipelineError as exc:
        message = str(exc).lower()
        if timeline.xfade_frames > 1 and any(token in message for token in ("offset", "xfade", "eof", "short")):
            shorter = max(1.0 / timeline.fps, xfade_sec - (1.0 / timeline.fps))
            log(
                "[WARN] xfade ชิดท้ายคลิปเกินไป ลองสั้นลง 1 เฟรม | "
                "xfade sat on the clip edge, retrying one frame shorter"
            )
            retry = [
                *inputs,
                "-filter_complex",
                graph_for(shorter),
                "-map",
                "[vout]",
                *h264_silent(timeline.fps, 18),
                str(dest),
            ]
            run_ffmpeg(retry)
        else:
            raise

    got = probe_duration(dest)
    expect = timeline.output_seconds()
    if got + 0.25 < expect:
        raise PipelineError(
            f"วิดีโอสั้นกว่าไทม์ไลน์เสียง ({got:.3f}s < {expect:.3f}s) | "
            f"Video is shorter than the audio timeline ({got:.3f}s < {expect:.3f}s)"
        )
    if got > expect + (1.5 / timeline.fps):
        trimmed = dest.with_name("silent_trim.mp4")
        run_ffmpeg(
            [
                "-i",
                str(dest),
                "-t",
                f"{expect:.6f}",
                *h264_silent(timeline.fps, 18),
                str(trimmed),
            ]
        )
        trimmed.replace(dest)


def clip_audio_fit_filter(clip_dur: float, target: float, strategy: str) -> str:
    if clip_dur >= target - 0.02:
        return f"atrim=0:{target:.6f},asetpts=PTS-STARTPTS"
    if strategy == "slow_stretch":
        factor = target / max(clip_dur, 0.01)
        if factor <= 1.25:
            return f"atempo={1.0 / factor:.5f},atrim=0:{target:.6f},asetpts=PTS-STARTPTS"
        return f"atempo=0.80000,apad=pad_dur={target:.3f},atrim=0:{target:.6f},asetpts=PTS-STARTPTS"
    return f"apad=pad_dur={target:.3f},atrim=0:{target:.6f},asetpts=PTS-STARTPTS"


def extract_clip_beds(ep: Episode, timeline: Timeline, job_dir: Path) -> list[Path]:
    beds: list[Path] = []
    bed = timeline.voice_bed()
    for index, scene in enumerate(ep.scenes):
        if not scene.keep_clip_audio or scene.clip_audio_volume <= 0:
            continue
        if media_kind(scene.visual_path) != "video":
            log(f"[WARN] ฉาก {index + 1} เป็นภาพนิ่ง จึงไม่มีเสียงคลิป | scene {index + 1} is a still")
            continue
        if not _has_stream(scene.visual_path, "audio"):
            log(f"[WARN] ฉาก {index + 1} ไม่มีเสียงในไฟล์คลิป | scene {index + 1} clip has no audio")
            continue
        target = timeline.seconds(timeline.target_frames[index])
        delay_ms = int(round(timeline.target_start(index) * 1000))
        dest = job_dir / f"clip_audio_{index:02d}.wav"
        filters = ",".join(
            [
                "aresample=48000:ochl=stereo",
                clip_audio_fit_filter(probe_duration(scene.visual_path), target, scene.short_clip_strategy),
                f"volume={scene.clip_audio_volume:.4f}",
                f"adelay={delay_ms}|{delay_ms}",
                f"apad=pad_dur={bed + 1:.3f}",
                f"atrim=0:{bed:.6f}",
            ]
        )
        run_ffmpeg(["-i", str(scene.visual_path), "-vn", "-af", filters, "-c:a", "pcm_s16le", str(dest)])
        beds.append(dest)
        log(f"[AUDIO] ผสมเสียงคลิปฉาก {index + 1} ที่ {scene.clip_audio_volume:.2f} | live clip audio")
    return beds


def mix_speech(voice_bed: Path | None, clip_beds: list[Path], bed_seconds: float, dest: Path) -> Path | None:
    tracks = [path for path in [voice_bed, *clip_beds] if path is not None]
    if not tracks:
        return None
    if len(tracks) == 1:
        fit_duration(tracks[0], dest, bed_seconds)
        return dest
    inputs: list[str] = []
    branches: list[str] = []
    for index, track in enumerate(tracks):
        inputs.extend(["-i", str(track)])
        branches.append(f"[{index}:a]aresample=48000:ochl=stereo[a{index}]")
    mix = "".join(f"[a{index}]" for index in range(len(tracks)))
    graph = ";".join(
        branches
        + [
            f"{mix}amix=inputs={len(tracks)}:duration=longest:dropout_transition=0:normalize=0,"
            f"atrim=0:{bed_seconds:.6f}[aout]"
        ]
    )
    run_ffmpeg([*inputs, "-filter_complex", graph, "-map", "[aout]", "-c:a", "pcm_s16le", str(dest)])
    return dest


def render_final_audio(
    speech: Path | None,
    ep: Episode,
    output_seconds: float,
    tail: float,
    dest: Path,
) -> None:
    fade_d = min(max(tail, 0.35), max(0.35, output_seconds / 3))
    fade_st = max(0.0, output_seconds - fade_d)
    if ep.bgm_path is None:
        if speech is None:
            raise PipelineError("ไม่มีทั้งเสียงพากย์และ BGM | No voiceover and no BGM to mix")
        fit_duration(speech, dest, output_seconds)
        return
    require_file(ep.bgm_path, "ไฟล์ BGM | BGM file")
    if speech is None:
        log("[AUDIO] BGM loudnorm -15 LUFS | music only")
        run_ffmpeg(
            [
                "-stream_loop",
                "-1",
                "-i",
                str(ep.bgm_path),
                "-af",
                (
                    f"aresample=48000:ochl=stereo,atrim=0:{output_seconds:.6f},asetpts=PTS-STARTPTS,"
                    f"loudnorm=I=-15:TP=-1.5:LRA=11,afade=t=out:st={fade_st:.6f}:d={fade_d:.6f}"
                ),
                "-t",
                f"{output_seconds:.6f}",
                "-c:a",
                "pcm_s16le",
                str(dest),
            ]
        )
        return
    log("[AUDIO] sidechain duck BGM ใต้เสียงพูด | ducking BGM under the voice")
    graph = (
        f"[1:a]aresample=48000:ochl=stereo,atrim=0:{output_seconds:.6f},asetpts=PTS-STARTPTS,"
        f"volume={ep.bgm_volume:.4f},afade=t=out:st={fade_st:.6f}:d={fade_d:.6f}[bgm];"
        f"[0:a]aresample=48000:ochl=stereo,apad=pad_dur={tail + 1:.3f},atrim=0:{output_seconds:.6f},asplit=2[dry][sc];"
        f"[bgm][sc]sidechaincompress=threshold=0.03:ratio=6:attack=25:release=400:makeup=1[duck];"
        f"[dry][duck]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,"
        f"atrim=0:{output_seconds:.6f}[aout]"
    )
    run_ffmpeg(
        [
            "-i",
            str(speech),
            "-stream_loop",
            "-1",
            "-i",
            str(ep.bgm_path),
            "-filter_complex",
            graph,
            "-map",
            "[aout]",
            "-c:a",
            "pcm_s16le",
            str(dest),
        ]
    )


def collect_lines(ep: Episode) -> list[str]:
    if ep.captions:
        return [line.strip() for line in ep.captions if line.strip()]
    lines: list[str] = []
    for scene in ep.scenes:
        for part in scene.script_text.replace("\\n", "\n").split("\n"):
            if part.strip():
                lines.append(part.strip())
    return lines


def proportional_cues(lines: list[str], start: float, end: float) -> list[tuple[float, float, str]]:
    span_ms = max(1, int(round((end - start) * 1000)))
    parts = distribute_ms(span_ms, [char_weight(line) for line in lines])
    cues: list[tuple[float, float, str]] = []
    cursor = start
    for line, ms in zip(lines, parts):
        duration = ms / 1000.0
        cues.append((cursor, cursor + duration, line))
        cursor += duration
    return cues


def cues_without_whisper(ep: Episode, lines: list[str], timeline: Timeline) -> list[tuple[float, float, str]]:
    groups = scene_line_groups(ep)
    if not any(groups):
        if not lines:
            return []
        return proportional_cues(lines, 0.0, timeline.voice_bed())
    cues: list[tuple[float, float, str]] = []
    for index, cards in enumerate(groups):
        if not cards or index >= timeline.scene_count:
            continue
        start = timeline.target_start(index)
        end = start + timeline.seconds(timeline.target_frames[index])
        cues.extend(proportional_cues(cards, start, end))
    return cues


def align_lines_to_words(
    lines: list[str],
    words: list[tuple[float, float, str]],
    bed: float,
) -> list[tuple[float, float, str]]:
    if not lines:
        return []
    if not words:
        return proportional_cues(lines, 0.0, bed)
    timeline: list[tuple[float, float]] = []
    for start, end, raw in words:
        text = spoken_text(raw)
        if not text:
            continue
        span = max(end - start, 0.02)
        step = span / len(text)
        for index in range(len(text)):
            timeline.append((start + index * step, start + (index + 1) * step))
    if not timeline:
        return proportional_cues(lines, 0.0, bed)
    cues: list[tuple[float, float, str]] = []
    cursor = 0
    for line in lines:
        need = max(1, len(spoken_text(line)))
        if cursor >= len(timeline):
            break
        take = max(1, min(need, len(timeline) - cursor))
        end_index = cursor + take - 1
        cues.append((timeline[cursor][0], timeline[end_index][1], line))
        cursor = end_index + 1
    if cursor < len(timeline) and cues:
        start, _end, text = cues[-1]
        cues[-1] = (start, timeline[-1][1], text)
    leftover = lines[len(cues) :]
    if leftover:
        start = cues[-1][1] if cues else 0.0
        cues.extend(proportional_cues(leftover, start, max(bed, start + 0.2)))
    last_word = timeline[-1][1]
    if cues and last_word > bed + 0.05:
        scale = bed / last_word
        cues = [(start * scale, end * scale, text) for start, end, text in cues]
    return cues


def normalize_cues(
    cues: list[tuple[float, float, str]],
    bed: float,
    tail_hold: float,
) -> list[tuple[float, float, str]]:
    cleaned: list[list[float | str]] = []
    for start, end, text in cues:
        if not text.strip():
            continue
        start_f = min(max(0.0, start), bed)
        end_f = min(max(start_f, end), bed)
        cleaned.append([start_f, end_f, text])
    for index, cue in enumerate(cleaned):
        nxt = float(cleaned[index + 1][0]) if index + 1 < len(cleaned) else bed
        start_f = float(cue[0])
        end_f = max(float(cue[1]), min(nxt, start_f + 0.45))
        if index + 1 < len(cleaned) and end_f > nxt:
            end_f = nxt
        cue[0] = start_f
        cue[1] = max(start_f, end_f)
    if cleaned:
        cleaned[-1][1] = bed + 0.05
        if float(cleaned[-1][0]) >= float(cleaned[-1][1]):
            cleaned[-1][0] = max(0.0, bed + 0.05 - 0.45)
    _ = tail_hold
    return [(float(cue[0]), float(cue[1]), str(cue[2])) for cue in cleaned]


def build_prompt(lines: list[str]) -> str:
    """Never feed the script into Whisper. initial_prompt is treated as speech before 00:00."""
    _ = lines
    return ""


def _decode_whisper_pcm16k(audio: Path) -> Any:
    """Decode speech to mono float32 PCM so Whisper never opens the file through PyAV."""
    try:
        import numpy as np
    except ImportError as exc:
        raise PipelineError(
            "ยังไม่มีแพ็กเกจ numpy สำหรับถอดเสียง | numpy is required to decode Whisper PCM"
        ) from exc
    pcm_path = audio.with_name(f"{audio.stem}_16k.f32")
    try:
        run_ffmpeg(
            [
                "-i",
                str(audio),
                "-vn",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-f",
                "f32le",
                "-acodec",
                "pcm_f32le",
                str(pcm_path),
            ]
        )
        audio_pcm = np.frombuffer(pcm_path.read_bytes(), dtype="<f4").astype(np.float32, copy=True)
    finally:
        pcm_path.unlink(missing_ok=True)
    if int(audio_pcm.size) <= 0:
        raise PipelineError(f"ไฟล์เสียงว่าง ถอด Whisper ไม่ได้ | empty audio: {audio}")
    return audio_pcm


def _whisper_words(
    model_cls: Any,
    audio_pcm: Any,
    model_name: str,
    device: str,
    compute: str,
    prompt: str | None,
    *,
    vad_filter: bool = True,
) -> list[tuple[float, float, str]]:
    model_dir = ROOT / "models"
    model_dir.mkdir(parents=True, exist_ok=True)
    model = model_cls(
        model_name,
        device=device,
        compute_type=compute,
        download_root=str(model_dir),
        cpu_threads=max(1, (os.cpu_count() or 4) // 2),
    )
    segments, _info = model.transcribe(
        audio_pcm,
        language="th",
        word_timestamps=True,
        initial_prompt=prompt or None,
        condition_on_previous_text=False,
        vad_filter=vad_filter,
        vad_parameters={"min_silence_duration_ms": 250},
        beam_size=5,
    )
    words: list[tuple[float, float, str]] = []
    for segment in segments:
        kept = False
        for word in segment.words or []:
            if word.word and float(word.end) > float(word.start):
                words.append((float(word.start), float(word.end), str(word.word)))
                kept = True
        segment_text = str(getattr(segment, "text", "") or "").strip()
        if not kept and segment_text and float(segment.end) > float(segment.start):
            words.append((float(segment.start), float(segment.end), segment_text))
    return words


def transcribe(
    audio: Path,
    ep: Episode,
    lines: list[str],
) -> tuple[list[tuple[float, float, str]], Any]:
    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
    _ = lines
    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise PipelineError(
            "ยังไม่มีแพ็กเกจ faster-whisper | faster-whisper is not installed. "
            "pip install -r tools/media-worker/requirements.txt"
        ) from exc
    device, compute, detail = detect_whisper_device()
    log(f"[WHISPER] {detail}")
    log(f"[WHISPER] ถอดจังหวะคำภาษาไทยด้วยโมเดล {ep.whisper_model} | aligning Thai words")
    prompt = ep.initial_prompt.strip() if isinstance(ep.initial_prompt, str) and ep.initial_prompt.strip() else None
    audio_pcm = _decode_whisper_pcm16k(audio)
    try:
        words = _whisper_words(WhisperModel, audio_pcm, ep.whisper_model, device, compute, prompt)
    except Exception as exc:
        if device != "cuda":
            raise PipelineError(f"ถอดเสียงไม่สำเร็จ | Whisper failed: {exc}") from exc
        log(f"[WARN] CUDA ถอดเสียงไม่ได้ จะลอง CPU int8 | CUDA whisper failed, retrying on CPU: {exc}")
        words = _whisper_words(WhisperModel, audio_pcm, ep.whisper_model, "cpu", "int8", prompt)
    if not words:
        log("[WARN] VAD ไม่พบช่วงพูด จะถอดทั้งไฟล์ | VAD returned no speech, transcribing the whole file")
        words = _whisper_words(
            WhisperModel,
            audio_pcm,
            ep.whisper_model,
            "cpu" if device == "cuda" else device,
            "int8" if device == "cuda" else compute,
            prompt,
            vad_filter=False,
        )
    return words, audio_pcm


def ass_style(
    name: str,
    font: str,
    size: int,
    primary: str,
    secondary: str,
    outline: str,
    back: str,
    *,
    bold: int,
    border_style: int,
    outline_px: int,
    shadow: int,
    align: int,
    margin_l: int,
    margin_r: int,
    margin_v: int,
) -> str:
    fields = [
        name,
        font,
        str(size),
        primary,
        secondary,
        outline,
        back,
        str(bold),
        "0",
        "0",
        "0",
        "100",
        "100",
        "0",
        "0",
        str(border_style),
        str(outline_px),
        str(shadow),
        str(align),
        str(margin_l),
        str(margin_r),
        str(margin_v),
        "1",
    ]
    return "Style: " + ",".join(fields)


def write_ass(
    path: Path,
    ep: Episode,
    cues: list[tuple[float, float, str]],
    total_seconds: float,
    voice_bed: float | None = None,
) -> None:
    highlight = hex_to_ass_bgr(ep.highlight_hex)
    banner_bg = hex_to_ass_bgr(ep.banner_bg_hex)
    banner_border = hex_to_ass_bgr(ep.banner_border_hex)
    banner_text = hex_to_ass_bgr(ep.banner_text_hex)
    outline = hex_to_ass_bgr(ep.outline_hex)
    white = "&H00FFFFFF&"
    black = "&H00000000&"
    shadow = "&H64000000&"
    subtitle_reset = "{\\1c&H00FFFFFF&}"
    header = [
        "[Script Info]",
        "ScriptType: v4.00+",
        f"PlayResX: {ep.width}",
        f"PlayResY: {ep.height}",
        "WrapStyle: 0",
        "ScaledBorderAndShadow: yes",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        ass_style(
            "Default",
            ep.font_name,
            ep.font_size,
            white,
            "&H000000FF&",
            outline,
            shadow,
            bold=-1,
            border_style=1,
            outline_px=5,
            shadow=2,
            align=2,
            margin_l=ep.margin_l,
            margin_r=ep.margin_r,
            margin_v=ep.margin_v,
        ),
        ass_style(
            "Hook",
            ep.font_name,
            max(ep.font_size - 4, 48),
            banner_text,
            "&H000000FF&",
            banner_bg,
            banner_border,
            bold=-1,
            border_style=3,
            outline_px=16,
            shadow=0,
            align=8,
            margin_l=90,
            margin_r=90,
            margin_v=ep.hook_margin_v,
        ),
        ass_style(
            "Outro",
            ep.font_name,
            max(ep.font_size - 10, 44),
            banner_text,
            "&H000000FF&",
            banner_bg,
            banner_border,
            bold=-1,
            border_style=3,
            outline_px=14,
            shadow=0,
            align=2,
            margin_l=90,
            margin_r=90,
            margin_v=ep.margin_v,
        ),
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]
    events: list[str] = []

    def dialogue(layer: int, start: float, end: float, style: str, text: str) -> None:
        if not text.strip() or end <= start:
            return
        events.append(f"Dialogue: {layer},{ass_time(start)},{ass_time(end)},{style},,0,0,0,,{text}")

    def banner(style: str, start: float, end: float, raw: str, wrap_at: int) -> None:
        border_reset = f"{{\\c{banner_border}}}"
        text_reset = f"{{\\c{banner_text}}}"
        outer_text = script_to_ass_text(raw, banner_border, wrap_at=wrap_at, reset=border_reset)
        inner_text = script_to_ass_text(raw, highlight, wrap_at=wrap_at, reset=text_reset)
        outer = f"{{\\bord22\\shad0\\3c{banner_border}\\1c{banner_border}}}{outer_text}"
        inner = f"{{\\bord15\\shad0\\3c{banner_bg}\\1c{banner_text}}}{inner_text}"
        dialogue(1, start, end, style, outer)
        dialogue(2, start, end, style, inner)

    total = max(0.2, total_seconds)
    bed = total if voice_bed is None else max(0.0, voice_bed)
    hook_end = min(max(0.2, ep.hook_duration_sec), total) if ep.hook_title.strip() else 0.0
    if ep.hook_title.strip():
        banner("Hook", 0.0, hook_end, ep.hook_title, 24)
    for start, end, text in cues:
        dialogue(0, start, end, "Default", script_to_ass_text(text, highlight, wrap_at=35, reset=subtitle_reset))
    if ep.outro_badge_text.strip():
        start = bed + 0.12
        end = total - 0.05
        if start >= end:
            start = max(0.0, end - 0.4)
        banner("Outro", start, end, ep.outro_badge_text, 34)

    path.write_text("\n".join(header + events) + "\n", encoding="utf-8-sig")
    body = path.read_text(encoding="utf-8-sig")
    keyword_tag = "{\\c" + highlight + "}"
    if any(re.search(r"\[[^\]]+\]", line) for line in collect_lines(ep)):
        if keyword_tag not in body:
            raise PipelineError("ซับไม่พบสีไฮไลต์ของแบรนด์ | Highlight color is missing from the ASS file")
    if ep.hook_title.strip() and "Hook" not in body:
        raise PipelineError("ไม่พบ Hook banner ในไฟล์ซับ | Hook banner is missing from the ASS file")


def stage_fonts(job_dir: Path, workspace: Path | None = None) -> bool:
    sources: list[Path] = []
    local = ROOT / "assets" / "fonts"
    if local.is_dir():
        sources.append(local)
    if workspace is not None:
        shared = workspace / "_shared" / "fonts"
        if shared.is_dir():
            sources.append(shared)
    fonts: list[Path] = []
    for source in sources:
        fonts.extend(
            item
            for item in source.iterdir()
            if item.is_file() and item.suffix.lower() in {".ttf", ".otf", ".ttc"}
        )
    if not fonts:
        return False
    dest = job_dir / "fonts"
    dest.mkdir(parents=True, exist_ok=True)
    for font in fonts:
        shutil.copy2(font, dest / font.name)
    return True


def stage_logo(job_dir: Path, logo: Path | None) -> str | None:
    if logo is None:
        return None
    if not logo.is_file():
        log(f"[WARN] ไม่พบโลโก้ จะข้ามการแปะโลโก้ | Logo not found, skipping overlay: {logo}")
        return None
    suffix = logo.suffix.lower()
    if suffix not in {".png", ".webp", ".jpg", ".jpeg"}:
        log(f"[WARN] นามสกุลโลโก้ไม่รองรับ จะข้าม | Unsupported logo type, skipping: {logo.name}")
        return None
    staged = "logo" + suffix
    shutil.copy2(logo, job_dir / staged)
    return staged


def burn(job_dir: Path, ep: Episode, output_seconds: float) -> None:
    has_fonts = stage_fonts(job_dir, ep.workspace_root)
    logo_name = stage_logo(job_dir, ep.logo_path)
    ass = "ass=subs.ass:fontsdir=fonts" if has_fonts else "ass=subs.ass"
    encode = [
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-r",
        str(ep.fps),
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-t",
        f"{output_seconds:.6f}",
        "-movflags",
        "+faststart",
        str(ep.output_path),
    ]
    if logo_name:
        graph = (
            f"[0:v]{ass}[sub];"
            "[1:v]scale=-1:160,format=rgba[lg];"
            "[sub][lg]overlay=W-w-48:88:format=auto,format=yuv420p[v]"
        )
        run_ffmpeg(
            ["-i", "silent.mp4", "-i", logo_name, "-i", "final_audio.wav", "-filter_complex", graph, "-map", "[v]", "-map", "2:a", *encode],
            cwd=job_dir,
        )
        return
    run_ffmpeg(
        ["-i", "silent.mp4", "-i", "final_audio.wav", "-vf", ass, "-map", "0:v", "-map", "1:a", *encode],
        cwd=job_dir,
    )


def scene_line_groups(ep: Episode) -> list[list[str]]:
    if ep.captions:
        cleaned = [line.strip() for line in ep.captions if line.strip()]
        if len(cleaned) == len(ep.scenes):
            return [[line] for line in cleaned]
    groups: list[list[str]] = []
    for scene in ep.scenes:
        if scene.captions:
            groups.append([line.strip() for line in scene.captions if line.strip()])
            continue
        groups.append(
            [part.strip() for part in scene.script_text.replace("\\n", "\n").split("\n") if part.strip()]
        )
    return groups


def norm_spoken(text: str) -> str:
    spoken = re.sub(r"\[([^\]]*)\]", r"\1", text).replace("ๆ", "")
    return re.sub(r"[^0-9a-z\u0e00-\u0e7f]", "", spoken.lower())


def snap_to_pause(
    moment: float,
    pcm_16k: Any,
    bed: float,
    window_sec: float = 0.35,
    min_t: float = 0.0,
    max_t: float | None = None,
) -> float:
    limit = bed if max_t is None else max_t
    moment = min(max(moment, min_t), limit)
    if pcm_16k is None or window_sec <= 0 or bed <= 0:
        return moment
    try:
        import numpy as np
    except ImportError:
        return moment
    samples = np.asarray(pcm_16k, dtype=np.float32).reshape(-1)
    if int(samples.size) < 800:
        return moment
    rate = 16000
    win = int(0.05 * rate)
    hop = int(0.02 * rate)
    lo = max(min_t, moment - window_sec)
    hi = min(limit, bed, moment + window_sec)
    if hi <= lo:
        return moment
    best_t = moment
    best_score: float | None = None
    pos = int(lo * rate)
    stop = min(int(hi * rate), int(samples.size) - win)
    while pos <= stop:
        chunk = samples[pos : pos + win]
        rms = float(np.sqrt(np.mean(chunk * chunk)))
        cand_t = (pos + win / 2) / rate
        score = rms + 0.18 * abs(cand_t - moment) / window_sec
        if best_score is None or score < best_score:
            best_score = score
            best_t = cand_t
        pos += hop
    return float(min(max(best_t, min_t), limit))


def _interp_time(knots: list[tuple[int, float]], index: int, bed: float) -> float:
    if index <= knots[0][0]:
        return knots[0][1]
    for cursor in range(1, len(knots)):
        left_i, left_t = knots[cursor - 1]
        right_i, right_t = knots[cursor]
        if index <= right_i:
            if right_i <= left_i:
                return right_t
            frac = (index - left_i) / (right_i - left_i)
            return left_t + (right_t - left_t) * frac
    return bed


def _pace_card_edges(
    edges: list[float],
    norms: list[str],
    bed: float,
    max_cps: float = 13.0,
) -> list[float]:
    """Stop a matched anchor from flashing a long Thai line faster than it can be read."""
    count = len(norms)
    if count == 0 or bed <= 0:
        return edges
    floors = [max(0.6, max(1, len(norm)) / max_cps) for norm in norms]
    if sum(floors) >= bed:
        scale = bed / sum(floors)
        floors = [item * scale for item in floors]
    current = [max(edges[index + 1] - edges[index], floors[index]) for index in range(count)]
    extra = sum(current) - bed
    if extra > 1e-6:
        order = sorted(range(count), key=lambda index: current[index] - floors[index], reverse=True)
        for index in order:
            spare = current[index] - floors[index]
            take = min(spare, extra)
            current[index] -= take
            extra -= take
            if extra <= 1e-6:
                break
    elif extra < -1e-6:
        current[-1] -= extra
    paced = [0.0]
    for length in current:
        paced.append(paced[-1] + length)
    paced[-1] = bed
    return paced


def align_scene_cards(
    scene_cards: list[list[str]],
    words: list[tuple[float, float, str]],
    bed: float,
    pcm_16k: Any = None,
) -> tuple[list[float], list[tuple[float, float, str]], int]:
    """Place each caption card on real speech, then cut scenes on those card edges."""
    scene_count = len(scene_cards)
    if scene_count == 0 or bed <= 0:
        raise PipelineError("ไม่มีฉากหรือเสียงสำหรับจัดจังหวะ | No scenes or voice bed to align")
    flat_cards = [card for group in scene_cards for card in group]
    if not flat_cards:
        share = bed / scene_count
        log(f"[ALIGN] matched 0 character anchors across {scene_count} scenes")
        return [share] * scene_count, [], 0
    norms = [norm_spoken(card) for card in flat_cards]
    script_str = "".join(norms)
    total_chars = len(script_str)
    asr_chars: list[tuple[str, float, float]] = []
    for start, end, raw in words:
        spoken = norm_spoken(raw)
        if not spoken or end <= start:
            continue
        step = (end - start) / len(spoken)
        for offset, char in enumerate(spoken):
            asr_chars.append((char, start + offset * step, start + (offset + 1) * step))
    asr_str = "".join(char for char, _start, _end in asr_chars)
    raw_anchors: list[tuple[int, float]] = []
    if script_str and asr_str:
        matcher = difflib.SequenceMatcher(None, script_str, asr_str, autojunk=False)
        for block in matcher.get_matching_blocks():
            if block.size < 3:
                continue
            for offset in sorted(set(range(0, block.size, 6)) | {block.size - 1}):
                script_index = block.a + offset
                asr_index = block.b + offset
                if asr_index >= len(asr_chars) or script_index > total_chars:
                    continue
                raw_anchors.append((script_index, asr_chars[asr_index][1]))
    corridor = max(8.0, 0.22 * bed)
    kept: list[tuple[int, float]] = []
    prev_index, prev_time = 0, 0.0
    for script_index, spoken_time in sorted(raw_anchors):
        if total_chars <= 0 or spoken_time <= prev_time or script_index <= prev_index:
            continue
        expected = bed * (script_index / total_chars)
        if abs(spoken_time - expected) > corridor:
            continue
        delta_chars = script_index - prev_index
        delta_time = spoken_time - prev_time
        slope = delta_chars / delta_time
        remain_chars = total_chars - script_index
        remain_time = bed - spoken_time
        if remain_time <= 1e-4:
            continue
        remain_slope = remain_chars / remain_time if remain_chars else slope
        if not (2.5 <= slope <= 40.0 and 2.5 <= remain_slope <= 40.0):
            continue
        kept.append((script_index, spoken_time))
        prev_index, prev_time = script_index, spoken_time
    knots = [(0, 0.0), *kept, (max(total_chars, 1), bed)]
    edges = [0.0]
    cursor = 0
    for card_index, norm in enumerate(norms):
        cursor += len(norm)
        if card_index == len(norms) - 1:
            edges.append(bed)
        else:
            edges.append(_interp_time(knots, cursor, bed))
    for index in range(1, len(edges) - 1):
        edges[index] = snap_to_pause(edges[index], pcm_16k, bed)
    floor = 0.6 if 0.6 * len(norms) < bed - 1e-6 else bed / len(norms)
    for index in range(1, len(edges)):
        edges[index] = max(edges[index], edges[index - 1] + floor)
    if edges[-1] > bed:
        edges[-1] = bed
        for index in range(len(edges) - 2, -1, -1):
            edges[index] = min(edges[index], edges[index + 1] - floor)
    edges[0] = 0.0
    edges[-1] = bed
    edges = _pace_card_edges(edges, norms, bed)
    floors = [max(0.6, max(1, len(norm)) / 13.0) for norm in norms]
    if sum(floors) >= bed and floors:
        scale = bed / sum(floors)
        floors = [item * scale for item in floors]
    for index in range(1, len(edges) - 1):
        min_t = edges[index - 1] + floors[index - 1]
        max_t = edges[index + 1] - floors[index]
        if max_t <= min_t:
            continue
        edges[index] = snap_to_pause(
            edges[index],
            pcm_16k,
            bed,
            min_t=min_t,
            max_t=max_t,
        )
    cues = [
        (edges[index], edges[index + 1], flat_cards[index])
        for index in range(len(flat_cards))
    ]
    durations: list[float] = []
    card_cursor = 0
    missing: list[int] = []
    for scene_index, group in enumerate(scene_cards):
        if not group:
            durations.append(0.0)
            missing.append(scene_index)
            continue
        start = edges[card_cursor]
        end = edges[card_cursor + len(group)]
        durations.append(max(0.0, end - start))
        card_cursor += len(group)
    if missing and sum(durations) > 0:
        spare = bed - sum(durations)
        share = spare / len(missing) if spare > 0 else bed / scene_count
        for scene_index in missing:
            durations[scene_index] = share
        scale = bed / sum(durations) if sum(durations) else 1.0
        durations = [item * scale for item in durations]
    drift = bed - sum(durations)
    if durations:
        durations[-1] += drift
    log(f"[ALIGN] matched {len(kept)} character anchors across {scene_count} scenes")
    return durations, cues, len(kept)


def _enforce_floor(values: list[int], floor: int, total: int) -> list[int]:
    count = len(values)
    if count == 0:
        return []
    if floor * count >= total:
        return distribute_ms(total, [1] * count)
    current = [max(floor, value) for value in values]
    extra = sum(current) - total
    if extra > 0:
        order = sorted(range(count), key=lambda index: current[index], reverse=True)
        for index in order:
            spare = current[index] - floor
            take = min(spare, extra)
            current[index] -= take
            extra -= take
            if extra == 0:
                break
    elif extra < 0:
        current[-1] -= extra
    return current


def sync_scene_durations(
    groups: list[list[tuple[float, float, str]]],
    locks: list[float | None],
    voice_duration: float,
    min_scene: float = 1.0,
) -> tuple[list[float], list[str]]:
    """Cut unlocked scenes at the midpoint between one scene's last word and the next scene's first."""
    count = len(groups)
    if count != len(locks):
        raise PipelineError("จำนวนฉากไม่ตรงกับจุดล็อกเวลา | Scene count does not match duration locks")
    if voice_duration <= 0:
        raise PipelineError("เสียงพากย์สั้นเกินไป | Voiceover is too short")
    notes = ["จุดตัดฉากอิงเวลาพูดจาก Whisper | Scene cuts follow Whisper word times"]
    edges: list[float | None] = [None] * (count + 1)
    edges[0] = 0.0
    edges[count] = voice_duration
    for index in range(count - 1):
        left = groups[index]
        right = groups[index + 1]
        left_end = left[-1][1] if left else None
        right_start = right[0][0] if right else None
        if left_end is None and right_start is None:
            edges[index + 1] = None
        elif left_end is None:
            edges[index + 1] = float(right_start)
        elif right_start is None:
            edges[index + 1] = float(left_end)
        else:
            edges[index + 1] = (float(left_end) + float(right_start)) / 2.0
    cursor = 1
    while cursor < count:
        if edges[cursor] is not None:
            cursor += 1
            continue
        end = cursor
        while end < count and edges[end] is None:
            end += 1
        left_val = float(edges[cursor - 1])
        right_val = float(edges[end])
        span = end - (cursor - 1)
        for step, slot in enumerate(range(cursor, end), start=1):
            edges[slot] = left_val + (right_val - left_val) * step / span
        cursor = end + 1
    for index in range(1, count + 1):
        previous = float(edges[index - 1])
        current = min(voice_duration, max(0.0, float(edges[index])))
        edges[index] = previous if current < previous else current
    edges[count] = voice_duration
    raw = [float(edges[index + 1]) - float(edges[index]) for index in range(count)]
    voice_ms = int(round(voice_duration * 1000))
    min_ms = max(1, int(round(min_scene * 1000)))
    locked = [None if item is None else max(1, int(round(float(item) * 1000))) for item in locks]
    unlocked = [index for index, item in enumerate(locked) if item is None]
    if not unlocked:
        result = [int(item) for item in locked if item is not None]
        gap = voice_ms - sum(result)
        if gap > 0:
            result[-1] += gap
            notes.append("ยืดฉากสุดท้ายให้คลุมเสียงพากย์ | Extended the last scene to cover the voiceover")
        elif gap < 0:
            notes.append(
                "duration_sec ที่ล็อกไว้ยาวกว่าเสียง จะเติมความเงียบ | "
                "Locked durations exceed the voiceover; audio will be padded"
            )
        return [ms / 1000.0 for ms in result], notes
    if all(item is None for item in locks):
        millis = [max(1, int(round(duration * 1000))) for duration in raw]
        millis[-1] += voice_ms - sum(millis)
        if min_ms * count > voice_ms:
            notes.append("เสียงสั้นกว่า 1 วินาทีต่อฉาก จึงแบ่งเท่าที่มี | Voice is shorter than 1.0s per scene")
            millis = distribute_ms(voice_ms, [1] * count)
        else:
            millis = _enforce_floor(millis, min_ms, voice_ms)
            notes.append("กันความยาวขั้นต่ำฉากละ 1.0 วินาที | Each unlocked scene is at least 1.0s")
        return [ms / 1000.0 for ms in millis], notes
    locked_total = sum(item for item in locked if item is not None)
    remain = voice_ms - locked_total
    if remain < min_ms * len(unlocked):
        remain = min_ms * len(unlocked)
        notes.append(
            "เวลาที่เหลือไม่พอ 1 วินาทีต่อฉากที่ยังไม่ล็อก จึงขยายและเติมความเงียบ | "
            "Remaining voice is under 1.0s per unlocked scene; audio will be padded"
        )
    weights = [max(1, int(round(max(raw[index], 0.001) * 1000))) for index in unlocked]
    parts = distribute_ms(remain, weights)
    result_ms = [0] * count
    for index, item in enumerate(locked):
        if item is not None:
            result_ms[index] = item
    for index, part in zip(unlocked, parts):
        result_ms[index] = part
    drift = (locked_total + remain) - sum(result_ms)
    if unlocked and drift != 0:
        result_ms[unlocked[-1]] = max(1, result_ms[unlocked[-1]] + drift)
    notes.append(
        "ฉากที่ล็อก duration_sec คงเดิม ที่เหลือใช้จุดกึ่งกลางคำพูด | "
        "Locked scenes stay fixed; the rest follow speech midpoints"
    )
    return [ms / 1000.0 for ms in result_ms], notes


def _group_cues(
    cues: list[tuple[float, float, str]],
    groups: list[list[str]],
) -> list[list[tuple[float, float, str]]]:
    grouped: list[list[tuple[float, float, str]]] = []
    cursor = 0
    for lines in groups:
        grouped.append(list(cues[cursor : cursor + len(lines)]))
        cursor += len(lines)
    return grouped


def _job_dir_for(ep: Episode) -> Path:
    job_id = datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6]
    scratch = ep.workspace_root / "_scratch" if ep.workspace_root else None
    base = scratch if scratch is not None and scratch.is_dir() else ROOT / "_temp"
    job_dir = base / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    if scratch is not None and scratch.is_dir():
        log(f"[JOB] ไฟล์ชั่วคราวอยู่ในคลังสื่อ | scratch {job_dir}")
    return job_dir


def render_episode(ep: Episode, *, no_whisper: bool, keep_temp: bool) -> Path:
    ensure_runtime()
    job_dir = _job_dir_for(ep)
    ep.output_path.parent.mkdir(parents=True, exist_ok=True)
    success = False
    try:
        highlight = hex_to_ass_bgr(ep.highlight_hex)
        log(
            f"[JOB] {ep.brand_code} {ep.display_name} | {ep.episode_code} | {ep.audio_mode} | "
            f"highlight {ep.highlight_hex} -> {highlight}"
        )
        if ep.title:
            log(f"[JOB] {ep.title}")
        if ep.workspace_root is not None:
            log(f"[JOB] workspace {ep.workspace_root}")
        will_sync = ep.audio_mode == "VOICEOVER" and ep.master_voiceover is not None and not no_whisper
        prepared = prepare_voice(ep, job_dir, skip_master_plan=will_sync)
        synced_cues: list[tuple[float, float, str]] | None = None
        if will_sync and prepared.raw_path is not None:
            voice_duration = probe_duration(prepared.raw_path)
            groups = scene_line_groups(ep)
            flat = [line for group in groups for line in group]
            if flat:
                words, audio_pcm = transcribe(prepared.raw_path, ep, flat)
                if words:
                    durations, flat_cues, _matched = align_scene_cards(
                        groups,
                        words,
                        voice_duration,
                        audio_pcm,
                    )
                    locks = [scene.duration_sec for scene in ep.scenes]
                    if any(lock is not None and lock > 0 for lock in locks):
                        fixed: list[float | None] = [
                            None if lock is None or lock <= 0 else float(lock) for lock in locks
                        ]
                        free = [index for index, item in enumerate(fixed) if item is None]
                        remain = voice_duration - sum(item for item in fixed if item is not None)
                        if free:
                            weight = [max(durations[index], 0.001) for index in free]
                            weight_sum = sum(weight)
                            pieces = [
                                remain * item / weight_sum for item in weight
                            ] if weight_sum and remain > 0 else [max(remain, 0.4) / len(free)] * len(free)
                            for index, piece in zip(free, pieces):
                                fixed[index] = max(0.4, piece)
                        durations = [float(item or 0.4) for item in fixed]
                        durations[free[-1]] += voice_duration - sum(durations)
                    prepared.durations = durations
                    prepared.notes.append(
                        "จุดตัดฉากอิงตัวอักษรที่ตรงกับเสียงพูด | Scene cuts follow matched speech"
                    )
                    synced_cues = flat_cues
                    log("[WHISPER] ล็อกจุดตัดฉากตามเวลาพูดแล้ว จะไม่ถอดเสียงซ้ำ | scene cuts follow speech")
                else:
                    log("[WARN] Whisper ไม่ได้คำ จะแบ่งฉากจากบท | Whisper returned no words; scene lengths follow the script")
            if not prepared.durations:
                durations, plan_notes = plan_scene_durations(
                    [scene.duration_sec for scene in ep.scenes],
                    [scene.script_text for scene in ep.scenes],
                    voice_duration,
                    "VOICEOVER",
                    [scene.weight for scene in ep.scenes],
                )
                prepared.durations = durations
                prepared.notes.extend(plan_notes)
        for note in prepared.notes:
            log("[NOTE] " + note)
        if not prepared.durations:
            raise PipelineError("ยังไม่มีความยาวฉาก | Scene durations were not planned")
        tail_hold = max(ep.tail_hold_sec, 1.8) if ep.outro_badge_text.strip() else ep.tail_hold_sec
        if tail_hold > ep.tail_hold_sec + 1e-6:
            log(
                f"[TIME] ขยาย hold ท้ายเป็น {tail_hold:.2f}s สำหรับป้ายปิด | "
                f"outro tail hold raised to {tail_hold:.2f}s"
            )
        timeline = build_timeline(
            prepared.durations,
            fps=ep.fps,
            xfade_sec=ep.xfade_sec,
            tail_sec=tail_hold,
        )
        for index, duration in enumerate(prepared.durations):
            log(
                f"[TIME] ฉาก {index + 1} {duration:.2f}s เริ่ม {timeline.target_start(index):.2f}s | "
                f"scene {index + 1}"
            )
        log(
            f"[TIME] ภาพรวม {timeline.output_seconds():.2f}s รวม hold ท้าย {tail_hold:.2f}s | "
            f"output {timeline.output_seconds():.2f}s"
        )
        if timeline.output_seconds() > 90:
            log("[WARN] คลิปยาวกว่า 90 วินาที การเรนเดอร์บน CPU อาจใช้เวลานาน | render may take several minutes")

        voice_bed: Path | None = None
        if prepared.raw_path is not None:
            voice_bed = job_dir / "voice_bed.wav"
            fit_duration(prepared.raw_path, voice_bed, timeline.voice_bed())
        clip_beds = extract_clip_beds(ep, timeline, job_dir)
        speech = mix_speech(voice_bed, clip_beds, timeline.voice_bed(), job_dir / "speech.wav")
        render_final_audio(speech, ep, timeline.output_seconds(), tail_hold, job_dir / "final_audio.wav")

        scene_files: list[Path] = []
        for index, scene in enumerate(ep.scenes):
            dest = job_dir / f"scene_{index + 1:02d}.mp4"
            render_scene(ep, scene, index, timeline, dest)
            scene_files.append(dest)
        log("[VIDEO] ต่อฉากด้วย xfade | joining scenes")
        concat_scenes(scene_files, timeline, job_dir / "silent.mp4")

        lines = collect_lines(ep)
        if synced_cues is not None:
            cues = synced_cues
        elif ep.audio_mode == "VOICEOVER" and not no_whisper and voice_bed is not None and lines:
            words, audio_pcm = transcribe(voice_bed, ep, lines)
            if words:
                _durations, cues, _matched = align_scene_cards(
                    scene_line_groups(ep),
                    words,
                    timeline.voice_bed(),
                    audio_pcm,
                )
            else:
                log("[WARN] Whisper ไม่ได้คำ จะจับเวลาจากสคริปต์ | Whisper returned no words, using script timing")
                cues = cues_without_whisper(ep, lines, timeline)
        else:
            if no_whisper and ep.audio_mode == "VOICEOVER":
                log("[NOTE] --no-whisper จับเวลาซับตามฉาก | caption timing follows the scene plan")
            elif ep.audio_mode == "BGM_ONLY":
                log("[NOTE] BGM_ONLY จับเวลาซับจาก duration_sec | captions follow duration_sec")
            cues = cues_without_whisper(ep, lines, timeline)
        cues = normalize_cues(cues, timeline.voice_bed(), tail_hold)
        write_ass(job_dir / "subs.ass", ep, cues, timeline.output_seconds(), timeline.voice_bed())
        log("[BURN] ฝังซับและเสียงด้วยพาธสัมพัทธ์ | burning subtitles from a relative path")
        burn(job_dir, ep, timeline.output_seconds())
        if not ep.output_path.is_file():
            raise PipelineError("เรนเดอร์เสร็จแต่ไม่พบไฟล์ผลลัพธ์ | Render finished but the output file is missing")
        if not _has_stream(ep.output_path, "audio") or not _has_stream(ep.output_path, "video"):
            raise PipelineError("ไฟล์ผลลัพธ์ไม่ครบภาพหรือเสียง | Output is missing video or audio")
        got = probe_duration(ep.output_path)
        size = ep.output_path.stat().st_size
        log(f"[OK] {ep.output_path} ({got:.2f}s, {size} bytes)")
        success = True
        return ep.output_path
    finally:
        if success and not keep_temp:
            shutil.rmtree(job_dir, ignore_errors=True)
        elif not success:
            log(f"[KEEP] เก็บไฟล์ชั่วคราวไว้ตรวจ | Temp kept for debugging: {job_dir}")


def _ignored_keys(data: dict[str, Any], known: set[str]) -> list[str]:
    return sorted(key for key in data if not key.startswith("_") and key not in known)


def _as_bool(data: dict[str, Any], key: str, default: bool) -> bool:
    if key not in data or data[key] is None:
        return default
    value = data[key]
    if isinstance(value, bool):
        return value
    raise PipelineError(f"คีย์ {key} ต้องเป็น true/false | {key} must be true or false")


def _as_float(data: dict[str, Any], key: str, default: float) -> float:
    if key not in data or data[key] is None:
        return default
    value = data[key]
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise PipelineError(f"คีย์ {key} ต้องเป็นตัวเลข | {key} must be a number")
    return float(value)


def _as_int(data: dict[str, Any], key: str, default: int) -> int:
    if key not in data or data[key] is None:
        return default
    value = data[key]
    if isinstance(value, bool):
        raise PipelineError(f"คีย์ {key} ต้องเป็นจำนวนเต็ม | {key} must be an integer")
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    raise PipelineError(f"คีย์ {key} ต้องเป็นจำนวนเต็ม | {key} must be an integer")


def _optional_float(value: object, key: str) -> float | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise PipelineError(f"คีย์ {key} ต้องเป็นตัวเลขหรือ null | {key} must be a number or null")
    return float(value)


def _resolve_path(base: Path, value: object) -> Path | None:
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip():
        return None
    raw = Path(value.strip())
    if raw.is_absolute():
        return raw
    return (base / raw).resolve()


IMAGE_CANDIDATE_EXTS = (".jpg", ".jpeg", ".png", ".webp")
VIDEO_CANDIDATE_EXTS = (".mp4", ".mov", ".webm", ".mkv")
AUDIO_CANDIDATE_EXTS = (".webm", ".aac", ".m4a", ".mp3", ".wav", ".ogg")


def resolve_visual_file(requested: Path, scene_no: int) -> tuple[Path, str | None]:
    if requested.is_file():
        return requested, None
    stem = requested.stem.lower()
    is_video_req = requested.suffix.lower() in VIDEO_CANDIDATE_EXTS or stem.startswith(("vdo", "video", "clip"))
    allowed_exts = VIDEO_CANDIDATE_EXTS if is_video_req else IMAGE_CANDIDATE_EXTS
    parent = requested.parent
    if not parent.is_dir():
        return requested, None
    by_lower = {path.name.lower(): path for path in parent.iterdir() if path.is_file()}
    named = by_lower.get(requested.name.lower())
    if named is not None:
        return named, None
    for alt_ext in allowed_exts:
        found = by_lower.get(f"{requested.stem}{alt_ext}".lower())
        if found is not None:
            return found, f"ฉาก {scene_no}: ใช้ไฟล์นามสกุล {found.name} แทน {requested.name}"
    digits = re.findall(r"\d+", requested.stem)
    target = int(digits[-1]) if digits else scene_no
    ranked: list[tuple[int, str, Path]] = []
    for path in parent.iterdir():
        if not path.is_file() or path.suffix.lower() not in allowed_exts:
            continue
        numbers = [int(item) for item in re.findall(r"\d+", path.stem)]
        if target not in numbers:
            continue
        score = 0
        if numbers and numbers[-1] == target:
            score += 10
        lowered = path.name.lower()
        if "scene" in lowered:
            score += 5
        if is_video_req and ("vdo" in lowered or "video" in lowered):
            score += 5
        if not path.stem.lower().startswith("ref"):
            score += 2
        if requested.suffix.lower() in {".jpg", ".jpeg"} and path.suffix.lower() in {".jpg", ".jpeg"}:
            score += 1
        ranked.append((score, lowered, path))
    if not ranked:
        return requested, None
    ranked.sort(key=lambda item: (-item[0], item[1]))
    found = ranked[0][2]
    return found, f"ฉาก {scene_no}: จับคู่ไฟล์ {found.name} แทน {requested.name}"


def resolve_audio_file(requested: Path | None) -> tuple[Path | None, str | None]:
    if requested is None or requested.is_file():
        return requested, None
    parent = requested.parent
    if not parent.is_dir():
        return requested, None
    by_lower = {path.name.lower(): path for path in parent.iterdir() if path.is_file()}
    for ext in AUDIO_CANDIDATE_EXTS:
        found = by_lower.get(f"{requested.stem}{ext}".lower())
        if found is not None:
            return found, f"ใช้ไฟล์เสียง {found.name} แทน {requested.name}"
    return requested, None


def _choice(value: str, key: str, allowed: set[str]) -> str:
    if value not in allowed:
        choices = ", ".join(sorted(allowed))
        raise PipelineError(f"ค่า {key} ไม่รู้จัก '{value}' | Unknown {key} '{value}'. Use: {choices}")
    return value


EPISODE_KEYS = {
    "brand_code",
    "episode_code",
    "title",
    "hook_title",
    "outro_badge_text",
    "audio_mode",
    "master_voiceover_path",
    "trim_silence",
    "atempo",
    "bgm_path",
    "bgm_volume",
    "xfade_sec",
    "tail_hold_sec",
    "fps",
    "width",
    "height",
    "font_name",
    "font_size",
    "margin_l",
    "margin_r",
    "margin_v",
    "hook_margin_v",
    "outro_margin_v",
    "highlight_color",
    "banner_bg",
    "banner_border",
    "banner_text_color",
    "outline_color",
    "logo_path",
    "whisper_model",
    "initial_prompt",
    "captions",
    "output_path",
    "scenes",
    "workspace_root",
    "hook_duration_sec",
    "trim_internal_silence",
    "silence_min_duration",
    "silence_threshold_db",
    "keep_pause_sec",
    "voice_cleanup",
}
SCENE_KEYS = {
    "visual_path",
    "script_text",
    "duration_sec",
    "motion",
    "fit_mode",
    "keep_clip_audio",
    "clip_audio_volume",
    "short_clip_strategy",
    "voiceover_path",
    "captions",
    "weight",
}


def detect_workspace(config_path: Path, data: dict[str, Any]) -> Path | None:
    explicit = data.get("workspace_root")
    if isinstance(explicit, str) and explicit.strip():
        return Path(explicit.strip()).expanduser().resolve()
    env_root = os.environ.get("STV_MEDIA_ROOT", "").strip()
    if env_root:
        return Path(env_root).expanduser().resolve()
    resolved = config_path.resolve()
    episode_dir = resolved.parent
    projects_dir = episode_dir.parent
    brand_dir = projects_dir.parent
    if projects_dir.name == "projects" and brand_dir.name in BRAND_SLUGS:
        return brand_dir.parent
    if DEFAULT_MEDIA_ROOT.is_dir():
        return DEFAULT_MEDIA_ROOT
    return None


def brand_kit_dirs(workspace: Path | None, slug: str) -> list[Path]:
    if workspace is None:
        return []
    found: list[Path] = []
    for folder in (
        workspace / slug / "_brand_kit",
        workspace / slug / "projects" / "_brand_kit",
    ):
        if folder.is_dir():
            found.append(folder)
    return found


def resolve_optional_asset(
    base: Path,
    value: object,
    brand_kits: list[Path],
    auto_name: str | None = None,
) -> tuple[Path | None, bool]:
    """Return ``(path, disabled)``. ``disabled`` is set when the config says ``none``."""
    if isinstance(value, str) and value.strip().lower() == "none":
        return None, True
    if value is None or (isinstance(value, str) and not value.strip()):
        if auto_name:
            for brand_kit in brand_kits:
                automatic = brand_kit / auto_name
                if automatic.is_file():
                    return automatic.resolve(), False
        return None, False
    path = _resolve_path(base, value)
    if path is not None and path.is_file():
        return path, False
    if path is not None:
        for brand_kit in brand_kits:
            alternate = brand_kit / path.name
            if alternate.is_file():
                return alternate.resolve(), False
    return path, False


def init_workspace(path: Path) -> int:
    root = path.expanduser().resolve()
    created = [
        root / "_shared" / "fonts",
        root / "_scratch",
    ]
    for preset in BRAND_PRESETS.values():
        created.extend(
            [
                root / preset.slug / "_brand_kit",
                root / preset.slug / "projects",
                root / preset.slug / "exports",
            ]
        )
    for folder in created:
        folder.mkdir(parents=True, exist_ok=True)
    log(f"[OK] workspace {root}")
    log("  _shared/fonts/")
    log("  _scratch/")
    for preset in BRAND_PRESETS.values():
        log(f"  {preset.slug}/_brand_kit/")
        log(f"  {preset.slug}/projects/")
        log(f"  {preset.slug}/exports/")
    return 0


def episode_from_mapping(data: dict[str, Any], base_dir: Path, config_path: Path | None = None) -> tuple[Episode, list[str]]:
    if not isinstance(data, dict):
        raise PipelineError("คอนฟิกต้องเป็น object | Config root must be a JSON object")
    unknown = _ignored_keys(data, EPISODE_KEYS)
    notes: list[str] = []
    if unknown:
        notes.append("ข้ามคีย์ที่ไม่รู้จัก | Ignored unknown keys: " + ", ".join(unknown))
    requested_brand = str(data.get("brand_code") or "").strip().upper()
    brand_code = BRAND_ALIASES.get(requested_brand, requested_brand)
    if requested_brand in BRAND_ALIASES:
        notes.append(
            f"brand_code {requested_brand} ถูกปรับเป็น {brand_code} | legacy alias mapped to {brand_code}"
        )
    preset = BRAND_PRESETS.get(brand_code)
    if preset is None:
        known = ", ".join(BRAND_PRESETS)
        raise PipelineError(f"brand_code ไม่รู้จัก '{requested_brand}' | Unknown brand_code. Use: {known}")
    workspace = detect_workspace(config_path or base_dir / "config.json", data)
    brand_kits = brand_kit_dirs(workspace, preset.slug)
    audio_mode = str(data.get("audio_mode") or "").strip().upper()
    audio_mode = _choice(audio_mode, "audio_mode", {"VOICEOVER", "BGM_ONLY"})
    scenes_raw = data.get("scenes")
    if not isinstance(scenes_raw, list) or not scenes_raw:
        raise PipelineError("ต้องมี scenes อย่างน้อย 1 ฉาก | Config needs at least one scene")
    scenes: list[Scene] = []
    for index, item in enumerate(scenes_raw):
        if not isinstance(item, dict):
            raise PipelineError(f"ฉากที่ {index + 1} ต้องเป็น object | Scene {index + 1} must be an object")
        unknown = _ignored_keys(item, SCENE_KEYS)
        if unknown:
            notes.append(
                f"ฉาก {index + 1} ข้ามคีย์ | Scene {index + 1} ignored keys: {', '.join(unknown)}"
            )
        visual = _resolve_path(base_dir, item.get("visual_path"))
        if visual is None:
            raise PipelineError(
                f"ฉากที่ {index + 1} ต้องมี visual_path | Scene {index + 1} needs visual_path"
            )
        visual, visual_note = resolve_visual_file(visual, index + 1)
        if visual_note:
            notes.append(visual_note)
        voiceover, voice_note = resolve_audio_file(_resolve_path(base_dir, item.get("voiceover_path")))
        if voice_note:
            notes.append(f"ฉาก {index + 1}: {voice_note}")
        motion = _choice(str(item.get("motion") or "zoom_in"), "motion", {"zoom_in", "zoom_out", "pan_up", "pan_down", "static"})
        fit_mode = _choice(str(item.get("fit_mode") or "cover"), "fit_mode", {"cover", "contain"})
        strategy = _choice(
            str(item.get("short_clip_strategy") or "freeze_tail"),
            "short_clip_strategy",
            {"freeze_tail", "slow_stretch"},
        )
        scene_captions: list[str] | None = None
        script_text = str(item.get("script_text") or "")
        if "captions" in item and item.get("captions") is not None:
            raw_captions = item.get("captions")
            if not isinstance(raw_captions, list) or any(not isinstance(line, str) for line in raw_captions):
                raise PipelineError(
                    f"scenes[{index}].captions ต้องเป็นรายการข้อความ | scene captions must be a list of strings"
                )
            scene_captions = [line.strip() for line in raw_captions if line.strip()]
            if scene_captions:
                script_text = "\n".join(scene_captions)
        scene_weight = _optional_float(item.get("weight"), f"scenes[{index}].weight")
        if scene_weight is not None and scene_weight <= 0:
            raise PipelineError(f"scenes[{index}].weight ต้องมากกว่า 0 | scene weight must be > 0")
        scenes.append(
            Scene(
                visual_path=visual,
                script_text=script_text,
                duration_sec=_optional_float(item.get("duration_sec"), f"scenes[{index}].duration_sec"),
                motion=motion,
                fit_mode=fit_mode,
                keep_clip_audio=_as_bool(item, "keep_clip_audio", False),
                clip_audio_volume=_as_float(item, "clip_audio_volume", 0.35),
                short_clip_strategy=strategy,
                voiceover_path=voiceover,
                captions=scene_captions,
                weight=scene_weight,
            )
        )
    episode_code = str(data.get("episode_code") or "episode").strip() or "episode"
    safe_episode = re.sub(r"[^A-Za-z0-9._-]+", "_", episode_code).strip("._") or "episode"
    output = _resolve_path(base_dir, data.get("output_path"))
    if output is None and workspace is not None:
        exports = workspace / preset.slug / "exports"
        if exports.is_dir():
            output = exports / f"{safe_episode}_{preset.slug}_9x16.mp4"
    if output is None:
        output = ROOT / "output" / f"{safe_episode}_{preset.slug}_9x16.mp4"
    captions_raw = data.get("captions")
    captions: list[str] | None = None
    if captions_raw is not None:
        if not isinstance(captions_raw, list) or any(not isinstance(item, str) for item in captions_raw):
            raise PipelineError("captions ต้องเป็นรายการข้อความ | captions must be a list of strings")
        captions = list(captions_raw)
    font_name = str(data.get("font_name") or "Leelawadee UI").replace(",", " ").strip() or "Leelawadee UI"
    width = _as_int(data, "width", 1080)
    height = _as_int(data, "height", 1920)
    if width % 2 or height % 2 or width < 320 or height < 320:
        raise PipelineError("width/height ต้องเป็นเลขคู่และไม่ต่ำกว่า 320 | width and height must be even and >= 320")
    if abs((width / height) - (9 / 16)) > 0.02:
        notes.append("สัดส่วนไม่ใช่ 9:16 พอดี ยังเรนเดอร์ได้ | Aspect is not exactly 9:16; render will continue")
    fps = _as_int(data, "fps", 30)
    if fps < 24 or fps > 60:
        raise PipelineError("fps ต้องอยู่ระหว่าง 24 ถึง 60 | fps must be between 24 and 60")
    prompt = data.get("initial_prompt")
    if prompt is not None and not isinstance(prompt, str):
        raise PipelineError("initial_prompt ต้องเป็นข้อความ | initial_prompt must be a string")
    logo_path, logo_disabled = resolve_optional_asset(base_dir, data.get("logo_path"), brand_kits, "logo.png")
    bgm_path, bgm_disabled = resolve_optional_asset(base_dir, data.get("bgm_path"), brand_kits)
    if bgm_disabled:
        bgm_path = None
    hook_duration = _as_float(data, "hook_duration_sec", 3.8)
    if hook_duration <= 0 or hook_duration > 30:
        raise PipelineError("hook_duration_sec ต้องอยู่ระหว่าง 0 ถึง 30 | hook_duration_sec must be between 0 and 30")
    silence_min = _as_float(data, "silence_min_duration", 0.55)
    silence_db = _as_float(data, "silence_threshold_db", -38.0)
    keep_pause = _as_float(data, "keep_pause_sec", 0.25)
    if silence_min <= 0:
        raise PipelineError("silence_min_duration ต้องมากกว่า 0 | silence_min_duration must be > 0")
    if keep_pause < 0:
        raise PipelineError("keep_pause_sec ต้องไม่ติดลบ | keep_pause_sec must be >= 0")
    master_voiceover, master_note = resolve_audio_file(_resolve_path(base_dir, data.get("master_voiceover_path")))
    if master_note:
        notes.append(master_note)
    cleanup_raw = data.get("voice_cleanup")
    if cleanup_raw is None or str(cleanup_raw).strip() == "":
        voice_cleanup = "de_room" if audio_mode == "VOICEOVER" else "off"
    else:
        voice_cleanup = _choice(
            str(cleanup_raw).strip().lower(),
            "voice_cleanup",
            {"de_room", "strong_deroom", "off"},
        )
    episode = Episode(
        brand_code=brand_code,
        brand_slug=preset.slug,
        display_name=preset.display_name,
        workspace_root=workspace,
        episode_code=episode_code,
        title=str(data.get("title") or ""),
        hook_title=str(data.get("hook_title") or ""),
        outro_badge_text=str(data.get("outro_badge_text") or ""),
        audio_mode=audio_mode,
        scenes=scenes,
        master_voiceover=master_voiceover,
        trim_silence=_as_bool(data, "trim_silence", False),
        atempo=_as_float(data, "atempo", preset.default_atempo),
        bgm_path=bgm_path,
        bgm_volume=_as_float(data, "bgm_volume", 0.16),
        xfade_sec=_as_float(data, "xfade_sec", 0.3),
        tail_hold_sec=_as_float(data, "tail_hold_sec", preset.tail_hold_sec),
        fps=fps,
        width=width,
        height=height,
        font_name=font_name,
        font_size=_as_int(data, "font_size", 64),
        margin_l=_as_int(data, "margin_l", 76),
        margin_r=_as_int(data, "margin_r", 76),
        margin_v=_as_int(data, "margin_v", 370),
        hook_margin_v=_as_int(data, "hook_margin_v", 130),
        outro_margin_v=_as_int(data, "outro_margin_v", 560),
        hook_duration_sec=hook_duration,
        trim_internal_silence=_as_bool(data, "trim_internal_silence", False),
        silence_min_duration=silence_min,
        silence_threshold_db=silence_db,
        keep_pause_sec=keep_pause,
        logo_disabled=logo_disabled,
        highlight_hex=str(data.get("highlight_color") or preset.highlight),
        banner_bg_hex=str(data.get("banner_bg") or preset.banner_bg),
        banner_border_hex=str(data.get("banner_border") or preset.banner_border),
        banner_text_hex=str(data.get("banner_text_color") or preset.banner_text),
        outline_hex=str(data.get("outline_color") or preset.outline),
        logo_path=None if logo_disabled else logo_path,
        whisper_model=str(data.get("whisper_model") or "small").strip() or "small",
        initial_prompt=prompt if isinstance(prompt, str) and prompt.strip() else None,
        captions=captions,
        output_path=output,
        voice_cleanup=voice_cleanup,
    )
    if episode.bgm_volume < 0 or episode.bgm_volume > 1:
        raise PipelineError("bgm_volume ต้องอยู่ระหว่าง 0 ถึง 1 | bgm_volume must be between 0 and 1")
    if episode.xfade_sec < 0 or episode.xfade_sec > 2:
        raise PipelineError("xfade_sec ต้องอยู่ระหว่าง 0 ถึง 2 | xfade_sec must be between 0 and 2")
    if episode.tail_hold_sec < 0 or episode.tail_hold_sec > 8:
        raise PipelineError("tail_hold_sec ต้องอยู่ระหว่าง 0 ถึง 8 | tail_hold_sec must be between 0 and 8")
    if episode.atempo < 0.25 or episode.atempo > 4:
        raise PipelineError("atempo ต้องอยู่ระหว่าง 0.25 ถึง 4 | atempo must be between 0.25 and 4")
    for scene in episode.scenes:
        if scene.clip_audio_volume < 0 or scene.clip_audio_volume > 1:
            raise PipelineError(
                "clip_audio_volume ต้องอยู่ระหว่าง 0 ถึง 1 | clip_audio_volume must be between 0 and 1"
            )
    hex_to_ass_bgr(episode.highlight_hex)
    hex_to_ass_bgr(episode.banner_bg_hex)
    hex_to_ass_bgr(episode.banner_border_hex)
    hex_to_ass_bgr(episode.banner_text_hex)
    hex_to_ass_bgr(episode.outline_hex)
    return episode, notes


def load_episode(path: Path) -> tuple[Episode, list[str]]:
    config_path = path.expanduser().resolve()
    if not config_path.is_file():
        raise PipelineError(f"ไม่พบไฟล์คอนฟิก: {config_path} | Config file not found: {config_path}")
    try:
        data = json.loads(config_path.read_text(encoding="utf-8-sig"))
    except json.JSONDecodeError as exc:
        raise PipelineError(f"อ่าน JSON ไม่ได้: {exc} | Invalid JSON: {exc}") from exc
    return episode_from_mapping(data, config_path.parent, config_path)


def _load_font(size: int) -> Any:
    from PIL import ImageFont

    candidates = [
        Path(r"C:\Windows\Fonts\leelawui.ttf"),
        Path(r"C:\Windows\Fonts\tahoma.ttf"),
        Path(r"C:\Windows\Fonts\segoeui.ttf"),
    ]
    for candidate in candidates:
        if candidate.is_file():
            return ImageFont.truetype(str(candidate), size)
    return ImageFont.load_default()


def _make_still(path: Path, title: str, subtitle: str, background: tuple[int, int, int]) -> None:
    import random

    from PIL import Image, ImageDraw

    width, height = 2160, 3840
    image = Image.new("RGB", (width, height), background)
    draw = ImageDraw.Draw(image)
    rng = random.Random(title)
    for _ in range(90):
        x = rng.randint(30, width - 30)
        y = rng.randint(30, int(height * 0.72))
        radius = rng.randint(3, 8)
        draw.ellipse((x, y, x + radius, y + radius), fill=(230, 182, 85))
    draw.ellipse((730, 980, 1430, 1680), fill=(230, 182, 85))
    draw.rectangle((0, 2500, width, 2920), fill=(30, 41, 59))
    draw.text((160, 2560), title, font=_load_font(120), fill=(248, 250, 252))
    draw.text((160, 2740), subtitle, font=_load_font(72), fill=(230, 182, 85))
    image.save(path, "PNG")


def smoke_test(keep_temp: bool) -> int:
    ensure_runtime()
    try:
        import PIL  # noqa: F401
    except ImportError as exc:
        raise PipelineError(
            "โหมด smoke-test ต้องมี Pillow | smoke-test needs Pillow. "
            "pip install -r tools/media-worker/requirements.txt"
        ) from exc
    work = ROOT / "_temp" / "smoke_test"
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True)
    log(f"[SMOKE] สร้างฟุตเทจจำลอง | building synthetic footage in {work}")
    _make_still(work / "still_a.png", "ท้องฟ้ายามเย็น", "Owen108", (11, 18, 32))
    _make_still(work / "still_b.png", "อวกาศและดวงดาว", "Low Stimulation", (5, 8, 20))
    run_ffmpeg(
        [
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1080x1920:rate=30:duration=2",
            "-t",
            "2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-r",
            "30",
            "-an",
            str(work / "clip.mp4"),
        ]
    )
    run_ffmpeg(
        [
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=220:sample_rate=48000:duration=8.4",
            "-af",
            "volume=0.45,afade=t=in:d=0.1,afade=t=out:st=8.05:d=0.3",
            "-t",
            "8.4",
            "-c:a",
            "pcm_s16le",
            str(work / "voice.wav"),
        ]
    )
    run_ffmpeg(
        [
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=110:sample_rate=48000:duration=14",
            "-af",
            "volume=0.55",
            "-t",
            "14",
            "-c:a",
            "pcm_s16le",
            str(work / "bgm.wav"),
        ]
    )
    output = ROOT / "output" / "smoke_test_owen108_9x16.mp4"
    payload = {
        "brand_code": "OWEN108",
        "episode_code": "smoke-test",
        "title": "smoke test",
        "hook_title": "ทำไมตอนกลางคืน\nท้องฟ้าถึงมืด?",
        "outro_badge_text": "Owen108",
        "logo_path": "none",
        "audio_mode": "VOICEOVER",
        "master_voiceover_path": "voice.wav",
        "trim_silence": False,
        "bgm_path": "bgm.wav",
        "bgm_volume": 0.16,
        "xfade_sec": 0.3,
        "tail_hold_sec": 1.2,
        "output_path": str(output),
        "scenes": [
            {
                "visual_path": "still_a.png",
                "motion": "zoom_in",
                "duration_sec": 2.6,
                "script_text": "พี่โอเว่นชี้ให้ดู [ดวงอาทิตย์] ยามเย็น",
            },
            {
                "visual_path": "clip.mp4",
                "duration_sec": 3.2,
                "keep_clip_audio": False,
                "short_clip_strategy": "freeze_tail",
                "script_text": "แสงสีฟ้ากระจายผ่าน [การกระเจิงของแสง]",
            },
            {
                "visual_path": "still_b.png",
                "motion": "pan_up",
                "duration_sec": 2.6,
                "script_text": "พอฟ้ามืดเราจึงเห็น [อวกาศ] และ [ดวงดาว]",
            },
        ],
    }
    config_path = work / "config.json"
    config_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    episode, notes = load_episode(config_path)
    for note in notes:
        log("[NOTE] " + note)
    render_episode(episode, no_whisper=True, keep_temp=keep_temp)
    got = probe_duration(output)
    if abs(got - 10.2) > 0.35:
        raise PipelineError(
            f"ความยาว smoke test ได้ {got:.3f}s ไม่ใกล้ 10.2s | "
            f"Smoke-test duration {got:.3f}s is not close to 10.2s"
        )
    if output.stat().st_size < 20_000:
        raise PipelineError("ไฟล์ smoke test เล็กผิดปกติ | Smoke-test file is unexpectedly small")
    log(f"[OK] smoke test พร้อมเปิดดู | ready to preview: {output}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="auto_editor.py",
        description="Phase 37.1b local 9:16 auto editor | เครื่องตัดคลิปสั้นแนวตั้งบน Windows",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "examples:\n"
            "  python auto_editor.py --check-env\n"
            "  python auto_editor.py --init-workspace C:\\STV_MEDIA\n"
            "  python auto_editor.py --smoke-test\n"
            "  python auto_editor.py C:\\STV_MEDIA\\owen108\\projects\\001-SkyBrightDark\\config.json\n"
            "  python auto_editor.py episodes\\001-SkyBrightDark\\config.json --no-whisper --keep-temp\n"
        ),
    )
    parser.add_argument("config", nargs="?", help="path to episode config.json")
    parser.add_argument("--check-env", action="store_true", help="ตรวจ Python, FFmpeg, ฟิลเตอร์, Whisper และ GPU")
    parser.add_argument(
        "--init-workspace",
        nargs="?",
        const=str(DEFAULT_MEDIA_ROOT),
        default=None,
        metavar="PATH",
        help="สร้างคลังสื่อ 4 แบรนด์ (ค่าเริ่มต้น C:\\STV_MEDIA)",
    )
    parser.add_argument("--smoke-test", action="store_true", help="เรนเดอร์คลิปจำลอง 9:16 ของ Owen108")
    parser.add_argument("--no-whisper", action="store_true", help="จับเวลาซับจากสคริปต์หรือ weight โดยไม่ถอดเสียง")
    parser.add_argument("--keep-temp", action="store_true", help="เก็บโฟลเดอร์งานชั่วคราวไว้ตรวจ")
    return parser


def main(argv: list[str] | None = None) -> int:
    configure_stdio()
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.init_workspace is not None:
            if args.check_env or args.smoke_test or args.config or args.no_whisper or args.keep_temp:
                parser.error("ใช้ --init-workspace เดี่ยวๆ | Run --init-workspace on its own")
            return init_workspace(Path(args.init_workspace))
        if args.check_env:
            if args.smoke_test or args.config or args.no_whisper or args.keep_temp:
                parser.error("ใช้ --check-env เดี่ยวๆ | Run --check-env on its own")
            return check_env()
        if args.smoke_test:
            if args.config:
                parser.error("ใช้ --smoke-test เดี่ยวๆ | Run --smoke-test on its own")
            return smoke_test(keep_temp=args.keep_temp)
        if not args.config:
            parser.print_help()
            return 2
        episode, notes = load_episode(Path(args.config))
        for note in notes:
            log("[NOTE] " + note)
        render_episode(episode, no_whisper=args.no_whisper, keep_temp=args.keep_temp)
        return 0
    except PipelineError as exc:
        print(f"[FAIL] {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
