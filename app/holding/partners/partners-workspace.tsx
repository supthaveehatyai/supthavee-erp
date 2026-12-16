"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  deleteHoldingPartnerBankAccountAction,
  listHoldingBusinessPartnersAction,
  saveHoldingBusinessPartnerAction,
  scanPartnerBankBookOcrAction,
  scanPartnerIdCardOcrAction,
  upsertHoldingPartnerBankAccountAction,
} from "@/lib/actions/holding-partners";
import { exportSystemMultiSheetExcel } from "@/lib/system/client/report-exporter";
import { blockWindowFileDrop, encodeSystemImage } from "@/lib/system/client/webp-pipeline";
import { SYSTEM_VENDOR_TAX_TIER_LABELS, validateVendorTaxTierRequirements, type SystemVendorTaxTier } from "@/lib/system";
import type { HoldingBusinessPartnerRow, HoldingPartnerBankAccountRow, LegalEntityRow, WorkspaceKey } from "@/types/holding";

const ROLES = ["ผู้ขาย/ซัพพลายเออร์", "ผู้รับเหมา/ช่าง", "ผู้เช่า", "ลานรับซื้อ"];
const WORKSPACES: { key: WorkspaceKey; label: string }[] = [
  { key: "fnb", label: "ร้านน้ำ fnb" },
  { key: "prop", label: "บ้านเช่า/ที่ดิน prop" },
  { key: "agri", label: "สวนยาง agri" },
];
const WHT = [
  { value: "0", label: "0%" },
  { value: "1", label: "1% ขนส่ง" },
  { value: "2", label: "2% โฆษณา" },
  { value: "3", label: "3% บริการ/ซ่อมแซม" },
  { value: "5", label: "5% ค่าเช่า" },
];

type Draft = {
  id: string;
  partner_name_th: string;
  nickname: string;
  entity_type: "CORPORATE" | "INDIVIDUAL";
  tax_id: string;
  vat_branch_code: string;
  vendor_tax_tier: SystemVendorTaxTier;
  default_wht_rate: string;
  partner_roles: string[];
  allowed_workspaces: WorkspaceKey[];
  default_legal_entity_id: string;
  phone: string;
  address: string;
  notes: string;
  id_card_vault_path: string;
  uses_temporary_bill: boolean;
  is_active: boolean;
};

function blankDraft(): Draft {
  return {
    id: "",
    partner_name_th: "",
    nickname: "",
    entity_type: "CORPORATE",
    tax_id: "",
    vat_branch_code: "00000",
    vendor_tax_tier: "CORP_VAT",
    default_wht_rate: "0",
    partner_roles: ["ผู้ขาย/ซัพพลายเออร์"],
    allowed_workspaces: ["fnb"],
    default_legal_entity_id: "",
    phone: "",
    address: "",
    notes: "",
    id_card_vault_path: "",
    uses_temporary_bill: false,
    is_active: true,
  };
}

function draftFrom(row: HoldingBusinessPartnerRow): Draft {
  return {
    id: row.id,
    partner_name_th: row.partner_name_th,
    nickname: row.nickname || "",
    entity_type: row.entity_type,
    tax_id: row.tax_id || "",
    vat_branch_code: row.vat_branch_code || "00000",
    vendor_tax_tier: row.vendor_tax_tier,
    default_wht_rate: String(row.default_wht_rate || 0),
    partner_roles: row.partner_roles,
    allowed_workspaces: row.allowed_workspaces,
    default_legal_entity_id: row.default_legal_entity_id || "",
    phone: row.phone || "",
    address: row.address || "",
    notes: row.notes || "",
    id_card_vault_path: row.id_card_vault_path || "",
    uses_temporary_bill: row.uses_temporary_bill,
    is_active: row.is_active,
  };
}

function toggle<T extends string>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

async function copyText(value: string) {
  await navigator.clipboard.writeText(value);
  toast.success("คัดลอกคำสั่งแล้ว");
}

