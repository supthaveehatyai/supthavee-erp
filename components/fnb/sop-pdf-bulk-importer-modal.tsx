"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { bulkAttachFnbInternalSopSlidesAction, stagePausedPrelaunchMenuFromSopAction, uploadFnbMenuAlbumPhotoAction } from "@/lib/actions/fnb-menus";
import { PhotoLightbox } from "@/components/fnb/photo-attachment-slot";
import type { FnbMenuRow, FnbPrepBaseRow } from "@/types/fnb";

type SlideDraft = {
  id: string;
  fileName: string;
  pageNo: number;
  previewUrl: string;
  blob: Blob;
  text: string;
  targetValue: string;
  caption: string;
  reason: string;
};

type PdfjsModule = {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument: (opts: Record<string, unknown>) => { promise: Promise<PdfDocument> };
};

type PdfDocument = {
  numPages: number;
  getPage: (pageNo: number) => Promise<PdfPage>;
};

type PdfPage = {
  getViewport: (opts: { scale: number }) => { width: number; height: number };
  render: (opts: { canvas: HTMLCanvasElement; canvasContext: CanvasRenderingContext2D; viewport: { width: number; height: number } }) => { promise: Promise<void> };
  getTextContent: () => Promise<{ items: unknown[] }>;
};

const PDFJS_SRC = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";
const PDFJS_WORKER = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";
const WORD_BREAK = "\u0001";

function foldMatchKey(value: string): string {
  let key = value.normalize("NFKC").toLowerCase();
  key = key.replace(/[\u0E48-\u0E4C]/g, "");
  key = key.replace(/\u0E4D\s*\u0E32/g, "ำ");
  const swaps: [string, string][] = [
    ["มัทฉะลาเตนูเทลลา", "มัทฉะนูเทลา"],
    ["นูเทลลา", "นูเทลา"],
    ["สตรอวเบอรรี", "สตอเบอรี"],
    ["สตรอเบอรรี", "สตอเบอรี"],
    ["สตอเบอรรี", "สตอเบอรี"],
    ["สตรอเบอรี", "สตอเบอรี"],
    ["สตอรอวเบอรี", "สตอเบอรี"],
    ["สตอรเบอรรี", "สตอเบอรี"],
    ["สตอรเบอรี", "สตอเบอรี"],
    ["บลูเบอรรี", "บลูเบอรี"],
    ["บูลเบอรรี", "บลูเบอรี"],
    ["สมูตตี", "สมูทตี"],
    ["ช็อค", "ช็อก"],
    ["ชอค", "ช็อก"],
    ["ชอก", "ช็อก"],
    ["มินต", "มิน"],
    ["โอวันติน", "โอวัลติน"],
    ["โอรีโอ", "โอริโอ"],
    ["เอสเพสโซ", "เอสเพรสโซ"],
    ["เอสเปรสโซ", "เอสเพรสโซ"],
    ["คาราเมลล", "คาราเมล"],
    ["บีสคอฟ", "บิสคอฟ"],
    ["บิทคอฟ", "บิสคอฟ"],
    ["บีทคอฟ", "บิสคอฟ"],
    ["บานอฟฟี", "บานอฟ"],
    ["บานอฟฟ", "บานอฟ"],
  ];
  for (const [from, to] of swaps) key = key.split(from).join(to);
  return key.replace(/[^ก-๙a-z0-9]/g, "");
}

