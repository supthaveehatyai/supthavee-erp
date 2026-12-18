"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { removeHoldingMapImageAction, saveHoldingBranchProfileAction, saveLegalEntityAction, uploadHoldingMapImageAction } from "@/lib/actions/holding-entities";
import { WORKSPACE_THEMES, type HoldingBranchProfileRow, type LegalEntityRow, type WorkspaceKey } from "@/types/holding";
import { Button } from "@/components/ui/button";

const WORKSPACES: WorkspaceKey[] = ["supthavee", "fnb", "agri", "prop", "holding"];
const FIELD = "h-10 w-full rounded border border-slate-200 px-3 text-sm";

function named(name: string, suffix: string): string {
  return `${name.replace(/\s*\((สำนักงานใหญ่|สาขาที่\s*\d+)\)\s*$/u, "").trim()} (${suffix})`;
}

function taxPreview(entity: LegalEntityRow): string {
  return [named(entity.entity_name_th, "สำนักงานใหญ่"), entity.tax_id ? `เลขประจำตัวผู้เสียภาษี ${entity.tax_id}` : "", entity.head_office_address || "", entity.phone ? `โทร. ${entity.phone}` : ""].filter(Boolean).join("\n");
}

function addressPreview(entity: LegalEntityRow): string {
  return [entity.entity_name_th, entity.head_office_address || "", entity.phone ? `โทร. ${entity.phone}` : "", entity.landmark_note ? `จุดสังเกต: ${entity.landmark_note}` : "", entity.google_maps_url ? `แผนที่: ${entity.google_maps_url}` : ""].filter(Boolean).join("\n");
}

function branchTaxPreview(branch: HoldingBranchProfileRow, entity: LegalEntityRow | undefined): string {
  const name = entity?.entity_name_th || branch.branch_name_th;
  if (branch.tax_billing_mode === "HEAD_OFFICE") return [named(name, "สำนักงานใหญ่"), entity?.tax_id ? `เลขประจำตัวผู้เสียภาษี ${entity.tax_id}` : "", entity?.head_office_address || "", entity?.phone ? `โทร. ${entity.phone}` : ""].filter(Boolean).join("\n");
  return [named(name, `สาขาที่ ${branch.vat_branch_code}`), entity?.tax_id ? `เลขประจำตัวผู้เสียภาษี ${entity.tax_id}` : "", branch.tax_invoice_address_override || branch.address || "", branch.phone ? `โทร. ${branch.phone}` : ""].filter(Boolean).join("\n");
}

function branchAddressPreview(branch: HoldingBranchProfileRow): string {
  return [branch.branch_name_th, branch.address || "", branch.phone ? `โทร. ${branch.phone}` : "", branch.landmark_note ? `จุดสังเกต: ${branch.landmark_note}` : "", branch.google_maps_url ? `แผนที่: ${branch.google_maps_url}` : ""].filter(Boolean).join("\n");
}

function copy(value: string, label: string) {
  if (!value.trim()) {
    toast.error(`ยังไม่มี${label}`);
    return;
  }
  void navigator.clipboard.writeText(value).then(() => toast.success(`คัดลอก${label}แล้ว`));
}

function MapPanel({ kind, code, url }: { kind: "ENTITY" | "BRANCH"; code: string; url: string | null }) {
  const [pending, startTransition] = useTransition();
  return (
    <div className="space-y-2 rounded-lg border border-dashed border-slate-300 p-3">
      <p className="text-xs font-semibold text-slate-600">ภาพแผนที่ (JPEG สำหรับ LINE)</p>
      {url ? <img src={url} alt="แผนที่" className="max-h-40 rounded border object-contain" /> : <p className="text-xs text-slate-400">ยังไม่มีรูป</p>}
      <form className="flex flex-wrap items-center gap-2" action={(formData) => startTransition(async () => {
        const saved = await uploadHoldingMapImageAction(formData);
        if (saved.error) toast.error(saved.error);
        else toast.success("อัปโหลดรูปแผนที่แล้ว");
      })}>
        <input type="hidden" name="target_kind" value={kind} />
        <input type="hidden" name="code" value={code} />
        <input name="file" type="file" accept="image/*" className="text-xs" />
        <Button type="submit" size="sm" variant="outline" disabled={pending}>อัปโหลด</Button>
      </form>
      <div className="flex gap-2">
        {url ? <a className="text-xs text-blue-700" href={url} target="_blank" rel="noreferrer">เปิดรูปทดสอบ</a> : null}
        {url ? <button type="button" className="text-xs text-rose-700" disabled={pending} onClick={() => startTransition(async () => {
          const saved = await removeHoldingMapImageAction({ targetKind: kind, code });
          if (saved.error) toast.error(saved.error);
          else toast.success("ลบรูปแผนที่แล้ว");
        })}>ลบรูป</button> : null}
      </div>
    </div>
  );
}

