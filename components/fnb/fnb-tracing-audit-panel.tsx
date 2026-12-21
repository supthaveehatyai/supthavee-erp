"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { listFnbTracingAuditPageAction } from "@/lib/actions/fnb-tracing-audit";
import { fnbModuleLabel } from "@/lib/fnb/parse-fnb-audit-change";

type Row = Awaited<ReturnType<typeof listFnbTracingAuditPageAction>>["data"]["rows"][number];
type Diff = Row["diffs"][number];

const MODULES = ["MENU_BOM", "ITEM_MASTER", "APPROVAL_CENTER", "SHIFT_CLOSING", "STORE_OPS", "WIP_BAR", "INVENTORY_MOVE", "STOCK_COUNT", "GOODS_RECEIPT", "BRANCH_LOAN", "REIMBURSEMENT", "SCHEDULE_HR"];
const field = "h-10 rounded-md border border-slate-200 px-2 text-sm";

function risky(value: string): boolean {
  return /^-\d/.test(value.trim()) || value.includes("ขาด");
}

function ValueText({ value }: { value: string }) {
  return <span className={risky(value) ? "font-bold text-red-700" : ""}>{value}</span>;
}

function DiffLine({ diff }: { diff: Diff }) {
  if (diff.insertSummary) return <div>{diff.label}: <ValueText value={diff.newValue} /></div>;
  return <div>{diff.label}: <ValueText value={diff.oldValue} /> ➡️ <ValueText value={diff.newValue} /></div>;
}

function bangkokToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
}

