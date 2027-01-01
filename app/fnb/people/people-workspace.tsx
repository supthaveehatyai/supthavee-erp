"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  approveFnbPayrollAction,
  loadFnbPayrollAction,
  resetFnbEmployeePinAction,
  submitFnbPayrollAction,
} from "@/lib/actions/fnb-people";
import { EmployeeEditor, LinkDialog, OnboardingQueue, ResignDialog, VaultOverlay, openVault } from "@/components/fnb/people/onboarding-desk";
import type { FnbOnboardingMode } from "@/types/fnb-onboarding";
import type { HrKycVaultPreview } from "@/types/iam-kyc";
import { payrollAmounts } from "@/lib/fnb/payroll-math";
import { formatFnbDateTH } from "@/lib/utils/fnb-format";
import type { FnbEmployeeCard, FnbPayrollDraftLine, FnbPeoplePayload } from "@/types/iam";
import { FnbRoleMatrix } from "./role-matrix";

export function FnbPeopleWorkspace({ payload, activeBrand = payload.activeBrand, scopeBranch = "ALL" }: { payload: FnbPeoplePayload; activeBrand?: "LUCKY_CUP" | "CHATORN"; scopeBranch?: string }) {
  const [tab, setTab] = useState<"people" | "payroll" | "roles">("people");
  return (
    <div className="space-y-4">
      <div>
        <p className="text-xs font-semibold text-red-700">ร้านน้ำ</p>
        <h1 className="text-2xl font-bold text-slate-900">บุคลากรและเงินเดือนร้านน้ำ</h1>
        <p className="text-sm text-slate-500">ผู้บันทึก: {payload.actorName}</p>
      </div>
      <div className="flex gap-2">
        <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${tab === "people" ? "bg-[var(--fnb-brand)] text-white" : "bg-white"}`} onClick={() => setTab("people")}>ทะเบียนพนักงานและรหัสล็อกอิน</button>
        <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${tab === "payroll" ? "bg-[var(--fnb-brand)] text-white" : "bg-white"}`} onClick={() => setTab("payroll")}>เตรียมเงินเดือนและชั่วโมงพาร์ทไทม์</button>
        <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${tab === "roles" ? "bg-[var(--fnb-brand)] text-white" : "bg-white"}`} onClick={() => setTab("roles")}>🛡️ จัดการสิทธิ์ระดับบทบาท (Role Permissions)</button>
      </div>
      {tab === "people" ? <PeopleTab payload={payload} activeBrand={activeBrand} scopeBranch={scopeBranch} /> : null}
      {tab === "payroll" ? <PayrollTab payload={payload} activeBrand={activeBrand} /> : null}
      {tab === "roles" ? <FnbRoleMatrix roles={payload.roles.filter((role) => !role.brandCode || role.brandCode === activeBrand)} canEdit={payload.canEditRolePermissions} brandCode={activeBrand} /> : null}
    </div>
  );
}

function thaiDate(iso: string): string {
  const shown = formatFnbDateTH(iso);
  return shown === "—" ? "" : shown;
}

function nextDate(iso: string): string {
  const match = iso.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return "";
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(date.getTime())) return "";
  date.setUTCDate(date.getUTCDate() + 1);
  return thaiDate(date.toISOString().slice(0, 10));
}

function PeopleTab({ payload, activeBrand, scopeBranch }: { payload: FnbPeoplePayload; activeBrand: "LUCKY_CUP" | "CHATORN"; scopeBranch: string }) {
  const people = scopeBranch && scopeBranch !== "ALL"
    ? payload.employees.filter((row) => row.allowedBranchCodes.length === 0 || row.allowedBranchCodes.includes(scopeBranch))
    : payload.employees;
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<FnbEmployeeCard | null>(null);
  const [link, setLink] = useState<{ mode: FnbOnboardingMode; employee: FnbEmployeeCard | null } | null>(null);
  const [resigning, setResigning] = useState<FnbEmployeeCard | null>(null);
  const [preview, setPreview] = useState<HrKycVaultPreview | null>(null);
  const [confirmPinTarget, setConfirmPinTarget] = useState<FnbEmployeeCard | null>(null);
  const [resettingPin, setResettingPin] = useState(false);
  const brand = activeBrand;
  useEffect(() => {
    if (editing && editing.brandCode !== brand && !(editing.systemRole === "FNB_EXECUTIVE" && (editing.execAllowedBrands ?? []).includes(brand))) {
      setEditing(null);
      setOpen(false);
    }
  }, [brand, editing]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded-xl bg-[var(--fnb-brand)] px-4 py-2 text-sm font-semibold text-white" onClick={() => { setEditing(null); setOpen(true); }}>เพิ่มพนักงาน</button>
        <button type="button" className="rounded-xl border px-4 py-2 text-sm font-semibold" onClick={() => setLink({ mode: "NEW_HIRE", employee: null })}>📲 ส่งลิงก์ให้พนักงานกรอกเองผ่าน LINE OA</button>
      </div>
      <OnboardingQueue brand={brand} />
      {open ? <EmployeeEditor key={editing?.id || "new"} payload={payload} editing={editing} activeBrand={brand} scopeBranch={scopeBranch} onClose={() => setOpen(false)} /> : null}
      <div className="overflow-x-auto rounded-2xl border bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-red-50 text-slate-600"><tr><th className="px-3 py-2">พนักงาน</th><th className="px-3 py-2">Username</th><th className="px-3 py-2">สาขา</th><th className="px-3 py-2">จัดการ</th></tr></thead>
          <tbody>
            {people.map((row) => (
              <tr key={row.id} className="border-t">
                <td className="px-3 py-2">{row.nickname} · {row.fullNameTh}<div className="text-xs text-slate-500">{row.employmentStatus} {row.hidePay ? "" : row.employmentType}</div>{row.scheduledLastWorkDate && thaiDate(row.scheduledLastWorkDate) ? <p className="mt-1 text-xs font-semibold text-amber-800">⏳ แจ้งลาออกล่วงหน้า · วันทำงานสุดท้าย {thaiDate(row.scheduledLastWorkDate)} (ตัดสิทธิ์อัตโนมัติ {nextDate(row.scheduledLastWorkDate)})</p> : null}</td>
                <td className="px-3 py-2">{row.username || "—"}</td>
                <td className="px-3 py-2">{row.brandCode} {row.allowedBranchCodes.join(", ")}</td>
                <td className="px-3 py-2">
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className="text-xs text-blue-700" onClick={() => { setEditing(row); setOpen(true); }}>แก้ไข</button>
                    {row.userId ? <button type="button" className="text-xs text-amber-800 hover:underline" onClick={() => setConfirmPinTarget(row)}>รีเซ็ต PIN เป็น 555555</button> : null}
                    <button type="button" className="text-xs text-red-700" onClick={() => setResigning(row)}>📋 แจ้งลาออกล่วงหน้า / พ้นสภาพ</button>
                    {row.scheduledLastWorkDate ? <button type="button" className="text-xs text-amber-800" onClick={async () => {
                      const { scheduleOrExecuteResignationAction } = await import("@/lib/actions/fnb-people");
                      const saved = await scheduleOrExecuteResignationAction({ employeeId: row.id, mode: "CANCEL", lastWorkDate: row.scheduledLastWorkDate || "", reason: "ยกเลิกการลาออก", eligibility: "ELIGIBLE" });
                      if (!saved.success) toast.error(saved.error ?? "ยกเลิกไม่สำเร็จ");
                      else { toast.success("ยกเลิกวันลาออกแล้ว"); router.refresh(); }
                    }}>ยกเลิกการลาออก</button> : null}
                    <button type="button" className="text-xs" onClick={() => setLink({ mode: "UPDATE_PROFILE", employee: row })}>อัปเดตข้อมูลผ่าน LINE</button>
                    <button type="button" className="text-xs" onClick={() => setLink({ mode: "UPLOAD_BANK_LATER", employee: row })}>ขอสมุดบัญชีผ่าน LINE</button>
                    {row.hasIdCard ? <button type="button" className="text-xs" onClick={() => void openVault(row.id, "idcard", setPreview)}>ดูบัตรประชาชน</button> : null}
                    {row.hasBankBook ? <button type="button" className="text-xs" onClick={() => void openVault(row.id, "bankbook", setPreview)}>ดูสมุดบัญชี</button> : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {link ? <LinkDialog brand={brand} mode={link.mode} employee={link.employee} branches={payload.branches.filter((item) => item.brand === brand)} defaultBranch={scopeBranch !== "ALL" ? scopeBranch : ""} onClose={() => setLink(null)} /> : null}
      {resigning ? <ResignDialog employee={resigning} onClose={() => setResigning(null)} /> : null}
      {preview ? <VaultOverlay preview={preview} onClose={() => setPreview(null)} /> : null}
      {confirmPinTarget ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-4">
            <h3 className="text-lg font-bold">🔐 ยืนยันการรีเซ็ตรหัส PIN เป็น 555555</h3>
            <div className="space-y-1 rounded-xl bg-slate-50 p-3 text-sm">
              <p>พนักงาน: <strong>{confirmPinTarget.nickname} · {confirmPinTarget.fullNameTh}</strong></p>
              <p>Username: <strong>{confirmPinTarget.username || "—"}</strong></p>
              <p>สาขา: {confirmPinTarget.brandCode} · {confirmPinTarget.allowedBranchCodes.join(", ")}</p>
            </div>
            <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-950">⚠️ รหัส PIN 6 หลักเดิมของพนักงานจะถูกเปลี่ยนเป็น 555555 ทันที และระบบจะบังคับให้ตั้งรหัส PIN ใหม่เมื่อล็อกอินครั้งถัดไป</p>
            <div className="flex justify-end gap-2">
              <button type="button" className="rounded-xl border px-4 py-2 text-sm font-semibold" onClick={() => setConfirmPinTarget(null)}>ยกเลิก</button>
              <button type="button" className="rounded-xl bg-red-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60" disabled={resettingPin} onClick={() => {
                void (async () => {
                  setResettingPin(true);
                  const saved = await resetFnbEmployeePinAction(confirmPinTarget.id);
                  setResettingPin(false);
                  if (!saved.success) toast.error(saved.error ?? "รีเซ็ตไม่สำเร็จ");
                  else {
                    toast.success("รีเซ็ต PIN เป็น 555555 แล้ว");
                    setConfirmPinTarget(null);
                    router.refresh();
                  }
                })();
              }}>{resettingPin ? "กำลังรีเซ็ต..." : "🔐 ยืนยันรีเซ็ต PIN เป็น 555555"}</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function PayrollTab({ payload, activeBrand }: { payload: FnbPeoplePayload; activeBrand: "LUCKY_CUP" | "CHATORN" }) {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [brand, setBrand] = useState<"LUCKY_CUP" | "CHATORN">(activeBrand);
  const [lines, setLines] = useState<FnbPayrollDraftLine[]>([]);
  const [status, setStatus] = useState("DRAFT_HR");
  const [periodId, setPeriodId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { setBrand(activeBrand); setLoaded(false); }, [activeBrand]);
  const [pendingShifts, setPendingShifts] = useState(0);
  const locked = status === "APPROVED_LOCKED" || status === "PAID";

  async function load() {
    const result = await loadFnbPayrollAction(year, month, brand);
    if (!result.data) {
      toast.error(result.error ?? "โหลดงวดไม่สำเร็จ");
      return;
    }
    setLines(result.data.lines);
    setStatus(result.data.status);
    setPeriodId(result.data.periodId);
    setPendingShifts(result.data.pendingShiftRequestsCount);
    setLoaded(true);
  }

  const totals = useMemo(() => lines.reduce((sum, line) => sum + payrollAmounts(line).net, 0), [lines]);

  return (
    <div className="space-y-3 rounded-2xl border bg-white p-4">
      <div className="flex flex-wrap gap-2">
        <input type="number" className="w-24 rounded-lg border px-2 py-1" value={year} onChange={(event) => setYear(Number(event.target.value))} />
        <input type="number" min={1} max={12} className="w-20 rounded-lg border px-2 py-1" value={month} onChange={(event) => setMonth(Number(event.target.value))} />
        <select className="rounded-lg border px-2 py-1" value={brand} onChange={(event) => setBrand(event.target.value === "CHATORN" ? "CHATORN" : "LUCKY_CUP")}>
          {payload.brands.map((item) => <option key={item} value={item}>{item === "LUCKY_CUP" ? "Lucky Cup — บจก. จัสมิน พลัส จำกัด" : item === "CHATORN" ? "ชาทรตะโหมด — บจก. จัสมิน พลัส จำกัด" : item}</option>)}
        </select>
        <button type="button" className="rounded-lg border px-3 py-1 text-sm" onClick={() => void load()}>โหลดงวด</button>
      </div>
      {loaded ? (
        <>
          {pendingShifts > 0 ? <p className="rounded-lg bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-950">⚠️ ยังมีรายการเข้างานนอกตาราง/ขอสลับกะรออนุมัติ {pendingShifts} รายการ — กรุณาอนุมัติให้ครบที่หน้าตารางกะก่อนล็อกงวดเงินเดือน</p> : null}
          <p className="text-sm text-slate-500">สถานะ {status} · ยอดโอนสุทธิรวม {totals.toLocaleString("th-TH", { minimumFractionDigits: 2 })} บาท</p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead><tr>{["พนักงาน", "ชั่วโมง/วัน", "OT", "คอมมิชชัน", "เบี้ยขยัน", "ค่าตำแหน่ง", "หักอื่น", "Gross", "ประกันสังคม", "โอนสุทธิ"].map((label) => <th key={label} className="px-2 py-1">{label}</th>)}</tr></thead>
              <tbody>
                {lines.map((line, index) => {
                  const amounts = payrollAmounts(line);
                  return (
                    <tr key={line.employeeId} className="border-t">
                      <td className="px-2 py-1">{line.name}<div className="text-[11px] text-slate-500">{line.branchCode} · {line.paidFromBankLabel || "ยังไม่ผูกบัญชีสาขา"}</div>{line.payNote ? <div className="whitespace-pre-line text-[11px] font-semibold text-amber-800">{line.payNote}</div> : null}</td>
                      {(["hoursOrDays", "otPay", "salesCommission", "diligenceBonus", "positionAllowance", "otherDeduction"] as const).map((key) => (
                        <td key={key} className="px-1 py-1"><input disabled={locked} className="w-20 rounded border px-1" type="number" value={line[key]} onChange={(event) => {
                          const next = [...lines];
                          next[index] = { ...line, [key]: Number(event.target.value) };
                          setLines(next);
                        }} /></td>
                      ))}
                      <td className="px-2">{amounts.gross.toFixed(2)}</td>
                      <td className="px-2">{amounts.ssoEmployee.toFixed(2)}</td>
                      <td className="px-2">{amounts.net.toFixed(2)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm">แยกยอดโอนตามบัญชีสาขา: {Object.entries(lines.reduce<Record<string, number>>((sum, line) => {
            const key = line.paidFromBankLabel || line.branchCode;
            sum[key] = (sum[key] ?? 0) + payrollAmounts(line).net;
            return sum;
          }, {})).map(([key, amount]) => `${key} ฿${amount.toLocaleString("th-TH", { minimumFractionDigits: 2 })}`).join(" | ")}</p>
          <div className="flex flex-wrap gap-2">
            {!locked ? <button type="button" className="rounded-lg bg-[var(--fnb-brand)] px-3 py-2 text-sm font-semibold text-white" onClick={async () => {
              const saved = await submitFnbPayrollAction({ year, month, brandCode: brand, lines });
              if (!saved.success) toast.error(saved.error ?? "ส่งร่างไม่สำเร็จ");
              else {
                toast.success("บันทึกและส่งร่างเงินเดือนให้ผู้บริหารอนุมัติแล้ว");
                await load();
              }
            }}>บันทึกและส่งร่างเงินเดือนให้ผู้บริหารอนุมัติ</button> : null}
            {payload.canApprovePayroll && periodId && status === "SUBMITTED_FOR_APPROVAL" ? <button type="button" className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white" onClick={async () => {
              const saved = await approveFnbPayrollAction(periodId);
              if (!saved.success) toast.error(saved.error ?? "อนุมัติไม่สำเร็จ");
              else {
                toast.success("อนุมัติและล็อกงวดเงินเดือนแล้ว");
                await load();
              }
            }}>อนุมัติและล็อกงวดเงินเดือน</button> : null}
            <button type="button" className="rounded-lg border px-3 py-2 text-sm" onClick={async () => {
              const XLSX = await import("xlsx");
              const sheet = XLSX.utils.json_to_sheet(lines.map((line) => {
                const amounts = payrollAmounts(line);
                return { พนักงาน: line.name, สาขา: line.branchCode, โอนจากบัญชีสาขา: line.paidFromBankLabel || "", ประเภท: line.employmentType, ฐาน: line.baseRate, ชั่วโมงหรือวัน: line.hoursOrDays, OT: line.otPay, คอมมิชชัน: line.salesCommission, เบี้ยขยัน: line.diligenceBonus, ค่าตำแหน่ง: line.positionAllowance, หักอื่น: line.otherDeduction, Gross: amounts.gross, ประกันสังคม: amounts.ssoEmployee, โอนสุทธิ: amounts.net };
              }));
              const grouped = new Map<string, { people: number; net: number }>();
              for (const line of lines) {
                const key = line.paidFromBankLabel || line.branchCode;
                const current = grouped.get(key) ?? { people: 0, net: 0 };
                current.people += 1;
                current.net += payrollAmounts(line).net;
                grouped.set(key, current);
              }
              const summary = XLSX.utils.json_to_sheet([...grouped.entries()].map(([account, row]) => ({ บัญชีสาขา: account, จำนวนคน: row.people, ยอดโอนสุทธิ: Math.round(row.net * 100) / 100 })));
              const book = XLSX.utils.book_new();
              XLSX.utils.book_append_sheet(book, sheet, "รายละเอียดรายคน");
              XLSX.utils.book_append_sheet(book, summary, "สรุปโอนแยกบัญชีสาขา");
              XLSX.writeFile(book, `payroll-${brand}-${year}-${month}.xlsx`);
            }}>ส่งออก Excel</button>
          </div>
        </>
      ) : null}
    </div>
  );
}
