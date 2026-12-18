"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { acknowledgeBranchLoanAction, cancelBranchStockRequestAction, confirmLoanReturnReceiptAction, dispatchBranchRequestAction, lenderDecideBranchRequestAction, listBranchLoanDeskAction, nudgePendingBranchTransfersLineAction, receiveBranchRequestAction, sendLoanReturnAction } from "@/lib/actions/fnb-branch-loans";
import { compressToWebpBlob } from "@/lib/fnb/webp-upload";
import { formatFnbAgeBadgeTH, formatFnbDateTH, formatFnbDateTimeTH } from "@/lib/utils/fnb-format";

type LoanRow = Awaited<ReturnType<typeof listBranchLoanDeskAction>>["data"][number];
type Slot = "FRONT_DISPLAY" | "BACKROOM" | "WAREHOUSE";

function itemLabel(row: LoanRow): string {
  const code = row.itemCode.trim();
  const name = row.itemName.trim();
  if (code && name && code === name) return code;
  return `${code} ${name}`.trim();
}

export function PinnedLoanBanner(props: { brand: string; branchCode: string; actorSource: "desktop" | "liff"; isManagerOrAdmin: boolean; onChanged?: () => void; onOpenLoanTab?: () => void; onUrgentCount?: (count: number) => void }) {
  const [rows, setRows] = useState<LoanRow[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [passiveOpen, setPassiveOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchSlot, setBatchSlot] = useState<Slot>("BACKROOM");
  const [batchBusy, setBatchBusy] = useState(false);
  const [draft, setDraft] = useState("");
  function reload() {
    if (!props.branchCode) return;
    void listBranchLoanDeskAction(props.brand, props.branchCode, props.isManagerOrAdmin).then((loaded) => {
      const open = loaded.data.filter((row) => !["COMPLETED", "REJECTED", "CANCELLED"].includes(row.status) && !["REJECTED", "CANCELLED"].includes(row.governance));
      setRows(open);
    });
  }
  useEffect(() => { reload(); }, [props.brand, props.branchCode, props.isManagerOrAdmin]);
  const packable = rows.filter((row) => {
    const lender = row.fromBranch === props.branchCode;
    const lenderApproved = Boolean(row.lenderAt) || row.governance === "PENDING_EXEC_ACK" || row.governance === "EXEC_ACKNOWLEDGED" || row.governance === "QUORUM_APPROVED";
    return lender && lenderApproved && row.status === "REQUESTED";
  });
  const actionable = rows.filter((row) => {
    const lender = row.fromBranch === props.branchCode;
    const borrower = row.toBranch === props.branchCode;
    const waiting = (row.governance === "PENDING_LENDER" || row.governance === "PENDING_QUORUM") && !row.lenderAt;
    const packingReady = (Boolean(row.lenderAt) || row.governance === "PENDING_EXEC_ACK" || row.governance === "EXEC_ACKNOWLEDGED" || row.governance === "QUORUM_APPROVED") && row.status === "REQUESTED";
    return (waiting && lender) || (packingReady && lender) || (row.status === "IN_TRANSIT" && borrower) || (row.status === "RETURN_IN_TRANSIT" && lender) || (row.status === "ACTIVE_LOAN" && borrower);
  });
  const passive = rows.filter((row) => !actionable.some((item) => item.id === row.id));
  useEffect(() => { props.onUrgentCount?.(actionable.length); }, [actionable.length, props.onUrgentCount]);
  if (rows.length === 0) return null;
  function done(message: string) {
    toast.success(message);
    reload();
    props.onChanged?.();
  }
  async function nudge(copy: boolean) {
    const saved = await nudgePendingBranchTransfersLineAction({ brand: props.brand, branchCode: props.branchCode, origin: window.location.origin });
    const message = saved.data.messageText || draft;
    if (message) setDraft(message);
    if (copy && message) {
      await navigator.clipboard.writeText(message);
      toast.success(saved.data.warning || "คัดลอกข้อความตามงานแล้ว");
      return;
    }
    if (saved.error || !saved.data.ok) toast.error(saved.error || "ส่ง LINE ไม่สำเร็จ");
    else toast.success(saved.data.warning || `ส่ง LINE แล้ว${saved.data.sentTo ? ` ไปที่ ${saved.data.sentTo}` : ""}`);
  }
  async function batchDispatch() {
    setBatchBusy(true);
    let failed = 0;
    for (const row of packable) {
      const saved = await dispatchBranchRequestAction({ requestId: row.id, branchCode: props.branchCode, slot: batchSlot, qty: row.approvedQty || row.qty, photoUrl: "" });
      if (saved.error || !saved.data.ok) failed += 1;
    }
    setBatchBusy(false);
    setBatchOpen(false);
    if (failed > 0) toast.error(`ตัดสต็อกไม่สำเร็จ ${failed} รายการ`);
    else done(`ตัดสต็อกส่งออกครบ ${packable.length} รายการ`);
    if (failed > 0) { reload(); props.onChanged?.(); }
  }
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
  const dueSoon = actionable.some((row) => row.overdue || row.due === today);
  return (
    <div className="space-y-2">
      <button type="button" className="flex w-full flex-wrap items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-left text-sm" onClick={() => setExpanded((value) => !value)}>
        <span className="font-semibold text-slate-900">🤝 งานโอน/ยืมสาขา {props.branchCode}</span>
        {actionable.length > 0 ? <span className="rounded-full bg-red-700 px-2 py-0.5 text-xs font-semibold text-white">🔴 ต้องกดทำตอนนี้ {actionable.length} รายการ</span> : null}
        {dueSoon ? <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800">ครบกำหนดส่งคืน</span> : null}
        {passive.length > 0 ? <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-semibold text-slate-700">⏳ รออีกสาขา {passive.length} รายการ</span> : null}
        <span className="ml-auto text-xs font-semibold text-slate-700">{expanded ? "[ หุบเก็บ ⌃ ]" : `[ กางดูรายละเอียด (${rows.length}) ⌄ ]`}</span>
      </button>
      {expanded ? <>
      {props.actorSource === "desktop" && props.isManagerOrAdmin ? (
        <div className="flex flex-wrap gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
          <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-xs font-semibold text-white" onClick={() => void nudge(false)}>[ 📲 ส่ง LINE ตามงานสาขาต้นทางให้กดตัดสต็อก ]</button>
          <button type="button" className="rounded-md border px-3 py-2 text-xs" onClick={() => void (draft ? navigator.clipboard.writeText(draft).then(() => toast.success("คัดลอกข้อความตามงานแล้ว")) : nudge(true))}>[ 📋 คัดลอกข้อความตามงาน ]</button>
          {props.onOpenLoanTab ? <button type="button" className="rounded-md border px-3 py-2 text-xs" onClick={props.onOpenLoanTab}>เปิดแท็บยืม–โอน</button> : null}
        </div>
      ) : null}
      {actionable.length > 0 ? (
        <section className="space-y-2">
          <p className="text-sm font-bold text-red-800">🔴 งานโอน/ยืมด่วนที่สาขา {props.branchCode} ต้องกดทำตอนนี้</p>
          {packable.length >= 2 ? (
            <div className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm">
              <button type="button" className="rounded-md bg-red-800 px-3 py-2 text-xs font-semibold text-white" onClick={() => setBatchOpen((value) => !value)}>[ ⚡ รวบกดตัดสต็อกส่งออกพร้อมกันทุกใบที่อนุมัติแล้ว ({packable.length} รายการ) ]</button>
              {batchOpen ? (
                <div className="mt-2 space-y-2">
                  <SlotPick value={batchSlot} front={false} onChange={setBatchSlot} />
                  <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-xs text-white disabled:opacity-60" disabled={batchBusy} onClick={() => void batchDispatch()}>{batchBusy ? "กำลังตัดสต็อก..." : "[ 🛵 ยืนยันส่งของ & ตัดสต็อกทันที ]"}</button>
                  {props.actorSource === "desktop" ? <p className="text-xs text-slate-400">💡 พนักงานสาขาสามารถกดปุ่มนี้ได้เองจากมือถือ (/liff) — หากกดยืนยันจากหน้านี้ ระบบจะบันทึกชื่อของคุณเป็นผู้ตัดสต็อก</p> : null}
                </div>
              ) : null}
            </div>
          ) : null}
          {actionable.map((row) => <LoanBannerCard key={row.id} row={row} branchCode={props.branchCode} actorSource={props.actorSource} isManagerOrAdmin={props.isManagerOrAdmin} onDone={done} />)}
        </section>
      ) : null}
      {passive.length > 0 ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm">
          <button type="button" className="font-semibold" onClick={() => setPassiveOpen((value) => !value)}>[ กางดูรายการที่รออีกสาขาดำเนินการ ({passive.length}) {passiveOpen ? "⌃" : "⌄"} ]</button>
          {passiveOpen ? passive.map((row) => <LoanBannerCard key={row.id} row={row} branchCode={props.branchCode} actorSource={props.actorSource} isManagerOrAdmin={props.isManagerOrAdmin} onDone={done} />) : null}
        </div>
      ) : null}
      </> : null}
    </div>
  );
}

function LoanAge({ at }: { at: string }) {
  const age = formatFnbAgeBadgeTH(at);
  if (!age) return null;
  const tone = age.tone === "stale" ? "bg-red-800 text-white" : age.tone === "warn" ? "bg-amber-200 text-amber-950" : "bg-emerald-100 text-emerald-900";
  return <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`}>{age.tone === "stale" ? "🔴 " : ""}{age.label}</span>;
}

function LoanClock({ row }: { row: LoanRow }) {
  return (
    <div className="space-y-1 text-xs">
      <p className="font-semibold">{row.requestNo} · {row.mode === "LOAN" ? "ยืม" : "โอนขาด"}</p>
      <p className="flex flex-wrap items-center gap-2">🕒 ขอเมื่อ {formatFnbDateTimeTH(row.requestedAt)} · โดย {row.requestedBy} ({row.toBranch}) <LoanAge at={row.requestedAt} /></p>
      {row.lenderAt ? <p>✅ ต้นทางอนุมัติเมื่อ {formatFnbDateTimeTH(row.lenderAt)}{row.lenderName ? ` โดย ${row.lenderName}` : ""}</p> : null}
      {row.dispatchedAt ? <p>🛵 ส่งออกเมื่อ {formatFnbDateTimeTH(row.dispatchedAt)}{row.dispatchedBy ? ` โดย ${row.dispatchedBy}` : ""}</p> : null}
    </div>
  );
}

function LoanBannerCard(props: { row: LoanRow; branchCode: string; actorSource: "desktop" | "liff"; isManagerOrAdmin: boolean; onDone: (message: string) => void }) {
  const row = props.row;
  const lender = row.fromBranch === props.branchCode;
  const borrower = row.toBranch === props.branchCode;
  const execAcked = row.governance === "EXEC_ACKNOWLEDGED" || Boolean(row.execAckAt);
  const lenderApproved = Boolean(row.lenderAt) || row.governance === "PENDING_EXEC_ACK" || row.governance === "EXEC_ACKNOWLEDGED" || row.governance === "QUORUM_APPROVED";
  const waiting = (row.governance === "PENDING_LENDER" || row.governance === "PENDING_QUORUM") && !row.lenderAt;
  const packingReady = lenderApproved && row.status === "REQUESTED";
  const [open, setOpen] = useState<"dispatch" | "receive" | "return" | "">("");
  const [slot, setSlot] = useState<Slot>("BACKROOM");
  const [qty, setQty] = useState(String(row.approvedQty || row.qty));
  const [damaged, setDamaged] = useState("0");
  const [photoUrl, setPhotoUrl] = useState("");
  const title = waiting && lender
    ? `🔔 คำขอยืม/โอนใหม่จาก ${row.toBranch} — รอสาขาคุณ (${row.fromBranch}) กดตกลงให้ยืม`
    : packingReady && lender
      ? `🟢 รอพนักงานสาขา ${row.fromBranch} แพ็กส่งของ & กดตัดสต็อกต้นทาง`
      : row.status === "IN_TRANSIT" && borrower
        ? `🛵 ของกำลังมา — กดตรวจรับเข้าคลังสาขา ${row.toBranch}`
        : row.status === "RETURN_IN_TRANSIT" && lender
          ? `🛵 ของส่งคืนแล้ว — รอกดรับเข้าคลัง ${row.fromBranch}`
          : row.status === "ACTIVE_LOAN"
            ? `📌 ยืมค้างคืน ${row.remaining} ${row.uom}${row.due ? ` ครบกำหนด ${formatFnbDateTH(row.due)}` : ""}`
            : `${row.fromBranch} → ${row.toBranch}`;
  async function upload(file: File | undefined) {
    if (!file) return;
    const blob = file.type.startsWith("image/") ? await compressToWebpBlob(file) : file;
    const body = new FormData();
    body.set("file", new File([blob], "photo.jpg", { type: "image/jpeg" }));
    body.set("branchCode", props.branchCode);
    const data = await fetch("/api/fnb/upload-photo", { method: "POST", body }).then((response) => response.json()) as { publicUrl?: string; error?: string };
    if (!data.publicUrl) toast.error(data.error || "อัปโหลดรูปไม่สำเร็จ");
    else { setPhotoUrl(data.publicUrl); toast.success("แนบรูปแล้ว"); }
  }
  return (
    <article className={`rounded-xl border px-3 py-2 text-sm ${row.overdue ? "border-red-500 bg-red-50" : packingReady && execAcked ? "border-emerald-300 bg-emerald-50" : "border-amber-200 bg-amber-50"}`}>
      <p className="font-semibold">{title}</p>
      <LoanClock row={row} />
      <p>{row.fromBranch} → {row.toBranch} · {itemLabel(row)} {row.qty} {row.uom}{row.remaining > 0 ? ` · ค้างคืน ${row.remaining} ${row.uom}` : ""}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {waiting && lender ? <button type="button" className="rounded-md bg-emerald-700 px-2 py-1 text-xs text-white" onClick={() => { void lenderDecideBranchRequestAction({ requestId: row.id, branchCode: props.branchCode, decision: "APPROVE", approvedQty: row.originalQty || row.qty }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "อนุมัติไม่สำเร็จ") : props.onDone("อนุมัติให้ยืมแล้ว")); }}>[ ✅ ตกลงให้ยืม / อนุมัติต้นทาง ]</button> : null}
        {packingReady && lender ? <button type="button" className="rounded-md bg-slate-900 px-2 py-1 text-xs font-semibold text-white" onClick={() => setOpen(open === "dispatch" ? "" : "dispatch")}>[ 📦 แพ็กส่งของ & กดตัดสต็อกต้นทาง ]</button> : null}
        {row.status === "IN_TRANSIT" && borrower ? <button type="button" className="rounded-md bg-emerald-700 px-2 py-1 text-xs font-semibold text-white" onClick={() => setOpen(open === "receive" ? "" : "receive")}>[ 📥 ตรวจรับของเข้าคลังสาขา ]</button> : null}
        {row.status === "RETURN_IN_TRANSIT" && lender ? <button type="button" className="rounded-md bg-emerald-700 px-2 py-1 text-xs text-white" onClick={() => setOpen(open === "return" ? "" : "return")}>[ ✅ ยืนยันรับของคืนเข้าคลัง ]</button> : null}
        {borrower && row.status === "ACTIVE_LOAN" ? <button type="button" className="rounded-md border px-2 py-1 text-xs" onClick={() => { void sendLoanReturnAction({ requestId: row.id, branchCode: props.branchCode, qty: row.remaining, slot: "BACKROOM", photoUrl: "", riderAmount: 0, slipUrl: "" }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "ส่งคืนไม่สำเร็จ") : props.onDone("ส่งคืนแล้ว")); }}>📤 กดส่งคืนสินค้า</button> : null}
        {props.actorSource === "desktop" && props.isManagerOrAdmin && row.governance === "PENDING_EXEC_ACK" && !execAcked ? <button type="button" className="rounded-md bg-emerald-800 px-2 py-1 text-xs text-white" onClick={() => { void acknowledgeBranchLoanAction({ requestId: row.id }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "รับทราบไม่สำเร็จ") : props.onDone("รับทราบรายการแล้ว")); }}>[ 👁️✅ ผู้บริหารกดรับทราบรายการนี้ ]</button> : null}
        {props.actorSource === "desktop" && props.isManagerOrAdmin && row.status === "REQUESTED" ? <button type="button" className="rounded-md border border-red-300 px-2 py-1 text-xs text-red-800" onClick={() => { const reason = window.prompt("เหตุผลที่ยกเลิกคำขอค้าง", "") || ""; if (reason.trim().length < 3) { toast.error("ระบุเหตุผลสั้นๆ"); return; } void cancelBranchStockRequestAction({ requestId: row.id, branchCode: props.branchCode, reason }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "ยกเลิกไม่สำเร็จ") : props.onDone("ยกเลิกคำขอค้างแล้ว")); }}>[ ✕ ยกเลิกคำขอค้าง ]</button> : null}
      </div>
      {open === "dispatch" ? (
        <div className="mt-2 space-y-2 rounded-lg bg-white p-2">
          <SlotPick value={slot} front={row.allowFront} onChange={setSlot} />
          <label className="block text-xs">จำนวนที่จะส่ง ({row.uom})<input className="mt-1 h-10 w-full rounded-md border px-2" inputMode="decimal" value={qty} onChange={(event) => setQty(event.target.value)} /></label>
          <label className="block text-xs">รูปของที่แพ็ก (ไม่บังคับ)<input className="mt-1 block text-sm" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void upload(file); }} /></label>
          {photoUrl ? <p className="text-xs text-emerald-800">แนบรูปแล้ว</p> : null}
          <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-xs text-white" onClick={() => { void dispatchBranchRequestAction({ requestId: row.id, branchCode: props.branchCode, slot, qty: Number(qty), photoUrl }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "ส่งของไม่สำเร็จ") : props.onDone("ส่งของและตัดสต็อกต้นทางแล้ว")); }}>[ 🛵 ยืนยันส่งของ & ตัดสต็อกทันที ]</button>
          {props.actorSource === "desktop" ? <p className="text-xs text-slate-400">💡 พนักงานสาขาสามารถกดปุ่มนี้ได้เองจากมือถือ (/liff) — หากกดยืนยันจากหน้านี้ ระบบจะบันทึกชื่อของคุณเป็นผู้ตัดสต็อก</p> : null}
        </div>
      ) : null}
      {open === "receive" ? (
        <div className="mt-2 space-y-2 rounded-lg bg-white p-2">
          <SlotPick value={slot} front={row.allowFront} onChange={setSlot} />
          <label className="block text-xs">จำนวนเสียหาย (ค่าเริ่มต้น 0)<input className="mt-1 h-10 w-full rounded-md border px-2" inputMode="decimal" value={damaged} onChange={(event) => setDamaged(event.target.value)} /></label>
          <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-xs text-white" onClick={() => { void receiveBranchRequestAction({ requestId: row.id, branchCode: props.branchCode, goodQty: Number(qty) || row.qty, damagedQty: Number(damaged) || 0, slot, riderAmount: 0, slipUrl: "", damagePhotoUrl: "" }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "รับของไม่สำเร็จ") : props.onDone("รับสินค้าเข้าสต็อกแล้ว")); }}>[ ✅ ยืนยันรับสินค้าเข้าสต็อก ]</button>
          {props.actorSource === "desktop" ? <p className="text-xs text-slate-400">💡 พนักงานสาขาสามารถกดปุ่มนี้ได้เองจากมือถือ (/liff) — หากกดยืนยันจากหน้านี้ ระบบจะบันทึกชื่อของคุณเป็นผู้ตัดสต็อก</p> : null}
        </div>
      ) : null}
      {open === "return" ? (
        <div className="mt-2 space-y-2 rounded-lg bg-white p-2">
          <SlotPick value={slot} front={row.allowFront} onChange={setSlot} />
          <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-xs text-white" onClick={() => { void confirmLoanReturnReceiptAction({ requestId: row.id, branchCode: props.branchCode, qty: Number(qty) || row.remaining || row.qty, slot }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "รับคืนไม่สำเร็จ") : props.onDone("รับของคืนเข้าคลังแล้ว")); }}>[ ✅ ยืนยันรับของคืนเข้าคลัง ]</button>
        </div>
      ) : null}
    </article>
  );
}

function SlotPick(props: { value: Slot; front: boolean; onChange: (slot: Slot) => void }) {
  const slots: [Slot, string][] = [["BACKROOM", "📦 หลังร้าน"], ["WAREHOUSE", "🏢 ชั้น 2 / โกดัง"], ...(props.front ? [["FRONT_DISPLAY", "🏪 หน้าบาร์"] as [Slot, string]] : [])];
  return <div className="flex flex-wrap gap-1">{slots.map(([code, label]) => <button key={code} type="button" className={`rounded-full px-2 py-1 text-xs ${props.value === code ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => props.onChange(code)}>{label}</button>)}</div>;
}