export function HoldingPartnersWorkspace({
  initialPartners,
  entities,
  initialWorkspace,
  loadError,
}: {
  initialPartners: HoldingBusinessPartnerRow[];
  entities: LegalEntityRow[];
  initialWorkspace: string;
  loadError: string | null;
}) {
  const [rows, setRows] = useState(initialPartners);
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const [tier, setTier] = useState("all");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => blockWindowFileDrop(), []);

  const visible = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase("th");
    return rows.filter((row) => {
      if (workspace !== "all" && !row.allowed_workspaces.includes(workspace as WorkspaceKey)) return false;
      if (tier !== "all" && row.vendor_tax_tier !== tier) return false;
      if (!keyword) return true;
      return [row.partner_name_th, row.nickname || "", row.tax_id || "", row.partner_code].join(" ").toLocaleLowerCase("th").includes(keyword);
    });
  }, [rows, workspace, tier, query]);

  async function reload() {
    const listed = await listHoldingBusinessPartnersAction({ includeInactive: true });
    if (listed.error) toast.error(listed.error);
    setRows(listed.data);
  }

  async function savePartner() {
    if (!draft) return;
    setBusy(true);
    const body = new FormData();
    if (draft.id) body.set("id", draft.id);
    body.set("partner_name_th", draft.partner_name_th);
    body.set("nickname", draft.nickname);
    body.set("entity_type", draft.entity_type);
    body.set("tax_id", draft.tax_id);
    body.set("vat_branch_code", draft.vat_branch_code);
    body.set("vendor_tax_tier", draft.vendor_tax_tier);
    body.set("default_wht_rate", draft.default_wht_rate);
    body.set("default_legal_entity_id", draft.default_legal_entity_id);
    body.set("phone", draft.phone);
    body.set("address", draft.address);
    body.set("notes", draft.notes);
    body.set("id_card_vault_path", draft.id_card_vault_path);
    body.set("uses_temporary_bill", draft.uses_temporary_bill ? "true" : "false");
    body.set("is_active", draft.is_active ? "true" : "false");
    draft.partner_roles.forEach((role) => body.append("partner_roles", role));
    draft.allowed_workspaces.forEach((key) => body.append("allowed_workspaces", key));
    const saved = await saveHoldingBusinessPartnerAction(body);
    setBusy(false);
    if (saved.error) { toast.error(saved.error); return; }
    toast.success(`บันทึกคู่ค้า ${saved.partnerCode || ""} แล้ว`);
    setDraft(null);
    await reload();
  }

  async function scanId(file: File) {
    if (!draft) return;
    setBusy(true);
    const encoded = await encodeSystemImage(file, "OCR_CLARITY");
    const body = new FormData();
    body.set("file", encoded);
    const scanned = await scanPartnerIdCardOcrAction(body);
    setBusy(false);
    if (scanned.error || !scanned.data) { toast.error(scanned.error || "อ่านบัตรไม่สำเร็จ"); return; }
    setDraft({
      ...draft,
      partner_name_th: scanned.data.fullNameTh || draft.partner_name_th,
      tax_id: scanned.data.nationalId || draft.tax_id,
      address: scanned.data.address || draft.address,
      id_card_vault_path: scanned.data.storagePath,
      entity_type: "INDIVIDUAL",
      vendor_tax_tier: "INDIVIDUAL_ID_1_2",
    });
    toast.success(scanned.data.checksumOk ? "อ่านบัตรและตรวจเลข 13 หลักแล้ว" : "อ่านบัตรแล้ว แต่เลข 13 หลักยังไม่ผ่าน");
  }

  const taxCheck = draft
    ? validateVendorTaxTierRequirements({ tier: draft.vendor_tax_tier, taxId: draft.tax_id, hasIdCardCopy: Boolean(draft.id_card_vault_path) })
    : null;

  return (
    <div className="space-y-4">
      <div>
        <p className="text-xs font-semibold tracking-wide text-slate-500">HD</p>
        <h1 className="text-2xl font-bold text-slate-900">ทะเบียนคู่ค้ากลาง</h1>
        <p className="text-sm text-slate-500">ซัพพลายเออร์ ผู้รับเหมา และสมุดบัญชีที่ใช้ร่วมกันข้ามธุรกิจ</p>
      </div>
      {loadError ? <p className="rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-950">{loadError}</p> : null}
      <div className="flex flex-wrap gap-2">
        {[
          ["all", "ทุกธุรกิจ"],
          ["fnb", "🔴 เครื่องดื่ม Lucky Cup & ชาทร"],
          ["prop", "🟤 บ้านเช่า/ที่ดิน"],
          ["agri", "🟢 สวนยางพารา"],
        ].map(([key, label]) => (
          <button key={key} type="button" className={`rounded-full px-3 py-1 text-sm ${workspace === key ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setWorkspace(key)}>{label}</button>
        ))}
        {[
          ["all", "ทุกกลุ่มภาษี"],
          ["CORP_VAT", "1.1 VAT"],
          ["INDIVIDUAL_ID_1_2", "1.2 บัตร ปชช."],
          ["INTERNAL_NO_ID_1_3", "1.3 ภายใน"],
        ].map(([key, label]) => (
          <button key={key} type="button" className={`rounded-full px-3 py-1 text-sm ${tier === key ? "bg-amber-800 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setTier(key)}>{label}</button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <input className="h-10 min-w-64 flex-1 rounded border px-3 text-sm" value={query} placeholder="ค้นชื่อ ชื่อเรียกสั้น หรือเลขผู้เสียภาษี" onChange={(event) => setQuery(event.target.value)} />
        <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" onClick={() => setDraft(blankDraft())}>+ เพิ่มคู่ค้าใหม่</button>
        <button type="button" className="rounded-md bg-white px-3 py-2 text-sm ring-1 ring-slate-300" onClick={() => {
          void exportSystemMultiSheetExcel({
            fileName: "holding-partners.xlsx",
            reportTitleTh: "ทะเบียนคู่ค้ากลาง",
            scopeLabelTh: workspace,
            sheets: [
              { sheetName: "คู่ค้า", rows: visible.map((row) => ({ รหัส: row.partner_code, ชื่อ: row.partner_name_th, ชื่อสั้น: row.nickname || "", กลุ่มภาษี: SYSTEM_VENDOR_TAX_TIER_LABELS[row.vendor_tax_tier], เลขผู้เสียภาษี: row.tax_id || "", หักณที่จ่าย: row.default_wht_rate, ธุรกิจ: row.allowed_workspaces.join(","), โทร: row.phone || "" })) },
              { sheetName: "สมุดบัญชี", rows: visible.flatMap((row) => (row.bank_accounts ?? []).map((bank) => ({ คู่ค้า: row.partner_name_th, ธนาคาร: bank.bank_name, เลขบัญชี: bank.account_no, ชื่อบัญชี: bank.account_name, หลัก: bank.is_default ? "ใช่" : "" }))) },
            ],
          });
        }}>📊 ส่งออกทะเบียนคู่ค้า Excel</button>
      </div>

      {draft ? (
        <section className="space-y-3 rounded-xl border bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{draft.id ? "แก้ไขคู่ค้า" : "เพิ่มคู่ค้า"}</h2>
            <label className="rounded-md bg-amber-800 px-3 py-2 text-sm text-white">
              🪪 สแกนบัตร ปชช. ผู้ขายบุคคล (ตั้งเป็นกลุ่ม 1.2 อัตโนมัติ)
              <input className="hidden" type="file" accept="image/*" onChange={(event) => { const file = event.target.files?.[0]; if (file) void scanId(file); event.target.value = ""; }} />
            </label>
          </div>
          <div className="grid gap-2 md:grid-cols-2">
            <input className="h-10 rounded border px-3 text-sm" placeholder="ชื่อคู่ค้าเต็ม" value={draft.partner_name_th} onChange={(event) => setDraft({ ...draft, partner_name_th: event.target.value })} />
            <input className="h-10 rounded border px-3 text-sm" placeholder="ชื่อเรียกสั้นสำหรับ #โอนจ่าย เช่น ชาทร HQ, เมจิ, การไฟฟ้า" value={draft.nickname} onChange={(event) => setDraft({ ...draft, nickname: event.target.value })} />
            <select className="h-10 rounded border px-3 text-sm" value={draft.entity_type} onChange={(event) => setDraft({ ...draft, entity_type: event.target.value === "INDIVIDUAL" ? "INDIVIDUAL" : "CORPORATE" })}>
              <option value="CORPORATE">นิติบุคคล</option>
              <option value="INDIVIDUAL">บุคคลธรรมดา</option>
            </select>
            <input className="h-10 rounded border px-3 text-sm" placeholder="เลขผู้เสียภาษี / บัตร ปชช. 13 หลัก" value={draft.tax_id} onChange={(event) => setDraft({ ...draft, tax_id: event.target.value })} />
            <input className="h-10 rounded border px-3 text-sm" placeholder="รหัสสาขาภาษี 00000" value={draft.vat_branch_code} onChange={(event) => setDraft({ ...draft, vat_branch_code: event.target.value })} />
            <select className="h-10 rounded border px-3 text-sm" value={draft.vendor_tax_tier} onChange={(event) => setDraft({ ...draft, vendor_tax_tier: event.target.value as SystemVendorTaxTier })}>
              {(Object.keys(SYSTEM_VENDOR_TAX_TIER_LABELS) as SystemVendorTaxTier[]).map((key) => <option key={key} value={key}>{SYSTEM_VENDOR_TAX_TIER_LABELS[key]}</option>)}
            </select>
            <select className="h-10 rounded border px-3 text-sm" value={draft.default_wht_rate} onChange={(event) => setDraft({ ...draft, default_wht_rate: event.target.value })}>
              {WHT.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
            <select className="h-10 rounded border px-3 text-sm" value={draft.default_legal_entity_id} onChange={(event) => setDraft({ ...draft, default_legal_entity_id: event.target.value })}>
              <option value="">นิติบุคคลหลักที่จ่ายเงิน</option>
              {entities.map((entity) => <option key={entity.id} value={entity.id}>{entity.entity_name_th}</option>)}
            </select>
            <input className="h-10 rounded border px-3 text-sm" placeholder="เบอร์โทร" value={draft.phone} onChange={(event) => setDraft({ ...draft, phone: event.target.value })} />
            <input className="h-10 rounded border px-3 text-sm md:col-span-2" placeholder="ที่อยู่" value={draft.address} onChange={(event) => setDraft({ ...draft, address: event.target.value })} />
            <input className="h-10 rounded border px-3 text-sm md:col-span-2" placeholder="หมายเหตุ" value={draft.notes} onChange={(event) => setDraft({ ...draft, notes: event.target.value })} />
          </div>
          {taxCheck?.warning ? <p className="text-sm text-amber-800">{taxCheck.warning}</p> : <p className="text-sm text-emerald-800">ข้อมูลกลุ่มภาษีครบตามเงื่อนไข</p>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.uses_temporary_bill} onChange={(event) => setDraft({ ...draft, uses_temporary_bill: event.target.checked })} /> ออกบิลส่งของชั่วคราวก่อนส่งใบกำกับภาษีตามหลัง</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.is_active} onChange={(event) => setDraft({ ...draft, is_active: event.target.checked })} /> เปิดใช้งาน</label>
          <div className="flex flex-wrap gap-3 text-sm">
            {ROLES.map((role) => <label key={role} className="flex items-center gap-1"><input type="checkbox" checked={draft.partner_roles.includes(role)} onChange={() => setDraft({ ...draft, partner_roles: toggle(draft.partner_roles, role) })} />{role}</label>)}
          </div>
          <div className="flex flex-wrap gap-3 text-sm">
            {WORKSPACES.map((item) => <label key={item.key} className="flex items-center gap-1"><input type="checkbox" checked={draft.allowed_workspaces.includes(item.key)} onChange={() => setDraft({ ...draft, allowed_workspaces: toggle(draft.allowed_workspaces, item.key) })} />{item.label}</label>)}
          </div>
          <div className="flex gap-2">
            <button type="button" className="rounded-md bg-slate-900 px-4 py-2 text-sm text-white" disabled={busy} onClick={() => void savePartner()}>{busy ? "กำลังบันทึก..." : "บันทึกคู่ค้า"}</button>
            <button type="button" className="rounded-md px-4 py-2 text-sm ring-1 ring-slate-300" onClick={() => setDraft(null)}>ปิดฟอร์ม</button>
          </div>
        </section>
      ) : null}

      <div className="space-y-3">
        {visible.map((row) => (
          <article key={row.id} className="space-y-3 rounded-xl border bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="font-semibold">{row.partner_name_th} <span className="text-sm font-normal text-slate-500">{row.nickname ? `· ${row.nickname}` : ""}</span></h2>
                <p className="text-sm text-slate-600">{row.partner_code} · {SYSTEM_VENDOR_TAX_TIER_LABELS[row.vendor_tax_tier]} · WHT {row.default_wht_rate}% · {row.is_active ? "ใช้งาน" : "ปิด"}</p>
                <p className="text-sm text-slate-500">{row.tax_id || "ยังไม่มีเลขผู้เสียภาษี"} · สาขา {row.vat_branch_code || "—"}</p>
              </div>
              <button type="button" className="rounded-md px-3 py-1 text-sm ring-1 ring-slate-300" onClick={() => setDraft(draftFrom(row))}>แก้ไข</button>
            </div>
            <div className="flex flex-wrap gap-2">
              {[`#โอนจ่าย CT-KLN ${row.nickname || row.partner_name_th}`, `#โอนจ่าย CT-BNP ${row.nickname || row.partner_name_th}`].map((command) => (
                <button key={command} type="button" className="rounded-full bg-slate-100 px-3 py-1 text-xs" onClick={() => void copyText(command)}>{command}</button>
              ))}
            </div>
            {row.id_card_preview_url ? <a className="text-sm text-sky-800" href={row.id_card_preview_url} target="_blank" rel="noreferrer">เปิดสำเนาบัตรประชาชน</a> : null}
            <BankEditor partner={row} onChanged={reload} />
          </article>
        ))}
      </div>
    </div>
  );
}

function BankEditor({ partner, onChanged }: { partner: HoldingBusinessPartnerRow; onChanged: () => Promise<void> }) {
  const [bank, setBank] = useState({ id: "", bank_code: "", bank_name: "", account_no: "", account_name: "", promptpay_id: "", is_default: true, is_active: true });
  const [busy, setBusy] = useState(false);

  async function scanBook(file: File) {
    setBusy(true);
    const encoded = await encodeSystemImage(file, "OCR_CLARITY");
    const body = new FormData();
    body.set("file", encoded);
    body.set("holder_name", partner.partner_name_th);
    const scanned = await scanPartnerBankBookOcrAction(body);
    setBusy(false);
    if (scanned.error || !scanned.data) { toast.error(scanned.error || "อ่านสมุดบัญชีไม่สำเร็จ"); return; }
    setBank((current) => ({
      ...current,
      bank_code: scanned.data?.bankCode || current.bank_code,
      bank_name: scanned.data?.bankName || current.bank_name,
      account_no: scanned.data?.accountNo || current.account_no,
      account_name: scanned.data?.accountName || current.account_name,
    }));
  }

  async function saveBank() {
    setBusy(true);
    const body = new FormData();
    if (bank.id) body.set("id", bank.id);
    body.set("partner_id", partner.id);
    body.set("bank_code", bank.bank_code);
    body.set("bank_name", bank.bank_name);
    body.set("account_no", bank.account_no);
    body.set("account_name", bank.account_name);
    body.set("promptpay_id", bank.promptpay_id);
    body.set("is_default", bank.is_default ? "true" : "false");
    body.set("is_active", bank.is_active ? "true" : "false");
    const saved = await upsertHoldingPartnerBankAccountAction(body);
    setBusy(false);
    if (saved.error) { toast.error(saved.error); return; }
    toast.success("บันทึกสมุดบัญชีแล้ว");
    setBank({ id: "", bank_code: "", bank_name: "", account_no: "", account_name: "", promptpay_id: "", is_default: false, is_active: true });
    await onChanged();
  }

  function edit(row: HoldingPartnerBankAccountRow) {
    setBank({
      id: row.id,
      bank_code: row.bank_code || "",
      bank_name: row.bank_name,
      account_no: row.account_no,
      account_name: row.account_name,
      promptpay_id: row.promptpay_id || "",
      is_default: row.is_default,
      is_active: row.is_active,
    });
  }

  return (
    <div className="space-y-2 rounded-lg bg-slate-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">สมุดบัญชีธนาคารรับโอน</h3>
        <label className="rounded-md bg-white px-2 py-1 text-xs ring-1 ring-slate-300">
          🏦 สแกนหน้าสมุดบัญชี
          <input className="hidden" type="file" accept="image/*" onChange={(event) => { const file = event.target.files?.[0]; if (file) void scanBook(file); event.target.value = ""; }} />
        </label>
      </div>
      {(partner.bank_accounts ?? []).map((row) => (
        <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>{row.is_default ? "หลัก · " : ""}{row.bank_name} {row.account_no} · {row.account_name} {row.is_active ? "" : "· ปิด"}</span>
          <span className="flex gap-2">
            <button type="button" className="text-sky-800" onClick={() => edit(row)}>แก้ไข</button>
            <button type="button" className="text-rose-800" onClick={() => { void deleteHoldingPartnerBankAccountAction(row.id).then(async (saved) => { if (saved.error) toast.error(saved.error); else { toast.success("ลบบัญชีแล้ว"); await onChanged(); } }); }}>ลบ</button>
          </span>
        </div>
      ))}
      <div className="grid gap-2 md:grid-cols-3">
        <input className="h-9 rounded border px-2 text-sm" placeholder="รหัสธนาคาร" value={bank.bank_code} onChange={(event) => setBank({ ...bank, bank_code: event.target.value })} />
        <input className="h-9 rounded border px-2 text-sm" placeholder="ชื่อธนาคาร" value={bank.bank_name} onChange={(event) => setBank({ ...bank, bank_name: event.target.value })} />
        <input className="h-9 rounded border px-2 text-sm" placeholder="เลขบัญชี" value={bank.account_no} onChange={(event) => setBank({ ...bank, account_no: event.target.value })} />
        <input className="h-9 rounded border px-2 text-sm" placeholder="ชื่อบัญชี" value={bank.account_name} onChange={(event) => setBank({ ...bank, account_name: event.target.value })} />
        <input className="h-9 rounded border px-2 text-sm" placeholder="พร้อมเพย์" value={bank.promptpay_id} onChange={(event) => setBank({ ...bank, promptpay_id: event.target.value })} />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={bank.is_default} onChange={(event) => setBank({ ...bank, is_default: event.target.checked })} /> บัญชีหลัก</label>
      </div>
      <button type="button" className="rounded-md bg-slate-900 px-3 py-1.5 text-sm text-white" disabled={busy} onClick={() => void saveBank()}>{busy ? "กำลังบันทึก..." : "บันทึกบัญชีนี้"}</button>
    </div>
  );
}
