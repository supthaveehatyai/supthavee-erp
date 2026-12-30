"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { removeHoldingMapImageAction, resolveGoogleMapsShortUrlCoordinatesAction, saveHoldingBranchProfileAction, saveLegalEntityAction, uploadHoldingMapImageAction } from "@/lib/actions/holding-entities";
import { parseCoordinatesFromMapInput } from "@/lib/system/pure/branch-geofence";
import { bangkokNowParts, buildStorefrontHoursFromPreset, evaluateRealtimeStoreStatus, formatStorefrontScheduleLines, normalizeStorefrontHours, type StorefrontDaySlot, type StorefrontScheduleMode } from "@/lib/holding/storefront-hours";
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

const DAY_LABELS = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
const HOUR_MODES: { value: StorefrontScheduleMode; label: string }[] = [
  { value: "DAILY_SAME", label: "เปิดทุกวัน (อาทิตย์–เสาร์) เวลาเดียวกัน" },
  { value: "MON_SAT_SUN_CLOSED", label: "เปิด จันทร์–เสาร์ (หยุดวันอาทิตย์)" },
  { value: "WEEKDAY_WEEKEND", label: "แยกวันจันทร์–ศุกร์ และ เสาร์–อาทิตย์" },
  { value: "CUSTOM_7DAY", label: "กำหนดแยกรายวันทั้ง 7 วัน (อาทิตย์–เสาร์)" },
];