function shiftIsoDay(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function isStockCountRow(row: Row): boolean {
  return row.tableLabel === "นับสต็อกโซน" || row.tableLabel === "เช็กสต็อกตู้โชว์ปิดร้าน" || row.tableLabel === "เปิด-ปิดร้าน" || row.moduleLabel.includes("นับสต็อก") || row.moduleLabel.includes("เปิด-ปิดร้าน");
}

function rowHasVariance(row: Row): boolean {
  return row.diffs.some((diff) => diff.oldValue !== diff.newValue);
}

function groupCountRows(rows: Row[]): Array<{ kind: "row"; row: Row } | { kind: "group"; key: string; rows: Row[] }> {
  const grouped: Array<{ kind: "row"; row: Row } | { kind: "group"; key: string; rows: Row[] }> = [];
  let index = 0;
  while (index < rows.length) {
    const start = rows[index];
    if (!isStockCountRow(start)) {
      grouped.push({ kind: "row", row: start });
      index += 1;
      continue;
    }
    const batch = [start];
    let cursor = index + 1;
    while (cursor < rows.length) {
      const next = rows[cursor];
      const previous = batch[batch.length - 1];
      const gap = Math.abs(Date.parse(previous.changedAtIso) - Date.parse(next.changedAtIso));
      if (!isStockCountRow(next) || next.changedByName !== start.changedByName || next.branchCode !== start.branchCode || !Number.isFinite(gap) || gap > 180000) break;
      batch.push(next);
      cursor += 1;
    }
    if (batch.length >= 4) grouped.push({ kind: "group", key: batch.map((row) => row.id).join("|"), rows: batch });
    else batch.forEach((row) => grouped.push({ kind: "row", row }));
    index = cursor;
  }
  return grouped;
}

function AuditTableRow({ row, onOpen }: { row: Row; onOpen: (row: Row) => void }) {
  return (
    <tr className="border-t align-top">
      <td className="px-2 py-2 whitespace-nowrap">
        <div className="font-semibold text-slate-800">{row.changedDate}</div>
        <div className="text-xs text-slate-500">{row.changedTime}</div>
      </td>
      <td className="px-2 py-2">{row.changedByName}</td>
      <td className="px-2 py-2">{row.branchCode}</td>
      <td className="px-2 py-2">{row.moduleLabel}<div className="text-xs text-slate-500">{row.tableLabel}</div></td>
      <td className="px-2 py-2"><ActionBadge action={row.action} /></td>
      <td className="px-2 py-2">{row.recordLabel}{row.recordSubLabel ? <div className="text-xs text-slate-500">{row.recordSubLabel}</div> : null}</td>
      <td className="px-2 py-2">{row.diffs.length === 0 ? "—" : row.diffs.map((diff, index) => <DiffLine key={`${diff.field}-${index}`} diff={diff} />)}</td>
      <td className="px-2 py-2"><button type="button" className="rounded-md border px-2 py-1 text-xs" onClick={() => onOpen(row)}>[ 📋 ดูรายละเอียด ]</button></td>
    </tr>
  );
}

function FragmentGroup(props: { rows: Row[]; open: boolean; variance: number; onToggle: () => void; onOpen: (row: Row) => void }) {
  const first = props.rows[0];
  return (
    <>
      <tr className="border-t bg-slate-50 align-top">
        <td className="px-2 py-2 whitespace-nowrap">
          <div className="font-semibold text-slate-800">{first?.changedDate}</div>
          <div className="text-xs text-slate-500">{first?.changedTime}</div>
        </td>
        <td className="px-2 py-2">{first?.changedByName}</td>
        <td className="px-2 py-2">{first?.branchCode}</td>
        <td className="px-2 py-2" colSpan={3}>📦 ชุดตรวจนับสต็อก/เปิด-ปิดร้าน (รวม {props.rows.length} รายการ · มีผลต่าง {props.variance} รายการ)</td>
        <td className="px-2 py-2">
          <button type="button" className="rounded-md border px-2 py-1 text-xs font-semibold" onClick={props.onToggle}>{props.open ? `[ หุบ ${props.rows.length} รายการย่อย ⌃ ]` : `[ กางดู ${props.rows.length} รายการย่อย ⌄ ]`}</button>
        </td>
      </tr>
      {props.open ? props.rows.map((row) => <AuditTableRow key={row.id} row={row} onOpen={props.onOpen} />) : null}
    </>
  );
}

function ActionBadge({ action }: { action: string }) {
  if (action === "INSERT") return <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">🟢 บันทึกใหม่</span>;
  if (action === "DELETE") return <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800">🔴 ลบ</span>;
  return <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">🟠 แก้ไข</span>;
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
  const [photo, setPhoto] = useState("");
  const [rawPageSize, setRawPageSize] = useState(600);
  const [collapseCounts, setCollapseCounts] = useState(true);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [totalRaw, setTotalRaw] = useState(0);
  const [rawScanned, setRawScanned] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  async function load(more = false) {
    if (more) setLoadingMore(true);
    const loaded = await listFnbTracingAuditPageAction({
      brand: brandFilter,
      branch,
      moduleCode,
      action,
      actorQuery: query,
      keyword: query,
      dateFrom,
      dateTo,
      rawPageSize,
      beforeChangedAt: more ? nextCursor || undefined : undefined,
    });
    if (loaded.error) toast.error(loaded.error);
    const page = loaded.data;
    setRows((current) => more ? [...current, ...(page.rows || [])] : (page.rows || []));
    setNextCursor(page.nextCursor);
    setHasMore(page.hasMore === true);
    setTotalRaw(page.totalRawInScope || 0);
    setRawScanned((current) => more ? current + (page.rawScanned || 0) : (page.rawScanned || 0));
    if (!more) setExpandedGroups({});
    setLoadingMore(false);
  }
  useEffect(() => {
    setBranch(locked);
    void listFnbTracingAuditPageAction({ brand: brandFilter, branch: locked, moduleCode, action, actorQuery: query, keyword: query, dateFrom, dateTo, rawPageSize }).then((loaded) => {
      if (loaded.error) toast.error(loaded.error);
      setRows(loaded.data.rows || []);
      setNextCursor(loaded.data.nextCursor);
      setHasMore(loaded.data.hasMore === true);
      setTotalRaw(loaded.data.totalRawInScope || 0);
      setRawScanned(loaded.data.rawScanned || 0);
    });
  }, [brand, locked]);
  function applyRange(kind: "today" | "3" | "7" | "month" | "all") {
    const today = bangkokToday();
    if (kind === "all") { setDateFrom(""); setDateTo(""); return; }
    if (kind === "today") { setDateFrom(today); setDateTo(today); return; }
    if (kind === "month") { setDateFrom(`${today.slice(0, 7)}-01`); setDateTo(today); return; }
    setDateFrom(shiftIsoDay(today, kind === "3" ? -2 : -6));
    setDateTo(today);
  }
  const visibleGroups = collapseCounts ? groupCountRows(rows) : rows.map((row) => ({ kind: "row" as const, row }));
  const summary = `แสดง ${rows.length} เหตุการณ์ (จากข้อมูลที่โหลดแล้ว ${rawScanned} แถว / มีในฐานข้อมูลช่วงนี้ทั้งหมด ${totalRaw} แถว)`;
  function exportExcel() {
    const sheet = XLSX.utils.json_to_sheet(rows.map((row) => ({
      วันที่: row.changedDate,
      เวลา: row.changedTime,
      ผู้ทำ: row.changedByName,
      สาขา: row.branchCode,
      แบรนด์: row.brandCode,
      โมดูล: row.moduleLabel,
      การกระทำ: row.actionLabel,
      รายการ: row.recordSubLabel ? `${row.recordLabel} ${row.recordSubLabel}` : row.recordLabel,
      การเปลี่ยนแปลง: row.diffs.map((diff) => diff.insertSummary ? `${diff.label}: ${diff.newValue}` : `${diff.label}: ${diff.oldValue} -> ${diff.newValue}`).join(" | "),
    })));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "Tracing");
    XLSX.writeFile(book, "fnb-tracing-audit.xlsx");
  }
  const insertOnly = Boolean(open && open.diffs.length > 0 && open.diffs.every((diff) => diff.insertSummary));
  return (
    <section className="space-y-3 rounded-xl border bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">🕵️ ประวัติการเปลี่ยนแปลงทั้งระบบ — Tracing Audit Log</h2>
        <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={exportExcel}>[ 📥 ส่งออก Excel .xlsx ]</button>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded-full border px-3 py-1 text-xs font-semibold" onClick={() => applyRange("today")}>[ วันนี้ ]</button>
        <button type="button" className="rounded-full border px-3 py-1 text-xs font-semibold" onClick={() => applyRange("3")}>[ 3 วันล่าสุด ]</button>
        <button type="button" className="rounded-full border px-3 py-1 text-xs font-semibold" onClick={() => applyRange("7")}>[ 7 วันล่าสุด ]</button>
        <button type="button" className="rounded-full border px-3 py-1 text-xs font-semibold" onClick={() => applyRange("month")}>[ เดือนนี้ ]</button>
        <button type="button" className="rounded-full border px-3 py-1 text-xs font-semibold" onClick={() => applyRange("all")}>[ ทั้งหมด ]</button>
        <select className={field} value={rawPageSize} onChange={(event) => setRawPageSize(Number(event.target.value) || 600)}>
          <option value={300}>300 แถว/รอบ</option>
          <option value={600}>600 แถว/รอบ</option>
          <option value={1200}>1,200 แถว/รอบ</option>
        </select>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={collapseCounts} onChange={(event) => setCollapseCounts(event.target.checked)} />
        ☑️ ยุบรวมชุดเช็กสต็อกเปิด–ปิดร้านรอบเดียวกันเป็นกลุ่ม (คลิกกางดูรายตัวได้)
      </label>
      <p className="text-sm text-slate-600">{summary}</p>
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
          {MODULES.map((code) => <option key={code} value={code}>{fnbModuleLabel(code)}</option>)}
        </select>
        <select className={field} value={action} onChange={(event) => setAction(event.target.value)}>
          <option value="">ทุกการกระทำ</option>
          <option value="INSERT">บันทึกใหม่</option>
          <option value="UPDATE">แก้ไข</option>
          <option value="DELETE">ลบ</option>
        </select>
        <input className={field} type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} />
        <input className={field} type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} />
        <input className={`${field} md:col-span-2`} value={query} placeholder="ค้นหา เช่น ไข่มุก, CJ, กะเช้า, แยม" onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void load(); } }} />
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
            {visibleGroups.map((entry) => {
              if (entry.kind === "group") {
                const openGroup = expandedGroups[entry.key] === true;
                const variance = entry.rows.filter(rowHasVariance).length;
                return (
                  <FragmentGroup key={entry.key} rows={entry.rows} open={openGroup} variance={variance} onToggle={() => setExpandedGroups((current) => ({ ...current, [entry.key]: !openGroup }))} onOpen={setOpen} />
                );
              }
              const row = entry.row;
              return <AuditTableRow key={row.id} row={row} onOpen={setOpen} />;
            })}
          </tbody>
        </table>
      </div>
      <p className="text-sm text-slate-600">{summary}</p>
      {hasMore ? <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm font-semibold text-white" disabled={loadingMore} onClick={() => void load(true)}>{loadingMore ? "กำลังโหลด..." : "[ ⬇️ โหลดประวัติเก่าเพิ่มเติม ]"}</button> : null}
      {open ? (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={() => setOpen(null)}>
          <aside className="h-full w-full max-w-2xl space-y-4 overflow-y-auto bg-white p-4" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-slate-500">ใบตรวจรายละเอียด</p>
                <h3 className="text-xl font-bold text-slate-900">{open.recordLabel}</h3>
                {open.recordSubLabel ? <p className="text-sm text-slate-500">{open.recordSubLabel}</p> : null}
              </div>
              <button type="button" className="rounded-md border px-3 py-1 text-sm" onClick={() => setOpen(null)}>ปิด</button>
            </div>
            <div className="grid gap-2 rounded-xl border bg-slate-50 p-3 text-sm sm:grid-cols-2">
              <p><ActionBadge action={open.action} /></p>
              <p className="font-semibold text-slate-800">{open.changedDate} <span className="text-xs font-normal text-slate-500">{open.changedTime}</span></p>
              <p>ผู้ทำรายการ: {open.changedByName}</p>
              <p>สาขา: {open.branchCode}</p>
              <p className="sm:col-span-2">หมวดงาน: {open.moduleLabel} · {open.tableLabel}</p>
            </div>
            <div>
              <h4 className="mb-2 font-semibold">สรุปการเปลี่ยนแปลง</h4>
              {open.diffs.length === 0 ? <p className="text-sm text-slate-500">ไม่มีฟิลด์ธุรกิจที่เปลี่ยน</p> : (
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 text-xs">
                    <tr>
                      <th className="px-2 py-2">หัวข้อ</th>
                      {insertOnly ? <th className="px-2 py-2">ค่าที่บันทึก</th> : <><th className="px-2 py-2">ค่าเดิม</th><th className="px-2 py-2">ค่าใหม่</th></>}
                    </tr>
                  </thead>
                  <tbody>
                    {open.diffs.map((diff) => (
                      <tr key={`${diff.field}-${diff.label}`} className="border-t align-top">
                        <td className="px-2 py-2">{diff.label}</td>
                        {insertOnly ? <td className="px-2 py-2"><ValueText value={diff.newValue} /></td> : <><td className="px-2 py-2"><ValueText value={diff.oldValue || "—"} /></td><td className="px-2 py-2"><ValueText value={diff.newValue} /></td></>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            {open.photos.length > 0 ? (
              <div>
                <h4 className="mb-2 font-semibold">รูปถ่ายหลักฐาน</h4>
                <div className="flex flex-wrap gap-2">
                  {open.photos.map((url) => <button key={url} type="button" onClick={() => setPhoto(url)}><img src={url} alt="หลักฐาน" className="h-24 w-24 rounded-lg object-cover" /></button>)}
                </div>
              </div>
            ) : null}
            {open.facts.length > 0 ? (
              <div>
                <h4 className="mb-2 font-semibold">ข้อมูลปัจจุบันของรายการนี้</h4>
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 text-xs"><tr><th className="px-2 py-2">หัวข้อ</th><th className="px-2 py-2">ข้อมูล</th></tr></thead>
                  <tbody>
                    {open.facts.map((fact) => <tr key={fact.label} className="border-t"><td className="px-2 py-2">{fact.label}</td><td className="px-2 py-2"><ValueText value={fact.value} /></td></tr>)}
                  </tbody>
                </table>
              </div>
            ) : null}
            <details className="rounded-lg border bg-slate-50 p-3">
              <summary className="cursor-pointer text-xs text-slate-500">⚙️ ข้อมูลต้นฉบับทางเทคนิค (JSON สำหรับผู้ดูแลระบบ)</summary>
              <div className="mt-3 grid gap-3">
                <pre className="overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{JSON.stringify(open.oldData, null, 2)}</pre>
                <pre className="overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{JSON.stringify(open.newData, null, 2)}</pre>
              </div>
            </details>
          </aside>
        </div>
      ) : null}
      {photo ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4" onClick={() => setPhoto("")}>
          <img src={photo} alt="ขยายหลักฐาน" className="max-h-full max-w-full rounded-lg" />
        </div>
      ) : null}
    </section>
  );
}
