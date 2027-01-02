"use client";

import { useEffect, useMemo, useState, type DragEvent as ReactDragEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  bulkQuickCreateLegacyUnitsAndLeasesAction,
  deleteLandTaxAssessmentAction,
  deleteUnitHoldingExpenseAction,
  generateMonthlyRentRollAction,
  getPropertyWorkspaceAction,
  importPropKbankStatementAction,
  matchPropStatementLineToInvoiceAction,
  recordRentOrDepositPaymentAction,
  scanPropertyDeedOrHouseBookOcrAction,
  scanPropertyTransferSlipOcrAction,
  settleLeaseMoveOutDepositAction,
  updateRentInvoiceAdjustmentAction,
  uploadPropertyVaultDocumentAction,
  upsertLandEstateAction,
  upsertLandTaxAssessmentAction,
  upsertRentalUnitAction,
  upsertTenantAndLeaseAction,
  upsertUnitHoldingExpenseAction,
} from "@/lib/actions/property";
import { computeBuildingAgeYearsFromBe, currentPeriodYm, totalSqWahFromRaiNganWah } from "@/lib/property/prop-math";
import { blockWindowFileDrop, encodeSystemImage } from "@/lib/system/client/webp-pipeline";
import { formatThaiCurrency } from "@/lib/utils/currency";
import { formatThaiDate } from "@/lib/utils/date-formatter";
import { CorporateCertifiedCopyModal } from "@/components/holding/corporate-certified-copy-modal";
import { RentDocumentPrintModal } from "@/components/property/rent-document-print-modal";
import { Button } from "@/components/ui/button";
import type { CorporateDocumentRow } from "@/types/holding";
import {
  BUILDING_STRUCTURE_LABEL,
  CORP_KBANK_ACCOUNT_NAME,
  CORP_KBANK_ACCOUNT_NO,
  DEPOSIT_HOLDER_BADGE,
  DEPOSIT_HOLDER_LABEL,
  DEPOSIT_VERIFICATION_BADGE,
  DEPOSIT_VERIFICATION_LABEL,
  LAND_TAX_AUDIT_BADGE,
  LAND_TAX_AUDIT_LABEL,
  LEASE_ORIGIN_BADGE,
  LEASE_ORIGIN_LABEL,
  LEASE_USAGE_LABEL,
  OCCUPANCY_LABEL,
  PAYMENT_STATUS_LABEL,
  PROP_TAB_KEYS,
  PROP_TAB_LABEL,
  type BuildingStructureType,
  type DepositHolderType,
  type DepositVerificationStatus,
  type LandTaxAuditStatus,
  type LeaseOrigin,
  type PropertyVaultKind,
  type PropertyWorkspacePayload,
  type PropTabKey,
  type RentDocumentPrintKind,
} from "@/types/property";

function money(value: number | null | undefined): string {
  return formatThaiCurrency(Number(value) || 0);
}

function asTab(value: string | null | undefined): PropTabKey {
  return PROP_TAB_KEYS.includes(value as PropTabKey) ? (value as PropTabKey) : "rent-roll";
}

async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i] ?? 0);
  return btoa(binary);
}

async function prepareUploadFile(file: File): Promise<File> {
  if (file.type.startsWith("image/")) return encodeSystemImage(file, "OCR_CLARITY");
  return file;
}

function fieldClass() {
  return "h-10 w-full rounded-lg border border-amber-200 bg-white px-3 text-sm outline-none focus:border-amber-700";
}

