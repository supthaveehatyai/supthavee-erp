"use client";

import { useEffect, useState } from "react";
import { getFnbItemStockCardAction, getStaffBranchStockOverviewAction } from "@/lib/actions/fnb-inventory";
import { expiryAlertBadgeMeta } from "@/lib/utils/fnb-expiry";
import { formatFnbDateTH } from "@/lib/utils/fnb-format";
import { cartonParts, daysUntilBangkok, wholeCount } from "@/lib/utils/fnb-stock-pack";
import type { FnbBranchOption } from "@/types/fnb";
import type { FnbStockCardMovement } from "@/types/fnb";

type Overview = NonNullable<Awaited<ReturnType<typeof getStaffBranchStockOverviewAction>>["data"]>;
type Filter = "all" | "stock" | "expiry" | "high" | "receipts";

function newestMovements(rows: FnbStockCardMovement[]): FnbStockCardMovement[] {
  if (rows.length <= 1) return rows;
  const first = Date.parse(rows[0]?.tx_datetime_th || "");
  const last = Date.parse(rows[rows.length - 1]?.tx_datetime_th || "");
  const ascending = Number.isFinite(first) && Number.isFinite(last) ? first <= last : true;
  return (ascending ? [...rows].reverse() : [...rows]).slice(0, 10);
}

function sooner(left: string, right: string): string {
  if (!left) return right;
  if (!right) return left;
  const leftDays = daysUntilBangkok(left);
  const rightDays = daysUntilBangkok(right);
  if (leftDays == null) return right;
  if (rightDays == null) return left;
  return leftDays <= rightDays ? left : right;
}

function moveLabel(type: string): string {
  if (type === "GR_IN") return "🚛 รับของเข้า";
  if (type === "TRANSFER_IN" || type === "TRANSFER_OUT") return "🔁 ย้ายคลังในร้าน";
  if (type.startsWith("LOAN_")) return "🤝 ยืม-คืนสาขา";
  if (type === "BAR_ISSUE_OUT") return "🥫 เบิกเปิดขึ้นบาร์";
  if (type === "POS_SALE_OUT") return "🍹 ตัดขายตามสูตร";
  if (type === "NIGHT_WASTE_OUT") return "🗑️ ตัดเสีย/เททิ้ง";
  if (type.includes("ADJ") || type.includes("COUNT")) return "📋 ปรับตามนับจริง";
  return type || "รายการ";
}

