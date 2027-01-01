"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { StoreMenuProposalModal } from "@/components/fnb/store-menu-proposal-modal";
import { assignOrReturnMenuProposalAction, listAssignableBrandStaffAction } from "@/lib/actions/fnb-menu-proposals";
import { decideFnbApprovalAction, listFnbApprovalCenterAction, resolvePosUnmappedQueueAction } from "@/lib/actions/fnb-approvals";
import { formatFnbAgeBadgeTH } from "@/lib/utils/fnb-format";

type Center = Awaited<ReturnType<typeof listFnbApprovalCenterAction>>["data"];
type Card = Center["cards"][number];
type Tab = Card["tab"];
type Lane = "all_open" | "exec" | "manager" | "active_loan" | "done";
type MenuPreset = { brand: string; branch: string; mode: "EDIT_BOM" | "REMOVE_NONEXISTENT" | "NEW_MENU"; sourceMenuId?: string; name?: string };

const TABS: { id: Tab; label: string }[] = [
  { id: "menu", label: "🍰 เมนูขาย · สูตรชง · ขอยกเลิก/ลบเมนู" },
  { id: "item", label: "📦 วัตถุดิบ & หน่วยนับสต็อก" },
  { id: "shift", label: "🗓️ ตารางกะ & เสริมกะพิเศษ" },
  { id: "ops", label: "🧾 แก้ไขยอด/ส่งปิดกะย้อนหลัง · ยกเลิกย้ายคลัง & ยืม-โอนสาขา" },
];

