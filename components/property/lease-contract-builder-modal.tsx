"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { PDFDocument } from "pdf-lib";
import { toast } from "sonner";
import { uploadTenantFolderDocumentAction, upsertTenantAndLeaseAction } from "@/lib/actions/property";
import { buildAutoFilledLeaseTemplate, buildTenantVerificationLineSummary } from "@/lib/property/lease-templates";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  CORP_KBANK_ACCOUNT_NAME,
  CORP_KBANK_ACCOUNT_NO,
  LIMWONWIWAT_NAME_TH,
  LIMWONWIWAT_TAX_ID,
  type LeaseTemplateKind,
  type PropLandEstateRow,
  type PropLeaseContractRow,
  type PropRentalUnitRow,
  type PropTenantRow,
} from "@/types/property";

const PAGE_WIDTH = 1240;
const PAGE_HEIGHT = 1754;
const PAGE_MARGIN = 72;
const LINE_HEIGHT = 34;

function todayIsoBangkok(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}-${parts.find((part) => part.type === "day")?.value}`;
}

function fieldClass() {
  return "h-10 w-full rounded-lg border border-amber-200 bg-white px-3 text-sm outline-none focus:border-amber-700";
}

function FormField({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="block space-y-1">
      <span className="block text-xs font-medium text-amber-950">{label}</span>
      {children}
      {hint ? <span className="block text-[11px] text-slate-500">{hint}</span> : null}
    </label>
  );
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const paragraphs = text.split(/\n/);
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    if (!paragraph) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const char of paragraph) {
      const next = current + char;
      if (ctx.measureText(next).width > maxWidth && current) {
        lines.push(current);
        current = char;
      } else {
        current = next;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

async function renderContractPages(title: string, body: string): Promise<HTMLCanvasElement[]> {
  if (typeof document !== "undefined" && document.fonts?.ready) {
    await document.fonts.ready;
  }
  const measure = document.createElement("canvas").getContext("2d");
  if (!measure) throw new Error("สร้างหน้าสัญญาไม่สำเร็จ");
  measure.font = "22px Sarabun, Tahoma, sans-serif";
  const lines = wrapLines(measure, body, PAGE_WIDTH - PAGE_MARGIN * 2);
  const usable = PAGE_HEIGHT - PAGE_MARGIN * 2 - 48;
  const linesPerPage = Math.max(1, Math.floor(usable / LINE_HEIGHT));
  const pages: HTMLCanvasElement[] = [];
  for (let offset = 0; offset < lines.length; offset += linesPerPage) {
    const canvas = document.createElement("canvas");
    canvas.width = PAGE_WIDTH;
    canvas.height = PAGE_HEIGHT;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("สร้างหน้าสัญญาไม่สำเร็จ");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
    ctx.fillStyle = "#1c1917";
    ctx.font = "bold 28px Sarabun, Tahoma, sans-serif";
    ctx.fillText(title, PAGE_MARGIN, PAGE_MARGIN);
    ctx.font = "22px Sarabun, Tahoma, sans-serif";
    const slice = lines.slice(offset, offset + linesPerPage);
    slice.forEach((line, index) => {
      ctx.fillText(line, PAGE_MARGIN, PAGE_MARGIN + 56 + index * LINE_HEIGHT);
    });
    pages.push(canvas);
  }
  return pages.length > 0 ? pages : [];
}

function printContractHtml(title: string, body: string) {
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
  if (!frameDoc) {
    iframe.remove();
    throw new Error("เปิดหน้าพิมพ์ไม่สำเร็จ");
  }
  const escaped = body
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  frameDoc.open();
  frameDoc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
    <style>
      @page { size: A4; margin: 18mm; }
      body { font-family: Sarabun, "TH Sarabun New", Tahoma, serif; color: #1c1917; line-height: 1.55; }
      h1 { font-size: 20px; text-align: center; }
      pre { white-space: pre-wrap; font-family: inherit; font-size: 14px; }
    </style></head><body><h1>${title}</h1><pre>${escaped}</pre></body></html>`);
  frameDoc.close();
  iframe.contentWindow?.focus();
  iframe.contentWindow?.print();
  window.setTimeout(() => iframe.remove(), 1500);
}

