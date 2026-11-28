"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { nudgeEmptyRosterAction, sendWfmRosterImagesAction } from "@/app/actions/fnb/schedule-actions";
import { drawRosterPng, type RosterCardRow } from "@/lib/fnb/roster-card-canvas";
import { clockLabel, inMonth, monthWindow, workedEmployeeId } from "@/lib/fnb/wfm-calculator";
import type { WfmScheduleWorkspace } from "@/types/fnb-wfm";

function nickname(payload: WfmScheduleWorkspace, id: string | null): string {
  return payload.employees.find((item) => item.id === id)?.nickname || "";
}

function personalRows(payload: WfmScheduleWorkspace, employeeId: string): RosterCardRow[] {
  const grid = monthWindow(payload.year, payload.month);
  return grid.weeks.map((week) => ({
    label: `สัปดาห์ ${week.index}`,
    cells: week.days.map((date) => {
      const mine = payload.assignments.filter((row) => row.work_date === date && workedEmployeeId(row) === employeeId && inMonth(date, payload.year, payload.month));
      if (mine.length === 0) return { text: `${date.slice(8)} หยุด`, bg: "#F8FAFC", color: "#64748B" };
      const text = mine.map((row) => {
        const partner = payload.assignments.find((item) => item.id !== row.id && item.work_date === date && item.branch_code === row.branch_code && item.shift_code === row.shift_code && workedEmployeeId(item) && workedEmployeeId(item) !== employeeId);
        return `${date.slice(8)} ${row.shift_code}\n${row.branch_code} ${clockLabel(row.start_time)}\nคู่ ${nickname(payload, partner ? workedEmployeeId(partner) : null) || "-"}`;
      }).join("\n");
      const person = payload.employees.find((item) => item.id === employeeId);
      return { text, bg: person?.pastel_bg_hex || "#FFFFFF", color: person?.pastel_text_hex || "#0F172A" };
    }),
  }));
}

function branchRows(payload: WfmScheduleWorkspace): RosterCardRow[] {
  const grid = monthWindow(payload.year, payload.month);
  const templates = payload.templates.filter((item) => item.branch_code === payload.branchCode).sort((a, b) => a.sort_order - b.sort_order);
  const rows: RosterCardRow[] = [];
  for (const week of grid.weeks) {
    for (const template of templates) {
      rows.push({
        label: `ว${week.index} ${template.shift_name_th}`,
        cells: week.days.map((date) => {
          const names = payload.assignments.filter((row) => row.branch_code === payload.branchCode && row.work_date === date && row.shift_code === template.shift_code).map((row) => nickname(payload, workedEmployeeId(row))).filter(Boolean);
          const person = payload.employees.find((item) => item.nickname === names[0]);
          return { text: names.join(" ") || "—", bg: person?.pastel_bg_hex || "#FFFFFF", color: person?.pastel_text_hex || "#334155" };
        }),
      });
    }
  }
  return rows;
}

