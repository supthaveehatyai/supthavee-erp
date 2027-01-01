"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  copyEnterpriseCalendarYearAction,
  deleteEnterpriseCalendarDateAction,
  importThaiHolidayPresetsAction,
  listEnterpriseCalendarYearAction,
  upsertEnterpriseCalendarRangeAction,
} from "@/lib/actions/enterprise-calendar";
import { generateThaiStandardHolidaysForYear } from "@/lib/system/pure/thai-holiday-presets";
import type {
  EnterpriseCalendarBranchOption,
  EnterpriseCalendarDay,
  EnterpriseCalendarScope,
  EnterpriseCompensationPolicy,
  EnterpriseOperatingMode,
} from "@/types/enterprise-calendar";

const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const WEEKDAYS = ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"];
const SCOPE_BADGE: Record<EnterpriseCalendarScope, string> = {
  SUPTHAVEE: "🔵 บจก. ทรัพย์ทวี หาดใหญ่ จำกัด",
  LUCKY_CUP: "🔴 Lucky Cup",
  CHATORN: "🍷 ชาทรตะโหมด",
};

function todayBangkok(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function weekdayOf(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function isoOf(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function accentClass(accent: "blue" | "red" | "maroon"): string {
  if (accent === "maroon") return "bg-[#6B0F1A] text-white";
  if (accent === "red") return "bg-red-700 text-white";
  return "bg-blue-700 text-white";
}

export function EnterpriseAnnualCalendar({
  scope,
  initialYear,
  accentColor = "blue",
}: {
  scope: EnterpriseCalendarScope;
  initialYear?: number;
  accentColor?: "blue" | "red" | "maroon";
}) {
  const router = useRouter();
  const [year, setYear] = useState(initialYear || Number(todayBangkok().slice(0, 4)));
  const [days, setDays] = useState<EnterpriseCalendarDay[]>([]);
  const [branches, setBranches] = useState<EnterpriseCalendarBranchOption[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [copyableScopes, setCopyableScopes] = useState<EnterpriseCalendarScope[]>([]);
  const [error, setError] = useState("");
  const [busy, start] = useTransition();
  const [editorDate, setEditorDate] = useState<string | null>(null);
  const [presetOpen, setPresetOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const today = todayBangkok();
  const byDate = useMemo(() => new Map(days.map((item) => [item.calendarDate, item])), [days]);
  const isFnb = scope === "LUCKY_CUP" || scope === "CHATORN";

  function reload(nextYear = year) {
    start(async () => {
      const loaded = await listEnterpriseCalendarYearAction({ scope, year: nextYear });
      if (!loaded.ok) {
        setError(loaded.error || "อ่านปฏิทินไม่สำเร็จ");
        return;
      }
      setError("");
      setDays(loaded.days);
      setBranches(loaded.branches);
      setCanEdit(loaded.canEdit);
      setCopyableScopes(loaded.copyableScopes);
    });
  }

  useEffect(() => {
    reload(year);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, year]);

  const closedCount = days.filter((item) => item.operatingMode === "STORE_CLOSED").length;
  const customCount = days.filter((item) => item.operatingMode === "CUSTOM_HOURS").length;
  const holidayRateCount = days.filter((item) => item.operatingMode === "OPEN_HOLIDAY_RATE").length;
  const paidClosedCount = days.filter((item) => item.operatingMode === "STORE_CLOSED" && item.dailyWagePaidWhenClosed).length;

  return (
    <div className="space-y-4">
      <div className={`rounded-2xl p-4 ${accentClass(accentColor)}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm opacity-90">{SCOPE_BADGE[scope]}</p>
            <h2 className="text-2xl font-bold">ปฏิทินวันทำการ & วันหยุดประจำปี</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <button type="button" className="rounded-lg bg-white/15 px-3 py-1" onClick={() => setYear((value) => value - 1)}>[ ◀ ปี {year + 542} ]</button>
            <strong>พ.ศ. {year + 543} ({year})</strong>
            <button type="button" className="rounded-lg bg-white/15 px-3 py-1" onClick={() => setYear((value) => value + 1)}>[ ปี {year + 544} ▶ ]</button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2 text-xs">
          <span className="rounded-full bg-white/15 px-3 py-1">🔴 วันปิดร้าน/หยุดทำการ: {closedCount} วัน</span>
          <span className="rounded-full bg-white/15 px-3 py-1">🟡 เปิดเวลาพิเศษ: {customCount} วัน</span>
          {isFnb ? <span className="rounded-full bg-white/15 px-3 py-1">🟢 เปิดขายเรตนักขัตฤกษ์: {holidayRateCount} วัน</span> : null}
          {isFnb && paidClosedCount > 0 ? <span className="rounded-full bg-white/15 px-3 py-1">💰 จ่ายค่าแรงรายวันวันหยุดประเพณี: {paidClosedCount} วัน</span> : null}
        </div>
        {canEdit ? (
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="rounded-xl bg-white px-3 py-2 text-sm font-semibold text-slate-900" onClick={() => setPresetOpen(true)}>[ ✨ ดึงวันหยุดมาตรฐานไทย ปี {year + 543} ]</button>
            {copyableScopes.length > 0 ? <button type="button" className="rounded-xl bg-white/15 px-3 py-2 text-sm font-semibold" onClick={() => setCopyOpen(true)}>[ 📋 คัดลอกวันหยุดจากบริษัท/แบรนด์ในเครือ ]</button> : null}
          </div>
        ) : null}
      </div>
      {error ? <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {MONTHS.map((monthName, index) => {
          const month = index + 1;
          const lead = weekdayOf(year, month, 1);
          const total = daysInMonth(year, month);
          const cells = [...Array(lead).fill(null), ...Array.from({ length: total }, (_, day) => day + 1)];
          return (
            <article key={monthName} className="rounded-2xl border bg-white p-3">
              <h3 className="mb-2 text-sm font-bold">{monthName}</h3>
              <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-slate-500">
                {WEEKDAYS.map((label) => <span key={label}>{label}</span>)}
              </div>
              <div className="mt-1 grid grid-cols-7 gap-1">
                {cells.map((day, cellIndex) => {
                  if (!day) return <span key={`empty-${cellIndex}`} />;
                  const date = isoOf(year, month, day);
                  const entry = byDate.get(date);
                  const partial = Boolean(entry && entry.branchCodes.length > 0);
                  const tone = !entry
                    ? "bg-slate-50 text-slate-700"
                    : entry.operatingMode === "STORE_CLOSED"
                      ? partial ? "border border-dashed border-red-500 bg-red-100 font-bold text-red-900 ring-2 ring-red-500" : "bg-red-600 font-bold text-white"
                      : entry.operatingMode === "CUSTOM_HOURS"
                        ? "bg-amber-100 font-semibold text-amber-950 ring-1 ring-amber-400"
                        : "bg-emerald-100 font-semibold text-emerald-950 ring-1 ring-emerald-400";
                  return (
                    <button
                      key={date}
                      type="button"
                      title={entry?.titleTh || date}
                      className={`h-9 rounded-lg text-xs ${tone} ${date === today ? "outline outline-2 outline-offset-1 outline-blue-500" : ""}`}
                      onClick={() => setEditorDate(date)}
                    >
                      {day}
                    </button>
                  );
                })}
              </div>
            </article>
          );
        })}
      </div>
      <div className="overflow-x-auto rounded-2xl border bg-white">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th className="px-3 py-2">วันที่</th>
              <th className="px-3 py-2">ชื่อ</th>
              <th className="px-3 py-2">โหมด</th>
              <th className="px-3 py-2">สาขา</th>
            </tr>
          </thead>
          <tbody>
            {days.map((item) => (
              <tr key={item.id} className="cursor-pointer border-t" onClick={() => setEditorDate(item.calendarDate)}>
                <td className="px-3 py-2">{item.calendarDate}</td>
                <td className="px-3 py-2">{item.titleTh}</td>
                <td className="px-3 py-2">{item.operatingMode === "STORE_CLOSED" ? "ปิดร้าน" : item.operatingMode === "CUSTOM_HOURS" ? "เวลาพิเศษ" : "เรตนักขัตฤกษ์"}</td>
                <td className="px-3 py-2">{item.branchCodes.length > 0 ? item.branchCodes.join(", ") : "ทุกสาขา"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editorDate ? (
        <DayEditor
          scope={scope}
          date={editorDate}
          entry={byDate.get(editorDate) || null}
          branches={branches}
          canEdit={canEdit}
          busy={busy}
          onClose={() => setEditorDate(null)}
          onSaved={() => {
            setEditorDate(null);
            reload();
            router.refresh();
          }}
        />
      ) : null}
      {presetOpen ? (
        <PresetModal
          scope={scope}
          year={year}
          busy={busy}
          onClose={() => setPresetOpen(false)}
          onSaved={() => {
            setPresetOpen(false);
            reload();
            router.refresh();
          }}
        />
      ) : null}
      {copyOpen ? (
        <CopyModal
          scope={scope}
          year={year}
          copyableScopes={copyableScopes}
          busy={busy}
          onClose={() => setCopyOpen(false)}
          onSaved={() => {
            setCopyOpen(false);
            reload();
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function DayEditor({
  scope,
  date,
  entry,
  branches,
  canEdit,
  busy,
  onClose,
  onSaved,
}: {
  scope: EnterpriseCalendarScope;
  date: string;
  entry: EnterpriseCalendarDay | null;
  branches: EnterpriseCalendarBranchOption[];
  canEdit: boolean;
  busy: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const presets = generateThaiStandardHolidaysForYear(Number(date.slice(0, 4)));
  const suggestion = presets.find((item) => item.date === date);
  const isFnb = scope === "LUCKY_CUP" || scope === "CHATORN";
  const [startDate, setStartDate] = useState(date);
  const [endDate, setEndDate] = useState(date);
  const [titleTh, setTitleTh] = useState(entry?.titleTh || suggestion?.titleTh || "");
  const [mode, setMode] = useState<EnterpriseOperatingMode>(entry?.operatingMode || (scope === "LUCKY_CUP" ? "OPEN_HOLIDAY_RATE" : "STORE_CLOSED"));
  const [openTime, setOpenTime] = useState(entry?.customOpenTime || "09:00");
  const [closeTime, setCloseTime] = useState(entry?.customCloseTime || "16:00");
  const [policy, setPolicy] = useState<EnterpriseCompensationPolicy>(entry?.compensationPolicy || "EXTRA_PAY");
  const [ft, setFt] = useState(String(entry?.ftExtraPayMultiplier ?? 1));
  const [pt, setPt] = useState(String(entry?.ptPayMultiplier ?? 2));
  const [bonus, setBonus] = useState(String(entry?.ptFlatBonusThb ?? 0));
  const [allBranches, setAllBranches] = useState(!entry || entry.branchCodes.length === 0);
  const [selectedBranches, setSelectedBranches] = useState<string[]>(entry?.branchCodes ?? []);
  const [dailyWagePaid, setDailyWagePaid] = useState(entry?.dailyWagePaidWhenClosed === true);
  const [notes, setNotes] = useState(entry?.notes || "");
  const [saving, start] = useTransition();

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3 md:items-center">
      <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl bg-white p-4 shadow-xl">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-lg font-bold">ตั้งค่าวันที่ {date}</h3>
          <button type="button" className="text-sm text-slate-500" onClick={onClose}>ปิด</button>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-sm">ตั้งแต่วันที่<input type="date" className="mt-1 w-full rounded-lg border px-3 py-2" value={startDate} onChange={(event) => setStartDate(event.target.value)} /></label>
          <label className="text-sm">ถึงวันที่<input type="date" className="mt-1 w-full rounded-lg border px-3 py-2" value={endDate} onChange={(event) => setEndDate(event.target.value)} /></label>
        </div>
        <label className="mt-3 block text-sm">ชื่อวันหยุด / โอกาสพิเศษ *
          <input className="mt-1 w-full rounded-lg border px-3 py-2" value={titleTh} onChange={(event) => setTitleTh(event.target.value)} />
        </label>
        {suggestion ? <button type="button" className="mt-2 rounded-full bg-slate-100 px-3 py-1 text-xs" onClick={() => setTitleTh(suggestion.titleTh)}>{suggestion.titleTh}</button> : null}
        <div className="mt-3 grid gap-2">
          <button type="button" className={`rounded-xl px-3 py-3 text-left text-sm font-semibold ${mode === "STORE_CLOSED" ? "bg-red-600 text-white" : "bg-red-50 text-red-900"}`} onClick={() => setMode("STORE_CLOSED")}>🔴 ปิดร้าน / หยุดทำการ (STORE_CLOSED)</button>
          <button type="button" className={`rounded-xl px-3 py-3 text-left text-sm font-semibold ${mode === "CUSTOM_HOURS" ? "bg-amber-500 text-white" : "bg-amber-50 text-amber-950"}`} onClick={() => setMode("CUSTOM_HOURS")}>🟡 เปิด–ปิดเวลาพิเศษ (CUSTOM_HOURS)</button>
          {isFnb ? <button type="button" className={`rounded-xl px-3 py-3 text-left text-sm font-semibold ${mode === "OPEN_HOLIDAY_RATE" ? "bg-emerald-600 text-white" : "bg-emerald-50 text-emerald-950"}`} onClick={() => setMode("OPEN_HOLIDAY_RATE")}>🟢 เปิดขายตามปกติ · คิดเรตวันนักขัตฤกษ์ (OPEN_HOLIDAY_RATE)</button> : null}
        </div>
        {mode === "CUSTOM_HOURS" ? (
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <label className="text-sm">เวลาเปิด<input type="time" className="mt-1 w-full rounded-lg border px-3 py-2" value={openTime} onChange={(event) => setOpenTime(event.target.value)} /></label>
            <label className="text-sm">เวลาปิด<input type="time" className="mt-1 w-full rounded-lg border px-3 py-2" value={closeTime} onChange={(event) => setCloseTime(event.target.value)} /></label>
          </div>
        ) : null}
        {isFnb && mode === "OPEN_HOLIDAY_RATE" ? (
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <label className="text-sm md:col-span-2">วิธีตอบแทน
              <select className="mt-1 w-full rounded-lg border px-3 py-2" value={policy} onChange={(event) => setPolicy(event.target.value as EnterpriseCompensationPolicy)}>
                <option value="EXTRA_PAY">EXTRA_PAY ตัวคูณค่าแรง</option>
                <option value="COMP_OFF_ONLY">COMP_OFF_ONLY สะสมวันหยุดชดเชย</option>
                <option value="EXTRA_PAY_OR_COMP_OFF">EXTRA_PAY_OR_COMP_OFF เลือกได้</option>
              </select>
            </label>
            <label className="text-sm">ตัวคูณพนักงานประจำ<input type="number" step="0.1" className="mt-1 w-full rounded-lg border px-3 py-2" value={ft} onChange={(event) => setFt(event.target.value)} /></label>
            <label className="text-sm">ตัวคูณพาร์ทไทม์<input type="number" step="0.1" className="mt-1 w-full rounded-lg border px-3 py-2" value={pt} onChange={(event) => setPt(event.target.value)} /></label>
            <label className="text-sm md:col-span-2">โบนัสพาร์ทไทม์ (บาท)<input type="number" step="0.01" className="mt-1 w-full rounded-lg border px-3 py-2" value={bonus} onChange={(event) => setBonus(event.target.value)} /></label>
          </div>
        ) : null}
        {branches.length > 0 ? (
          <div className="mt-3 space-y-2 text-sm">
            <p className="font-semibold">ขอบเขตสาขา</p>
            <label className="flex items-center gap-2"><input type="radio" checked={allBranches} onChange={() => setAllBranches(true)} />ทุกสาขาในแบรนด์ ({branches.map((item) => item.code).join(", ")})</label>
            <label className="flex items-center gap-2"><input type="radio" checked={!allBranches} onChange={() => setAllBranches(false)} />เลือกเฉพาะบางสาขา</label>
            {!allBranches ? branches.map((item) => (
              <label key={item.code} className="ml-5 flex items-center gap-2">
                <input type="checkbox" checked={selectedBranches.includes(item.code)} onChange={(event) => setSelectedBranches((current) => event.target.checked ? [...current, item.code] : current.filter((code) => code !== item.code))} />
                {item.code} · {item.name}
              </label>
            )) : null}
          </div>
        ) : null}
        {isFnb && mode === "STORE_CLOSED" ? (
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={dailyWagePaid} onChange={(event) => setDailyWagePaid(event.target.checked)} />
              <span>
                <strong>อนุมัติจ่ายเป็น &quot;วันหยุดตามประเพณีแบบได้รับค่าจ้าง (1 แรง)&quot; สำหรับพนักงานรายวัน</strong>
                <span className="mt-0.5 block text-xs text-slate-600">ค่าเริ่มต้น (ไม่ติ๊ก) = หยุดโดยไม่จ่ายค่าแรงรายวัน (จ่ายเฉพาะวันที่มาทำงานจริง) · ติ๊กเฉพาะวันที่ต้องการอนุมัติจ่ายพิเศษ</span>
              </span>
            </label>
          </div>
        ) : null}
        <label className="mt-3 block text-sm">หมายเหตุเพิ่มเติม<textarea className="mt-1 w-full rounded-lg border px-3 py-2" rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} /></label>
        {canEdit ? (
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" disabled={busy || saving} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white" onClick={() => start(async () => {
              const saved = await upsertEnterpriseCalendarRangeAction({
                scope,
                startDate,
                endDate,
                titleTh,
                operatingMode: mode,
                branchCodes: allBranches ? [] : selectedBranches,
                customOpenTime: openTime,
                customCloseTime: closeTime,
                dailyWagePaidWhenClosed: dailyWagePaid,
                compensationPolicy: policy,
                ftExtraPayMultiplier: Number(ft) || 1,
                ptPayMultiplier: Number(pt) || 2,
                ptFlatBonusThb: Number(bonus) || 0,
                notes,
              });
              if (!saved.ok) toast.error(saved.error);
              else {
                toast.success("บันทึกลงปฏิทินแล้ว");
                onSaved();
              }
            })}>[ 💾 บันทึกลงปฏิทิน ]</button>
            {entry ? <button type="button" disabled={busy || saving} className="rounded-xl border border-red-300 px-4 py-2 text-sm text-red-700" onClick={() => start(async () => {
              const saved = await deleteEnterpriseCalendarDateAction({ scope, calendarDate: date });
              if (!saved.ok) toast.error(saved.error);
              else {
                toast.success("คืนเป็นวันทำการปกติแล้ว");
                onSaved();
              }
            })}>[ 🗑️ ลบ / คืนเป็นวันทำการปกติ ]</button> : null}
          </div>
        ) : <p className="mt-3 text-sm text-slate-500">ดูได้อย่างเดียว ไม่มีสิทธิ์แก้ไข</p>}
      </div>
    </div>
  );
}

function PresetModal({ scope, year, busy, onClose, onSaved }: { scope: EnterpriseCalendarScope; year: number; busy: boolean; onClose: () => void; onSaved: () => void }) {
  const presets = generateThaiStandardHolidaysForYear(year);
  const [selected, setSelected] = useState<string[]>(presets.map((item) => item.date));
  const [mode, setMode] = useState<EnterpriseOperatingMode>(scope === "LUCKY_CUP" ? "OPEN_HOLIDAY_RATE" : "STORE_CLOSED");
  const [overwrite, setOverwrite] = useState(false);
  const [saving, start] = useTransition();
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-4">
        <h3 className="text-lg font-bold">ดึงวันหยุดมาตรฐานไทย ปี {year + 543}</h3>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="rounded-lg border px-3 py-1 text-xs" onClick={() => setSelected(presets.map((item) => item.date))}>[ เลือกทั้งหมด ]</button>
          <button type="button" className="rounded-lg border px-3 py-1 text-xs" onClick={() => setSelected(presets.filter((item) => item.isMajor).map((item) => item.date))}>[ เฉพาะเทศกาลหลัก: ปีใหม่/สงกรานต์/แรงงาน/สิ้นปี ]</button>
        </div>
        <div className="mt-3 max-h-64 space-y-1 overflow-y-auto text-sm">
          {presets.map((item) => (
            <label key={`${item.date}-${item.titleTh}`} className="flex items-center gap-2">
              <input type="checkbox" checked={selected.includes(item.date)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, item.date] : current.filter((date) => date !== item.date))} />
              {item.date} · {item.titleTh}
            </label>
          ))}
        </div>
        <label className="mt-3 block text-sm">โหมดเริ่มต้น
          <select className="mt-1 w-full rounded-lg border px-3 py-2" value={mode} onChange={(event) => setMode(event.target.value as EnterpriseOperatingMode)}>
            <option value="STORE_CLOSED">ปิดร้าน / หยุดทำการ</option>
            <option value="CUSTOM_HOURS">เปิดเวลาพิเศษ</option>
            {scope !== "SUPTHAVEE" ? <option value="OPEN_HOLIDAY_RATE">เปิดขายเรตนักขัตฤกษ์</option> : null}
          </select>
        </label>
        <label className="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)} />เขียนทับวันที่ตั้งค่าไว้แล้ว</label>
        <div className="mt-4 flex gap-2">
          <button type="button" disabled={busy || saving} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white" onClick={() => start(async () => {
            const saved = await importThaiHolidayPresetsAction({
              scope,
              year,
              items: presets.filter((item) => selected.includes(item.date)).map((item) => ({ date: item.date, titleTh: item.titleTh })),
              operatingMode: mode,
              overwriteExisting: overwrite,
            });
            if (!saved.ok) toast.error(saved.error);
            else {
              toast.success(`นำเข้า ${saved.imported} วัน`);
              onSaved();
            }
          })}>นำเข้าวันที่เลือก</button>
          <button type="button" className="rounded-xl border px-4 py-2 text-sm" onClick={onClose}>ยกเลิก</button>
        </div>
      </div>
    </div>
  );
}

function CopyModal({
  scope,
  year,
  copyableScopes,
  busy,
  onClose,
  onSaved,
}: {
  scope: EnterpriseCalendarScope;
  year: number;
  copyableScopes: EnterpriseCalendarScope[];
  busy: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [fromScope, setFromScope] = useState<EnterpriseCalendarScope>(copyableScopes[0] || "SUPTHAVEE");
  const [overwrite, setOverwrite] = useState(false);
  const [saving, start] = useTransition();
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3">
      <div className="w-full max-w-md rounded-2xl bg-white p-4">
        <h3 className="text-lg font-bold">คัดลอกวันหยุดจากบริษัท/แบรนด์ในเครือ</h3>
        <label className="mt-3 block text-sm">ต้นทาง
          <select className="mt-1 w-full rounded-lg border px-3 py-2" value={fromScope} onChange={(event) => setFromScope(event.target.value as EnterpriseCalendarScope)}>
            {copyableScopes.map((item) => <option key={item} value={item}>{SCOPE_BADGE[item]}</option>)}
          </select>
        </label>
        <label className="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)} />เขียนทับวันที่ตั้งค่าไว้แล้ว</label>
        <div className="mt-4 flex gap-2">
          <button type="button" disabled={busy || saving} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white" onClick={() => start(async () => {
            const saved = await copyEnterpriseCalendarYearAction({ fromScope, toScope: scope, year, overwriteExisting: overwrite });
            if (!saved.ok) toast.error(saved.error);
            else {
              toast.success(`คัดลอก ${saved.copied} วัน`);
              onSaved();
            }
          })}>คัดลอกทั้งปี</button>
          <button type="button" className="rounded-xl border px-4 py-2 text-sm" onClick={onClose}>ยกเลิก</button>
        </div>
      </div>
    </div>
  );
}
