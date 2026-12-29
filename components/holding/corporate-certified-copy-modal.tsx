"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PDFDocument } from "pdf-lib";
import { toast } from "sonner";
import {
  getCorporateDocumentSignedUrlAction,
  listVaultCertifiedCopyHistoryAction,
  logVaultCertifiedCopyAuditAction,
} from "@/lib/actions/holding-vault";
import {
  PURPOSE_QUICK_TEMPLATES,
  applyBranchScopeToPurpose,
  defaultCoordsForPreset,
  drawCertifiedCopyOverlay,
  formatThaiBuddhistDateLabel,
  type CertifiedCopyFontScale,
  type CertifiedCopyInkColor,
  type CertifiedCopyOverlayOptions,
  type CertifiedCopyPlacementPreset,
  type VaultBranchOption,
  type VaultCertifiedCopyLogItem,
} from "@/lib/system/pure/certified-copy-layout";
import type { CorporateDocumentRow } from "@/types/holding";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const PDFJS_VERSION = "4.10.38";
const PDFJS_CDNS = [
  `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}`,
  `https://unpkg.com/pdfjs-dist@${PDFJS_VERSION}`,
] as const;
const PAGE_CAP = 25;
const RENDER_SCALE = 2.4;
const A4_PORTRAIT = { width: 595.28, height: 841.89 };
const A4_LANDSCAPE = { width: 841.89, height: 595.28 };

type PdfJsModule = {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument: (src: Record<string, unknown>) => {
    promise: Promise<{
      numPages: number;
      getPage: (pageNumber: number) => Promise<{
        getViewport: (opts: { scale: number }) => { width: number; height: number };
        render: (opts: {
          canvasContext: CanvasRenderingContext2D;
          viewport: { width: number; height: number };
        }) => { promise: Promise<void> };
      }>;
    }>;
  };
};

type CachedPage = {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
};

const PRESET_CARDS: {
  id: CertifiedCopyPlacementPreset;
  title: string;
  detail: string;
}[] = [
  {
    id: "SIGNATORY_SEAL_BOX",
    title: "บล็อกรับรองสำเนา + เว้นที่เซ็น & ประทับตรา",
    detail: "มุมล่างขวา เว้นช่องว่าง ~2.8 ซม. สำหรับประทับตรายางและเซ็นชื่อ",
  },
  {
    id: "COMBINED_CROSS_AND_SEAL",
    title: "ขีดคร่อมกลางหน้า + บล็อกเว้นที่เซ็น & ประทับตรา",
    detail: "ปลอดภัยสูงสุดสำหรับงานประกัน/ธนาคาร",
  },
  {
    id: "DIAGONAL_CROSS",
    title: "ขีดคร่อมเฉียงกลางหน้าอย่างเดียว",
    detail: "ขีดคร่อมข้อความวัตถุประสงค์กลางหน้า โดยไม่บังบล็อกลงนาม",
  },
  {
    id: "MARGIN_STAMP",
    title: "ตราประทับขอบบนขวา / ขอบล่าง",
    detail: "กล่องหมายเหตุบาง ๆ สำหรับหน้าตารางแน่น",
  },
];

function importRemoteModule(url: string): Promise<unknown> {
  const importer = new Function("url", "return import(url)") as (href: string) => Promise<unknown>;
  return importer(url);
}

