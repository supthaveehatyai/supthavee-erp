"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { listFnbTracingAuditLogsAction } from "@/lib/actions/fnb-tracing-audit";
import { formatFnbDateTH, formatTimeHHMM } from "@/lib/utils/fnb-format";

type Row = Awaited<ReturnType<typeof listFnbTracingAuditLogsAction>>["data"][number];

const MODULES = ["MENU_BOM", "ITEM_MASTER", "APPROVAL_CENTER", "SHIFT_CLOSING", "STORE_OPS", "WIP_BAR", "INVENTORY_MOVE", "STOCK_COUNT", "GOODS_RECEIPT", "BRANCH_LOAN", "REIMBURSEMENT", "SCHEDULE_HR"];
const field = "h-10 rounded-md border border-slate-200 px-2 text-sm";

function stamp(value: string): string {
  const date = formatFnbDateTH(value);
  const time = formatTimeHHMM(value);
  if (date === "—") return value || "—";
  return time === "—" ? date : `${date} ${time}`;
}

export function FnbTracingAuditPanel({ brand, branches, scopeBranch = "" }: { brand: string; branches: { branch_code: string; branch_name_th: string }[]; scopeBranch?: string }) {
  const locked = scopeBranch && scopeBranch !== "ALL" ? scopeBranch : "";
  const [brandFilter, setBrandFilter] = useState(brand);
  const [branch, setBranch] = useState(locked);
  const [moduleCode, setModuleCode] = useState("");
  const [action, setAction] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [open, setOpen] = useState<Row | null>(null);
  async function load() {
    const loaded = await listFnbTracingAuditLogsAction({ brand: brandFilter, branch, moduleCode, action, actorQuery: query, keyword: query, dateFrom, dateTo, limit: 200 });
    if (loaded.error) toast.error(loaded.error);
    setRows(loaded.data || []);
  }
  useEffect(() => {
    setBranch(locked);
    void listFnbTracingAuditLogsAction({ brand: brandFilter, branch: locked, moduleCode, action, actorQuery: query, keyword: query, dateFrom, dateTo, limit: 200 }).then((loaded) => {
      if (loaded.error) toast.error(loaded.error);
      setRows(loaded.data || []);
    });
  }, [brand, locked]);
  function exportExcel() {
    const sheet = XLSX.utils.json_to_sheet(rows.map((row) => ({
      เวลา: stamp(row.changedAt),
      ผู้ทำ: row.changedByName,
      สาขา: row.branchCode,
      แบรนด์: row.brandCode,
      โมดูล: row.moduleLabel,
      การกระทำ: row.actionLabel,
      รายการ: row.recordLabel,
      การเปลี่ยนแปลง: row.diffs.map((diff) => `${diff.label}: ${diff.oldValue} -> ${diff.newValue}`).join(" | "),
    })));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "Tracing");
    XLSX.writeFile(book, "fnb-tracing-audit.xlsx");
  }
  return (
    <section className="space-y-3 rounded-xl border bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">🕵️ ประวัติการเปลี่ยนแปลงทั้งระบบ — Tracing Audit Log</h2>
        <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={exportExcel}>[ 📥 ส่งออก Excel .xlsx ]</button>
      </div>
      <div className="grid gap-2 md:grid-cols-4">
        <select className={field} value={brandFilter} onChange={(event) => setBrandFilter(event.target.value)}>
          <option value="LUCKY_CUP">Lucky Cup</option>
          <option value="CHATORN">ชาทรตะโหมด</option>
        </select>
        {locked ? <p className={`${field} flex items-center`}>📍 {locked}</p> : (
          <select className={field} value={branch} onChange={(event) => setBranch(event.target.value)}>
            <option value="">ทุกสาขา</option>
            {branches.map((row) => <option key={row.branch_code} value={row.branch_code}>{row.branch_code} · {row.branch_name_th}</option>)}
          </select>
        )}
        <select className={field} value={moduleCode} onChange={(event) => setModuleCode(event.target.value)}>
          <option value="">ทุกโมดูล</option>
          {MODULES.map((code) => <option key={code} value={code}>{code}</option>)}
        </select>
        <select className={field} value={action} onChange={(event) => setAction(event.target.value)}>
          <option value="">ทุกการกระทำ</option>
          <option value="INSERT">สร้าง</option>
          <option value="UPDATE">แก้ไข</option>
          <option value="DELETE">ลบ</option>
        </select>
        <input className={field} type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} />
        <input className={field} type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} />
        <input className={`${field} md:col-span-2`} value={query} placeholder="ค้นหาชื่อคนทำ หรือรหัสเอกสาร/เมนู/สินค้า" onChange={(event) => setQuery(event.target.value)} />
      </div>
      <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" onClick={() => void load()}>กรองประวัติ</button>
      <div className="overflow-x-auto">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs">
            <tr>
              <th className="px-2 py-2">เวลา</th>
              <th className="px-2 py-2">ใครทำ</th>
              <th className="px-2 py-2">สาขา</th>
              <th className="px-2 py-2">โมดูล</th>
              <th className="px-2 py-2">การกระทำ</th>
              <th className="px-2 py-2">รายการ</th>
              <th className="px-2 py-2">ค่าเดิม ➡️ ค่าใหม่</th>
              <th className="px-2 py-2" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? <tr><td className="px-2 py-4 text-slate-500" colSpan={8}>ยังไม่มีประวัติในช่วงที่เลือก</td></tr> : null}
            {rows.map((row) => (
              <tr key={row.id} className="border-t align-top">
                <td className="px-2 py-2 whitespace-nowrap">{stamp(row.changedAt)}</td>
                <td className="px-2 py-2">{row.changedByName}</td>
                <td className="px-2 py-2">{row.branchCode}</td>
                <td className="px-2 py-2">{row.moduleLabel}<div className="text-xs text-slate-500">{row.tableLabel}</div></td>
                <td className="px-2 py-2">{row.actionLabel}</td>
                <td className="px-2 py-2">{row.recordLabel}</td>
                <td className="px-2 py-2">{row.diffs.length === 0 ? "—" : row.diffs.slice(0, 4).map((diff) => <div key={diff.field}>{diff.label}: {diff.oldValue} ➡️ {diff.newValue}</div>)}</td>
                <td className="px-2 py-2"><button type="button" className="rounded-md border px-2 py-1 text-xs" onClick={() => setOpen(row)}>[ 🔍 ดูรายละเอียด JSON ]</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open ? (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={() => setOpen(null)}>
          <aside className="h-full w-full max-w-xl space-y-3 overflow-y-auto bg-white p-4" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between"><h3 className="font-semibold">{open.recordLabel}</h3><button type="button" onClick={() => setOpen(null)}>ปิด</button></div>
            <p className="text-sm">{stamp(open.changedAt)} · {open.changedByName} · {open.branchCode} · {open.moduleLabel} · {open.actionLabel}</p>
            <ul className="space-y-1 text-sm">{open.diffs.map((diff) => <li key={diff.field}>{diff.label}: {diff.oldValue} ➡️ {diff.newValue}</li>)}</ul>
            <div className="grid gap-3 md:grid-cols-2">
              <pre className="overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{JSON.stringify(open.oldData, null, 2)}</pre>
              <pre className="overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{JSON.stringify(open.newData, null, 2)}</pre>
            </div>
          </aside>
        </div>
      ) : null}
    </section>
  );
}