export function StaffBranchStockView(props: { branches: FnbBranchOption[]; branchCode: string }) {
  const [branch, setBranch] = useState(props.branchCode);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [moves, setMoves] = useState<FnbStockCardMovement[]>([]);
  useEffect(() => { setBranch(props.branchCode); }, [props.branchCode]);
  useEffect(() => {
    if (!branch) return;
    let active = true;
    setError("");
    void getStaffBranchStockOverviewAction(branch).then((loaded) => {
      if (!active) return;
      if (loaded.error) setError(loaded.error);
      setData(loaded.data);
    });
    return () => { active = false; };
  }, [branch]);
  useEffect(() => {
    if (!openId || !branch) { setMoves([]); return; }
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
    const from = new Date();
    from.setDate(from.getDate() - 120);
    const start = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(from);
    let active = true;
    void getFnbItemStockCardAction({ branch_code: branch, item_id: openId, location_code: "ALL", from_date: start, to_date: today }).then((loaded) => {
      if (!active) return;
      setMoves(newestMovements(loaded.data?.movements ?? []));
    });
    return () => { active = false; };
  }, [openId, branch]);
  const needle = query.trim().toLowerCase();
  const items = (data?.items ?? []).filter((item) => `${item.shortCode} ${item.name}`.toLowerCase().includes(needle)).filter((item) => {
    if (filter === "stock") return item.totalCountQty > 0 || item.openRemainderRecipeQty > 0;
    if (filter === "high") return (cartonParts(item.totalCountQty, item.packsPerCarton)?.cartons || 0) >= 2;
    if (filter === "expiry") {
      const days = daysUntilBangkok(item.nearestExpiry);
      return days != null && days <= 60;
    }
    return true;
  }).sort((left, right) => {
    if (filter !== "expiry") return left.name.localeCompare(right.name, "th");
    return (daysUntilBangkok(left.nearestExpiry) ?? 9999) - (daysUntilBangkok(right.nearestExpiry) ?? 9999);
  });
  const filters: [Filter, string][] = [
    ["all", "ทั้งหมด"],
    ["stock", "🟢 มีของในคลัง"],
    ["expiry", "🔥 ใกล้หมดอายุ / แจ้งจัดโปรฯ ระบายของ (≤ 60 วัน)"],
    ["high", "📦 สต็อกสะสมสูง (≥ 2 ลัง)"],
    ["receipts", "🧾 ประวัติรับของเข้าล่าสุด"],
  ];
  return (
    <section className="space-y-3">
      {props.branches.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {props.branches.map((row) => (
            <button key={row.branch_code} type="button" className={`rounded-full px-3 py-2 text-sm font-semibold ${branch === row.branch_code ? "bg-slate-900 text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => { setBranch(row.branch_code); setOpenId(null); }}>{row.branch_code}</button>
          ))}
        </div>
      ) : <p className="text-sm font-semibold">{branch} {data?.branchName}</p>}
      <input className="h-11 w-full rounded-md border bg-white px-3 text-base" placeholder="ค้นรหัสย่อหรือชื่อสินค้า" value={query} onChange={(event) => setQuery(event.target.value)} />
      <div className="flex flex-wrap gap-2">
        {filters.map(([key, label]) => (
          <button key={key} type="button" className={`rounded-full px-3 py-2 text-sm ${filter === key ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setFilter(key)}>{label}</button>
        ))}
      </div>
      {error ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{error}</p> : null}
      {!data && !error ? <p className="text-sm text-slate-600">กำลังอ่านสต็อกสาขา...</p> : null}
      {filter === "receipts" ? (
        <div className="space-y-2">
          {(data?.receipts ?? []).map((receipt) => (
            <article key={receipt.grNo} className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3">
              <p className="font-semibold">{receipt.grNo}</p>
              <p className="text-sm text-slate-600">{receipt.when} · ผู้รับ {receipt.receiver}</p>
              {receipt.lines.map((line, index) => (
                <p key={`${receipt.grNo}-${index}`} className="text-sm">{line.name} · {line.qty} {line.uom} · {line.slot}{line.expiry ? ` · หมดอายุ ${line.expiry}` : ""}</p>
              ))}
            </article>
          ))}
          {data && data.receipts.length === 0 ? <p className="text-sm text-slate-600">ยังไม่มีใบรับของของสาขานี้</p> : null}
        </div>
      ) : items.map((item) => {
        const parts = cartonParts(item.totalCountQty, item.packsPerCarton);
        const days = daysUntilBangkok(item.nearestExpiry);
        const open = openId === item.itemId;
        return (
          <article key={item.itemId} className="rounded-2xl border border-slate-200 bg-white">
            <button type="button" className="w-full space-y-2 px-3 py-3 text-left" onClick={() => setOpenId(open ? null : item.itemId)}>
              <p className="font-semibold"><span className="font-mono">{item.shortCode}</span> {item.name}</p>
              <p className="text-sm">รวม {wholeCount(item.totalCountQty)} {item.countUom}{parts ? ` (${parts.cartons} ${item.cartonLabel} + ${parts.loose} ${item.countUom})` : ""}</p>
              {item.openRemainderRecipeQty > 0 ? <p className="text-sm text-sky-800">+ เปิดใช้หน้าบาร์ {Math.round(item.openRemainderRecipeQty)} {item.recipeUom}</p> : null}
              <div className="flex flex-wrap gap-1">
                {item.locations.map((zone) => (
                  <span key={zone.code} className="rounded-md bg-slate-100 px-2 py-1 text-xs">{zone.label} {wholeCount(zone.qty)}</span>
                ))}
              </div>
              {(() => {
                const nearest = sooner(item.nearestExpiry, item.openedBarExpiry);
                const meta = nearest ? expiryAlertBadgeMeta(nearest) : null;
                const supply = item.daysOfSupply != null && item.avgDailyCountQty > 0 ? ` · ⏳ พอใช้อีก ~${Math.round(item.daysOfSupply)} วัน` : "";
                if (!nearest && item.totalCountQty <= 0 && !supply) return null;
                return <p className={`rounded-md px-2 py-1 text-xs font-semibold ${meta?.badgeClass || "bg-amber-50 text-amber-900"}`}>{nearest && meta ? `📅 หมดอายุใกล้สุด: ${formatFnbDateTH(nearest)} (${meta.label})${supply}` : `⚠️ ยังไม่ระบุวันหมดอายุ${supply}`}</p>;
              })()}
              {filter === "expiry" && days != null ? <p className="text-sm font-semibold text-orange-800">{days >= 0 ? `เหลืออีก ${days} วัน` : `เลยกำหนด ${Math.abs(days)} วัน`}</p> : null}
              <p className="text-xs text-slate-500">{open ? "พับเก็บ ⌃" : "ดูกระแส 10 รายการล่าสุด ⌄"}</p>
            </button>
            {open ? (
              <div className="space-y-2 border-t px-3 py-2 text-sm">
                {item.lots.length > 0 ? (
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-slate-600">📦 ล็อตวันหมดอายุแยกตามคลัง</p>
                    {[...item.lots].sort((left, right) => left.expiry.localeCompare(right.expiry)).map((lot) => {
                      const meta = expiryAlertBadgeMeta(lot.expiry);
                      return <p key={`${lot.location}-${lot.expiry}-${lot.qty}`} className={`rounded-md px-2 py-1 text-xs font-semibold ${meta.badgeClass}`}>{lot.location} · หมด {formatFnbDateTH(lot.expiry)} ({meta.label || "—"}) · {wholeCount(lot.qty)} {lot.uom}</p>;
                    })}
                  </div>
                ) : null}
                {moves.length === 0 ? <p className="text-slate-500">ไม่มีความเคลื่อนไหวในช่วง 120 วันล่าสุด</p> : moves.map((row) => (
                  <p key={row.id}>{moveLabel(row.tx_type)} · {row.tx_datetime_th} · {row.location_name_th}{row.notes ? ` · ${row.notes}` : ""} · {row.actor_name}</p>
                ))}
              </div>
            ) : null}
          </article>
        );
      })}
    </section>
  );
}