function foldSkeletonKey(value: string): string {
  return foldMatchKey(value).replace(/ำ/g, "า").replace(/[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/g, "");
}

function collapseSpacedThai(line: string): string {
  let text = line.replace(/\u0000/g, "");
  text = text.replace(/ {2,}/g, WORD_BREAK);
  text = text.replace(/ /g, "");
  text = text.replace(new RegExp(WORD_BREAK, "g"), " ");
  return text.normalize("NFKC").trim();
}

function reconstructPdfLines(items: unknown[]): string[] {
  const rows: { str: string; x: number; y: number; fontSize: number }[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { str?: unknown; transform?: unknown; height?: unknown };
    const str = typeof rec.str === "string" ? rec.str : "";
    if (!str) continue;
    const transform = Array.isArray(rec.transform) ? rec.transform : [];
    const x = Number(transform[4]) || 0;
    const y = Number(transform[5]) || 0;
    const fontSize = Number(rec.height) || Math.abs(Number(transform[0]) || 12) || 12;
    rows.push({ str, x, y, fontSize });
  }
  rows.sort((left, right) => right.y - left.y || left.x - right.x);
  const lines: { y: number; parts: typeof rows }[] = [];
  for (const row of rows) {
    const current = lines[lines.length - 1];
    if (!current || Math.abs(row.y - current.y) > 3) lines.push({ y: row.y, parts: [row] });
    else current.parts.push(row);
  }
  return lines.flatMap((line) => {
    const parts = [...line.parts].sort((left, right) => left.x - right.x);
    const kept: typeof parts = [];
    for (const part of parts) {
      const duplicate = kept.slice(-4).some((prev) => prev.str === part.str && Math.abs(part.x - prev.x) <= Math.max(2.2, part.fontSize * 0.35));
      if (!duplicate) kept.push(part);
    }
    const segments: string[] = [];
    let built = "";
    let prevRight = 0;
    kept.forEach((part, index) => {
      if (index > 0) {
        const gap = part.x - prevRight;
        if (gap > part.fontSize * 3.2) {
          const flushed = collapseSpacedThai(built);
          if (flushed) segments.push(flushed);
          built = part.str;
          prevRight = part.x + Math.max(part.str.length, 1) * part.fontSize * 0.5;
          return;
        }
        if (gap > part.fontSize * 0.9) built += "  ";
        else if (gap > 0.4) built += " ";
      }
      built += part.str;
      prevRight = part.x + Math.max(part.str.length, 1) * part.fontSize * 0.5;
    });
    const flushed = collapseSpacedThai(built);
    if (flushed) segments.push(flushed);
    return segments;
  });
}

function isNearBlank(canvas: HTMLCanvasElement, extracted: string): boolean {
  const ctx = canvas.getContext("2d");
  if (!ctx || canvas.width < 1 || canvas.height < 1) return extracted.trim() === "";
  let pale = 0;
  for (let i = 0; i < 400; i += 1) {
    const x = Math.floor(((i * 37) % canvas.width));
    const y = Math.floor(((i * 53) % canvas.height));
    const pixel = ctx.getImageData(x, y, 1, 1).data;
    if ((pixel[0] ?? 0) > 248 && (pixel[1] ?? 0) > 248 && (pixel[2] ?? 0) > 248) pale += 1;
  }
  return pale / 400 > 0.99 && extracted.trim() === "";
}

function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) reject(new Error("แปลงสไลด์เป็น JPEG ไม่สำเร็จ"));
      else resolve(blob);
    }, "image/jpeg", 0.86);
  });
}

function paperBagOk(slideText: string, menuName: string): boolean {
  return slideText.includes("ถุงกระดาษ") === menuName.includes("ถุงกระดาษ");
}

const COMPOUND_MODIFIER_SKELS = ["บสคอฟ", "บานอฟ", "ครมชส", "วป", "เงาะ", "นเทล", "โตนด", "มะพราว", "ปโป", "โอรโอ", "โยเกรต", "นาผง", "ภเขาไฟ", "คาราเมล"];

function modifiersConsistent(title: string, menuName: string): boolean {
  const titleSkel = foldSkeletonKey(title);
  const menuSkel = foldSkeletonKey(menuName);
  return COMPOUND_MODIFIER_SKELS.every((mod) => titleSkel.includes(mod) === menuSkel.includes(mod));
}

function scoreMenu(candidateTitle: string, menu: FnbMenuRow, slideText: string): number {
  const titleKey = foldMatchKey(candidateTitle);
  if (!titleKey) return 0;
  const names = [menu.menu_name_th, ...(menu.pos_aliases ?? [])];
  let best = 0;
  for (const name of names) {
    if (!paperBagOk(slideText, name)) continue;
    const key = foldMatchKey(name);
    if (!key) continue;
    if (titleKey === key) best = Math.max(best, 1000 + key.length * 10);
    else if (key.length >= 4 && (titleKey.includes(key) || key.includes(titleKey)) && modifiersConsistent(candidateTitle, name)) {
      const matchedKeyLen = Math.min(titleKey.length, key.length);
      best = Math.max(best, 500 + matchedKeyLen * 10 - Math.abs(titleKey.length - matchedKeyLen) * 2);
    }
  }
  if (best === 0) {
    const titleSkel = foldSkeletonKey(candidateTitle);
    const titleSkelBase = titleSkel.replace(/(ปน|เยน|รอน)$/, "");
    for (const name of names) {
      if (!paperBagOk(slideText, name)) continue;
      const nameSkel = foldSkeletonKey(name);
      const nameSkelBase = nameSkel.replace(/(ปน|เยน|รอน)$/, "");
      if (titleSkel.length >= 4 && (titleSkel === nameSkel || (titleSkelBase.length >= 4 && titleSkelBase === nameSkelBase && modifiersConsistent(candidateTitle, name)))) {
        best = Math.max(best, 720 + nameSkel.length * 8);
      }
    }
  }
  if (best <= 0) return 0;
  if ((menu.temperature === "FRAPPE") === /ปั่น|ปน|สมูทตี้|สมูตตี้/.test(candidateTitle)) best += 25;
  if (menu.is_active) best += 3;
  return best;
}