export function FnbApprovalsWorkspace({ brand, brandFilter = "ALL", scopeBranch = "ALL", isSuperAdmin = false }: { brand: "LUCKY_CUP" | "CHATORN"; brandFilter?: "ALL" | "LUCKY_CUP" | "CHATORN"; scopeBranch?: string; isSuperAdmin?: boolean }) {
  const [lane, setLane] = useState<Lane>(isSuperAdmin ? "all_open" : "manager");
  const [tab, setTab] = useState<Tab>("menu");
  const [center, setCenter] = useState<Center | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [price, setPrice] = useState<Record<string, string>>({});
  const [vat, setVat] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [menuPreset, setMenuPreset] = useState<MenuPreset | null>(null);
  const [tabPinned, setTabPinned] = useState(false);
  const [newestFirst, setNewestFirst] = useState(true);
  function load(next = brandFilter) {
    void listFnbApprovalCenterAction(next).then((loaded) => {
      if (loaded.error) toast.error(loaded.error);
      setCenter(loaded.data);
    });
  }
  useEffect(() => { load(brandFilter); }, [brandFilter]);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const asked = params.get("tab");
    if (asked === "shift" || asked === "menu" || asked === "item" || asked === "ops") {
      setTab(asked);
      setTabPinned(true);
    }
    const askedLane = params.get("lane");
    if (askedLane === "manager" || askedLane === "exec" || askedLane === "active_loan" || askedLane === "all_open") setLane(askedLane);
  }, []);
  const all = center?.cards || [];
  const visibleLane = (card: Card) => lane === "all_open" ? card.lane === "exec" || card.lane === "manager" : card.lane === lane;
  const inBranch = (card: Card) => scopeBranch === "ALL" || !scopeBranch || (card.kind === "LOAN" ? card.branch === scopeBranch || card.counterBranch === scopeBranch : !card.branch || card.branch === scopeBranch);
  const cards = all.filter((card) => card.tab === tab && visibleLane(card) && inBranch(card)).slice().sort((left, right) => {
    const leftStamp = lane === "done" ? (left.reviewedAt || left.requestedAt || "") : (left.requestedAt || "");
    const rightStamp = lane === "done" ? (right.reviewedAt || right.requestedAt || "") : (right.requestedAt || "");
    if (!leftStamp && !rightStamp) return 0;
    if (!leftStamp) return 1;
    if (!rightStamp) return -1;
    const newest = rightStamp.localeCompare(leftStamp);
    return newestFirst ? newest : -newest;
  });
  const execTotal = all.filter((card) => card.lane === "exec").length;
  const managerTotal = all.filter((card) => card.lane === "manager").length;
  const doneTotal = all.filter((card) => card.lane === "done").length;
  const openTotal = execTotal + managerTotal;
  const activeLoanTotal = all.filter((card) => card.lane === "active_loan").length;
  const tabCount = (nextTab: Tab) => all.filter((card) => card.tab === nextTab && visibleLane(card) && inBranch(card)).length;
  useEffect(() => {
    if (tabPinned || !center) return;
    if (tabCount("menu") > 0) return;
    const first = TABS.find((item) => tabCount(item.id) > 0);
    if (first && first.id !== tab) setTab(first.id);
  }, [center, tabPinned, lane, scopeBranch]);
  async function decide(card: Card, decision: "PASS" | "REJECT" | "FINAL" | "SKIP", shift?: { mode?: "SHIFT_SWAP" | "DAY_OFF_SWAP" | "SHIFT_COVER" | "DOUBLE_SHIFT"; swapTargetAssignmentId?: string | null; coverPayMode?: string }) {
    if (card.kind === "LOAN" && decision === "REJECT" && !(notes[card.id] || "").trim()) {
      toast.error("ระบุเหตุผลสั้นๆ ก่อนปฏิเสธคำขอยืม");
      return;
    }
    setBusy(card.id + decision);
    const saved = await decideFnbApprovalAction({
      kind: card.kind,
      id: card.id,
      decision,
      note: notes[card.id] || "",
      brand: card.brand || brandFilter,
      branch: card.branch,
      year: card.year,
      month: card.month,
      itemId: card.itemId,
      purchasePrice: Number(price[card.id]) || 0,
      vatMode: vat[card.id] || "EX_VAT",
      shiftActionMode: shift?.mode,
      swapTargetAssignmentId: shift?.swapTargetAssignmentId,
      coverPayMode: shift?.coverPayMode,
    });
    setBusy("");
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกไม่สำเร็จ"); return; }
    toast.success(card.kind === "STOCK_VOID" && decision !== "REJECT" ? "อนุมัติยกเลิกและคืนสต็อกแล้ว" : card.kind === "LOAN" && card.status === "PENDING_EXEC_ACK" && decision !== "REJECT" ? "รับทราบรายการยืม/โอนแล้ว" : decision === "REJECT" ? "ตีกลับแล้ว" : decision === "PASS" ? "ส่งต่อพี่มะเส็งแล้ว" : "อนุมัติขั้นสุดท้ายแล้ว");
    load();
  }
  async function closeSlip(card: Card) {
    setBusy(card.id + "CLOSE");
    const saved = await resolvePosUnmappedQueueAction(card.id);
    setBusy("");
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "ปิดรายการไม่สำเร็จ"); return; }
    toast.success("ปิดรายการสลิปแล้ว");
    load();
  }
  const role = center?.role || "viewer";
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1 className="text-2xl font-bold text-[#7F1D1D]">🔴 ศูนย์อนุมัติธุรกิจเครื่องดื่ม (FnB Approval Center — แยกอิสระจากทรัพย์ทวี)</h1>
        <Link href="/fnb/audit" className="rounded-full bg-slate-900 px-3 py-2 text-sm font-semibold text-white">🕵️ ประวัติแก้ไขทั้งระบบ</Link>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${lane === "all_open" ? "bg-red-800 text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setLane("all_open")}>📌 งานค้างทั้งหมด ({openTotal})</button>
        <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${lane === "exec" ? "bg-red-800 text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setLane("exec")}>🔴 รอผู้บริหารอนุมัติ ({execTotal})</button>
        <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${lane === "manager" ? "bg-red-800 text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setLane("manager")}>🟡 รอผู้จัดการขั้นที่ 1 / รอผูกสูตร ({managerTotal})</button>
        <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${lane === "active_loan" ? "bg-red-800 text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setLane("active_loan")}>🔄 ยืม-โอนกำลังดำเนินการ / ค้างส่งคืน ({activeLoanTotal})</button>
        <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${lane === "done" ? "bg-red-800 text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setLane("done")}>✅ ประวัติที่พิจารณาแล้ว ({doneTotal})</button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {TABS.map((item) => (
            <button key={item.id} type="button" className={`rounded-xl px-3 py-2 text-left text-sm ${tab === item.id ? "bg-[#7F1D1D] text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setTab(item.id)}>
              {item.label} <span className="ml-1 rounded-full bg-amber-200 px-1.5 text-xs text-amber-950">{tabCount(item.id)}</span>
            </button>
          ))}
        </div>
        <button type="button" className="rounded-full bg-white px-3 py-2 text-sm font-semibold text-slate-800 ring-1 ring-slate-200" onClick={() => setNewestFirst((current) => !current)}>{newestFirst ? "[ 🔽 เรียง: ขอใหม่สุดก่อน ]" : "[ ⏳ เรียง: ค้างนานสุดก่อน ]"}</button>
      </div>
      {center?.warning ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{center.warning}</p> : null}
      <div className="space-y-3">
        {cards.length === 0 && lane !== "done" && lane !== "active_loan" && activeLoanTotal > 0 ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
            <p>✅ ไม่มีคำขอรออนุมัติค้างอยู่ · มีรายการยืม/โอนที่อนุมัติแล้วและกำลังติดตามส่งคืน {activeLoanTotal} รายการ</p>
            <button type="button" className="mt-2 rounded-full bg-amber-800 px-3 py-1.5 text-white" onClick={() => setLane("active_loan")}>🔄 ยืม-โอนกำลังดำเนินการ / ค้างส่งคืน</button>
          </div>
        ) : cards.length === 0 ? <p className="rounded-xl bg-white p-4 text-sm text-slate-500">ไม่มีรายการในคิวนี้</p> : null}
        {cards.map((card) => (
          <article key={`${card.kind}-${card.id}`} className="space-y-2 rounded-xl border border-red-100 bg-white p-4">
            <CardTimestampBar card={card} />
            {card.kind === "SHIFT" && card.shiftMeta ? <ShiftApprovalCard card={card} role={role} busy={busy !== ""} note={notes[card.id] || ""} onNote={(value) => setNotes((current) => ({ ...current, [card.id]: value }))} onDecide={(decision, shift) => void decide(card, decision, shift)} /> : null}
            {card.kind === "SHIFT" ? null : card.kind === "PENDING_BOM_MENU" ? <p className="text-sm font-semibold text-red-800">🆕 เมนูใหม่รอผูกสูตร BOM</p> : null}
            {card.kind === "UNMAPPED_SLIP" ? <p className="text-sm font-semibold text-amber-800">คิวสลิป POS รอจับคู่</p> : null}
            {card.kind === "SHIFT" ? null : <p className="font-semibold text-slate-900">{card.menuCode ? `${card.menuCode} · ` : ""}{card.title}</p>}
            {card.kind === "SHIFT" ? null : (card.kind === "LOAN" || card.kind === "MENU" || card.kind === "PENDING_BOM_MENU" || card.kind === "STOCK_VOID" || card.kind === "LATE_SHIFT_BACKFILL" ? <p className="whitespace-pre-line text-sm leading-6 text-slate-700">{card.detail}</p> : <p className="text-sm text-slate-600">{card.branch} · {card.status} · {card.detail}{card.cupSize ? ` · ไซส์ ${card.cupSize}` : ""}</p>)}
            {card.beforeText || card.afterText ? <p className="text-sm">ค่าเดิม → ค่าใหม่: {card.beforeText || "—"} → {card.afterText || "—"}</p> : null}
            {card.photo ? <img src={card.photo} alt="รูปฉลาก" className="h-24 w-24 rounded-lg object-cover" /> : null}
            {role === "exec" && center?.canViewCost && card.kind === "ITEM" && card.lane !== "done" ? (
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-xs">ราคาซื้ออ้างอิง (พี่มะเส็ง)<input className="h-10 w-full rounded-md border px-2" inputMode="decimal" value={price[card.id] || ""} onChange={(event) => setPrice((current) => ({ ...current, [card.id]: event.target.value }))} /></label>
                <label className="text-xs">โหมด VAT<select className="h-10 w-full rounded-md border px-2" value={vat[card.id] || "EX_VAT"} onChange={(event) => setVat((current) => ({ ...current, [card.id]: event.target.value }))}><option value="EX_VAT">EXCLUDE VAT</option><option value="INC_VAT">INCLUDE VAT</option><option value="NON_VAT">NON VAT</option></select></label>
              </div>
            ) : null}
            {card.kind !== "SHIFT" && card.lane !== "done" && card.kind !== "PENDING_BOM_MENU" && card.kind !== "UNMAPPED_SLIP" ? (
              <label className="block text-xs text-slate-600">หมายเหตุ
                <input className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={notes[card.id] || ""} onChange={(event) => setNotes((current) => ({ ...current, [card.id]: event.target.value }))} />
              </label>
            ) : null}
            {card.kind === "MENU" || card.kind === "PENDING_BOM_MENU" ? <AssignBox brand={card.brand || brand} proposalId={card.kind === "MENU" ? card.id : undefined} menuId={card.targetMenuId || card.id} onDone={load} /> : null}
            {card.kind === "PENDING_BOM_MENU" ? (
              <div className="flex flex-wrap gap-2">
                <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-sm text-white" onClick={() => setMenuPreset({ brand: card.brand || brand, branch: card.branch, mode: "EDIT_BOM", sourceMenuId: card.id })}>📝 กดผูกสูตร BOM & อนุมัติเมนูนี้</button>
                <button type="button" className="rounded-md border border-red-300 px-3 py-2 text-sm text-red-800" onClick={() => setMenuPreset({ brand: card.brand || brand, branch: card.branch, mode: "REMOVE_NONEXISTENT", sourceMenuId: card.id, name: card.title })}>🗑️ ไม่มีเมนูนี้จริง / ยกเลิกเมนู</button>
              </div>
            ) : card.kind === "UNMAPPED_SLIP" ? (
              <div className="flex flex-wrap gap-2">
                <button type="button" className="rounded-md bg-red-800 px-3 py-2 text-sm text-white" onClick={() => setMenuPreset({ brand: card.brand || brand, branch: card.branch, mode: "NEW_MENU", name: card.title })}>➕ สร้างเมนูมาตรฐานจากสลิปนี้</button>
                <button type="button" className="rounded-md border border-emerald-300 px-3 py-2 text-sm text-emerald-800" disabled={busy !== ""} onClick={() => void closeSlip(card)}>✓ ปิดรายการ (จับคู่แล้ว)</button>
              </div>
            ) : card.kind === "STOCK_VOID" && card.lane !== "done" ? (
              <div className="flex flex-wrap gap-2">
                {role === "manager" || role === "exec" ? <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-sm font-semibold text-white" disabled={busy !== ""} onClick={() => void decide(card, role === "exec" ? "SKIP" : "PASS")}>✅ อนุมัติยกเลิก & คืนสต็อกทันที</button> : null}
                {role !== "viewer" ? <button type="button" className="rounded-md border border-red-300 px-3 py-2 text-sm text-red-800" disabled={busy !== ""} onClick={() => void decide(card, "REJECT")}>✕ ปฏิเสธคำขอยกเลิก</button> : null}
              </div>
            ) : card.kind === "LATE_SHIFT_BACKFILL" && card.lane !== "done" ? (
              <div className="flex flex-wrap gap-2">
                {role === "exec" ? <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-sm font-semibold text-white" disabled={busy !== ""} onClick={() => void decide(card, "FINAL")}>👁️✅ รับทราบการส่งข้อมูลปิดกะย้อนหลัง</button> : null}
                {role === "exec" ? <button type="button" className="rounded-md border border-red-300 px-3 py-2 text-sm text-red-800" disabled={busy !== ""} onClick={() => void decide(card, "REJECT")}>↩️ ตีกลับให้พนักงานแก้ไขยอด/สลิป</button> : <p className="text-sm text-amber-800">⏳ รอพี่มะเส็งกดรับทราบการส่งข้อมูลย้อนหลัง</p>}
              </div>
            ) : card.kind === "LOAN" && card.lane !== "done" ? (
              <div className="flex flex-wrap gap-2">
                {role === "exec" && card.status === "PENDING_EXEC_ACK" ? <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-sm font-semibold text-white" disabled={busy !== ""} onClick={() => void decide(card, "FINAL")}>👁️✅ รับทราบรายการยืม/โอนนี้</button> : null}
                {(card.status === "PENDING_LENDER" || card.status === "PENDING_QUORUM") && role === "exec" ? <button type="button" className="rounded-md bg-amber-500 px-3 py-2 text-sm font-semibold text-white" disabled={busy !== ""} onClick={() => void decide(card, "SKIP")}>✅ อนุมัติแทนสาขาต้นทาง</button> : null}
                {(card.status === "PENDING_LENDER" || card.status === "PENDING_QUORUM") && role === "manager" ? <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-sm text-white" disabled={busy !== ""} onClick={() => void decide(card, "PASS")}>✅ อนุมัติให้ยืม แล้วส่งให้พี่มะเส็งรับทราบ</button> : null}
                {role !== "viewer" ? <button type="button" className="rounded-md border border-red-300 px-3 py-2 text-sm text-red-800" disabled={busy !== ""} onClick={() => void decide(card, "REJECT")}>✕ ปฏิเสธ</button> : null}
              </div>
            ) : card.kind === "SHIFT" ? null : card.lane !== "done" ? (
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
      {menuPreset ? <StoreMenuProposalModal brand={menuPreset.brand} branch={menuPreset.branch} preset={menuPreset} onClose={() => setMenuPreset(null)} onSaved={() => { setMenuPreset(null); load(); }} /> : null}
    </div>
  );
}

function CardTimestampBar({ card }: { card: Card }) {
  const age = card.lane !== "done" ? formatFnbAgeBadgeTH(card.requestedAt) : null;
  const tone = age?.tone === "stale" ? "bg-red-800 text-white" : age?.tone === "warn" ? "bg-amber-200 text-amber-950" : "bg-emerald-100 text-emerald-900";
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="rounded-full bg-slate-100 px-2 py-1 text-slate-800">🕒 ขอเมื่อ {card.requestedAtLabel}{card.requestedBy ? ` · โดย ${card.requestedBy}` : ""}</span>
      {card.branch ? <span className="rounded-full bg-slate-100 px-2 py-1 text-slate-700">{card.branch}</span> : null}
      {card.effectiveDateLabel ? <span className="rounded-full bg-sky-100 px-2 py-1 text-sky-900">📅 {card.effectiveDateLabel}</span> : null}
      {age ? <span className={`rounded-full px-2 py-1 font-semibold ${tone}`}>{age.tone === "stale" ? "🔴 " : ""}{age.label}</span> : null}
      {card.lane === "done" && card.reviewedAtLabel ? <span className="rounded-full bg-emerald-50 px-2 py-1 font-semibold text-emerald-900">✅ พิจารณาเมื่อ {card.reviewedAtLabel}{card.reviewedBy ? ` · โดย ${card.reviewedBy}` : ""}</span> : null}
    </div>
  );
}

function ShiftApprovalCard(props: { card: Card; role: string; busy: boolean; note: string; onNote: (value: string) => void; onDecide: (decision: "PASS" | "REJECT" | "FINAL" | "SKIP", shift: { mode: "SHIFT_SWAP" | "DAY_OFF_SWAP" | "SHIFT_COVER" | "DOUBLE_SHIFT"; swapTargetAssignmentId: string | null; coverPayMode: string }) => void }) {
  const meta = props.card.shiftMeta;
  const initial = !meta
    ? "SHIFT_COVER"
    : meta.isDoubleShiftDetected
      ? "DOUBLE_SHIFT"
      : meta.requestType === "DAY_OFF_SWAP"
        ? "DAY_OFF_SWAP"
        : meta.requestType === "SHIFT_SWAP"
          ? meta.defaultSwapTargetId
            ? "SHIFT_SWAP"
            : (meta.cleanReason.includes("วันหยุด") || !meta.hasValidReturnSlot)
              ? "DAY_OFF_SWAP"
              : "SHIFT_SWAP"
          : "SHIFT_COVER";
  const [mode, setMode] = useState(initial);
  const [swapTarget, setSwapTarget] = useState(meta?.defaultSwapTargetId || "");
  const [coverPay, setCoverPay] = useState(meta?.defaultCoverPayMode || "DEDUCT_PRO_RATA");
  if (!meta) return null;
  const options: { id: "SHIFT_SWAP" | "DAY_OFF_SWAP" | "SHIFT_COVER" | "DOUBLE_SHIFT"; label: string }[] = [
    { id: "DAY_OFF_SWAP", label: "🗓️ สลับวันหยุดกัน (สลับวันหยุดจบแล้ว / ไม่ต้องย้ายช่องกะวันอื่นเพิ่ม · ไม่หักเงิน)" },
    { id: "SHIFT_SWAP", label: "🔄 แลกกะกัน 2 ทาง (สลับกับช่องกะของเพื่อนในวันเดียวกันหรือวันถัดไป · ไม่หักเงิน)" },
    { id: "SHIFT_COVER", label: "🤝 ขึ้นกะแทน 1 ทาง (เพื่อนลา/ป่วย · เลือกกติกาคิดค่าแรงหรือวันลาด้านล่าง)" },
    { id: "DOUBLE_SHIFT", label: "⚡ ยืนยันอยู่ควบ 2 กะทั้งวัน (เช้า + บ่าย แทนเพื่อนลา/ป่วย)" },
  ];
  const chosen = (options.some((item) => item.id === mode) ? mode : initial) as typeof options[number]["id"];
  const needsSlot = chosen === "SHIFT_SWAP";
  const needsPay = chosen === "SHIFT_COVER" || chosen === "DOUBLE_SHIFT";
  function approve() {
    if (needsSlot) {
      const picked = meta?.returnSlotOptions.find((item) => item.id === swapTarget);
      if (!swapTarget || picked?.disabled) {
        toast.error("เลือกช่องกะวันที่สลับคืน หรือเปลี่ยนรูปแบบเป็น สลับวันหยุดกัน");
        return;
      }
    }
    const decision = props.role === "exec" && props.card.lane === "exec" ? "FINAL" : props.role === "exec" ? "SKIP" : "PASS";
    props.onDecide(decision, { mode: chosen, swapTargetAssignmentId: needsSlot ? swapTarget : null, coverPayMode: needsPay ? coverPay : chosen === "DAY_OFF_SWAP" ? "WAIVE_DEDUCTION" : meta?.defaultCoverPayMode || "DEDUCT_PRO_RATA" });
  }
  return (
    <div className="space-y-2">
      <p className="font-semibold text-slate-900"><span className="mr-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-950">{meta.requestTypeLabel}</span>{meta.requestNo} · {meta.branchLabel} · {meta.dateLabel} · {meta.shiftLabel}</p>
      <div className="space-y-1 rounded-lg bg-slate-50 px-3 py-2 text-sm leading-6">
        <p>📋 ตามตารางกะเดิม: {meta.plannedStaffLabel}</p>
        <p>➡️ ผู้เข้าทำงานจริง: {meta.actualStaffLabel}{meta.checkInTimeLabel ? <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-950">🌅 เช็กอินหน้าร้านจริงเวลา {meta.checkInTimeLabel}</span> : null}</p>
        <p>💬 เหตุผลที่แจ้ง: {meta.cleanReason || "—"}</p>
      </div>
      {meta.isGovernedTakeover ? (
        <div className="space-y-2">
          {meta.ownerPinStatus === "ABSENT_EMERGENCY_BYPASS" ? <p className="rounded-lg bg-orange-100 px-3 py-2 text-sm font-semibold text-orange-950">⚠️ แทนกะฉุกเฉิน: เจ้าของกะเดิมไม่ได้กด PIN เอง (ไม่อยู่ที่ร้าน) · ยืนยันรหัส PIN หน้างานโดย {meta.onsiteApproverLabel}</p> : null}
          {meta.ownerPinStatus === "VERIFIED_BY_PIN" ? <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-950">🔐 ยืนยันรหัส PIN 2 ชั้นหน้างานแล้ว: เจ้าของกะเดิมกด PIN ยืนยัน + อนุมัติโดย {meta.onsiteApproverLabel}</p> : null}
          <p className="text-sm text-slate-700">⏱️ เวลาเช็กอินเดิม: {meta.ownerOriginalCheckInLabel || "—"} ➡️ รับมอบกะเวลา: {meta.takeoverCutoffLabel || meta.checkInTimeLabel} · โหมด: {meta.takeoverMode === "MID_SHIFT_HANDOVER" ? "รับช่วงต่อกลางกะ (ออกก่อนเวลา)" : "แทนทั้งกะ (เพื่อนกดเข้ากะผิด)"}</p>
        </div>
      ) : null}
      {meta.pairedRequestNo ? <p className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-950">🔗 พบใบคำขอคู่สลับเวรวันเดียวกัน ({meta.pairedRequestNo}) — กดอนุมัติสลับกะ 2 ทางเพียงใบเดียว ระบบจะสลับตารางทั้งกะเช้า-กะบ่ายและปิดใบคู่ให้อัตโนมัติ</p> : null}
      {props.card.lane === "done" ? <p className="text-sm text-slate-600">ผู้ตรวจ: {meta.reviewedByName || "—"} · {meta.reviewNote || "—"}</p> : (
        <div className="space-y-2">
          <p className="text-sm font-semibold">รูปแบบการอนุมัติ</p>
          {options.map((item) => <label key={item.id} className="flex items-start gap-2 text-sm"><input type="radio" checked={chosen === item.id} onChange={() => setMode(item.id)} />{item.label}</label>)}
          {needsSlot ? (
            <label className="block text-sm">ช่องกะวันที่สลับคืน
              <select className="mt-1 h-10 w-full rounded-md border px-2" value={swapTarget} onChange={(event) => setSwapTarget(event.target.value)}>
                <option value="">— เลือกช่องกะของเพื่อนที่จะสลับคืน —</option>
                {meta.returnSlotOptions.map((item) => <option key={item.id} value={item.id} disabled={item.disabled}>{item.label}</option>)}
              </select>
              {!meta.hasValidReturnSlot ? <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">⚠️ ช่องกะถัดไปของผู้มาแทนชนกับตารางงานของเจ้าของกะเดิมทั้งหมด — หากเป็นการสลับวันหยุดกัน แนะนำให้เลือกหัวข้อ 🗓️ สลับวันหยุดกัน ด้านบนแทน</p> : null}
            </label>
          ) : null}
          {needsPay ? (
            <label className="block text-sm">กติกาการคิดค่าแรง/วันลา
              <select className="mt-1 h-10 w-full rounded-md border px-2" value={coverPay} onChange={(event) => setCoverPay(event.target.value)}>
                <option value="DEDUCT_PRO_RATA">💸 หักตามสัดส่วนกะที่หยุด (นำงบไปจ่ายคนมาแทน)</option>
                <option value="USE_LEAVE_QUOTA">🎟️ ใช้สิทธิ์วันลา/วันหยุดสะสม (ไม่หักเงิน)</option>
                <option value="WAIVE_DEDUCTION">🛡️ ผู้บริหารอนุโลมพิเศษ (ไม่หักเงิน)</option>
              </select>
            </label>
          ) : null}
          <label className="block text-xs text-slate-600">หมายเหตุ
            <input className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={props.note} onChange={(event) => props.onNote(event.target.value)} />
          </label>
          {props.role !== "viewer" ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-sm text-white disabled:opacity-60" disabled={props.busy} onClick={approve}>อนุมัติตามรูปแบบที่เลือก</button>
              <button type="button" className="rounded-md border border-red-300 px-3 py-2 text-sm text-red-800 disabled:opacity-60" disabled={props.busy} onClick={() => props.onDecide("REJECT", { mode: chosen, swapTargetAssignmentId: null, coverPayMode: coverPay })}>✕ ตีกลับ/ปฏิเสธ</button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

function AssignBox({ brand, proposalId, menuId, onDone }: { brand: string; proposalId?: string; menuId?: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [staff, setStaff] = useState<{ id: string; name: string; branchCode: string }[]>([]);
  const [employeeId, setEmployeeId] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    void listAssignableBrandStaffAction(brand).then((loaded) => {
      if (loaded.error) toast.error(loaded.error);
      setStaff(loaded.data || []);
    });
  }, [open, brand]);
  async function send() {
    setBusy(true);
    const saved = await assignOrReturnMenuProposalAction({ brand, proposalId, menuId, targetEmployeeId: employeeId, note });
    setBusy(false);
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "มอบหมายไม่สำเร็จ"); return; }
    toast.success("มอบหมายงานให้พนักงานแล้ว และจะส่งกลับเข้าช่องรอผู้บริหารเมื่อส่งสูตรคืน");
    setOpen(false);
    setNote("");
    onDone();
  }
  return (
    <div className="space-y-2 rounded-lg border border-orange-200 bg-orange-50 p-3">
      <button type="button" className="rounded-md bg-orange-600 px-3 py-2 text-sm font-semibold text-white" onClick={() => setOpen((value) => !value)}>🎯 ตีกลับ / มอบหมายเจาะจงให้พนักงาน</button>
      {open ? (
        <div className="grid gap-2">
          <select className="h-10 rounded-md border px-2 text-sm" value={employeeId} onChange={(event) => setEmployeeId(event.target.value)}>
            <option value="">เลือกพนักงานของแบรนด์นี้</option>
            {staff.map((person) => <option key={person.id} value={person.id}>{person.branchCode} · {person.name}</option>)}
          </select>
          <input className="h-10 rounded-md border px-2 text-sm" value={note} placeholder="คำสั่งหรือเหตุผลอย่างน้อย 3 ตัวอักษร" onChange={(event) => setNote(event.target.value)} />
          <button type="button" className="rounded-md bg-orange-800 px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busy} onClick={() => void send()}>{busy ? "กำลังส่ง..." : "ส่งมอบหมาย"}</button>
        </div>
      ) : null}
    </div>
  );
}

export function FnbApprovalBanner({ brand }: { brand: string }) {
  const [state, setState] = useState<{ show: boolean; count: number } | null>(null);
  useEffect(() => {
    void import("@/lib/actions/fnb-approvals").then((mod) => mod.getFnbApprovalBannerAction(brand).then((loaded) => setState(loaded.data)));
  }, [brand]);
  if (!state?.show || state.count <= 0) return null;
  return (
    <a href={`/fnb/approvals?brand=${brand}&lane=manager`} className="block rounded-xl bg-red-800 px-3 py-2 text-sm font-semibold text-white">
      🔴 คิวรอผู้จัดการตรวจขั้นที่ 1 · {state.count} รายการ · กดเข้าศูนย์อนุมัติร้านน้ำ
    </a>
  );
}