function HoursPanel({ seed }: { seed: Pick<LegalEntityRow, "is_hours_published" | "storefront_hours_json" | "last_order_before_close_min" | "holiday_override_start" | "holiday_override_end" | "holiday_override_mode" | "holiday_override_open" | "holiday_override_close" | "holiday_override_note" | "lineman_url" | "grabfood_url"> & { command: string; branchStatus?: string | null; targetOpenDate?: string | null } }) {
  const normalized = normalizeStorefrontHours(seed.storefront_hours_json);
  const [published, setPublished] = useState(seed.is_hours_published);
  const [mode, setMode] = useState<StorefrontScheduleMode>(normalized.mode);
  const [dailyOpen, setDailyOpen] = useState(normalized.days["1"].open);
  const [dailyClose, setDailyClose] = useState(normalized.days["1"].close);
  const [weekendOpen, setWeekendOpen] = useState(normalized.days["6"].open);
  const [weekendClose, setWeekendClose] = useState(normalized.days["6"].close);
  const [custom, setCustom] = useState<Record<string, StorefrontDaySlot>>(normalized.days);
  const [lastOrder, setLastOrder] = useState(seed.last_order_before_close_min ? String(seed.last_order_before_close_min) : "");
  const [holidayStart, setHolidayStart] = useState(seed.holiday_override_start ?? "");
  const [holidayEnd, setHolidayEnd] = useState(seed.holiday_override_end ?? "");
  const [holidayMode, setHolidayMode] = useState(seed.holiday_override_mode ?? "");
  const [holidayOpen, setHolidayOpen] = useState(seed.holiday_override_open ?? "");
  const [holidayClose, setHolidayClose] = useState(seed.holiday_override_close ?? "");
  const [holidayNote, setHolidayNote] = useState(seed.holiday_override_note ?? "");
  const hours = buildStorefrontHoursFromPreset(mode, { dailyOpen, dailyClose, weekendOpen, weekendClose, sundayClosed: mode === "MON_SAT_SUN_CLOSED", customDays: custom, note: normalized.note });
  const last = lastOrder.trim() ? Math.max(0, Number(lastOrder) || 0) : null;
  const holiday = { start: holidayStart || null, end: holidayEnd || null, mode: holidayMode === "CLOSED" || holidayMode === "CUSTOM_HOURS" ? holidayMode as "CLOSED" | "CUSTOM_HOURS" : null, open: holidayOpen || null, close: holidayClose || null, note: holidayNote || null };
  const live = evaluateRealtimeStoreStatus({ isHoursPublished: published, hours, lastOrderBeforeCloseMin: last, branchStatus: seed.branchStatus, targetOpenDate: seed.targetOpenDate, holiday });
  const today = bangkokNowParts().date;
  const holidayPhase = !holiday.start || !holiday.end || !holiday.mode ? "ไม่มีประกาศ" : today > holiday.end ? "หมดอายุแล้ว — กลับสู่เวลาปกติอัตโนมัติ" : today < holiday.start ? "รอมีผล" : "มีผลอยู่ในขณะนี้";
  const preview = [live.badgeText, ...(published ? formatStorefrontScheduleLines(hours, last) : []), live.activeHolidayRangeText, live.upcomingHolidayText].filter(Boolean).join("\n");
  return (
    <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">🕒 เวลาเปิด–ปิดหน้าร้าน & ส่วนเสริม #เวลาทำการ</p>
        <button type="button" className="rounded-full border bg-white px-3 py-1 text-xs" onClick={() => copy(seed.command, "คำสั่ง")}>🕒 คัดลอก #เวลาทำการ</button>
      </div>
      <input type="hidden" name="is_hours_published" value={published ? "true" : "false"} />
      <input type="hidden" name="storefront_hours_json" value={JSON.stringify(hours)} />
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={published} onChange={(event) => setPublished(event.target.checked)} /> เปิดแสดงเวลาทำการให้ลูกค้าเห็นใน LINE (#เวลาทำการ / #แผนที่)</label>
      <select value={mode} onChange={(event) => setMode(event.target.value as StorefrontScheduleMode)} className={FIELD}>{HOUR_MODES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select>
      {mode === "CUSTOM_7DAY" ? (
        <div className="grid gap-2">{[0, 1, 2, 3, 4, 5, 6].map((day) => (
          <div key={day} className="grid grid-cols-[5rem_1fr_1fr_auto] items-center gap-2 text-sm">
            <span>{DAY_LABELS[day]}</span>
            <input type="time" value={custom[String(day)].open} onChange={(event) => setCustom({ ...custom, [String(day)]: { ...custom[String(day)], open: event.target.value } })} className={FIELD} />
            <input type="time" value={custom[String(day)].close} onChange={(event) => setCustom({ ...custom, [String(day)]: { ...custom[String(day)], close: event.target.value } })} className={FIELD} />
            <label className="text-xs"><input type="checkbox" checked={custom[String(day)].closed} onChange={(event) => setCustom({ ...custom, [String(day)]: { ...custom[String(day)], closed: event.target.checked } })} /> หยุด</label>
          </div>
        ))}</div>
      ) : (
        <div className="grid gap-2 md:grid-cols-2">
          <input type="time" value={dailyOpen} onChange={(event) => setDailyOpen(event.target.value)} className={FIELD} />
          <input type="time" value={dailyClose} onChange={(event) => setDailyClose(event.target.value)} className={FIELD} />
          {mode === "WEEKDAY_WEEKEND" ? <>
            <input type="time" value={weekendOpen} onChange={(event) => setWeekendOpen(event.target.value)} className={FIELD} />
            <input type="time" value={weekendClose} onChange={(event) => setWeekendClose(event.target.value)} className={FIELD} />
          </> : null}
        </div>
      )}
      <input name="last_order_before_close_min" value={lastOrder} onChange={(event) => setLastOrder(event.target.value)} inputMode="numeric" className={FIELD} placeholder="ปิดรับออเดอร์สุดท้าย (Last Order) ก่อนร้านปิด (นาที — เว้นว่างได้)" />
      <details className="rounded border border-slate-200 bg-white p-3">
        <summary className="cursor-pointer text-sm font-semibold">🗓️ ประกาศวันหยุดพิเศษ / เวลาเปิด-ปิดชั่วคราว (หมดอายุกลับสู่ปกติอัตโนมัติ)</summary>
        <div className="mt-3 grid gap-2 md:grid-cols-2">
          <input type="date" name="holiday_override_start" value={holidayStart} onChange={(event) => setHolidayStart(event.target.value)} className={FIELD} />
          <input type="date" name="holiday_override_end" value={holidayEnd} onChange={(event) => setHolidayEnd(event.target.value)} className={FIELD} />
          <select name="holiday_override_mode" value={holidayMode} onChange={(event) => setHolidayMode(event.target.value)} className={FIELD}><option value="">ไม่มีประกาศ</option><option value="CLOSED">หยุดทำการชั่วคราว</option><option value="CUSTOM_HOURS">เปิดเวลาพิเศษ</option></select>
          <p className="self-center text-xs text-slate-600">สถานะประกาศ: {holidayPhase}</p>
          <input type="time" name="holiday_override_open" value={holidayOpen} onChange={(event) => setHolidayOpen(event.target.value)} className={FIELD} />
          <input type="time" name="holiday_override_close" value={holidayClose} onChange={(event) => setHolidayClose(event.target.value)} className={FIELD} />
          <input name="holiday_override_note" value={holidayNote} onChange={(event) => setHolidayNote(event.target.value)} className={`${FIELD} md:col-span-2`} placeholder="หมายเหตุแจ้งลูกค้า" />
          <button type="button" className="rounded border px-3 py-2 text-xs" onClick={() => { setHolidayStart(""); setHolidayEnd(""); setHolidayMode(""); setHolidayOpen(""); setHolidayClose(""); setHolidayNote(""); }}>ล้างประกาศ</button>
        </div>
      </details>
      <input name="lineman_url" defaultValue={seed.lineman_url ?? ""} className={FIELD} placeholder="🛵 ลิงก์ร้าน LINE MAN (https://... เว้นว่างได้)" />
      <input name="grabfood_url" defaultValue={seed.grabfood_url ?? ""} className={FIELD} placeholder="🟢 ลิงก์ร้าน GrabFood (https://... เว้นว่างได้)" />
      <pre className="whitespace-pre-wrap rounded bg-white p-3 text-xs"><span className="font-semibold">ตัวอย่าง #เวลาทำการ</span>{"\n"}{preview}</pre>
    </div>
  );
}

function EntityCard({ entity, isOpen, onToggle }: { entity: LegalEntityRow; isOpen: boolean; onToggle: () => void }) {
  const [pending, startTransition] = useTransition();
  const synced = entity.entity_name_th.includes("ทรัพย์ทวี");
  return (
    <form action={(formData) => startTransition(async () => {
      const saved = await saveLegalEntityAction(formData);
      if (saved.error) toast.error(saved.error);
      else toast.success("บันทึกนิติบุคคลแล้ว");
    })} className="rounded-xl border border-slate-200 bg-white p-4">
      <details open={isOpen} onToggle={(event) => { if (event.currentTarget.open !== isOpen) onToggle(); }}>
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-bold">{entity.entity_name_th}</p>
          <p className="text-xs text-slate-500">{entity.tax_id ? `เลขผู้เสียภาษี ${entity.tax_id}` : "ยังไม่มีเลขผู้เสียภาษี"} · {entity.vat_status === "NON_VAT" ? "ไม่จด VAT" : entity.vat_status === "PENDING" ? "VAT รอดำเนินการ" : "จด VAT"}</p>
          {synced ? <p className="text-xs text-blue-700">ซิงก์สองทางอัตโนมัติกับหน้า /settings/company</p> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={(event) => { event.preventDefault(); event.stopPropagation(); copy(taxPreview(entity), "ข้อความใบกำกับ"); }}>📋 คัดลอก #ออกใบกำกับภาษี</button>
          <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={(event) => { event.preventDefault(); event.stopPropagation(); copy(addressPreview(entity), "ที่อยู่"); }}>📦 คัดลอก #ที่อยู่</button>
          <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={(event) => { event.preventDefault(); event.stopPropagation(); copy(entity.google_maps_url || "", "ลิงก์แผนที่"); }}>📍 คัดลอกลิงก์แผนที่</button>
          <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={(event) => { event.preventDefault(); event.stopPropagation(); onToggle(); }}>{isOpen ? "พับ ⌃" : "กาง ⌄"}</button>
        </div>
      </summary>
      <div className={isOpen ? "space-y-3 pt-2" : "hidden"}>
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
      <details className="rounded-lg border border-slate-200 bg-slate-50 p-3">
        <summary className="cursor-pointer text-sm font-semibold">🕒 เวลาเปิด–ปิดหน้าร้าน & ส่วนเสริม #เวลาทำการ</summary>
        <div className="mt-3">
          <HoursPanel seed={{ ...entity, command: `#เวลาทำการ ${entity.line_aliases?.[0] || entity.entity_name_th}` }} />
        </div>
      </details>
      <details className="rounded-lg border border-slate-200 bg-slate-50 p-3">
        <summary className="cursor-pointer text-sm font-semibold">🗺️ ภาพแผนที่ & ตัวอย่างข้อความใบกำกับภาษี</summary>
        <div className="mt-3 space-y-3">
          <MapPanel kind="ENTITY" code={entity.entity_code} url={entity.map_image_url || null} />
          <pre className="whitespace-pre-wrap rounded bg-slate-50 p-3 text-xs">{taxPreview(entity)}</pre>
        </div>
      </details>
      <Button type="submit" disabled={pending}>บันทึกนิติบุคคล</Button>
      </div>
      </details>
    </form>
  );
}

function branchStatusBadgeClass(status: string): string {
  if (status === "ACTIVE") return "bg-emerald-100 text-emerald-900";
  if (status === "PRE_OPENING") return "bg-amber-100 text-amber-950";
  if (status === "PIPELINE") return "bg-slate-200 text-slate-700";
  return "bg-rose-100 text-rose-800";
}

function BranchCard({ branch, entities, isOpen, onToggle }: { branch: HoldingBranchProfileRow; entities: LegalEntityRow[]; isOpen: boolean; onToggle: () => void }) {
  const [pending, startTransition] = useTransition();
  const [branchStatus, setBranchStatus] = useState(branch.branch_status || "ACTIVE");
  const [targetOpen, setTargetOpen] = useState(branch.target_open_date ?? "");
  const [googleMapsUrl, setGoogleMapsUrl] = useState(branch.google_maps_url ?? "");
  const [gpsLat, setGpsLat] = useState(branch.gps_latitude == null ? "" : String(branch.gps_latitude));
  const [gpsLng, setGpsLng] = useState(branch.gps_longitude == null ? "" : String(branch.gps_longitude));
  const [gpsEnabled, setGpsEnabled] = useState(branch.gps_checkin_enabled === true);
  const [gpsRadius, setGpsRadius] = useState(String(branch.gps_radius_meters || 100));
  const entity = entities.find((item) => item.id === branch.legal_entity_id);
  const gpsConfigured = Boolean(gpsLat.trim() && gpsLng.trim());
  const gpsPill = gpsEnabled && gpsConfigured ? "🟢 GPS พร้อม" : gpsEnabled ? "🟡 รอปักหมุด GPS" : "⚪ ปิด GPS";
  return (
    <form action={(formData) => startTransition(async () => {
      const saved = await saveHoldingBranchProfileAction(formData);
      if (saved.error) toast.error(saved.error);
      else toast.success("บันทึกสาขาแล้ว");
    })} className="rounded-xl border border-slate-200 bg-white p-4">
      <details open={isOpen} onToggle={(event) => { if (event.currentTarget.open !== isOpen) onToggle(); }}>
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-bold">{branch.branch_code} · {branch.branch_name_th}</p>
          <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${branchStatusBadgeClass(branchStatus)}`}>{branchStatus}</span>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">สาขา {branch.vat_branch_code}</span>
          <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold ring-1 ring-slate-200">{gpsPill}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={(event) => { event.preventDefault(); event.stopPropagation(); copy(`#ออกใบกำกับภาษี ${branch.branch_code}`, "คำสั่ง"); }}>📋 คัดลอกคำสั่งใบกำกับ</button>
          <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={(event) => { event.preventDefault(); event.stopPropagation(); copy(branchAddressPreview(branch), "ที่อยู่"); }}>📦 คัดลอก #ที่อยู่</button>
          <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={(event) => { event.preventDefault(); event.stopPropagation(); copy(branch.google_maps_url || "", "ลิงก์แผนที่"); }}>📍 คัดลอกลิงก์แผนที่</button>
          <button type="button" className="rounded-full border px-3 py-1 text-xs" onClick={(event) => { event.preventDefault(); event.stopPropagation(); onToggle(); }}>{isOpen ? "พับ ⌃" : "กาง ⌄"}</button>
        </div>
      </summary>
      <div className={isOpen ? "space-y-3 pt-2" : "hidden"}>
      <input type="hidden" name="branch_code" value={branch.branch_code} />
      <div className="grid gap-2 md:grid-cols-2">
        <input name="branch_name_th" defaultValue={branch.branch_name_th} className={FIELD} placeholder="ชื่อสาขา" />
        <select name="legal_entity_id" defaultValue={branch.legal_entity_id} className={FIELD}>{entities.map((item) => <option key={item.id} value={item.id}>{item.entity_name_th}</option>)}</select>
        <input name="vat_branch_code" defaultValue={branch.vat_branch_code} className={FIELD} placeholder="เลขสาขา 5 หลัก" />
        <select name="tax_billing_mode" defaultValue={branch.tax_billing_mode} className={FIELD}>
          <option value="BRANCH_OWN">🏪 ออกตามเลขสาขาและที่อยู่สาขานี้</option>
          <option value="HEAD_OFFICE">🏢 ออกในนาม สำนักงานใหญ่ 00000</option>
        </select>
        <select name="branch_status" value={branchStatus} onChange={(event) => setBranchStatus(event.target.value)} className={FIELD}><option value="ACTIVE">เปิดให้บริการปกติ</option><option value="PRE_OPENING">เตรียมเปิดสาขาเร็วๆ นี้</option><option value="PIPELINE">แผนขยายสาขา</option><option value="INACTIVE">ปิดสาขา</option></select>
        <input type="date" name="target_open_date" value={targetOpen} onChange={(event) => setTargetOpen(event.target.value)} className={FIELD} />
        <input name="phone" defaultValue={branch.phone ?? ""} className={FIELD} placeholder="เบอร์โทรสาขา" />
        <textarea name="address" defaultValue={branch.address ?? ""} className="min-h-20 rounded border border-slate-200 px-3 py-2 text-sm md:col-span-2" placeholder="ที่อยู่หน้าร้าน / จัดส่งสินค้า" />
        <textarea name="tax_invoice_address_override" defaultValue={branch.tax_invoice_address_override ?? ""} className="min-h-16 rounded border border-slate-200 px-3 py-2 text-sm md:col-span-2" placeholder="ที่อยู่ในใบกำกับ ถ้าต่างจากที่อยู่หน้าร้าน" />
        <input name="landmark_note" defaultValue={branch.landmark_note ?? ""} className={FIELD} placeholder="จุดสังเกตหน้าร้าน" />
        <input name="line_aliases" defaultValue={branch.line_aliases.join(", ")} className={FIELD} placeholder="คำเรียกย่อ LINE เช่น มอ" />
        <input name="google_maps_url" value={googleMapsUrl} onChange={(event) => setGoogleMapsUrl(event.target.value)} className={`${FIELD} md:col-span-2`} placeholder="https://maps.google.com/..." />
      </div>
      <details className="rounded-xl border border-slate-200 bg-slate-50 p-3">
        <summary className="cursor-pointer text-sm font-semibold">📍 กติกาเข้ากะ · พิกัด GPS หน้าร้าน & รูปถ่ายป้องกันกดเข้างานจากบ้าน</summary>
        <div className="mt-3 space-y-2">
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="roster_free_checkin_enabled" defaultChecked={branch.roster_free_checkin_enabled === true} />⚡ โหมดเข้ากะ 2 คนอัตโนมัติ ไม่ต้องจัดตารางกะล่วงหน้า (คนแรก = กะเช้า · คนที่สอง = กะบ่าย)</label>
        <div className="grid gap-2 md:grid-cols-4">
          <label className="text-xs">กะเช้า เริ่ม<input type="time" name="shift_1_start" defaultValue={(branch.shift_1_start || "").slice(0, 5)} className={FIELD} /></label>
          <label className="text-xs">กะเช้า เลิก<input type="time" name="shift_1_end" defaultValue={(branch.shift_1_end || "").slice(0, 5)} className={FIELD} /></label>
          <label className="text-xs">กะบ่าย เริ่ม<input type="time" name="shift_2_start" defaultValue={(branch.shift_2_start || "").slice(0, 5)} className={FIELD} /></label>
          <label className="text-xs">กะบ่าย เลิก<input type="time" name="shift_2_end" defaultValue={(branch.shift_2_end || "").slice(0, 5)} className={FIELD} /></label>
        </div>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="gps_checkin_enabled" checked={gpsEnabled} onChange={(event) => setGpsEnabled(event.target.checked)} />📍 จำกัดระยะพิกัด GPS รอบร้านตอนกดเข้ากะ</label>
        <label className="text-xs">รัศมีอนุญาต (เมตร)<input name="gps_radius_meters" type="number" min={20} max={5000} value={gpsRadius} onChange={(event) => setGpsRadius(event.target.value)} className={FIELD} /></label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="require_checkin_photo" defaultChecked={branch.require_checkin_photo === true} />📸 บังคับถ่ายรูปหน้าร้านสดตอนกดเข้ากะ (อายุรูปไม่เกิน 30 นาที · ห้ามรูปซ้ำ / ป้องกันแอปหลอก GPS)</label>
        <div className="grid gap-2 md:grid-cols-2">
          <input name="gps_latitude" value={gpsLat} onChange={(event) => setGpsLat(event.target.value)} className={FIELD} placeholder="ละติจูด เช่น 7.0081234" />
          <input name="gps_longitude" value={gpsLng} onChange={(event) => setGpsLng(event.target.value)} className={FIELD} placeholder="ลองจิจูด เช่น 100.4741234" />
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-lg border bg-white px-3 py-2 text-xs font-semibold" onClick={() => {
            const local = parseCoordinatesFromMapInput(googleMapsUrl);
            if (local) {
              setGpsLat(String(local.lat));
              setGpsLng(String(local.lng));
              toast.success("ดึงพิกัดจากลิงก์แผนที่แล้ว");
              return;
            }
            void resolveGoogleMapsShortUrlCoordinatesAction(googleMapsUrl).then((resolved) => {
              if (resolved.error || resolved.data.lat == null || resolved.data.lng == null) toast.error(resolved.error || "ไม่พบพิกัดในลิงก์นี้");
              else {
                setGpsLat(String(resolved.data.lat));
                setGpsLng(String(resolved.data.lng));
                toast.success("ดึงพิกัดจากลิงก์แผนที่แล้ว");
              }
            });
          }}>🔗 ดึงพิกัดจากลิงก์ Google Maps</button>
          <button type="button" className="rounded-lg border bg-white px-3 py-2 text-xs font-semibold" onClick={() => {
            if (!navigator.geolocation) {
              toast.error("เครื่องนี้ไม่รองรับ GPS");
              return;
            }
            navigator.geolocation.getCurrentPosition((position) => {
              setGpsLat(String(Math.round(position.coords.latitude * 1e7) / 1e7));
              setGpsLng(String(Math.round(position.coords.longitude * 1e7) / 1e7));
              toast.success("ดึงพิกัดจุดที่ยืนอยู่แล้ว");
            }, () => toast.error("เปิดอนุญาตตำแหน่งที่ตั้งก่อนดึงพิกัด"), { enableHighAccuracy: true });
          }}>📍 ดึงพิกัดจุดที่ยืนอยู่ตอนนี้</button>
        </div>
        <p className={`rounded-md px-2 py-1 text-xs font-semibold ${gpsEnabled && gpsConfigured ? "bg-emerald-100 text-emerald-900" : gpsEnabled ? "bg-amber-100 text-amber-950" : "bg-slate-200 text-slate-700"}`}>
          {gpsEnabled && gpsConfigured ? `🟢 ล็อกพิกัด GPS ทำงานแล้ว (รัศมี ${gpsRadius || 100} ม.)` : gpsEnabled ? "🟡 เปิดโหมด GPS แล้ว แต่ยังไม่ได้กรอกพิกัดร้าน (ระบบยังไม่บล็อกพนักงานจนกว่าจะปักหมุด)" : "⚪ ปิดการจำกัดระยะ GPS สำหรับสาขานี้"}
        </p>
        </div>
      </details>
      <details className="rounded-lg border border-slate-200 bg-slate-50 p-3">
        <summary className="cursor-pointer text-sm font-semibold">🕒 เวลาเปิด–ปิดหน้าร้าน & ส่วนเสริม #เวลาทำการ</summary>
        <div className="mt-3">
          <HoursPanel seed={{ ...branch, command: `#เวลาทำการ ${branch.branch_code}`, branchStatus, targetOpenDate: targetOpen }} />
        </div>
      </details>
      <details className="rounded-lg border border-slate-200 bg-slate-50 p-3">
        <summary className="cursor-pointer text-sm font-semibold">🗺️ ภาพแผนที่ (JPEG) & ตัวอย่างข้อความ #ออกใบกำกับภาษี / #ที่อยู่</summary>
        <div className="mt-3 space-y-3">
          <MapPanel kind="BRANCH" code={branch.branch_code} url={branch.map_image_url} />
          <div className="grid gap-2 md:grid-cols-2">
            <pre className="whitespace-pre-wrap rounded bg-slate-50 p-3 text-xs"><span className="font-semibold">ตัวอย่าง #ออกใบกำกับภาษี</span>{"\n"}{branchTaxPreview(branch, entity)}</pre>
            <pre className="whitespace-pre-wrap rounded bg-slate-50 p-3 text-xs"><span className="font-semibold">ตัวอย่าง #ที่อยู่</span>{"\n"}{branchAddressPreview(branch)}</pre>
          </div>
        </div>
      </details>
      <Button type="submit" disabled={pending}>บันทึกสาขา</Button>
      </div>
      </details>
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
  const [openCards, setOpenCards] = useState<Set<string>>(() => new Set());
  const mains = entities.filter((entity) => !entity.entity_code.startsWith("INDIV") && entity.entity_type !== "INDIVIDUAL");
  const people = entities.filter((entity) => entity.entity_code.startsWith("INDIV") || entity.entity_type === "INDIVIDUAL");
  const activeKeys = tab === "entities"
    ? [...mains, ...people].map((entity) => `entity:${entity.id}`)
    : branches.map((branch) => `branch:${branch.branch_code}`);
  const allOpen = activeKeys.length > 0 && activeKeys.every((key) => openCards.has(key));
  function toggleCard(key: string) {
    setOpenCards((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  function toggleAllCards() {
    setOpenCards((current) => {
      const next = new Set(current);
      if (allOpen) {
        for (const key of activeKeys) next.delete(key);
      } else {
        for (const key of activeKeys) next.add(key);
      }
      return next;
    });
  }
  return (
    <div className="space-y-4">
      {schemaMessage ? <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{schemaMessage}</div> : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`rounded-lg px-3 py-2 text-sm font-semibold ${tab === "entities" ? "bg-slate-900 text-white" : "border"}`} onClick={() => setTab("entities")}>🏢 นิติบุคคลในเครือ (3 บริษัทหลัก & บัญชีเปลี่ยนผ่าน)</button>
        <button type="button" className={`rounded-lg px-3 py-2 text-sm font-semibold ${tab === "branches" ? "bg-slate-900 text-white" : "border"}`} onClick={() => setTab("branches")}>🧋 สาขาร้านน้ำ พิกัดแผนที่ & กติกาใบกำกับภาษี (5 สาขา)</button>
        <button type="button" className="rounded-full border px-3 py-2 text-sm font-semibold" onClick={toggleAllCards}>{allOpen ? "ยุบทั้งหมด" : "ขยายทั้งหมด"}</button>
      </div>
      {tab === "entities" ? (
        <div className="space-y-3">
          {mains.map((entity) => <EntityCard key={entity.id} entity={entity} isOpen={openCards.has(`entity:${entity.id}`)} onToggle={() => toggleCard(`entity:${entity.id}`)} />)}
          <details className="rounded-xl border border-slate-200 bg-white p-4">
            <summary className="cursor-pointer text-sm font-semibold">บัญชีบุคคลช่วงเปลี่ยนผ่าน</summary>
            <div className="mt-3 space-y-3">{people.map((entity) => <EntityCard key={entity.id} entity={entity} isOpen={openCards.has(`entity:${entity.id}`)} onToggle={() => toggleCard(`entity:${entity.id}`)} />)}</div>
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
        <div className="space-y-3">{branches.map((branch) => <BranchCard key={branch.branch_code} branch={branch} entities={entities} isOpen={openCards.has(`branch:${branch.branch_code}`)} onToggle={() => toggleCard(`branch:${branch.branch_code}`)} />)}</div>
      )}
    </div>
  );
}