function candidateTitles(lines: string[]): string[] {
  const cleaned = lines.map((line) => line
    .replace(/ชาทรตะโหมด/g, "")
    .replace(/คู่มือ(?:มาตรฐาน|วิธี)การท[ำา]เครื่?องดื่?ม/g, "")
    .replace(/\|\s*sop\b/gi, "")
    .replace(/\bsop\b/gi, "")
    .replace(/^วิธีการท[ำา]\s*/g, "")
    .replace(/^ขั้?นตอน(?:การท[ำา])?\s*/g, "")
    .trim()).filter(Boolean);
  const titles: string[] = [];
  const add = (value: string) => {
    const next = value.replace(/^ขั้นตอน/, "").trim();
    if (next && !titles.includes(next)) titles.push(next);
  };
  cleaned.forEach((line, index) => {
    if (/1\s*แก้ว|ขนาด\s*(?:16|22)\s*ออนซ์/.test(line)) {
      const prefix = line.split(/\/?1\s*แก้ว|ขนาด\s*(?:16|22)\s*ออนซ์/)[0]?.trim() || "";
      if (prefix) add(prefix);
      if (cleaned[index - 1]) add(cleaned[index - 1] || "");
      if (cleaned[index + 1]) add(cleaned[index + 1] || "");
    }
    if (line.startsWith("ขั้นตอน") || line.startsWith("ขันตอน")) add(line);
    const ingredient = /ml|กรัม|ช้อน|นาที|องศา|รอบ/.test(line);
    if (!ingredient && line.length >= 3 && line.length <= 65) add(line);
  });
  return titles;
}

function matchPrepBase(text: string, bases: FnbPrepBaseRow[]): string {
  const active = bases.filter((base) => base.is_active);
  const has = (code: string) => active.some((base) => base.base_code === code);
  const folded = foldMatchKey(text);
  const skel = foldSkeletonKey(text);
  if (has("SJ") && (folded.includes("ซอสสตอเบอรี") || (folded.includes("สตอเบอรีแชแข็ง") && folded.includes("1กิโล")) || folded.includes("กวนสตอเบอรี"))) return "BASE:SJ";
  if (has("PL") && (folded.includes("ตมไขมุก") || skel.includes("ตมไขมก") || (folded.includes("ไขมุก") && (folded.includes("ตะแกรง") || folded.includes("4ลิตร") || folded.includes("4000ml"))))) return "BASE:PL";
  if (has("CS") && (folded.includes("นำหวานสูตรชาทร") || folded.includes("เคียวนำตาล") || ((folded.includes("นำหวาน") || folded.includes("นำตาลทราย")) && (folded.includes("2800") || folded.includes("2กิโล") || folded.includes("2กก") || folded.includes("เก็บไดประมาณ7"))))) return "BASE:CS";
  if (has("MT") && folded.includes("ชานมไตหวัน") && !folded.includes("1แก้ว")) return "BASE:MT";
  if (has("BT") && (folded.includes("ชักชา") || folded.includes("ถุงกรอง") || folded.includes("สกัดชา") || folded.includes("เบสชาไทย"))) return "BASE:BT";
  if (has("CM") && (folded.includes("นมสดชาทร") || folded.includes("นมสดสูตรชาทร") || (folded.includes("นมขนหวาน") && folded.includes("นมขนจืด") && folded.includes("3000")))) return "BASE:CM";
  return "";
}