export function RosterAlertBar({ payload }: { payload: WfmScheduleWorkspace }) {
  const [busy, start] = useTransition();
  const [open, setOpen] = useState(false);
  const alert = payload.rosterAlert;
  const incomplete = alert?.gaps.filter((item) => item.empty_slots > 0) ?? [];
  return (
    <>
      {alert?.visible ? (
        <section className="rounded-2xl border border-orange-300 bg-orange-50 p-4 text-orange-950">
          <p className="font-semibold">⏰ เตรียมเข้าสู่เดือนใหม่ — ตารางงานเดือน {alert.month}/{alert.year} สาขา {incomplete.map((item) => `${item.branch_code} ยังว่าง ${item.empty_slots} ช่อง`).join(" / ")}</p>
          <button type="button" disabled={busy || !payload.canManage} className="mt-3 rounded-xl bg-red-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" onClick={() => start(async () => {
            const saved = await nudgeEmptyRosterAction({ brand: payload.brand, year: alert.year, month: alert.month, origin: window.location.origin });
            if (!saved.ok) toast.error(saved.error);
            else toast.success(saved.warning || "ส่งแจ้งเตือนให้น้องอัมจัดตารางแล้ว");
          })}>🔔 กดแจ้งเตือนให้น้องอัมจัดตารางงาน (ส่ง LINE)</button>
        </section>
      ) : null}
      {payload.canManage ? <button type="button" className="rounded-xl border bg-white px-4 py-2 text-sm font-semibold" onClick={() => setOpen(true)}>🖼️ สรุปเป็นรูปภาพ & ส่งให้พนักงานผ่าน LINE OA</button> : null}
      {open ? <DispatchModal payload={payload} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function DispatchModal({ payload, onClose }: { payload: WfmScheduleWorkspace; onClose: () => void }) {
  const [mode, setMode] = useState<"person" | "branch">("person");
  const [picked, setPicked] = useState<string[]>(payload.employees.filter((item) => item.is_rostered && item.line_user_id).map((item) => item.id));
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const published = payload.rosters.length > 0 && payload.rosters.every((item) => item.status === "PUBLISHED");
  const banner = published ? `ตารางยืนยันล่าสุด (อัปเดต ${payload.rosters.find((item) => item.approved_at)?.approved_at?.slice(0, 16).replace("T", " ") || "ล่าสุด"})` : "ตารางล่วงหน้า (โปรดตรวจเช็ก หากต้องการสลับกะให้แจ้งอัม)";
  const headers = ["จันทร์", "อังคาร", "พุธ", "พฤหัส", "ศุกร์", "เสาร์", "อาทิตย์"];

  async function previewFirst() {
    const employeeId = picked[0] || payload.employees.find((item) => item.is_rostered)?.id || "";
    const blob = await drawRosterPng({
      banner,
      bannerColor: published ? "#047857" : "#B45309",
      title: mode === "person" ? `${nickname(payload, employeeId)} · ${payload.month}/${payload.year}` : `${payload.branchCode} · ${payload.month}/${payload.year}`,
      headers,
      rows: mode === "person" ? personalRows(payload, employeeId) : branchRows(payload),
      footer: mode === "person" ? `รวม ${payload.assignments.filter((row) => workedEmployeeId(row) === employeeId && inMonth(row.work_date, payload.year, payload.month)).length} กะ` : "ตารางรวมประจำสาขา",
    });
    setPreview(URL.createObjectURL(blob));
  }

  async function send() {
    setBusy(true);
    try {
      const monthKey = `${payload.year}-${String(payload.month).padStart(2, "0")}`;
      const targets = mode === "branch"
        ? [{ employeeId: null as string | null, lineTarget: payload.policy?.line_notify_target_id || "", owner: payload.branchCode, title: `${payload.branchCode} ${payload.month}/${payload.year}`, rows: branchRows(payload), dispatchType: "BRANCH_MASTER_PNG" }]
        : picked.map((employeeId) => {
          const person = payload.employees.find((item) => item.id === employeeId);
          return { employeeId, lineTarget: person?.line_user_id || "", owner: employeeId.replace(/-/g, ""), title: `${person?.nickname || ""} ${payload.month}/${payload.year}`, rows: personalRows(payload, employeeId), dispatchType: "PERSONAL_ROSTER_CARD" };
        }).filter((item) => item.lineTarget);
      const cards = [];
      for (const item of targets) {
        const blob = await drawRosterPng({
          banner,
          bannerColor: published ? "#047857" : "#B45309",
          title: item.title,
          headers,
          rows: item.rows,
          footer: item.dispatchType === "BRANCH_MASTER_PNG" ? "ตารางรวมประจำสาขา" : item.title,
        });
        const body = new FormData();
        body.set("file", new File([blob], "roster.png", { type: "image/png" }));
        body.set("brand", payload.brand);
        body.set("month", monthKey);
        body.set("owner", item.owner);
        const response = await fetch("/api/fnb/roster-card", { method: "POST", body });
        const json = await response.json() as { ok?: boolean; storagePath?: string; error?: string };
        if (!json.ok || !json.storagePath) throw new Error(json.error || "อัปโหลดรูปไม่สำเร็จ");
        cards.push({ storagePath: json.storagePath, employeeId: item.employeeId, lineTarget: item.lineTarget, versionLabel: published ? "PUBLISHED" : "DRAFT", dispatchType: item.dispatchType, title: item.title });
      }
      const saved = await sendWfmRosterImagesAction({ brand: payload.brand, branchCode: payload.branchCode, year: payload.year, month: payload.month, origin: window.location.origin, cards });
      if (!saved.ok) toast.error(saved.error);
      else toast.success("ส่งรูปตารางผ่าน LINE OA แล้ว");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "ส่งรูปไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-3xl space-y-3 overflow-auto rounded-2xl bg-white p-4" onClick={(event) => event.stopPropagation()}>
        <h2 className="text-lg font-semibold">พรีวิวรูปตารางก่อนส่ง LINE OA</h2>
        <div className="flex gap-2">
          <button type="button" className={`rounded-full px-3 py-1 text-sm ${mode === "person" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setMode("person")}>การ์ดรายบุคคล</button>
          <button type="button" className={`rounded-full px-3 py-1 text-sm ${mode === "branch" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setMode("branch")}>ตารางรวมสาขา</button>
        </div>
        {mode === "person" ? (
          <div className="flex flex-wrap gap-2 text-sm">
            {payload.employees.filter((item) => item.is_rostered).map((person) => (
              <label key={person.id} className="rounded-full bg-slate-50 px-2 py-1"><input type="checkbox" checked={picked.includes(person.id)} onChange={(event) => setPicked((current) => event.target.checked ? [...current, person.id] : current.filter((id) => id !== person.id))} /> {person.nickname}{person.line_user_id ? "" : " (ยังไม่ผูก LINE)"}</label>
            ))}
          </div>
        ) : <p className="text-sm text-slate-500">ส่งเข้ากลุ่ม LINE ที่ผูกไว้ในตั้งค่ากะ</p>}
        <button type="button" className="rounded-lg border px-3 py-1.5 text-sm" onClick={() => void previewFirst()}>สร้างภาพตัวอย่าง</button>
        {preview ? <img src={preview} alt="ตัวอย่างตารางกะ" className="max-h-80 w-full object-contain" /> : null}
        <div className="flex gap-2">
          <button type="button" disabled={busy} className="rounded-xl bg-[var(--fnb-brand)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" onClick={() => void send()}>{busy ? "กำลังส่ง..." : "ยืนยันส่ง"}</button>
          <button type="button" className="rounded-xl border px-4 py-2 text-sm" onClick={onClose}>ปิด</button>
        </div>
      </div>
    </div>
  );
}