function EntityCard({ entity }: { entity: LegalEntityRow }) {
  const [pending, startTransition] = useTransition();
  const synced = entity.entity_name_th.includes("ทรัพย์ทวี");
  return (
    <form action={(formData) => startTransition(async () => {
      const saved = await saveLegalEntityAction(formData);
      if (saved.error) toast.error(saved.error);
      else toast.success("บันทึกนิติบุคคลแล้ว");
    })} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-bold">{entity.entity_name_th}</p>
          {synced ? <p className="text-xs text-blue-700">ซิงก์สองทางอัตโนมัติกับหน้า /settings/company</p> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={() => copy(taxPreview(entity), "ข้อความใบกำกับ")}>📋 คัดลอก #ออกใบกำกับภาษี</button>
          <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={() => copy(addressPreview(entity), "ที่อยู่")}>📦 คัดลอก #ที่อยู่</button>
          <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={() => copy(entity.google_maps_url || "", "ลิงก์แผนที่")}>📍 คัดลอกลิงก์แผนที่</button>
        </div>
      </div>
      <input type="hidden" name="id" value={entity.id} />
      <div className="grid gap-2 md:grid-cols-2">
        <input name="entity_code" defaultValue={entity.entity_code} className={FIELD} placeholder="รหัส ASCII" />
        <select name="entity_type" defaultValue={entity.entity_type || "COMPANY"} className={FIELD}><option value="COMPANY">นิติบุคคล</option><option value="INDIVIDUAL">บุคคลธรรมดา</option></select>
        <input name="entity_name_th" defaultValue={entity.entity_name_th} className={FIELD} placeholder="ชื่อไทย" />
        <input name="entity_name_en" defaultValue={entity.entity_name_en ?? ""} className={FIELD} placeholder="ชื่ออังกฤษ" />
        <input name="tax_id" defaultValue={entity.tax_id ?? ""} className={FIELD} placeholder="เลขผู้เสียภาษี 13 หลัก" />
        <input name="vat_branch_code" defaultValue={entity.vat_branch_code || "00000"} className={FIELD} placeholder="รหัสสาขา 00000" />
        <select name="vat_status" defaultValue={entity.vat_status || "VAT_REGISTERED"} className={FIELD}><option value="VAT_REGISTERED">จด VAT</option><option value="NON_VAT">ไม่จด VAT</option><option value="PENDING">รอดำเนินการ</option></select>
        <input name="phone" defaultValue={entity.phone ?? ""} className={FIELD} placeholder="เบอร์โทร" />
        <input name="email" defaultValue={entity.email ?? ""} className={FIELD} placeholder="อีเมล" />
        <select name="primary_workspace" defaultValue={entity.primary_workspace ?? "holding"} className={FIELD}>{WORKSPACES.map((key) => <option key={key} value={key}>{WORKSPACE_THEMES[key].label}</option>)}</select>
        <textarea name="head_office_address" defaultValue={entity.head_office_address ?? ""} className="min-h-20 rounded border border-slate-200 px-3 py-2 text-sm md:col-span-2" placeholder="ที่อยู่สำนักงานใหญ่" />
        <input name="landmark_note" defaultValue={entity.landmark_note ?? ""} className={FIELD} placeholder="จุดสังเกต" />
        <input name="line_aliases" defaultValue={(entity.line_aliases || []).join(", ")} className={FIELD} placeholder="คำเรียกย่อ LINE คั่นด้วย ," />
        <input name="google_maps_url" defaultValue={entity.google_maps_url ?? ""} className={`${FIELD} md:col-span-2`} placeholder="https://maps.google.com/..." />
        <input name="signatory_condition" defaultValue={entity.signatory_condition ?? ""} className={`${FIELD} md:col-span-2`} placeholder="เงื่อนไขผู้มีอำนาจลงนาม" />
        <select name="is_active" defaultValue={entity.is_active ? "true" : "false"} className={FIELD}><option value="true">ใช้งาน</option><option value="false">ปิด</option></select>
      </div>
      <MapPanel kind="ENTITY" code={entity.entity_code} url={entity.map_image_url || null} />
      <pre className="whitespace-pre-wrap rounded bg-slate-50 p-3 text-xs">{taxPreview(entity)}</pre>
      <Button type="submit" disabled={pending}>บันทึกนิติบุคคล</Button>
    </form>
  );
}

function BranchCard({ branch, entities }: { branch: HoldingBranchProfileRow; entities: LegalEntityRow[] }) {
  const [pending, startTransition] = useTransition();
  const entity = entities.find((item) => item.id === branch.legal_entity_id);
  return (
    <form action={(formData) => startTransition(async () => {
      const saved = await saveHoldingBranchProfileAction(formData);
      if (saved.error) toast.error(saved.error);
      else toast.success("บันทึกสาขาแล้ว");
    })} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-bold">{branch.branch_code} · {branch.vat_branch_code}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={() => copy(`#ออกใบกำกับภาษี ${branch.branch_code}`, "คำสั่ง")}>📋 คัดลอกคำสั่งใบกำกับ</button>
          <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={() => copy(branchAddressPreview(branch), "ที่อยู่")}>📦 คัดลอก #ที่อยู่</button>
          <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={() => copy(branch.google_maps_url || "", "ลิงก์แผนที่")}>📍 คัดลอกลิงก์แผนที่</button>
        </div>
      </div>
      <input type="hidden" name="branch_code" value={branch.branch_code} />
      <div className="grid gap-2 md:grid-cols-2">
        <input name="branch_name_th" defaultValue={branch.branch_name_th} className={FIELD} placeholder="ชื่อสาขา" />
        <select name="legal_entity_id" defaultValue={branch.legal_entity_id} className={FIELD}>{entities.map((item) => <option key={item.id} value={item.id}>{item.entity_name_th}</option>)}</select>
        <input name="vat_branch_code" defaultValue={branch.vat_branch_code} className={FIELD} placeholder="เลขสาขา 5 หลัก" />
        <select name="tax_billing_mode" defaultValue={branch.tax_billing_mode} className={FIELD}>
          <option value="BRANCH_OWN">🏪 ออกตามเลขสาขาและที่อยู่สาขานี้</option>
          <option value="HEAD_OFFICE">🏢 ออกในนาม สำนักงานใหญ่ 00000</option>
        </select>
        <select name="branch_status" defaultValue={branch.branch_status || "ACTIVE"} className={FIELD}><option value="ACTIVE">เปิดทำการ</option><option value="INACTIVE">ปิด</option></select>
        <input name="phone" defaultValue={branch.phone ?? ""} className={FIELD} placeholder="เบอร์โทรสาขา" />
        <textarea name="address" defaultValue={branch.address ?? ""} className="min-h-20 rounded border border-slate-200 px-3 py-2 text-sm md:col-span-2" placeholder="ที่อยู่หน้าร้าน / จัดส่งสินค้า" />
        <textarea name="tax_invoice_address_override" defaultValue={branch.tax_invoice_address_override ?? ""} className="min-h-16 rounded border border-slate-200 px-3 py-2 text-sm md:col-span-2" placeholder="ที่อยู่ในใบกำกับ ถ้าต่างจากที่อยู่หน้าร้าน" />
        <input name="landmark_note" defaultValue={branch.landmark_note ?? ""} className={FIELD} placeholder="จุดสังเกตหน้าร้าน" />
        <input name="line_aliases" defaultValue={branch.line_aliases.join(", ")} className={FIELD} placeholder="คำเรียกย่อ LINE เช่น มอ" />
        <input name="google_maps_url" defaultValue={branch.google_maps_url ?? ""} className={`${FIELD} md:col-span-2`} placeholder="https://maps.google.com/..." />
      </div>
      <MapPanel kind="BRANCH" code={branch.branch_code} url={branch.map_image_url} />
      <div className="grid gap-2 md:grid-cols-2">
        <pre className="whitespace-pre-wrap rounded bg-slate-50 p-3 text-xs"><span className="font-semibold">ตัวอย่าง #ออกใบกำกับภาษี</span>{"\n"}{branchTaxPreview(branch, entity)}</pre>
        <pre className="whitespace-pre-wrap rounded bg-slate-50 p-3 text-xs"><span className="font-semibold">ตัวอย่าง #ที่อยู่</span>{"\n"}{branchAddressPreview(branch)}</pre>
      </div>
      <Button type="submit" disabled={pending}>บันทึกสาขา</Button>
    </form>
  );
}

export function EntitiesWorkspace({
  entities,
  branches,
  schemaMessage,
}: {
  entities: LegalEntityRow[];
  branches: HoldingBranchProfileRow[];
  schemaMessage: string | null;
}) {
  const [tab, setTab] = useState<"entities" | "branches">("entities");
  const [pending, startTransition] = useTransition();
  const mains = entities.filter((entity) => !entity.entity_code.startsWith("INDIV") && entity.entity_type !== "INDIVIDUAL");
  const people = entities.filter((entity) => entity.entity_code.startsWith("INDIV") || entity.entity_type === "INDIVIDUAL");
  return (
    <div className="space-y-4">
      {schemaMessage ? <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{schemaMessage}</div> : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`rounded-lg px-3 py-2 text-sm font-semibold ${tab === "entities" ? "bg-slate-900 text-white" : "border"}`} onClick={() => setTab("entities")}>🏢 นิติบุคคลในเครือ (3 บริษัทหลัก & บัญชีเปลี่ยนผ่าน)</button>
        <button type="button" className={`rounded-lg px-3 py-2 text-sm font-semibold ${tab === "branches" ? "bg-slate-900 text-white" : "border"}`} onClick={() => setTab("branches")}>🧋 สาขาร้านน้ำ พิกัดแผนที่ & กติกาใบกำกับภาษี (5 สาขา)</button>
      </div>
      {tab === "entities" ? (
        <div className="space-y-3">
          {mains.map((entity) => <EntityCard key={entity.id} entity={entity} />)}
          <details className="rounded-xl border border-slate-200 bg-white p-4">
            <summary className="cursor-pointer text-sm font-semibold">บัญชีบุคคลช่วงเปลี่ยนผ่าน</summary>
            <div className="mt-3 space-y-3">{people.map((entity) => <EntityCard key={entity.id} entity={entity} />)}</div>
          </details>
          <form action={(formData) => startTransition(async () => {
            const saved = await saveLegalEntityAction(formData);
            if (saved.error) toast.error(saved.error);
            else toast.success("เพิ่มนิติบุคคลแล้ว");
          })} className="grid gap-2 rounded-xl border border-slate-200 bg-white p-4 md:grid-cols-4">
            <input name="entity_code" required placeholder="รหัส ASCII" className={FIELD} />
            <input name="entity_name_th" required placeholder="ชื่อนิติบุคคล" className={FIELD} />
            <input name="tax_id" placeholder="เลขผู้เสียภาษี" className={FIELD} />
            <select name="primary_workspace" className={FIELD}>{WORKSPACES.map((key) => <option key={key} value={key}>{WORKSPACE_THEMES[key].label}</option>)}</select>
            <Button type="submit" disabled={pending}>เพิ่มนิติบุคคล</Button>
          </form>
        </div>
      ) : (
        <div className="space-y-3">{branches.map((branch) => <BranchCard key={branch.branch_code} branch={branch} entities={entities} />)}</div>
      )}
    </div>
  );
}