async function loadPdfJs(): Promise<{ pdfjs: PdfJsModule; assetBase: string }> {
  let lastError: unknown = null;
  for (const base of PDFJS_CDNS) {
    try {
      const loaded = (await importRemoteModule(`${base}/build/pdf.min.mjs`)) as PdfJsModule;
      loaded.GlobalWorkerOptions.workerSrc = `${base}/build/pdf.worker.min.mjs`;
      return { pdfjs: loaded, assetBase: base };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("โหลดตัวอ่าน PDF ไม่สำเร็จ");
}

function isPdfMagic(bytes: ArrayBuffer): boolean {
  const head = new Uint8Array(bytes.slice(0, 5));
  return String.fromCharCode(...head).startsWith("%PDF");
}

function looksLikePdf(document: CorporateDocumentRow, bytes: ArrayBuffer): boolean {
  if (document.file_mime_type === "application/pdf") return true;
  if (document.file_storage_path.toLowerCase().endsWith(".pdf")) return true;
  return isPdfMagic(bytes);
}

function canvasToJpeg(canvas: HTMLCanvasElement, quality = 0.94): string {
  return canvas.toDataURL("image/jpeg", quality);
}

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("สร้างภาพหมายเหตุไม่สำเร็จ");
  return new Uint8Array(await blob.arrayBuffer());
}

async function canvasToJpegBytes(canvas: HTMLCanvasElement, quality = 0.94): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  if (!blob) throw new Error("สร้างภาพพิมพ์ไม่สำเร็จ");
  return new Uint8Array(await blob.arrayBuffer());
}

function cloneCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const canvas = window.document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("สร้างผืนผ้าใบไม่สำเร็จ");
  ctx.drawImage(source, 0, 0);
  return canvas;
}

function compositePage(
  source: CachedPage,
  options: CertifiedCopyOverlayOptions,
): HTMLCanvasElement {
  const canvas = cloneCanvas(source.canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("สร้างผืนผ้าใบไม่สำเร็จ");
  drawCertifiedCopyOverlay(ctx, canvas.width, canvas.height, options);
  return canvas;
}

function cleanFileTitle(title: string): string {
  return title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "document";
}

function pageSummaryOf(selected: number[], pageCount: number): string {
  if (selected.length === pageCount) return `ทุกหน้า (${pageCount})`;
  return selected.map((index) => `หน้า ${index + 1}`).join(", ");
}

function isExpiredDate(value: string | null): boolean {
  if (!value) return false;
  const date = new Date(`${value.slice(0, 10)}T00:00:00+07:00`);
  return date.getTime() < Date.now();
}

async function waitForImages(root: Document): Promise<void> {
  const images = Array.from(root.images);
  await Promise.all(
    images.map(
      (image) =>
        image.complete
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              image.onload = () => resolve();
              image.onerror = () => resolve();
            }),
    ),
  );
}

export function CorporateCertifiedCopyModal({
  document,
  branches,
  onClose,
}: {
  document: CorporateDocumentRow | null;
  branches: VaultBranchOption[];
  onClose: () => void;
}) {
  return (
    <Dialog open={Boolean(document)} onOpenChange={(open) => !open && onClose()}>
      {document ? <CertifiedCopyStudio key={document.id} document={document} branches={branches} /> : null}
    </Dialog>
  );
}