export function PropertyWorkspace({
  initial,
  initialTab,
  schemaMessage,
}: {
  initial: PropertyWorkspacePayload;
  initialTab?: string | null;
  schemaMessage?: string | null;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<PropTabKey>(asTab(initialTab));
  const [data, setData] = useState(initial);
  const [periodYm, setPeriodYm] = useState(initial.periodYm || "2027-01");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [bulkText, setBulkText] = useState("");
  const [vaultDoc, setVaultDoc] = useState<CorporateDocumentRow | null>(null);
  const [printKind, setPrintKind] = useState<RentDocumentPrintKind | null>(null);
  const [printInvoiceId, setPrintInvoiceId] = useState<string | null>(null);
  const [printLeaseId, setPrintLeaseId] = useState<string | null>(null);
  const [printPaymentId, setPrintPaymentId] = useState<string | null>(null);

  useEffect(() => blockWindowFileDrop(), []);
  useEffect(() => {
    setTab(asTab(initialTab));
  }, [initialTab]);

  const unitsById = useMemo(() => new Map(data.units.map((row) => [row.id, row])), [data.units]);
  const tenantsById = useMemo(() => new Map(data.tenants.map((row) => [row.id, row])), [data.tenants]);
  const leasesById = useMemo(() => new Map(data.leases.map((row) => [row.id, row])), [data.leases]);
  const invoicesById = useMemo(() => new Map(data.invoices.map((row) => [row.id, row])), [data.invoices]);
  const periodInvoices = data.invoices.filter((row) => row.period_ym === periodYm);
  const defaultBank = data.bankAccounts.find((row) => row.is_default_receiving) ?? data.bankAccounts[0] ?? null;

  async function reload(nextPeriod = periodYm) {
    const result = await getPropertyWorkspaceAction(nextPeriod);
    if (result.error) toast.error(result.error);
    else setData(result.data);
    router.refresh();
  }

  async function run(task: () => Promise<void>) {
    setBusy(true);
    try {
      await task();
    } finally {
      setBusy(false);
    }
  }

  function switchTab(next: PropTabKey) {
    setTab(next);
    router.replace(next === "land-tax" ? "/property?tab=land-tax" : `/property?tab=${next}`);
  }

  async function uploadVault(kind: PropertyVaultKind, targetId: string, file: File, title: string) {
    const prepared = await prepareUploadFile(file);
    const form = new FormData();
    form.set("file", prepared);
    form.set("kind", kind);
    form.set("targetId", targetId);
    form.set("title", title);
    const result = await uploadPropertyVaultDocumentAction(form);
    if (result.error) toast.error(result.error);
    else {
      toast.success("อัปโหลดเข้าคลังเอกสารแล้ว");
      await reload();
    }
  }

  const printInvoice = printInvoiceId ? invoicesById.get(printInvoiceId) ?? null : null;
  const printLease = printLeaseId ? leasesById.get(printLeaseId) ?? (printInvoice ? leasesById.get(printInvoice.lease_id) ?? null : null) : (printInvoice ? leasesById.get(printInvoice.lease_id) ?? null : null);
  const printUnit = printLease ? unitsById.get(printLease.unit_id) ?? null : printInvoice ? unitsById.get(printInvoice.unit_id) ?? null : null;
  const printTenant = printLease ? tenantsById.get(printLease.tenant_id) ?? null : printInvoice ? tenantsById.get(printInvoice.tenant_id) ?? null : null;
  const printPayment = printPaymentId ? data.payments.find((row) => row.id === printPaymentId) ?? null : null;

  const filteredUnits = data.units.filter((unit) => {
    const hay = `${unit.house_no} ${unit.house_reg_code_11 ?? ""} ${unit.water_meter_no ?? ""} ${unit.electric_meter_no ?? ""} ${unit.electric_ca_no ?? ""} ${unit.unit_name_th}`.toLowerCase();
    return hay.includes(query.trim().toLowerCase());
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold text-amber-900">PR · บจก. ลิ่มวรวิวัฒน์ จำกัด</p>
          <h1 className="text-2xl font-bold text-slate-900">บ้านเช่า ที่ดิน และภาษีที่ดิน</h1>
          <p className="text-sm text-slate-500">โฉนด ทร.14 มิเตอร์ เงินประกันหลังน้ำท่วม 68 และชน Statement กสิกรไทย {CORP_KBANK_ACCOUNT_NO}</p>
        </div>
        <label className="text-sm text-slate-600">
          งวดค่าเช่า
          <input className={`${fieldClass()} mt-1 w-40`} type="month" value={periodYm} onChange={(event) => {
            const next = event.target.value || currentPeriodYm();
            setPeriodYm(next);
            void reload(next);
          }} />
        </label>
      </div>

      {schemaMessage ? <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{schemaMessage}</div> : null}

      <div className="grid gap-3 md:grid-cols-4 xl:grid-cols-8">
        {[
          ["บ้านทั้งหมด", data.kpis.unitCount],
          ["มีผู้เช่า", data.kpis.occupiedCount],
          ["ว่าง", data.kpis.vacantCount],
          ["บิลค้าง", data.kpis.unpaidInvoiceCount],
          ["ยอดค้างรับ", money(data.kpis.unpaidNetAmount)],
          ["เงินประกันรอยืนยัน", data.kpis.unverifiedDepositCount],
          ["ภาษีรอตรวจ", data.kpis.pendingTaxCount],
          ["Statement ค้างจับคู่", data.kpis.unmatchedStatementCount],
        ].map(([label, value]) => (
          <article key={String(label)} className="rounded-xl border border-amber-200 bg-white p-3">
            <p className="text-xs text-amber-900">{label}</p>
            <p className="text-lg font-semibold text-slate-900">{value}</p>
          </article>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        {PROP_TAB_KEYS.map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => switchTab(key)}
            className={`rounded-full px-3 py-1.5 text-sm ${tab === key ? "bg-amber-950 text-white" : "bg-amber-50 text-amber-950"}`}
          >
            {PROP_TAB_LABEL[key]}
          </button>
        ))}
      </div>

      {tab === "rent-roll" ? (
        <section className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} className="bg-amber-900 hover:bg-amber-950" onClick={() => void run(async () => {
              const result = await generateMonthlyRentRollAction(periodYm);
              if (result.error) toast.error(result.error);
              else {
                toast.success(`สร้างบิลใหม่ ${result.data.created} ใบ`);
                await reload();
              }
            })}>⚡ สร้างบิลค่าเช่าประจำเดือนทั้งพอร์ต</Button>
          </div>
          <div className="overflow-x-auto rounded-xl border border-amber-200 bg-white">
            <table className="min-w-full text-sm">
              <thead className="bg-amber-50 text-left text-amber-950">
                <tr>
                  <th className="px-3 py-2">บิล</th>
                  <th className="px-3 py-2">บ้าน</th>
                  <th className="px-3 py-2">ผู้เช่า</th>
                  <th className="px-3 py-2">ยอดสุทธิ</th>
                  <th className="px-3 py-2">สถานะ</th>
                  <th className="px-3 py-2">จัดการ</th>
                </tr>
              </thead>
              <tbody>
                {periodInvoices.map((invoice) => {
                  const unit = unitsById.get(invoice.unit_id);
                  const tenant = tenantsById.get(invoice.tenant_id);
                  return (
                    <tr key={invoice.id} className="border-t border-amber-100">
                      <td className="px-3 py-2">{invoice.invoice_no}<div className="text-xs text-slate-500">ครบ {formatThaiDate(invoice.due_date)}</div></td>
                      <td className="px-3 py-2">{unit?.house_no ?? "-"}</td>
                      <td className="px-3 py-2">{tenant?.display_name ?? "-"}</td>
                      <td className="px-3 py-2">{money(invoice.expected_net_transfer)}</td>
                      <td className="px-3 py-2">{PAYMENT_STATUS_LABEL[invoice.payment_status as keyof typeof PAYMENT_STATUS_LABEL] ?? invoice.payment_status}</td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1">
                          <Button size="sm" variant="outline" onClick={() => { setPrintKind("LINE_NOTICE"); setPrintInvoiceId(invoice.id); }}>คัดลอก LINE</Button>
                          <Button size="sm" variant="outline" onClick={() => { setPrintKind("RENT_RECEIPT"); setPrintInvoiceId(invoice.id); }}>พิมพ์ใบเสร็จ</Button>
                          <Button size="sm" className="bg-amber-900 hover:bg-amber-950" disabled={busy || invoice.payment_status === "PAID"} onClick={() => void run(async () => {
                            const result = await recordRentOrDepositPaymentAction({
                              payment_kind: "RENT",
                              invoice_id: invoice.id,
                              amount_received: invoice.expected_net_transfer,
                              receiving_bank_account_id: defaultBank?.id ?? null,
                              receiving_channel_bucket: "CORP_KBANK",
                            });
                            if (result.error) toast.error(result.error);
                            else {
                              toast.success(`บันทึกรับเงิน ${result.data.paymentNos.join(", ")}`);
                              await reload();
                            }
                          })}>รับชำระ KBANK</Button>
                        </div>
                        <div className="mt-2 flex gap-1">
                          <input className={fieldClass()} placeholder="ค่าใช้จ่ายเพิ่ม" defaultValue={invoice.extra_charge_amount} id={`extra-${invoice.id}`} />
                          <Button size="sm" variant="outline" onClick={() => void run(async () => {
                            const extra = Number((document.getElementById(`extra-${invoice.id}`) as HTMLInputElement | null)?.value ?? 0);
                            const result = await updateRentInvoiceAdjustmentAction({ invoice_id: invoice.id, extra_charge_amount: extra });
                            if (result.error) toast.error(result.error);
                            else await reload();
                          })}>ปรับบิล</Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {periodInvoices.length === 0 ? <p className="p-4 text-sm text-slate-500">ยังไม่มีบิลในงวดนี้ กดสร้างบิลทั้งพอร์ตได้ทันที</p> : null}
          </div>
        </section>
      ) : null}

      {tab === "units-meters" ? (
        <section className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            <input className={fieldClass()} placeholder="ค้นหาบ้านเลขที่ / เลขรหัสประจำบ้าน 11 หลัก / เลขมิเตอร์" value={query} onChange={(event) => setQuery(event.target.value)} />
            <Button disabled={busy} variant="outline" onClick={() => void run(async () => {
              const result = await upsertRentalUnitAction({
                house_no: `NEW-${Date.now().toString().slice(-4)}`,
                occupancy_status: "VACANT",
              });
              if (result.error) toast.error(result.error);
              else await reload();
            })}>เพิ่มบ้านใหม่</Button>
          </div>
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
            <p className="mb-2 text-sm font-semibold text-amber-950">📥 วางข้อมูลด่วนหลายหลัง (กู้ข้อมูลหลังน้ำท่วม 68)</p>
            <p className="mb-2 text-xs text-slate-600">บ้านเลขที่ | ชื่อผู้เช่าหรือชื่อไลน์ | ค่าเช่ารายเดือน | เลขมิเตอร์น้ำ | ทะเบียนผู้ใช้น้ำ | เลขมิเตอร์ไฟ | เลขผู้ใช้ไฟ CA | เลขรหัสประจำบ้าน 11 หลัก | โซน</p>
            <textarea className="min-h-28 w-full rounded-lg border border-amber-200 p-3 text-sm" value={bulkText} onChange={(event) => setBulkText(event.target.value)} />
            <Button className="mt-2 bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
              const result = await bulkQuickCreateLegacyUnitsAndLeasesAction(bulkText);
              if (result.error) toast.error(result.error);
              else {
                toast.success(`นำเข้า ${result.data.created} หลัง`);
                setBulkText("");
                await reload();
              }
            })}>นำเข้าข้อมูลด่วน</Button>
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            {filteredUnits.map((unit) => {
              const age = computeBuildingAgeYearsFromBe(unit.built_year_be);
              return (
                <article key={unit.id} className="space-y-3 rounded-xl border border-amber-200 bg-white p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-semibold text-slate-900">บ้านเลขที่ {unit.house_no}</h3>
                      <p className="text-xs text-slate-500">{unit.house_reg_code_11 || "ยังไม่มีเลขรหัสประจำบ้าน"} · {OCCUPANCY_LABEL[unit.occupancy_status as keyof typeof OCCUPANCY_LABEL] ?? unit.occupancy_status}</p>
                    </div>
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-950">{BUILDING_STRUCTURE_LABEL[unit.building_structure_type as BuildingStructureType] ?? unit.building_structure_type}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {unit.house_book_front_signed_url ? <img src={unit.house_book_front_signed_url} alt="ทร.14 หน้าแรก" className="h-28 w-full rounded-lg object-cover" /> : <div className="flex h-28 items-center justify-center rounded-lg bg-amber-50 text-xs text-slate-500">ยังไม่มีรูป ทร.14 หน้าแรก</div>}
                    {unit.house_book_head_signed_url ? <img src={unit.house_book_head_signed_url} alt="ทร.14 หน้าเจ้าบ้าน" className="h-28 w-full rounded-lg object-cover" /> : <div className="flex h-28 items-center justify-center rounded-lg bg-amber-50 text-xs text-slate-500">ยังไม่มีรูปหน้าเจ้าบ้าน</div>}
                  </div>
                  <p className="text-xs text-slate-600">อายุอาคาร {age ?? "-"} ปี · พื้นที่ใช้สอย {unit.usable_area_sqm ?? "-"} ตร.ม. · ค่าเช่า {money(unit.standard_monthly_rent)}</p>
                  <p className="text-xs text-slate-600">น้ำ {unit.water_meter_no || "-"} / ทะเบียน {unit.water_account_no || "-"} · ไฟ {unit.electric_meter_no || "-"} / CA {unit.electric_ca_no || "-"}</p>
                  <div className="grid gap-2 md:grid-cols-2">
                    <input className={fieldClass()} defaultValue={unit.house_no} id={`house-${unit.id}`} />
                    <input className={fieldClass()} defaultValue={unit.house_reg_code_11 ?? ""} placeholder="เลขรหัสประจำบ้าน 11 หลัก" id={`reg-${unit.id}`} />
                    <input className={fieldClass()} defaultValue={unit.water_meter_no ?? ""} placeholder="เลขมิเตอร์น้ำ" id={`wm-${unit.id}`} />
                    <input className={fieldClass()} defaultValue={unit.water_account_no ?? ""} placeholder="ทะเบียนผู้ใช้น้ำ" id={`wa-${unit.id}`} />
                    <input className={fieldClass()} defaultValue={unit.electric_meter_no ?? ""} placeholder="เลขมิเตอร์ไฟ" id={`em-${unit.id}`} />
                    <input className={fieldClass()} defaultValue={unit.electric_ca_no ?? ""} placeholder="เลข CA 12 หลัก" id={`ca-${unit.id}`} />
                    <input className={fieldClass()} defaultValue={unit.standard_monthly_rent} placeholder="ค่าเช่า" id={`rent-${unit.id}`} />
                    <select className={fieldClass()} defaultValue={unit.occupancy_status} id={`occ-${unit.id}`}>
                      <option value="OCCUPIED">มีผู้เช่า</option>
                      <option value="VACANT">ว่าง</option>
                      <option value="CARETAKER_FREE">ผู้ดูแลอยู่ฟรี</option>
                      <option value="MAINTENANCE">ซ่อมบำรุง</option>
                    </select>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" className="bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
                      const result = await upsertRentalUnitAction({
                        id: unit.id,
                        unit_code: unit.unit_code,
                        house_no: (document.getElementById(`house-${unit.id}`) as HTMLInputElement).value,
                        house_reg_code_11: (document.getElementById(`reg-${unit.id}`) as HTMLInputElement).value,
                        water_meter_no: (document.getElementById(`wm-${unit.id}`) as HTMLInputElement).value,
                        water_account_no: (document.getElementById(`wa-${unit.id}`) as HTMLInputElement).value,
                        electric_meter_no: (document.getElementById(`em-${unit.id}`) as HTMLInputElement).value,
                        electric_ca_no: (document.getElementById(`ca-${unit.id}`) as HTMLInputElement).value,
                        standard_monthly_rent: Number((document.getElementById(`rent-${unit.id}`) as HTMLInputElement).value),
                        occupancy_status: (document.getElementById(`occ-${unit.id}`) as HTMLSelectElement).value,
                        unit_name_th: unit.unit_name_th,
                        estate_id: unit.estate_id,
                        building_structure_type: unit.building_structure_type,
                        usable_area_sqm: unit.usable_area_sqm,
                        built_year_be: unit.built_year_be,
                      });
                      if (result.error) toast.error(result.error);
                      else await reload();
                    })}>บันทึกบ้าน/มิเตอร์</Button>
                    <label className="inline-flex cursor-pointer items-center rounded-lg border border-amber-200 px-3 py-1.5 text-sm">
                      อัปโหลด ทร.14 หน้าแรก
                      <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void run(() => uploadVault("HOUSE_BOOK_FRONT", unit.id, file, `ทร.14 หน้าแรก บ้าน ${unit.house_no}`));
                      }} />
                    </label>
                    <label className="inline-flex cursor-pointer items-center rounded-lg border border-amber-200 px-3 py-1.5 text-sm">
                      อัปโหลดหน้าเจ้าบ้าน
                      <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void run(() => uploadVault("HOUSE_BOOK_HEAD", unit.id, file, `ทร.14 หน้าเจ้าบ้าน บ้าน ${unit.house_no}`));
                      }} />
                    </label>
                    <label className="inline-flex cursor-pointer items-center rounded-lg border border-amber-200 px-3 py-1.5 text-sm">
                      🤖 สแกนอ่านเล่มทะเบียนบ้าน OCR
                      <input type="file" accept="image/*" className="hidden" onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (!file) return;
                        void run(async () => {
                          const prepared = await prepareUploadFile(file);
                          const result = await scanPropertyDeedOrHouseBookOcrAction({
                            kind: "HOUSE_BOOK",
                            mimeType: prepared.type,
                            base64Data: await fileToBase64(prepared),
                          });
                          if (result.error || !result.data || !("houseNo" in result.data)) {
                            toast.error(result.error || "OCR ไม่สำเร็จ");
                            return;
                          }
                          const ocr = result.data;
                          await upsertRentalUnitAction({
                            id: unit.id,
                            unit_code: unit.unit_code,
                            house_no: ocr.houseNo || unit.house_no,
                            house_reg_code_11: ocr.houseRegCode11,
                            house_reg_office: ocr.houseRegOffice,
                            house_head_name: ocr.houseHeadName,
                            address: ocr.address,
                            built_year_be: ocr.builtYearBe,
                            unit_name_th: unit.unit_name_th,
                          });
                          await uploadVault("HOUSE_BOOK_FRONT", unit.id, prepared, `ทร.14 บ้าน ${unit.house_no}`);
                        });
                      }} />
                    </label>
                    {unit.house_book_front_document ? <Button size="sm" variant="outline" onClick={() => setVaultDoc(unit.house_book_front_document)}>🖨️ พิมพ์สำเนาขีดคร่อม</Button> : null}
                    {unit.house_book_head_document ? <Button size="sm" variant="outline" onClick={() => setVaultDoc(unit.house_book_head_document)}>พิมพ์หน้าเจ้าบ้าน</Button> : null}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}

      {tab === "tenants-deposits" ? (
        <section className="space-y-4">
          <div className="rounded-xl border border-amber-200 bg-white p-4">
            <h3 className="mb-3 font-semibold">เพิ่มผู้เช่าและสัญญา</h3>
            <div className="grid gap-2 md:grid-cols-3">
              <select className={fieldClass()} id="lease-unit">
                <option value="">เลือกบ้าน</option>
                {data.units.map((unit) => <option key={unit.id} value={unit.id}>{unit.house_no}</option>)}
              </select>
              <input className={fieldClass()} id="lease-name" placeholder="ชื่อผู้เช่า" />
              <input className={fieldClass()} id="lease-rent" placeholder="ค่าเช่า" />
              <select className={fieldClass()} id="lease-origin" defaultValue="LEGACY_PRE_2570">
                <option value="LEGACY_PRE_2570">ผู้เช่าเดิมก่อนปี 2570</option>
                <option value="NEW_CORP_2570">ผู้เช่าใหม่ตั้งแต่ปี 2570</option>
              </select>
              <select className={fieldClass()} id="lease-purpose" defaultValue="RESIDENTIAL">
                <option value="RESIDENTIAL">อยู่อาศัย</option>
                <option value="COMMERCIAL">พาณิชยกรรม</option>
                <option value="LAND_LEASE">เช่าที่ดิน</option>
              </select>
              <input className={fieldClass()} id="lease-deposit" placeholder="เงินประกัน" />
            </div>
            <Button className="mt-3 bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
              const unitId = (document.getElementById("lease-unit") as HTMLSelectElement).value;
              const result = await upsertTenantAndLeaseAction({
                unit_id: unitId,
                display_name: (document.getElementById("lease-name") as HTMLInputElement).value,
                monthly_rent: Number((document.getElementById("lease-rent") as HTMLInputElement).value),
                lease_origin: (document.getElementById("lease-origin") as HTMLSelectElement).value,
                lease_usage_purpose: (document.getElementById("lease-purpose") as HTMLSelectElement).value,
                agreed_deposit_amount: Number((document.getElementById("lease-deposit") as HTMLInputElement).value),
              });
              if (result.error) toast.error(result.error);
              else await reload();
            })}>บันทึกผู้เช่า/สัญญา</Button>
          </div>
          <div className="grid gap-3">
            {data.leases.map((lease) => {
              const unit = unitsById.get(lease.unit_id);
              const tenant = tenantsById.get(lease.tenant_id);
              return (
                <article key={lease.id} className="rounded-xl border border-amber-200 bg-white p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold">{lease.contract_no} · บ้าน {unit?.house_no}</h3>
                    <span className={`rounded-full px-2 py-0.5 text-xs ${LEASE_ORIGIN_BADGE[lease.lease_origin as LeaseOrigin] ?? "bg-slate-100"}`}>{LEASE_ORIGIN_LABEL[lease.lease_origin as LeaseOrigin] ?? lease.lease_origin}</span>
                    <span className={`rounded-full px-2 py-0.5 text-xs ${DEPOSIT_HOLDER_BADGE[lease.deposit_holder_type as DepositHolderType] ?? "bg-slate-100"}`}>{DEPOSIT_HOLDER_LABEL[lease.deposit_holder_type as DepositHolderType] ?? lease.deposit_holder_type}</span>
                    <span className={`rounded-full px-2 py-0.5 text-xs ${DEPOSIT_VERIFICATION_BADGE[lease.deposit_verification_status as DepositVerificationStatus] ?? "bg-slate-100"}`}>{DEPOSIT_VERIFICATION_LABEL[lease.deposit_verification_status as DepositVerificationStatus] ?? lease.deposit_verification_status}</span>
                  </div>
                  <p className="mt-2 text-sm text-slate-600">{tenant?.display_name} · {LEASE_USAGE_LABEL[lease.lease_usage_purpose as keyof typeof LEASE_USAGE_LABEL] ?? lease.lease_usage_purpose} · ค่าเช่า {money(lease.monthly_rent)} · ประกัน {money(lease.agreed_deposit_amount)}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => { setPrintKind("REPLACEMENT_ADDENDUM"); setPrintLeaseId(lease.id); }}>พิมพ์บันทึกทดแทน 1 หน้า</Button>
                    <Button size="sm" variant="outline" onClick={() => { setPrintKind("DEPOSIT_RECEIPT"); setPrintLeaseId(lease.id); }}>พิมพ์ใบรับเงินประกัน</Button>
                    <label className="inline-flex cursor-pointer items-center rounded-lg border border-amber-200 px-3 py-1.5 text-sm">
                      อัปโหลดสัญญา PDF
                      <input type="file" accept="application/pdf,image/*" className="hidden" onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void run(() => uploadVault("LEASE_CONTRACT", lease.id, file, `สัญญาเช่า ${lease.contract_no}`));
                      }} />
                    </label>
                    {lease.contract_document ? <Button size="sm" variant="outline" onClick={() => setVaultDoc(lease.contract_document)}>พิมพ์สำเนาสัญญา</Button> : null}
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
                      const result = await upsertTenantAndLeaseAction({
                        tenant_id: lease.tenant_id,
                        lease_id: lease.id,
                        unit_id: lease.unit_id,
                        display_name: tenant?.display_name || "ผู้เช่า",
                        monthly_rent: lease.monthly_rent,
                        lease_origin: lease.lease_origin,
                        lease_usage_purpose: lease.lease_usage_purpose,
                        agreed_deposit_amount: lease.agreed_deposit_amount,
                        deposit_verification_status: lease.deposit_verification_status === "UNVERIFIED_FLOOD_LOSS" ? "TENANT_DECLARED" : lease.deposit_verification_status === "TENANT_DECLARED" ? "MUTUALLY_CONFIRMED" : lease.deposit_verification_status,
                      });
                      if (result.error) toast.error(result.error);
                      else await reload();
                    })}>เลื่อนขั้นยืนยันเงินประกัน</Button>
                    <Button size="sm" className="bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
                      const deductions = Number(window.prompt("ยอดหักเงินประกัน", "0") ?? "0");
                      const result = await settleLeaseMoveOutDepositAction({ lease_id: lease.id, deductions });
                      if (result.error) toast.error(result.error);
                      else {
                        toast.success(`คืนเงินประกัน ${money(result.data.refund)}`);
                        await reload();
                      }
                    })}>Move-Out เคลียร์เงินประกัน</Button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}

      {tab === "slips-kbank" ? (
        <section className="grid gap-4 lg:grid-cols-2">
          <div
            className="rounded-xl border border-dashed border-amber-300 bg-white p-5"
            onDragOver={(event: ReactDragEvent<HTMLDivElement>) => { event.preventDefault(); event.stopPropagation(); }}
            onDrop={(event: ReactDragEvent<HTMLDivElement>) => {
              event.preventDefault();
              event.stopPropagation();
              const file = event.dataTransfer.files?.[0];
              if (!file) return;
              void run(async () => {
                const prepared = await prepareUploadFile(file);
                const ocr = await scanPropertyTransferSlipOcrAction({ mimeType: prepared.type, base64Data: await fileToBase64(prepared) });
                if (ocr.error || !ocr.data) {
                  toast.error(ocr.error || "อ่านสลิปไม่สำเร็จ");
                  return;
                }
                const invoiceId = ocr.data.rankedInvoiceIds[0];
                toast.success(invoiceId ? `จับคู่บิลแนะนำแล้ว ยอด ${money(ocr.data.amount)}` : `อ่านสลิปได้ ${money(ocr.data.amount)}`);
                if (invoiceId) {
                  const recorded = await recordRentOrDepositPaymentAction({
                    payment_kind: "RENT",
                    invoice_id: invoiceId,
                    amount_received: ocr.data.amount ?? 0,
                    transfer_date: ocr.data.transferDate,
                    transfer_time: ocr.data.transferTime,
                    trans_ref: ocr.data.transRef,
                    sender_bank: ocr.data.senderBank,
                    sender_name: ocr.data.senderName,
                    sender_account: ocr.data.senderAccount,
                    payee_name: ocr.data.payeeName,
                    payee_account: ocr.data.payeeAccount,
                    slip_mime_type: prepared.type,
                    slip_base64: await fileToBase64(prepared),
                    receiving_channel_bucket: (ocr.data.payeeAccount || "").includes("3041") ? "LEGACY_TRANSITION_ACCOUNT" : "CORP_KBANK",
                    receiving_bank_account_id: defaultBank?.id ?? null,
                  });
                  if (recorded.error) toast.error(recorded.error);
                  else await reload();
                }
              });
            }}
          >
            <h3 className="font-semibold">วางสลิปโอนเพื่อ OCR</h3>
            <p className="mt-1 text-sm text-slate-500">ระบบจัดอันดับจากบ้านเลขที่ในบันทึก, บัญชีผู้โอนที่จำไว้ และยอดเงิน รวมบัญชีช่วงเปลี่ยนผ่าน x3041</p>
            <input className="mt-3" type="file" accept="image/*" onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              const drop = event.currentTarget;
              drop.dispatchEvent(new Event("noop"));
              void run(async () => {
                const prepared = await prepareUploadFile(file);
                const ocr = await scanPropertyTransferSlipOcrAction({ mimeType: prepared.type, base64Data: await fileToBase64(prepared) });
                if (ocr.error || !ocr.data) toast.error(ocr.error || "อ่านสลิปไม่สำเร็จ");
                else toast.success(`อ่านสลิป ${money(ocr.data.amount)} · แนะนำ ${ocr.data.rankedInvoiceIds.length} บิล`);
              });
            }} />
          </div>
          <div className="rounded-xl border border-amber-200 bg-white p-5">
            <h3 className="font-semibold">นำเข้า Statement กสิกรไทย</h3>
            <p className="mt-1 text-sm text-slate-500">รองรับ CSV/Excel ของบัญชี {CORP_KBANK_ACCOUNT_NO} ชื่อบัญชี {CORP_KBANK_ACCOUNT_NAME}</p>
            <input className="mt-3" type="file" accept=".csv,.xlsx,.xls" onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              void run(async () => {
                const result = await importPropKbankStatementAction({
                  fileName: file.name,
                  mimeType: file.type,
                  base64Data: await fileToBase64(file),
                  bank_account_id: defaultBank?.id ?? null,
                  account_no: defaultBank?.account_no ?? CORP_KBANK_ACCOUNT_NO,
                });
                if (result.error) toast.error(result.error);
                else {
                  toast.success(`นำเข้า ${result.data.inserted} รายการ ข้ามซ้ำ ${result.data.skipped}`);
                  await reload();
                }
              });
            }} />
            <div className="mt-4 max-h-80 space-y-2 overflow-y-auto">
              {data.statementLines.filter((line) => line.deposit_amount > 0).map((line) => (
                <div key={line.id} className="rounded-lg border border-amber-100 p-3 text-sm">
                  <p>{formatThaiDate(line.tx_date)} · {money(line.deposit_amount)} · {line.match_status}</p>
                  <p className="text-xs text-slate-500">{line.description} · {line.payer_hint}</p>
                  {line.match_status === "UNMATCHED" ? (
                    <div className="mt-2 flex gap-2">
                      <select className={fieldClass()} id={`match-${line.id}`}>
                        <option value="">เลือกบิลค้าง</option>
                        {data.invoices.filter((invoice) => invoice.payment_status !== "PAID").map((invoice) => (
                          <option key={invoice.id} value={invoice.id}>{invoice.invoice_no} · {unitsById.get(invoice.unit_id)?.house_no} · {money(invoice.expected_net_transfer)}</option>
                        ))}
                      </select>
                      <Button size="sm" className="bg-amber-900 hover:bg-amber-950" onClick={() => void run(async () => {
                        const invoiceId = (document.getElementById(`match-${line.id}`) as HTMLSelectElement).value;
                        const result = await matchPropStatementLineToInvoiceAction({ statement_line_id: line.id, invoice_id: invoiceId });
                        if (result.error) toast.error(result.error);
                        else await reload();
                      })}>จับคู่ 1 คลิก</Button>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        </section>
      ) : null}

      {tab === "vacant-expenses" ? (
        <section className="space-y-3">
          {data.units.filter((unit) => unit.occupancy_status === "VACANT").map((unit) => (
            <article key={unit.id} className="rounded-xl border border-amber-200 bg-white p-4">
              <h3 className="font-semibold">บ้านว่าง {unit.house_no}</h3>
              <p className="text-sm text-slate-600">ทะเบียนน้ำ {unit.water_account_no || "-"} · CA ไฟ {unit.electric_ca_no || "-"}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard.writeText(unit.water_account_no || ""); toast.success("คัดลอกทะเบียนผู้ใช้น้ำแล้ว"); }}>คัดลอกทะเบียนน้ำไป K PLUS</Button>
                <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard.writeText(unit.electric_ca_no || ""); toast.success("คัดลอกเลข CA แล้ว"); }}>คัดลอก CA ไฟไป K PLUS</Button>
              </div>
              <div className="mt-3 grid gap-2 md:grid-cols-4">
                <input className={fieldClass()} id={`vac-w-${unit.id}`} placeholder="ค่าน้ำขั้นต่ำ" />
                <input className={fieldClass()} id={`vac-e-${unit.id}`} placeholder="ค่าไฟขั้นต่ำ" />
                <input className={fieldClass()} id={`vac-n-${unit.id}`} placeholder="หมายเหตุ" />
                <Button className="bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
                  const result = await upsertUnitHoldingExpenseAction({
                    unit_id: unit.id,
                    water_amount: Number((document.getElementById(`vac-w-${unit.id}`) as HTMLInputElement).value),
                    electric_amount: Number((document.getElementById(`vac-e-${unit.id}`) as HTMLInputElement).value),
                    notes: (document.getElementById(`vac-n-${unit.id}`) as HTMLInputElement).value,
                    paid_from_bank_account_id: defaultBank?.id ?? null,
                    period_ym: periodYm,
                  });
                  if (result.error) toast.error(result.error);
                  else await reload();
                })}>บันทึกค่ารักษามิเตอร์</Button>
              </div>
            </article>
          ))}
          <div className="rounded-xl border border-amber-200 bg-white p-4">
            <h3 className="mb-2 font-semibold">ประวัติค่าใช้จ่ายบ้านว่าง</h3>
            {data.holdingExpenses.map((expense) => (
              <div key={expense.id} className="flex items-center justify-between border-t border-amber-50 py-2 text-sm">
                <span>{unitsById.get(expense.unit_id)?.house_no} · {expense.period_ym} · {money(expense.total_amount)}</span>
                <Button size="sm" variant="outline" onClick={() => void run(async () => {
                  const result = await deleteUnitHoldingExpenseAction(expense.id);
                  if (result.error) toast.error(result.error);
                  else await reload();
                })}>ลบ</Button>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {tab === "land-tax" ? (
        <section className="space-y-5">
          <div className="rounded-xl border border-amber-200 bg-white p-4">
            <h3 className="font-semibold">ทะเบียนโฉนดที่ดิน</h3>
            <div className="mt-3 grid gap-2 md:grid-cols-4">
              <input className={fieldClass()} id="estate-code" placeholder="รหัสแปลง" />
              <input className={fieldClass()} id="estate-name" placeholder="ชื่อแปลง" />
              <input className={fieldClass()} id="estate-deed" placeholder="เลขโฉนด" />
              <input className={fieldClass()} id="estate-appraised" placeholder="ราคาประเมิน" />
            </div>
            <Button className="mt-3 bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
              const result = await upsertLandEstateAction({
                estate_code: (document.getElementById("estate-code") as HTMLInputElement).value,
                estate_name_th: (document.getElementById("estate-name") as HTMLInputElement).value,
                usage_category: "RENTAL_PROPERTY",
                title_deed_no: (document.getElementById("estate-deed") as HTMLInputElement).value,
                appraised_value_baht: Number((document.getElementById("estate-appraised") as HTMLInputElement).value),
              });
              if (result.error) toast.error(result.error);
              else await reload();
            })}>บันทึกแปลงโฉนด</Button>
          </div>
          {data.estates.map((estate) => {
            const linked = data.units.filter((unit) => unit.estate_id === estate.id);
            const sqWah = totalSqWahFromRaiNganWah(estate.area_rai, estate.area_ngan, estate.area_sq_wah);
            return (
              <article key={estate.id} className="space-y-3 rounded-xl border border-amber-200 bg-white p-4">
                <h3 className="font-semibold">{estate.estate_name_th} · โฉนด {estate.title_deed_no || "-"}</h3>
                <p className="text-sm text-slate-600">เนื้อที่ {estate.area_rai}-{estate.area_ngan}-{estate.area_sq_wah} ({sqWah} ตร.ว.) · ประเมิน {money(estate.appraised_value_baht)}</p>
                <div className="grid gap-2 md:grid-cols-2">
                  {estate.deed_front_signed_url ? <img src={estate.deed_front_signed_url} alt="โฉนดด้านหน้า" className="h-36 w-full rounded-lg object-cover" /> : <div className="flex h-36 items-center justify-center rounded-lg bg-amber-50 text-xs">ยังไม่มีรูปโฉนดด้านหน้า</div>}
                  {estate.deed_back_signed_url ? <img src={estate.deed_back_signed_url} alt="สารบัญจดทะเบียนด้านหลัง" className="h-36 w-full rounded-lg object-cover" /> : <div className="flex h-36 items-center justify-center rounded-lg bg-amber-50 text-xs">ยังไม่มีรูปสารบัญด้านหลัง</div>}
                </div>
                <div className="flex flex-wrap gap-2">
                  <label className="inline-flex cursor-pointer items-center rounded-lg border border-amber-200 px-3 py-1.5 text-sm">
                    อัปโหลดโฉนดด้านหน้า
                    <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) void run(() => uploadVault("DEED_FRONT", estate.id, file, `โฉนดด้านหน้า ${estate.title_deed_no || estate.estate_code}`));
                    }} />
                  </label>
                  <label className="inline-flex cursor-pointer items-center rounded-lg border border-amber-200 px-3 py-1.5 text-sm">
                    อัปโหลดสารบัญด้านหลัง
                    <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) void run(() => uploadVault("DEED_BACK", estate.id, file, `สารบัญโฉนด ${estate.title_deed_no || estate.estate_code}`));
                    }} />
                  </label>
                  <label className="inline-flex cursor-pointer items-center rounded-lg border border-amber-200 px-3 py-1.5 text-sm">
                    🤖 สแกนอ่านโฉนด OCR
                    <input type="file" accept="image/*" className="hidden" onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (!file) return;
                      void run(async () => {
                        const prepared = await prepareUploadFile(file);
                        const result = await scanPropertyDeedOrHouseBookOcrAction({
                          kind: "LAND_DEED",
                          mimeType: prepared.type,
                          base64Data: await fileToBase64(prepared),
                        });
                        if (result.error || !result.data || !("titleDeedNo" in result.data)) {
                          toast.error(result.error || "OCR โฉนดไม่สำเร็จ");
                          return;
                        }
                        const ocr = result.data;
                        await upsertLandEstateAction({
                          id: estate.id,
                          estate_code: estate.estate_code,
                          estate_name_th: estate.estate_name_th,
                          usage_category: estate.usage_category,
                          title_deed_no: ocr.titleDeedNo,
                          land_no: ocr.landNo,
                          survey_page_no: ocr.surveyPageNo,
                          cadastral_sheet: ocr.cadastralSheet,
                          area_rai: ocr.areaRai,
                          area_ngan: ocr.areaNgan,
                          area_sq_wah: ocr.areaSqWah,
                          province: ocr.province,
                          district: ocr.district,
                          subdistrict: ocr.subdistrict,
                          owner_holder_name: ocr.ownerHolderName,
                          appraised_value_baht: estate.appraised_value_baht,
                        });
                        await uploadVault("DEED_FRONT", estate.id, prepared, `โฉนด ${ocr.titleDeedNo || estate.estate_code}`);
                      });
                    }} />
                  </label>
                  {estate.deed_front_document ? <Button size="sm" variant="outline" onClick={() => setVaultDoc(estate.deed_front_document)}>🖨️ พิมพ์สำเนาโฉนดขีดคร่อม</Button> : null}
                  {estate.deed_back_document ? <Button size="sm" variant="outline" onClick={() => setVaultDoc(estate.deed_back_document)}>พิมพ์สารบัญด้านหลัง</Button> : null}
                </div>
                <div>
                  <p className="text-sm font-medium">บ้านบนโฉนดนี้</p>
                  {linked.length === 0 ? <p className="text-xs text-slate-500">ยังไม่ผูกบ้าน — เลือกแปลงในแท็บบ้านเช่าเมื่อบันทึกยูนิต</p> : linked.map((unit) => (
                    <p key={unit.id} className="text-sm text-slate-600">บ้าน {unit.house_no} · ทร.14 {unit.house_reg_code_11 || "-"} · {LEASE_USAGE_LABEL[(data.leases.find((lease) => lease.unit_id === unit.id && lease.contract_status === "ACTIVE")?.lease_usage_purpose as keyof typeof LEASE_USAGE_LABEL) ?? "RESIDENTIAL"]}</p>
                  ))}
                </div>
              </article>
            );
          })}

          <div className="rounded-xl border border-amber-200 bg-white p-4">
            <h3 className="font-semibold">ตารางตรวจชนใบประเมินภาษีที่ดินรายปี (ภ.ด.ส.3 / ภ.ด.ส.6)</h3>
            <div className="mt-3 grid gap-2 md:grid-cols-4">
              <select className={fieldClass()} id="tax-estate">
                <option value="">เลือกแปลง</option>
                {data.estates.map((estate) => <option key={estate.id} value={estate.id}>{estate.estate_name_th}</option>)}
              </select>
              <input className={fieldClass()} id="tax-year" placeholder="ปีภาษี พ.ศ." defaultValue="2570" />
              <input className={fieldClass()} id="tax-billed" placeholder="ยอดที่เทศบาลเรียกเก็บ" />
              <input className={fieldClass()} id="tax-notice" type="date" />
            </div>
            <Button className="mt-3 bg-amber-900 hover:bg-amber-950" disabled={busy} onClick={() => void run(async () => {
              const result = await upsertLandTaxAssessmentAction({
                estate_id: (document.getElementById("tax-estate") as HTMLSelectElement).value,
                tax_year_be: Number((document.getElementById("tax-year") as HTMLInputElement).value),
                authority_billed_tax: Number((document.getElementById("tax-billed") as HTMLInputElement).value),
                notice_received_date: (document.getElementById("tax-notice") as HTMLInputElement).value,
                actual_usage_category: "RESIDENTIAL",
              });
              if (result.error) toast.error(result.error);
              else await reload();
            })}>บันทึกใบประเมินและคำนวณภาษีระบบ</Button>
            <div className="mt-4 overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-amber-50 text-left">
                  <tr>
                    <th className="px-3 py-2">ปี</th>
                    <th className="px-3 py-2">แปลง</th>
                    <th className="px-3 py-2">ระบบ</th>
                    <th className="px-3 py-2">เทศบาล</th>
                    <th className="px-3 py-2">อุทธรณ์</th>
                    <th className="px-3 py-2">สถานะ</th>
                    <th className="px-3 py-2">เอกสาร</th>
                  </tr>
                </thead>
                <tbody>
                  {data.assessments.map((row) => {
                    const estate = data.estates.find((item) => item.id === row.estate_id);
                    return (
                      <tr key={row.id} className={`border-t ${row.misclassification_alert ? "bg-rose-50" : ""}`}>
                        <td className="px-3 py-2">{row.tax_year_be}</td>
                        <td className="px-3 py-2">{estate?.estate_name_th}</td>
                        <td className="px-3 py-2">{money(row.system_estimated_tax)}</td>
                        <td className="px-3 py-2">{money(row.authority_billed_tax)}</td>
                        <td className="px-3 py-2">{row.appeal_deadline_date ? `${formatThaiDate(row.appeal_deadline_date)} (${row.appeal_days_remaining ?? "-"} วัน)` : "-"}</td>
                        <td className="px-3 py-2"><span className={`rounded-full px-2 py-0.5 text-xs ${LAND_TAX_AUDIT_BADGE[row.audit_status as LandTaxAuditStatus] ?? ""}`}>{LAND_TAX_AUDIT_LABEL[row.audit_status as LandTaxAuditStatus] ?? row.audit_status}</span>{row.misclassification_alert ? <div className="text-xs text-rose-700">แจ้งเตือนจัดประเภทผิด อาจถูกประเมินสูงกว่าที่ควรราว 15 เท่า</div> : null}</td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap gap-1">
                            <label className="cursor-pointer text-xs underline">
                              แนบ ภ.ด.ส.
                              <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(event) => {
                                const file = event.target.files?.[0];
                                if (file) void run(() => uploadVault("PDS_NOTICE", row.id, file, `ภ.ด.ส. ${row.tax_year_be}`));
                              }} />
                            </label>
                            <label className="cursor-pointer text-xs underline">
                              แนบใบเสร็จภาษี
                              <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(event) => {
                                const file = event.target.files?.[0];
                                if (file) void run(() => uploadVault("LAND_TAX_RECEIPT", row.id, file, `ใบเสร็จภาษีที่ดิน ${row.tax_year_be}`));
                              }} />
                            </label>
                            {row.pds_notice_document ? <button type="button" className="text-xs underline" onClick={() => setVaultDoc(row.pds_notice_document)}>พิมพ์สำเนา ภ.ด.ส.</button> : null}
                            <button type="button" className="text-xs text-rose-700 underline" onClick={() => void run(async () => {
                              const result = await deleteLandTaxAssessmentAction(row.id);
                              if (result.error) toast.error(result.error);
                              else await reload();
                            })}>ลบ</button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      ) : null}

      <CorporateCertifiedCopyModal document={vaultDoc} branches={[]} onClose={() => setVaultDoc(null)} />
      <RentDocumentPrintModal
        open={Boolean(printKind)}
        context={printKind ? {
          kind: printKind,
          unit: printUnit,
          tenant: printTenant,
          lease: printLease,
          invoice: printInvoice,
          payment: printPayment,
        } : null}
        onClose={() => { setPrintKind(null); setPrintInvoiceId(null); setPrintLeaseId(null); setPrintPaymentId(null); }}
      />
    </div>
  );
}