function classifySlide(input: {
  blank: boolean;
  text: string;
  menus: FnbMenuRow[];
  bases: FnbPrepBaseRow[];
  prevContinue: boolean;
  prevTarget: string;
}): { targetValue: string; caption: string; reason: string; continueFlag: boolean } {
  const continueFlag = input.text.includes("มีต่อหน้าถัดไป");
  const lower = input.text.toLowerCase();
  if (input.blank || lower.includes("standard operating procedure") || input.text.includes("จัดทำเพื่อใช้เป็นมาตรฐานเดียวกันทุกสาขา")) {
    return { targetValue: "SKIP", caption: "", reason: "หน้าปก / หน้าว่าง", continueFlag };
  }
  if (!/1\s*แก้ว|ขนาด\s*(?:16|22)\s*ออนซ์|ถุงกระดาษ/.test(input.text)) {
    const baseTarget = matchPrepBase(input.text, input.bases);
    if (baseTarget) {
      const code = baseTarget.slice(5);
      const base = input.bases.find((item) => item.base_code === code);
      const assigned = { targetValue: baseTarget, caption: `SOP วิธีต้มเบส · ${base?.base_name_th || code}`, reason: "จับคู่เบสเตรียมขาย", continueFlag };
      if (input.prevTarget && input.prevTarget !== "SKIP" && assigned.targetValue === input.prevTarget) {
        return { ...assigned, caption: assigned.caption.includes("(แผ่นต่อ)") ? assigned.caption : `${assigned.caption} (แผ่นต่อ)`, reason: "หน้าต่อจากสไลด์ก่อนหน้า" };
      }
      return assigned;
    }
  }
  const titles = candidateTitles(input.text.split("\n"));
  let bestMenu: FnbMenuRow | null = null;
  let bestScore = 0;
  let bestTitle = "";
  for (const title of titles) {
    for (const menu of input.menus) {
      const score = scoreMenu(title, menu, input.text);
      if (score > bestScore) {
        bestScore = score;
        bestMenu = menu;
        bestTitle = title;
      }
    }
  }
  let targetValue = "";
  let caption = "";
  let reason = "";
  if (bestMenu && bestScore >= 500) {
    targetValue = `MENU:${bestMenu.id}`;
    caption = `SOP วิธีชง · ${bestMenu.menu_name_th}`;
    reason = `จับคู่เมนูจาก “${bestTitle}”`;
  } else {
    const baseTarget = matchPrepBase(input.text, input.bases);
    if (baseTarget) {
      const code = baseTarget.slice(5);
      const base = input.bases.find((item) => item.base_code === code);
      targetValue = baseTarget;
      caption = `SOP วิธีต้มเบส · ${base?.base_name_th || code}`;
      reason = "จับคู่เบสเตรียมขาย";
    }
  }
  if (input.prevContinue && input.prevTarget && input.prevTarget !== "SKIP") {
    const same = targetValue === input.prevTarget;
    const noTitle = !targetValue;
    if (same || noTitle) {
      const prevCaption = input.prevTarget.startsWith("MENU:")
        ? `SOP วิธีชง · ${input.menus.find((menu) => `MENU:${menu.id}` === input.prevTarget)?.menu_name_th || ""}`.trim()
        : `SOP วิธีต้มเบส · ${input.bases.find((base) => `BASE:${base.base_code}` === input.prevTarget)?.base_name_th || ""}`.trim();
      return { targetValue: input.prevTarget, caption: `${prevCaption} (แผ่นต่อ)`, reason: "หน้าต่อจากสไลด์ก่อนหน้า", continueFlag };
    }
  }
  if (!targetValue) return { targetValue: "SKIP", caption: "", reason: "ยังจับคู่ไม่ได้", continueFlag };
  if (targetValue !== "SKIP" && input.prevTarget && targetValue === input.prevTarget && !caption.includes("(แผ่นต่อ)")) {
    caption = `${caption} (แผ่นต่อ)`;
    reason = "หน้าต่อจากสไลด์ก่อนหน้า";
  }
  return { targetValue, caption, reason, continueFlag };
}

async function loadPdfjs(): Promise<PdfjsModule> {
  const dynamicImport = new Function("u", "return import(u)") as (url: string) => Promise<Record<string, unknown>>;
  const pdfjs = await dynamicImport(PDFJS_SRC) as unknown as PdfjsModule;
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  return pdfjs;
}

async function renderImageFile(file: File): Promise<{ blob: Blob; previewUrl: string; text: string; blank: boolean }> {
  const bitmap = await createImageBitmap(file);
  const maxEdge = Math.max(bitmap.width, bitmap.height);
  const scale = maxEdge > 1600 ? 1600 / maxEdge : 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("สร้างภาพสไลด์ไม่สำเร็จ");
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await canvasToJpeg(canvas);
  return { blob, previewUrl: URL.createObjectURL(blob), text: "", blank: isNearBlank(canvas, "") };
}