function CertifiedCopyStudio({
  document,
  branches,
}: {
  document: CorporateDocumentRow;
  branches: VaultBranchOption[];
}) {
  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const pagesRef = useRef<CachedPage[]>([]);
  const rawBytesRef = useRef<ArrayBuffer | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [previewPage, setPreviewPage] = useState(0);
  const [selectedPages, setSelectedPages] = useState<number[]>([]);
  const [purposeText, setPurposeText] = useState(
    document.notes?.trim() ? `ใช้เพื่อ${document.notes.trim()}` : "ใช้เพื่อทำประกันภัยร้านค้าเท่านั้น",
  );
  const [preset, setPreset] = useState<CertifiedCopyPlacementPreset>("SIGNATORY_SEAL_BOX");
  const [inkColor, setInkColor] = useState<CertifiedCopyInkColor>("NAVY");
  const [fontScale, setFontScale] = useState<CertifiedCopyFontScale>("MD");
  const [opacityPct, setOpacityPct] = useState(78);
  const [posXPct, setPosXPct] = useState(73);
  const [posYPct, setPosYPct] = useState(83);
  const [showCertifiedTrueCopyHeading, setShowCertifiedTrueCopyHeading] = useState(true);
  const [showSignatureLine, setShowSignatureLine] = useState(false);
  const [showDateLine, setShowDateLine] = useState(true);
  const [dateLabel, setDateLabel] = useState(formatThaiBuddhistDateLabel());
  const [marginPosition, setMarginPosition] = useState<"TOP_RIGHT" | "BOTTOM_CENTER">("TOP_RIGHT");
  const [history, setHistory] = useState<VaultCertifiedCopyLogItem[]>([]);
  const [busyAction, setBusyAction] = useState<"PRINT" | "DOWNLOAD_PDF" | null>(null);
  const [sourceKind, setSourceKind] = useState<"pdf" | "image">("pdf");

  const overlayOptions = useMemo<CertifiedCopyOverlayOptions>(
    () => ({
      purposeText,
      preset,
      inkColor,
      fontScale,
      opacityPct,
      posXPct,
      posYPct,
      showCertifiedTrueCopyHeading,
      showSignatureLine,
      showDateLine,
      dateLabel,
      marginPosition,
      showPreviewSealGuide: true,
    }),
    [
      purposeText,
      preset,
      inkColor,
      fontScale,
      opacityPct,
      posXPct,
      posYPct,
      showCertifiedTrueCopyHeading,
      showSignatureLine,
      showDateLine,
      dateLabel,
      marginPosition,
    ],
  );

  const scopedBranches = useMemo(() => {
    return branches.filter((branch) =>
      document.legal_entity_id
        ? branch.legal_entity_id === document.legal_entity_id
        : document.workspace_key === "fnb",
    );
  }, [branches, document]);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const signed = await getCorporateDocumentSignedUrlAction(document.id, "view");
        if (!signed.data.url) throw new Error(signed.error ?? "สร้างลิงก์เอกสารไม่สำเร็จ");
        const response = await fetch(signed.data.url);
        if (!response.ok) throw new Error("ดาวน์โหลดไฟล์เอกสารไม่สำเร็จ");
        const bytes = await response.arrayBuffer();
        if (cancelled) return;
        rawBytesRef.current = bytes.slice(0);
        const pages: CachedPage[] = [];
        if (looksLikePdf(document, bytes)) {
          setSourceKind("pdf");
          const { pdfjs, assetBase } = await loadPdfJs();
          const pdf = await pdfjs.getDocument({
            data: new Uint8Array(bytes),
            cMapUrl: `${assetBase}/cmaps/`,
            cMapPacked: true,
            standardFontDataUrl: `${assetBase}/standard_fonts/`,
          }).promise;
          const total = Math.min(pdf.numPages, PAGE_CAP);
          for (let pageNumber = 1; pageNumber <= total; pageNumber += 1) {
            const page = await pdf.getPage(pageNumber);
            const viewport = page.getViewport({ scale: RENDER_SCALE });
            const canvas = window.document.createElement("canvas");
            canvas.width = Math.max(1, Math.floor(viewport.width));
            canvas.height = Math.max(1, Math.floor(viewport.height));
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("สร้างผืนผ้าใบไม่สำเร็จ");
            await page.render({ canvasContext: ctx, viewport }).promise;
            pages.push({ canvas, width: canvas.width, height: canvas.height });
          }
        } else {
          setSourceKind("image");
          const blobUrl = URL.createObjectURL(new Blob([bytes]));
          try {
            const image = await new Promise<HTMLImageElement>((resolve, reject) => {
              const img = new Image();
              img.onload = () => resolve(img);
              img.onerror = () => reject(new Error("เปิดรูปเอกสารไม่สำเร็จ"));
              img.src = blobUrl;
            });
            const canvas = window.document.createElement("canvas");
            canvas.width = image.naturalWidth || image.width;
            canvas.height = image.naturalHeight || image.height;
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("สร้างผืนผ้าใบไม่สำเร็จ");
            ctx.drawImage(image, 0, 0);
            pages.push({ canvas, width: canvas.width, height: canvas.height });
          } finally {
            URL.revokeObjectURL(blobUrl);
          }
        }
        if (cancelled) return;
        pagesRef.current = pages;
        setPageCount(pages.length);
        setSelectedPages(pages.map((_, index) => index));
        const historyResult = await listVaultCertifiedCopyHistoryAction(document.id);
        if (!cancelled) setHistory(historyResult.data.filter((item) => item.purpose_text));
      } catch (error) {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : "เปิดเอกสารไม่สำเร็จ");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [document]);

  useEffect(() => {
    const canvas = previewRef.current;
    const page = pagesRef.current[previewPage];
    if (!canvas || !page) return;
    canvas.width = page.width;
    canvas.height = page.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(page.canvas, 0, 0);
    drawCertifiedCopyOverlay(ctx, canvas.width, canvas.height, overlayOptions);
  }, [overlayOptions, previewPage, pageCount, loading]);

  function applyPreset(next: CertifiedCopyPlacementPreset) {
    setPreset(next);
    const coords = defaultCoordsForPreset(next, marginPosition);
    setPosXPct(coords.posXPct);
    setPosYPct(coords.posYPct);
    setOpacityPct(next === "DIAGONAL_CROSS" || next === "COMBINED_CROSS_AND_SEAL" ? 52 : 78);
  }

  function resetPosition() {
    const coords = defaultCoordsForPreset(preset, marginPosition);
    setPosXPct(coords.posXPct);
    setPosYPct(coords.posYPct);
  }

  function togglePage(index: number) {
    setSelectedPages((current) => {
      if (current.includes(index)) {
        const next = current.filter((item) => item !== index);
        return next.length > 0 ? next : current;
      }
      return [...current, index].sort((a, b) => a - b);
    });
  }

  async function logOutput(outputAction: "PRINT" | "DOWNLOAD_PDF") {
    await logVaultCertifiedCopyAuditAction({
      documentId: document.id,
      documentTitle: document.title,
      workspaceKey: document.workspace_key,
      legalEntityId: document.legal_entity_id,
      entityName: document.entity_name,
      purposeText,
      placementPreset: preset,
      pageSummary: pageSummaryOf(selectedPages, pageCount),
      outputAction,
      copyDateLabel: dateLabel,
      isExpired: isExpiredDate(document.expiry_date),
    });
  }

  async function handlePrint() {
    if (selectedPages.length === 0) return;
    setBusyAction("PRINT");
    try {
      const printOptions = { ...overlayOptions, showPreviewSealGuide: false };
      const images = selectedPages.map((index) => {
        const page = pagesRef.current[index];
        if (!page) throw new Error("ไม่พบหน้าเอกสาร");
        return canvasToJpeg(compositePage(page, printOptions));
      });
      const iframe = window.document.createElement("iframe");
      iframe.setAttribute("aria-hidden", "true");
      iframe.style.position = "fixed";
      iframe.style.right = "0";
      iframe.style.bottom = "0";
      iframe.style.width = "0";
      iframe.style.height = "0";
      iframe.style.border = "0";
      window.document.body.appendChild(iframe);
      const frameDoc = iframe.contentDocument;
      if (!frameDoc) throw new Error("เปิดหน้าต่างพิมพ์ไม่สำเร็จ");
      frameDoc.open();
      frameDoc.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><style>
        @page { size: A4 portrait; margin: 0; }
        html, body { margin: 0; padding: 0; background: #fff; }
        .print-page { width: 210mm; height: 297mm; page-break-after: always; break-after: page; display: flex; align-items: center; justify-content: center; overflow: hidden; }
        .print-page:last-child { page-break-after: auto; break-after: auto; }
        .print-page img { width: 100%; height: 100%; object-fit: contain; }
      </style></head><body>
        ${images.map((src) => `<div class="print-page"><img src="${src}" alt=""></div>`).join("")}
      </body></html>`);
      frameDoc.close();
      await waitForImages(frameDoc);
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      window.setTimeout(() => iframe.remove(), 1500);
      await logOutput("PRINT");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "สั่งพิมพ์ไม่สำเร็จ");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDownloadPdf() {
    if (selectedPages.length === 0) return;
    setBusyAction("DOWNLOAD_PDF");
    try {
      const printOptions = { ...overlayOptions, showPreviewSealGuide: false };
      let pdfBytes: Uint8Array | null = null;
      if (sourceKind === "pdf" && rawBytesRef.current) {
        try {
          const source = await PDFDocument.load(rawBytesRef.current);
          const output = await PDFDocument.create();
          const copied = await output.copyPages(source, selectedPages);
          copied.forEach((page) => output.addPage(page));
          for (let i = 0; i < copied.length; i += 1) {
            const page = copied[i];
            const overlay = window.document.createElement("canvas");
            overlay.width = Math.max(1, Math.round(page.getWidth() * RENDER_SCALE));
            overlay.height = Math.max(1, Math.round(page.getHeight() * RENDER_SCALE));
            const ctx = overlay.getContext("2d");
            if (!ctx) throw new Error("สร้างผืนผ้าใบไม่สำเร็จ");
            drawCertifiedCopyOverlay(ctx, overlay.width, overlay.height, printOptions);
            const png = await output.embedPng(await canvasToPngBytes(overlay));
            page.drawImage(png, {
              x: 0,
              y: 0,
              width: page.getWidth(),
              height: page.getHeight(),
            });
          }
          pdfBytes = await output.save();
        } catch {
          pdfBytes = null;
        }
      }
      if (!pdfBytes) {
        const output = await PDFDocument.create();
        for (const index of selectedPages) {
          const page = pagesRef.current[index];
          if (!page) throw new Error("ไม่พบหน้าเอกสาร");
          const composed = compositePage(page, printOptions);
          const jpeg = await output.embedJpg(await canvasToJpegBytes(composed));
          const landscape = page.width > page.height;
          const size = landscape ? A4_LANDSCAPE : A4_PORTRAIT;
          const pdfPage = output.addPage([size.width, size.height]);
          pdfPage.drawImage(jpeg, { x: 0, y: 0, width: size.width, height: size.height });
        }
        pdfBytes = await output.save();
      }
      const blob = new Blob([Uint8Array.from(pdfBytes)], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const anchor = window.document.createElement("a");
      anchor.href = url;
      anchor.download = `${cleanFileTitle(document.title)}_สำเนากำกับหมายเหตุ.pdf`;
      window.document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      await logOutput("DOWNLOAD_PDF");
      toast.success("ดาวน์โหลด PDF พร้อมหมายเหตุแล้ว");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "ดาวน์โหลด PDF ไม่สำเร็จ");
    } finally {
      setBusyAction(null);
    }
  }

  return (
      <DialogContent className="max-h-[94vh] max-w-6xl overflow-y-auto p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>พิมพ์สำเนา / ประทับหมายเหตุ</DialogTitle>
          <DialogDescription>
            {`${document.title} · จัดวางหมายเหตุและเว้นที่เซ็น/ประทับตราบริษัท`}
          </DialogDescription>
        </DialogHeader>

        {isExpiredDate(document.expiry_date) ? (
          <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">
            ⚠️ เอกสารฉบับนี้หมดอายุแล้วเมื่อ {document.expiry_date} — โปรดตรวจสอบก่อนนำไปใช้ยื่นธุรกรรมภายนอก
          </div>
        ) : null}

        {loading ? <p className="text-sm text-slate-500">กำลังเปิดเอกสารสำหรับจัดวางหมายเหตุ...</p> : null}
        {loadError ? <p className="text-sm font-semibold text-red-700">{loadError}</p> : null}

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(320px,0.85fr)]">
          <div className="space-y-3">
            <div className="overflow-auto rounded-xl border border-slate-200 bg-slate-100 p-2">
              <canvas ref={previewRef} className="mx-auto h-auto max-h-[70vh] w-full object-contain" />
            </div>
            {pageCount > 1 ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button type="button" size="sm" variant="outline" disabled={previewPage <= 0} onClick={() => setPreviewPage((page) => Math.max(0, page - 1))}>
                  ◀ หน้าก่อนหน้า
                </Button>
                <p className="text-xs text-slate-600">ดูตัวอย่างหน้าที่ {previewPage + 1} จาก {pageCount}</p>
                <Button type="button" size="sm" variant="outline" disabled={previewPage >= pageCount - 1} onClick={() => setPreviewPage((page) => Math.min(pageCount - 1, page + 1))}>
                  หน้าถัดไป ▶
                </Button>
              </div>
            ) : null}
          </div>

          <div className="space-y-4">
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label className="text-sm font-semibold text-slate-800" htmlFor="certified-copy-purpose">
                  ข้อความหมายเหตุกำกับเอกสาร
                </label>
                <button type="button" className="text-xs text-slate-500 underline" onClick={() => setPurposeText("")}>
                  ล้างข้อความ
                </button>
              </div>
              <textarea
                id="certified-copy-purpose"
                value={purposeText}
                onChange={(event) => setPurposeText(event.target.value)}
                rows={3}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {PURPOSE_QUICK_TEMPLATES.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-slate-700 hover:bg-slate-50"
                    onClick={() => setPurposeText(item.text)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className="mb-1 text-sm font-semibold text-slate-800">ขอบเขตสาขา</p>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  className="rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] text-blue-800"
                  onClick={() => setPurposeText((current) => applyBranchScopeToPurpose(current, null))}
                >
                  ทั้งบริษัท (ไม่ระบุสาขา)
                </button>
                {scopedBranches.map((branch) => (
                  <button
                    key={branch.branch_code}
                    type="button"
                    className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-slate-700 hover:bg-slate-50"
                    onClick={() =>
                      setPurposeText((current) => applyBranchScopeToPurpose(current, `สาขา ${branch.branch_code}`))
                    }
                  >
                    {branch.branch_code} · {branch.branch_name_th}
                  </button>
                ))}
              </div>
            </div>

            {history.length > 0 ? (
              <div>
                <p className="mb-1 text-sm font-semibold text-slate-800">ประวัติที่เคยพิมพ์ล่าสุด</p>
                <div className="flex flex-wrap gap-1.5">
                  {history.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] text-amber-900"
                      onClick={() => setPurposeText(item.purpose_text)}
                    >
                      {item.purpose_text}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div>
              <p className="mb-2 text-sm font-semibold text-slate-800">รูปแบบการจัดวางเพื่อเซ็นและประทับตรา</p>
              <div className="grid gap-2">
                {PRESET_CARDS.map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => applyPreset(card.id)}
                    className={`rounded-xl border px-3 py-2 text-left ${
                      preset === card.id ? "border-blue-700 bg-blue-50" : "border-slate-200 bg-white"
                    }`}
                  >
                    <p className="text-sm font-semibold text-slate-900">{card.title}</p>
                    <p className="text-[11px] text-slate-500">{card.detail}</p>
                  </button>
                ))}
              </div>
              {preset === "MARGIN_STAMP" ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={marginPosition === "TOP_RIGHT" ? "default" : "outline"}
                    onClick={() => {
                      setMarginPosition("TOP_RIGHT");
                      const coords = defaultCoordsForPreset("MARGIN_STAMP", "TOP_RIGHT");
                      setPosXPct(coords.posXPct);
                      setPosYPct(coords.posYPct);
                    }}
                  >
                    มุมบนขวา (ข้างครุฑ)
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={marginPosition === "BOTTOM_CENTER" ? "default" : "outline"}
                    onClick={() => {
                      setMarginPosition("BOTTOM_CENTER");
                      const coords = defaultCoordsForPreset("MARGIN_STAMP", "BOTTOM_CENTER");
                      setPosXPct(coords.posXPct);
                      setPosYPct(coords.posYPct);
                    }}
                  >
                    ขอบล่างกลาง
                  </Button>
                </div>
              ) : null}
            </div>

            <div className="space-y-2 text-sm text-slate-700">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={showCertifiedTrueCopyHeading} onChange={(event) => setShowCertifiedTrueCopyHeading(event.target.checked)} />
                พิมพ์คำว่า &quot;สำเนาถูกต้อง&quot;
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={showSignatureLine} onChange={(event) => setShowSignatureLine(event.target.checked)} />
                พิมพ์เส้นบรรทัด &quot;ลงชื่อ ....................&quot;
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={showDateLine} onChange={(event) => setShowDateLine(event.target.checked)} />
                พิมพ์บรรทัดวันที่กำกับ
              </label>
              <input
                value={dateLabel}
                onChange={(event) => setDateLabel(event.target.value)}
                className="h-9 w-full rounded border border-slate-200 px-2 text-sm"
              />
            </div>

            <div>
              <p className="mb-1 text-sm font-semibold text-slate-800">สีหมึก</p>
              <div className="flex flex-wrap gap-1.5">
                {([
                  ["NAVY", "น้ำเงินกรมท่า (หมึกปากกา)"],
                  ["CRIMSON", "แดงตรายาง"],
                  ["SLATE", "ดำทางการ"],
                ] as const).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setInkColor(value)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] ${
                      inkColor === value ? "border-blue-700 bg-blue-50 text-blue-800" : "border-slate-200 bg-white text-slate-700"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className="mb-1 text-sm font-semibold text-slate-800">ขนาดตัวอักษร</p>
              <div className="flex gap-1.5">
                {([
                  ["SM", "เล็ก"],
                  ["MD", "กลาง"],
                  ["LG", "ใหญ่"],
                ] as const).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setFontScale(value)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] ${
                      fontScale === value ? "border-blue-700 bg-blue-50 text-blue-800" : "border-slate-200 bg-white text-slate-700"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <label className="block text-sm text-slate-700">
              ความเข้มหมึก {opacityPct}%
              <input type="range" min={25} max={95} value={opacityPct} onChange={(event) => setOpacityPct(Number(event.target.value))} className="mt-1 w-full" />
            </label>
            <label className="block text-sm text-slate-700">
              ตำแหน่งแนวนอน (ซ้าย ↔ ขวา) {posXPct}%
              <input type="range" min={10} max={90} value={posXPct} onChange={(event) => setPosXPct(Number(event.target.value))} className="mt-1 w-full" />
            </label>
            <label className="block text-sm text-slate-700">
              ตำแหน่งแนวตั้ง (บน ↕ ล่าง) {posYPct}%
              <input type="range" min={6} max={95} value={posYPct} onChange={(event) => setPosYPct(Number(event.target.value))} className="mt-1 w-full" />
            </label>
            <Button type="button" size="sm" variant="outline" onClick={resetPosition}>
              รีเซ็ตตำแหน่งมาตรฐาน
            </Button>

            {pageCount > 1 ? (
              <div>
                <p className="mb-1 text-sm font-semibold text-slate-800">เลือกหน้าที่ต้องการพิมพ์</p>
                <div className="mb-2 flex flex-wrap gap-1.5">
                  <Button type="button" size="sm" variant="outline" onClick={() => setSelectedPages(Array.from({ length: pageCount }, (_, index) => index))}>
                    ทุกหน้า ({pageCount})
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => setSelectedPages([0])}>
                    เฉพาะหน้าแรก
                  </Button>
                  {pageCount >= 2 ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => setSelectedPages([0, 1])}>
                      หน้า 1–2
                    </Button>
                  ) : null}
                  {pageCount >= 3 ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => setSelectedPages([0, 1, 2])}>
                      หน้า 1–3
                    </Button>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {Array.from({ length: pageCount }, (_, index) => (
                    <button
                      key={index}
                      type="button"
                      onClick={() => togglePage(index)}
                      className={`rounded-full border px-2.5 py-1 text-[11px] ${
                        selectedPages.includes(index) ? "border-blue-700 bg-blue-50 text-blue-800" : "border-slate-200 bg-white text-slate-600"
                      }`}
                    >
                      หน้า {index + 1}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap gap-2 pt-2">
              <Button type="button" disabled={loading || Boolean(loadError) || busyAction !== null} onClick={() => void handlePrint()}>
                🖨️ สั่งพิมพ์พร้อมหมายเหตุ (A4)
              </Button>
              <Button type="button" variant="outline" disabled={loading || Boolean(loadError) || busyAction !== null} onClick={() => void handleDownloadPdf()}>
                📄 ดาวน์โหลด PDF พร้อมหมายเหตุ
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
  );
}