export function LeaseContractBuilderModal({
  open,
  lease,
  tenant,
  unit,
  estate,
  entityNameTh,
  entityTaxId,
  entityAddress,
  onClose,
  onSaved,
}: {
  open: boolean;
  lease: PropLeaseContractRow | null;
  tenant: PropTenantRow | null;
  unit: PropRentalUnitRow | null;
  estate: PropLandEstateRow | null;
  entityNameTh: string;
  entityTaxId: string;
  entityAddress: string;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}) {
  const [templateKind, setTemplateKind] = useState<LeaseTemplateKind>("RESIDENTIAL_1YR");
  const [contractPlace, setContractPlace] = useState("สำนักงานบริษัท ลิ่มวรวิวัฒน์ จำกัด");
  const [contractDateIso, setContractDateIso] = useState(todayIsoBangkok());
  const [lessorDisplayName, setLessorDisplayName] = useState("บริษัท ลิ่มวรวิวัฒน์ จำกัด โดย นายณัฐวัฒน์ ลิ่มวรวิวัฒน์ กรรมการผู้มีอำนาจ");
  const [handoverItemsNote, setHandoverItemsNote] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);

  const generated = useMemo(() => {
    if (!lease) return null;
    return buildAutoFilledLeaseTemplate({
      templateKind,
      lease,
      tenant,
      unit,
      estate,
      entityNameTh: entityNameTh || LIMWONWIWAT_NAME_TH,
      entityTaxId: entityTaxId || LIMWONWIWAT_TAX_ID,
      entityAddress,
      bankName: "ธนาคารกสิกรไทย",
      bankAccountNo: CORP_KBANK_ACCOUNT_NO,
      bankAccountName: CORP_KBANK_ACCOUNT_NAME,
      contractPlace,
      contractDateIso,
      durationYears: templateKind === "COMMERCIAL_LAND_22CL" ? 3 : 1,
      lessorDisplayName,
      handoverItemsNote,
    });
  }, [contractDateIso, contractPlace, entityAddress, entityNameTh, entityTaxId, estate, handoverItemsNote, lease, lessorDisplayName, templateKind, tenant, unit]);

  useEffect(() => {
    if (!open || !lease) return;
    setTemplateKind(lease.lease_usage_purpose === "RESIDENTIAL" ? "RESIDENTIAL_1YR" : lease.lease_origin === "LEGACY_PRE_2570" ? "POST_FLOOD_ADDENDUM" : "COMMERCIAL_LAND_22CL");
    setHandoverItemsNote(lease.handover_items_note ?? "");
    setContractDateIso(todayIsoBangkok());
  }, [lease, open]);

  useEffect(() => {
    if (generated) setBody(generated.body);
  }, [generated]);

  if (!lease) return null;

  async function copyLineSummary() {
    if (!lease) return;
    const summary = buildTenantVerificationLineSummary({ lease, tenant, unit });
    await navigator.clipboard.writeText(summary);
    toast.success("คัดลอกสรุปข้อมูลส่ง LINE แล้ว");
    if (tenant) {
      await upsertTenantAndLeaseAction({
        tenant_id: tenant.id,
        lease_id: lease.id,
        unit_id: lease.unit_id,
        display_name: tenant.display_name,
        contract_workflow_status: "SENT_TO_TENANT",
      });
      await onSaved();
    }
  }

  async function archivePdf() {
    if (!lease || !generated) return;
    setBusy(true);
    try {
      const pages = await renderContractPages(generated.title, body);
      const pdf = await PDFDocument.create();
      for (const canvas of pages) {
        const jpeg = canvas.toDataURL("image/jpeg", 0.92);
        const bytes = Uint8Array.from(atob(jpeg.split(",")[1] || ""), (char) => char.charCodeAt(0));
        const image = await pdf.embedJpg(bytes);
        const page = pdf.addPage([595.28, 841.89]);
        page.drawImage(image, { x: 0, y: 0, width: 595.28, height: 841.89 });
      }
      const pdfBytes = await pdf.save();
      const pdfCopy = new Uint8Array(pdfBytes.byteLength);
      pdfCopy.set(pdfBytes);
      const file = new File([pdfCopy], `lease-${lease.contract_no || lease.id}.pdf`, { type: "application/pdf" });
      const form = new FormData();
      form.set("file", file);
      form.set("tenantId", lease.tenant_id);
      form.set("leaseId", lease.id);
      form.set("unitId", lease.unit_id);
      form.set("docKind", templateKind === "POST_FLOOD_ADDENDUM" ? "REPLACEMENT_ADDENDUM" : "DRAFT_CONTRACT");
      form.set("docStatus", "DRAFT_REVIEW");
      form.set("title", generated.title);
      form.set("notes", handoverItemsNote);
      const result = await uploadTenantFolderDocumentAction(form);
      if (result.error) toast.error(result.error);
      else {
        toast.success("บันทึก PDF เข้าคลังเอกสารผู้เช่าแล้ว");
        await onSaved();
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "สร้าง PDF ไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>สร้าง/พิมพ์สัญญาเช่าอัตโนมัติ</DialogTitle>
          <DialogDescription>เลือกแม่แบบ ตรวจข้อความ แล้วพิมพ์หรือเก็บบันทึกเข้าคลังเอกสารผู้เช่า</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant={templateKind === "RESIDENTIAL_1YR" ? "default" : "outline"} className={templateKind === "RESIDENTIAL_1YR" ? "bg-amber-900 hover:bg-amber-950" : ""} onClick={() => setTemplateKind("RESIDENTIAL_1YR")}>🏠 สัญญาเช่าบ้าน/ห้องชุด (1 ปี · 7 ข้อ)</Button>
          <Button type="button" variant={templateKind === "COMMERCIAL_LAND_22CL" ? "default" : "outline"} className={templateKind === "COMMERCIAL_LAND_22CL" ? "bg-amber-900 hover:bg-amber-950" : ""} onClick={() => setTemplateKind("COMMERCIAL_LAND_22CL")}>🏢 สัญญาเช่าที่ดิน/อาคารพาณิชย์/นิติบุคคล (3 ปี · 22 ข้อ)</Button>
          <Button type="button" variant={templateKind === "POST_FLOOD_ADDENDUM" ? "default" : "outline"} className={templateKind === "POST_FLOOD_ADDENDUM" ? "bg-amber-900 hover:bg-amber-950" : ""} onClick={() => setTemplateKind("POST_FLOOD_ADDENDUM")}>📝 บันทึกยืนยันสัญญาและเงินประกันทดแทน (หลังน้ำท่วม 68)</Button>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <FormField label="ทำสัญญาที่">
            <input className={fieldClass()} value={contractPlace} onChange={(event) => setContractPlace(event.target.value)} />
          </FormField>
          <FormField label="วันที่ทำสัญญา">
            <input className={fieldClass()} type="date" value={contractDateIso} onChange={(event) => setContractDateIso(event.target.value)} />
          </FormField>
          <FormField label="ชื่อผู้ให้เช่าในสัญญา">
            <input className={fieldClass()} value={lessorDisplayName} onChange={(event) => setLessorDisplayName(event.target.value)} />
          </FormField>
          <FormField label="รายการกุญแจ/ทรัพย์สินและเลขมิเตอร์วันส่งมอบ">
            <input className={fieldClass()} value={handoverItemsNote} onChange={(event) => setHandoverItemsNote(event.target.value)} />
          </FormField>
        </div>
        <FormField label="ข้อความสัญญาที่แก้ไขได้" hint="ปรับถ้อยคำได้ก่อนพิมพ์หรือบันทึก PDF">
          <textarea className="min-h-48 w-full rounded-lg border border-amber-200 p-3 font-serif text-sm" value={body} onChange={(event) => setBody(event.target.value)} />
        </FormField>
        <article className="rounded-xl border border-amber-200 bg-white p-6 font-serif text-[15px] leading-7 text-slate-900 shadow-sm">
          <h2 className="mb-4 text-center text-xl font-bold">{generated?.title}</h2>
          <pre className="whitespace-pre-wrap font-serif">{body}</pre>
        </article>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => void copyLineSummary()}>📋 คัดลอกสรุปข้อมูลส่ง LINE ให้ผู้เช่าตรวจ</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => printContractHtml(generated?.title || "สัญญาเช่า", body)}>🖨️ พิมพ์ / บันทึก PDF (A4)</Button>
          <Button type="button" className="bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void archivePdf()}>💾 บันทึกเป็น PDF เข้าคลังเอกสารผู้เช่าทันที</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