export function SopPdfBulkImporterModal(props: {
  brand: "LUCKY_CUP" | "CHATORN";
  menus: FnbMenuRow[];
  bases: FnbPrepBaseRow[];
  isSuperAdmin: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [slides, setSlides] = useState<SlideDraft[]>([]);
  const [filter, setFilter] = useState<"ALL" | "UNMATCHED" | "MATCHED">("ALL");
  const [mode, setMode] = useState<"REPLACE_INTERNAL_SOP" | "APPEND_DEDUP">("REPLACE_INTERNAL_SOP");
  const [shareSiblings, setShareSiblings] = useState(true);
  const [targetQuery, setTargetQuery] = useState("");
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [stagedMenus, setStagedMenus] = useState<FnbMenuRow[]>([]);
  const [stagingSlideId, setStagingSlideId] = useState<string | null>(null);
  const [stageName, setStageName] = useState("");
  const [stageSize, setStageSize] = useState<"R" | "L" | "16A" | "SINGLE">("L");
  const [stageTemp, setStageTemp] = useState<"ICE" | "HOT" | "FRAPPE" | "READY">("ICE");
  const [stagingBusy, setStagingBusy] = useState(false);
  const allMenus = useMemo(() => [...props.menus, ...stagedMenus], [props.menus, stagedMenus]);
  const assignedCount = slides.filter((slide) => slide.targetValue && slide.targetValue !== "SKIP").length;
  const matchedMenus = slides.filter((slide) => slide.targetValue.startsWith("MENU:")).length;
  const matchedBases = slides.filter((slide) => slide.targetValue.startsWith("BASE:")).length;
  const skipped = slides.length - assignedCount;
  const visibleSlides = slides.filter((slide) => {
    if (filter === "UNMATCHED") return !slide.targetValue || slide.targetValue === "SKIP";
    if (filter === "MATCHED") return Boolean(slide.targetValue) && slide.targetValue !== "SKIP";
    return true;
  });
  const menuNeedle = targetQuery.trim().toLowerCase();
  const activeMenus = allMenus.filter((menu) => menu.is_active && (!menuNeedle || `${menu.menu_name_th} ${menu.menu_code} ${(menu.pos_aliases ?? []).join(" ")}`.toLowerCase().includes(menuNeedle)));
  const pausedMenus = allMenus.filter((menu) => !menu.is_active && (!menuNeedle || `${menu.menu_name_th} ${menu.menu_code} ${(menu.pos_aliases ?? []).join(" ")}`.toLowerCase().includes(menuNeedle)));
  const activeBases = props.bases.filter((base) => base.is_active && (!menuNeedle || `${base.base_code} ${base.base_name_th}`.toLowerCase().includes(menuNeedle)));

  const summary = useMemo(() => ({ total: slides.length, matchedMenus, matchedBases, skipped }), [slides.length, matchedMenus, matchedBases, skipped]);

  if (!props.isSuperAdmin) return null;

  async function processFiles(fileList: File[]) {
    const files = [...fileList].sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: "base" }));
    setBusy(true);
    setProgress("กำลังอ่านไฟล์สไลด์...");
    const next: SlideDraft[] = [];
    let prevContinue = false;
    let prevTarget = "";
    try {
      let pdfjs: PdfjsModule | null = null;
      for (const file of files) {
        if (file.type.startsWith("image/")) {
          const rendered = await renderImageFile(file);
          const classified = classifySlide({ blank: rendered.blank, text: rendered.text, menus: allMenus, bases: props.bases, prevContinue, prevTarget });
          next.push({
            id: `${file.name}-1-${next.length}`,
            fileName: file.name,
            pageNo: 1,
            previewUrl: rendered.previewUrl,
            blob: rendered.blob,
            text: rendered.text,
            targetValue: classified.targetValue,
            caption: classified.caption,
            reason: classified.reason,
          });
          prevContinue = classified.continueFlag;
          prevTarget = classified.targetValue;
          continue;
        }
        if (!pdfjs) pdfjs = await loadPdfjs();
        const data = new Uint8Array(await file.arrayBuffer());
        const pdf = await pdfjs.getDocument({
          data,
          cMapUrl: "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/cmaps/",
          cMapPacked: true,
          standardFontDataUrl: "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/standard_fonts/",
        }).promise;
        for (let pageNo = 1; pageNo <= pdf.numPages; pageNo += 1) {
          setProgress(`กำลังอ่าน ${file.name} หน้า ${pageNo}/${pdf.numPages}`);
          const page = await pdf.getPage(pageNo);
          const baseViewport = page.getViewport({ scale: 1 });
          const scale = 1600 / Math.max(baseViewport.width, baseViewport.height);
          const viewport = page.getViewport({ scale });
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(viewport.width));
          canvas.height = Math.max(1, Math.round(viewport.height));
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("สร้างภาพสไลด์ไม่สำเร็จ");
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvas, canvasContext: ctx, viewport }).promise;
          const textContent = await page.getTextContent();
          const lines = reconstructPdfLines(textContent.items);
          const extracted = lines.join("\n");
          const blank = isNearBlank(canvas, extracted);
          const blob = await canvasToJpeg(canvas);
          const classified = classifySlide({ blank, text: extracted, menus: allMenus, bases: props.bases, prevContinue, prevTarget });
          next.push({
            id: `${file.name}-${pageNo}-${next.length}`,
            fileName: file.name,
            pageNo,
            previewUrl: URL.createObjectURL(blob),
            blob,
            text: extracted,
            targetValue: classified.targetValue,
            caption: classified.caption,
            reason: classified.reason,
          });
          prevContinue = classified.continueFlag;
          prevTarget = classified.targetValue;
        }
      }
      setSlides((current) => {
        current.forEach((slide) => URL.revokeObjectURL(slide.previewUrl));
        return next;
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "อ่านไฟล์สไลด์ไม่สำเร็จ");
    } finally {
      setBusy(false);
      setProgress("");
    }
  }

  async function uploadAssigned() {
    const assigned = slides.filter((slide) => slide.targetValue && slide.targetValue !== "SKIP");
    if (assigned.length === 0) {
      toast.error("ยังไม่มีสไลด์ที่ผูกเมนูหรือเบส");
      return;
    }
    setBusy(true);
    try {
      const uploaded: { slide: SlideDraft; url: string }[] = [];
      for (let index = 0; index < assigned.length; index += 2) {
        const batch = assigned.slice(index, index + 2);
        setProgress(`กำลังอัปโหลดรูปสไลด์ ${Math.min(index + batch.length, assigned.length)} / ${assigned.length}...`);
        const results = await Promise.all(batch.map(async (slide) => {
          const targetKind = slide.targetValue.startsWith("BASE:") ? "PREP_BASE" : "MENU";
          const targetCode = slide.targetValue.startsWith("BASE:")
            ? slide.targetValue.slice(5)
            : (allMenus.find((menu) => menu.id === slide.targetValue.slice(5))?.menu_code || slide.targetValue.slice(5));
          const body = new FormData();
          body.set("file", new File([slide.blob], `${targetCode}-${slide.pageNo}.jpg`, { type: "image/jpeg" }));
          body.set("brandCode", props.brand);
          body.set("folderKind", targetKind === "PREP_BASE" ? "base" : "sop");
          body.set("codeKey", targetCode);
          const saved = await uploadFnbMenuAlbumPhotoAction(body);
          if (saved.error || !saved.data.url) throw new Error(saved.error || "อัปโหลดสไลด์ไม่สำเร็จ");
          return { slide, url: saved.data.url };
        }));
        uploaded.push(...results);
      }
      const grouped = new Map<string, { targetKind: "MENU" | "PREP_BASE"; targetId: string; imageUrls: string[]; captions: string[] }>();
      for (const item of uploaded) {
        const targetKind = item.slide.targetValue.startsWith("BASE:") ? "PREP_BASE" as const : "MENU" as const;
        const targetId = item.slide.targetValue.startsWith("BASE:") ? item.slide.targetValue.slice(5) : item.slide.targetValue.slice(5);
        const key = `${targetKind}|${targetId}`;
        const current = grouped.get(key) ?? { targetKind, targetId, imageUrls: [], captions: [] };
        current.imageUrls.push(item.url);
        current.captions.push(item.slide.caption);
        grouped.set(key, current);
      }
      const saved = await bulkAttachFnbInternalSopSlidesAction({
        brandCode: props.brand,
        mode,
        shareToUnmatchedSiblings: shareSiblings,
        assignments: [...grouped.values()],
      });
      if (saved.error || !saved.data.ok) throw new Error(saved.error || "ผูกสไลด์ SOP ไม่สำเร็จ");
      toast.success(`ผูกสไลด์แล้ว เมนู ${saved.data.updatedMenus} รายการ · เบส ${saved.data.updatedBases} รายการ`);
      setOpen(false);
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "อัปโหลดสไลด์ไม่สำเร็จ");
    } finally {
      setBusy(false);
      setProgress("");
    }
  }

  async function confirmStagePausedMenu(slide: SlideDraft) {
    setStagingBusy(true);
    try {
      const saved = await stagePausedPrelaunchMenuFromSopAction({
        brandCode: props.brand,
        menuNameTh: stageName,
        cupSize: stageSize,
        temperature: stageTemp,
      });
      if (saved.error || !saved.data.ok || !saved.data.menu) throw new Error(saved.error || "พักเก็บเมนูเตรียมเปิดขายไม่สำเร็จ");
      const menu = saved.data.menu;
      setStagedMenus((current) => current.some((item) => item.id === menu.id) ? current : [...current, menu]);
      const currentTitle = foldMatchKey(candidateTitles(slide.text.split("\n"))[0] || "");
      setSlides((current) => {
        const index = current.findIndex((item) => item.id === slide.id);
        return current.map((item, itemIndex) => {
          if (item.id === slide.id) {
            return { ...item, targetValue: `MENU:${menu.id}`, caption: `SOP วิธีชง · ${menu.menu_name_th}`, reason: "พักเก็บเมนูเตรียมเปิดขาย" };
          }
          if (index >= 0 && itemIndex === index + 1 && (!item.targetValue || item.targetValue === "SKIP")) {
            const nextTitle = foldMatchKey(candidateTitles(item.text.split("\n"))[0] || "");
            const sameTitle = Boolean(currentTitle) && currentTitle === nextTitle;
            const continuation = item.text.includes("มีต่อหน้าถัดไป") || slide.text.includes("มีต่อหน้าถัดไป");
            if (sameTitle || continuation) {
              return { ...item, targetValue: `MENU:${menu.id}`, caption: `SOP วิธีชง · ${menu.menu_name_th} (แผ่นต่อ)`, reason: "หน้าต่อจากสไลด์ก่อนหน้า" };
            }
          }
          return item;
        });
      });
      setStagingSlideId(null);
      toast.success(`พักเก็บเมนู ${menu.menu_name_th} และผูกสไลด์หน้านี้แล้ว`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "พักเก็บเมนูเตรียมเปิดขายไม่สำเร็จ");
    } finally {
      setStagingBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="rounded-full border border-slate-900 bg-white px-3 py-2 text-sm" onClick={() => setOpen(true)}>[ 📑 นำเข้าสไลด์วิธีชง PDF ]</button>
      {open ? (
        <div className="fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto bg-black/50 p-3">
          <div className="my-4 w-full max-w-5xl space-y-3 rounded-2xl bg-white p-4 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-lg font-bold">นำเข้าสไลด์วิธีชง PDF</p>
                <p className="text-xs text-slate-500">เลือกไฟล์ PDF หรือรูป แล้วตรวจการจับคู่ก่อนอัปโหลด</p>
              </div>
              <button type="button" className="rounded-full border px-3 py-1 text-sm" onClick={() => setOpen(false)}>ปิด</button>
            </div>
            <label
              className="block rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-sm"
              onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
              onDrop={(event) => {
                event.preventDefault();
                event.stopPropagation();
                const files = [...event.dataTransfer.files];
                if (files.length > 0) void processFiles(files);
              }}
            >
              วางไฟล์ PDF / รูปที่นี่ หรือเลือกไฟล์
              <input
                className="mt-2 block w-full text-sm"
                type="file"
                accept="application/pdf,image/*"
                multiple
                disabled={busy}
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])];
                  event.target.value = "";
                  if (files.length > 0) void processFiles(files);
                }}
              />
            </label>
            {progress ? <p className="text-sm font-semibold text-slate-700">{progress}</p> : null}
            <div className="flex flex-wrap gap-2 text-xs">
              <span className="rounded-full bg-slate-100 px-3 py-1">สไลด์ทั้งหมด {summary.total}</span>
              <span className="rounded-full bg-emerald-50 px-3 py-1">ผูกเมนูแล้ว {summary.matchedMenus}</span>
              <span className="rounded-full bg-sky-50 px-3 py-1">ผูกเบสแล้ว {summary.matchedBases}</span>
              <span className="rounded-full bg-amber-50 px-3 py-1">ข้าม/ยังไม่ผูก {summary.skipped}</span>
              <button type="button" className={`rounded-full px-3 py-1 ${filter === "ALL" ? "bg-slate-900 text-white" : "border"}`} onClick={() => setFilter("ALL")}>ทั้งหมด</button>
              <button type="button" className={`rounded-full px-3 py-1 ${filter === "UNMATCHED" ? "bg-slate-900 text-white" : "border"}`} onClick={() => setFilter("UNMATCHED")}>ยังไม่ผูก</button>
              <button type="button" className={`rounded-full px-3 py-1 ${filter === "MATCHED" ? "bg-slate-900 text-white" : "border"}`} onClick={() => setFilter("MATCHED")}>ผูกแล้ว</button>
            </div>
            <div className="grid gap-2 md:grid-cols-2">
              <select className="h-10 rounded-md border px-2 text-sm" value={mode} onChange={(event) => setMode(event.target.value === "APPEND_DEDUP" ? "APPEND_DEDUP" : "REPLACE_INTERNAL_SOP")}>
                <option value="REPLACE_INTERNAL_SOP">เขียนทับเฉพาะรูป SOP เดิม (แนะนำ · ไม่สร้างรูปซ้ำ)</option>
                <option value="APPEND_DEDUP">ต่อท้ายรูป SOP เดิม</option>
              </select>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={shareSiblings} onChange={(event) => setShareSiblings(event.target.checked)} />
                ☑️ แชร์สไลด์ให้เมนูคู่พี่น้อง (เย็น/ปั่น) ที่ไม่มีสไลด์แยกอัตโนมัติ
              </label>
            </div>
            <input className="h-10 w-full rounded-md border px-3 text-sm" value={targetQuery} placeholder="กรองชื่อเมนูในรายการจับคู่" onChange={(event) => setTargetQuery(event.target.value)} />
            <div className="max-h-[52vh] space-y-2 overflow-y-auto">
              {visibleSlides.map((slide) => (
                <article key={slide.id} className="grid gap-2 rounded-xl border p-2 md:grid-cols-[6.5rem_minmax(0,1fr)]">
                  <button type="button" onClick={() => setLightbox(slide.previewUrl)}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={slide.previewUrl} alt={slide.caption || slide.fileName} className="h-16 w-24 rounded border object-contain bg-slate-50" />
                  </button>
                  <div className="space-y-1">
                    <p className="text-xs font-semibold">{slide.fileName} · หน้า {slide.pageNo}</p>
                    <p className="line-clamp-2 text-xs text-slate-500">{slide.text || slide.reason}</p>
                    <select
                      className="h-9 w-full rounded-md border px-2 text-sm"
                      value={slide.targetValue || "SKIP"}
                      onChange={(event) => setSlides((current) => current.map((item) => item.id === slide.id ? { ...item, targetValue: event.target.value } : item))}
                    >
                      <optgroup label="⏭️ ข้าม"><option value="SKIP">ข้ามหน้านี้</option></optgroup>
                      <optgroup label="🫖 เบสเตรียมขาย">
                        {activeBases.map((base) => <option key={base.base_code} value={`BASE:${base.base_code}`}>{base.base_code} · {base.base_name_th}</option>)}
                        {slide.targetValue.startsWith("BASE:") && !activeBases.some((base) => `BASE:${base.base_code}` === slide.targetValue) ? (
                          <option value={slide.targetValue}>{slide.targetValue.slice(5)} · ค่าที่จับคู่ไว้</option>
                        ) : null}
                      </optgroup>
                      <optgroup label="🍹 เมนูเปิดขาย">
                        {activeMenus.map((menu) => <option key={menu.id} value={`MENU:${menu.id}`}>{menu.menu_name_th} · {menu.temperature} · {menu.cup_size}</option>)}
                        {slide.targetValue.startsWith("MENU:") && !activeMenus.some((menu) => `MENU:${menu.id}` === slide.targetValue) && !pausedMenus.some((menu) => `MENU:${menu.id}` === slide.targetValue) ? (
                          <option value={slide.targetValue}>{allMenus.find((menu) => `MENU:${menu.id}` === slide.targetValue)?.menu_name_th || slide.targetValue} · ค่าที่จับคู่ไว้</option>
                        ) : null}
                      </optgroup>
                      <optgroup label="⏸️ เมนูพักขาย / ในเล่ม">
                        {pausedMenus.map((menu) => <option key={menu.id} value={`MENU:${menu.id}`}>{menu.menu_name_th} · {menu.temperature} · {menu.cup_size}</option>)}
                      </optgroup>
                    </select>
                    <input
                      className="h-9 w-full rounded-md border px-2 text-sm"
                      value={slide.caption}
                      placeholder="คำบรรยายสไลด์"
                      onChange={(event) => setSlides((current) => current.map((item) => item.id === slide.id ? { ...item, caption: event.target.value } : item))}
                    />
                    {(!slide.targetValue || slide.targetValue === "SKIP") && slide.reason !== "หน้าปก / หน้าว่าง" ? (
                      stagingSlideId === slide.id ? (
                        <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-2">
                          <input className="h-9 w-full rounded-md border px-2 text-sm" value={stageName} placeholder="ชื่อเมนูใหม่" onChange={(event) => setStageName(event.target.value)} />
                          <div className="grid gap-2 md:grid-cols-2">
                            <select className="h-9 rounded-md border px-2 text-sm" value={stageSize} onChange={(event) => setStageSize(event.target.value === "R" || event.target.value === "16A" || event.target.value === "SINGLE" ? event.target.value : "L")}>
                              <option value="L">ขนาดแก้ว L</option>
                              <option value="R">ขนาดแก้ว R</option>
                              <option value="16A">ขนาดแก้ว 16A</option>
                              <option value="SINGLE">ขนาดแก้ว SINGLE</option>
                            </select>
                            <select className="h-9 rounded-md border px-2 text-sm" value={stageTemp} onChange={(event) => setStageTemp(event.target.value === "HOT" || event.target.value === "FRAPPE" || event.target.value === "READY" ? event.target.value : "ICE")}>
                              <option value="ICE">รูปแบบ ICE</option>
                              <option value="FRAPPE">รูปแบบ FRAPPE</option>
                              <option value="HOT">รูปแบบ HOT</option>
                              <option value="READY">รูปแบบ READY</option>
                            </select>
                          </div>
                          <button type="button" className="rounded-md bg-amber-800 px-3 py-1.5 text-sm text-white disabled:opacity-60" disabled={stagingBusy || stageName.trim().length < 2} onClick={() => void confirmStagePausedMenu(slide)}>
                            [ 💾 สร้างเมนูพักขาย & ผูกสไลด์หน้านี้ ]
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs"
                          onClick={() => {
                            setStagingSlideId(slide.id);
                            setStageName(candidateTitles(slide.text.split("\n"))[0] || "");
                            setStageSize(slide.text.includes("16 ออนซ์") ? "R" : props.brand === "CHATORN" ? "L" : "R");
                            setStageTemp(/ปั่น|ปน|สมูทตี้|สมูตตี้/.test(slide.text) ? "FRAPPE" : "ICE");
                          }}
                        >
                          [ ➕ พักเก็บเป็นเมนูเตรียมเปิดขาย (รอขึ้น POS) ]
                        </button>
                      )
                    ) : null}
                  </div>
                </article>
              ))}
            </div>
            <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busy || assignedCount === 0} onClick={() => void uploadAssigned()}>
              [ 🚀 อัปโหลดและผูกสไลด์ SOP ({assignedCount} หน้า) ]
            </button>
          </div>
        </div>
      ) : null}
      {lightbox ? <PhotoLightbox src={lightbox} label="สไลด์ SOP" onClose={() => setLightbox(null)} /> : null}
    </>
  );
}
