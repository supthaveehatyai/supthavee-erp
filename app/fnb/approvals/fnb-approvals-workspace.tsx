"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { decideFnbApprovalAction, listFnbApprovalCenterAction } from "@/lib/actions/fnb-approvals";

type Center = Awaited<ReturnType<typeof listFnbApprovalCenterAction>>["data"];
type Card = Center["cards"][number];
type Tab = Card["tab"];
type Lane = "exec" | "manager" | "done";

const TABS: { id: Tab; label: string }[] = [
  { id: "menu", label: "🍰 เมนูขาย · สูตรชง · ขอยกเลิก/ลบเมนู" },
  { id: "item", label: "📦 วัตถุดิบ & หน่วยนับสต็อก" },
  { id: "shift", label: "🗓️ ตารางกะ & เสริมกะพิเศษ" },
  { id: "ops", label: "🧾 แก้ไขยอดปิดกะ & ยืม-โอนสาขา" },
];

export function FnbApprovalsWorkspace({ brand }: { brand: "LUCKY_CUP" | "CHATORN" }) {
  const [brandFilter, setBrandFilter] = useState<"ALL" | "LUCKY_CUP" | "CHATORN">(brand);
  const [lane, setLane] = useState<Lane>("exec");
  const [tab, setTab] = useState<Tab>("menu");
  const [center, setCenter] = useState<Center | null>(null);
  const [note, setNote] = useState("");
  const [price, setPrice] = useState<Record<string, string>>({});
  const [vat, setVat] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  function load(next = brandFilter) {
    void listFnbApprovalCenterAction(next).then((loaded) => {
      if (loaded.error) toast.error(loaded.error);
      setCenter(loaded.data);
    });
  }
  useEffect(() => { load(brandFilter); }, [brandFilter]);
  const cards = (center?.cards || []).filter((card) => card.tab === tab && (lane === "done" ? card.lane === "done" : card.lane === lane));
  const count = (nextTab: Tab, nextLane: Lane) => (center?.cards || []).filter((card) => card.tab === nextTab && card.lane === nextLane).length;
  async function decide(card: Card, decision: "PASS" | "REJECT" | "FINAL" | "SKIP") {
    setBusy(card.id + decision);
    const saved = await decideFnbApprovalAction({
      kind: card.kind,
      id: card.id,
      decision,
      note,
      brand: card.brand || brandFilter,
      branch: card.branch,
      year: card.year,
      month: card.month,
      itemId: card.itemId,
      purchasePrice: Number(price[card.id]) || 0,
      vatMode: vat[card.id] || "EX_VAT",
    });
    setBusy("");
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกไม่สำเร็จ"); return; }
    toast.success(decision === "REJECT" ? "ตีกลับแล้ว" : decision === "PASS" ? "ส่งต่อพี่มะเส็งแล้ว" : "อนุมัติขั้นสุดท้ายแล้ว");
    load();
  }
  const role = center?.role || "viewer";
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold text-[#7F1D1D]">🔴 ศูนย์อนุมัติธุรกิจเครื่องดื่ม (FnB Approval Center — แยกอิสระจากทรัพย์ทวี)</h1>
      <div className="flex flex-wrap gap-2">
        {([["ALL", "ทั้งหมด"], ["LUCKY_CUP", "🔴 Lucky Cup"], ["CHATORN", "🍷 ชาทรตะโหมด"]] as const).map(([id, label]) => (
          <button key={id} type="button" className={`rounded-full px-3 py-1.5 text-sm ${brandFilter === id ? "bg-red-800 text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setBrandFilter(id)}>{label}</button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${lane === "exec" ? "bg-red-800 text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setLane("exec")}>รอผู้บริหารอนุมัติ (ผ่านผู้จัดการแล้ว)</button>
        <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${lane === "manager" ? "bg-red-800 text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setLane("manager")}>รอผู้จัดการกลั่นกรองขั้นที่ 1</button>
        <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${lane === "done" ? "bg-red-800 text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setLane("done")}>ประวัติที่พิจารณาแล้ว</button>
      </div>
      <div className="flex flex-wrap gap-2">
        {TABS.map((item) => (
          <button key={item.id} type="button" className={`rounded-xl px-3 py-2 text-left text-sm ${tab === item.id ? "bg-[#7F1D1D] text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setTab(item.id)}>
            {item.label} <span className="ml-1 rounded-full bg-amber-200 px-1.5 text-xs text-amber-950">{count(item.id, lane)}</span>
          </button>
        ))}
      </div>
      {center?.warning ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{center.warning}</p> : null}
      <label className="block text-sm">หมายเหตุประกอบการพิจารณา
        <textarea className="mt-1 min-h-16 w-full rounded-md border px-3 py-2" value={note} onChange={(event) => setNote(event.target.value)} />
      </label>
      <div className="space-y-3">
        {cards.length === 0 ? <p className="rounded-xl bg-white p-4 text-sm text-slate-500">ไม่มีรายการในคิวนี้</p> : null}
        {cards.map((card) => (
          <article key={`${card.kind}-${card.id}`} className="space-y-2 rounded-xl border border-red-100 bg-white p-4">
            <p className="font-semibold text-slate-900">{card.title}</p>
            <p className="text-sm text-slate-600">{card.branch} · {card.status} · {card.detail}</p>
            {card.beforeText || card.afterText ? <p className="text-sm">ค่าเดิม → ค่าใหม่: {card.beforeText || "—"} → {card.afterText || "—"}</p> : null}
            {card.photo ? <img src={card.photo} alt="รูปฉลาก" className="h-24 w-24 rounded-lg object-cover" /> : null}
            {role === "exec" && center?.canViewCost && card.kind === "ITEM" && card.lane !== "done" ? (
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-xs">ราคาซื้ออ้างอิง (พี่มะเส็ง)<input className="h-10 w-full rounded-md border px-2" inputMode="decimal" value={price[card.id] || ""} onChange={(event) => setPrice((current) => ({ ...current, [card.id]: event.target.value }))} /></label>
                <label className="text-xs">โหมด VAT<select className="h-10 w-full rounded-md border px-2" value={vat[card.id] || "EX_VAT"} onChange={(event) => setVat((current) => ({ ...current, [card.id]: event.target.value }))}><option value="EX_VAT">EXCLUDE VAT</option><option value="INC_VAT">INCLUDE VAT</option><option value="NON_VAT">NON VAT</option></select></label>
              </div>
            ) : null}
            {card.lane !== "done" ? (
              <div className="flex flex-wrap gap-2">
                {role === "manager" && card.lane === "manager" ? <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-sm text-white" disabled={busy !== ""} onClick={() => void decide(card, "PASS")}>👍 ผู้จัดการตรวจผ่าน -&gt; ส่งต่อพี่มะเส็ง</button> : null}
                {role === "exec" && card.lane === "exec" ? <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-sm text-white" disabled={busy !== ""} onClick={() => void decide(card, "FINAL")}>✅ อนุมัติขั้นสุดท้าย</button> : null}
                {role === "exec" && card.lane === "manager" ? <button type="button" className="rounded-md bg-amber-500 px-3 py-2 text-sm font-semibold text-white" disabled={busy !== ""} onClick={() => void decide(card, "SKIP")}>⚡ อนุมัติรวบยอดทันที (ข้ามขั้นผู้จัดการ)</button> : null}
                {role !== "viewer" ? <button type="button" className="rounded-md border border-red-300 px-3 py-2 text-sm text-red-800" disabled={busy !== ""} onClick={() => void decide(card, "REJECT")}>✕ ตีกลับ/ปฏิเสธ</button> : null}
              </div>
            ) : null}
          </article>
        ))}
      </div>
    </div>
  );
}

export function FnbApprovalBanner({ brand }: { brand: string }) {
  const [state, setState] = useState<{ show: boolean; count: number } | null>(null);
  useEffect(() => {
    void import("@/lib/actions/fnb-approvals").then((mod) => mod.getFnbApprovalBannerAction(brand).then((loaded) => setState(loaded.data)));
  }, [brand]);
  if (!state?.show) return null;
  return (
    <a href={`/fnb/approvals?brand=${brand}&lane=manager`} className="block rounded-xl bg-red-800 px-3 py-2 text-sm font-semibold text-white">
      🔴 คิวรอผู้จัดการตรวจขั้นที่ 1 · {state.count} รายการ · กดเข้าศูนย์อนุมัติร้านน้ำ
    </a>
  );
}
