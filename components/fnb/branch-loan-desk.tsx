"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { compressToWebpBlob } from "@/lib/fnb/webp-upload";
import { cancelBranchStockRequestAction, confirmLoanReturnReceiptAction, convertLoanToPermanentTransferAction, createBranchStockRequestAction, dispatchBranchRequestAction, lenderDecideBranchRequestAction, listBranchLoanDeskAction, receiveBranchRequestAction, sendLoanReturnAction } from "@/lib/actions/fnb-branch-loans";
import { listZoneCountDeskAction } from "@/lib/actions/fnb-zone-uom";
import { formatFnbAgeBadgeTH, formatFnbDateTH, formatFnbDateTimeTH } from "@/lib/utils/fnb-format";

type Card = Awaited<ReturnType<typeof listBranchLoanDeskAction>>["data"][number];
type Slot = "FRONT_DISPLAY" | "SUB_STOCK" | "BACKROOM" | "WAREHOUSE";

export function BranchLoanDesk(props: {
  brand: string;
  branchCode: string;
  branches: { code: string; name: string; brandCode?: string }[];
  items: { id: string; code: string; name: string; uom: string; catchWeight: boolean; pieceLabel: string; front: boolean; packsPerCarton?: number; cartonLabel?: string }[];
  actorSource: "desktop" | "liff";
  isManagerOrAdmin: boolean;
}) {
  const [rows, setRows] = useState<Card[]>([]);
  const [mode, setMode] = useState<"LOAN" | "PERMANENT_TRANSFER">("LOAN");
  const [fromBranch, setFromBranch] = useState(props.branches.find((row) => row.code !== props.branchCode)?.code || "");
  const peerOptions = props.branches.filter((row) => row.code !== props.branchCode && (!row.brandCode || row.brandCode === props.brand));
  const effectiveFromBranch = peerOptions.some((row) => row.code === fromBranch) ? fromBranch : (peerOptions[0]?.code || "");
  const [query, setQuery] = useState("");
  const [itemId, setItemId] = useState(props.items[0]?.id || "");
  const [qty, setQty] = useState("");
  const [unit, setUnit] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [conversions, setConversions] = useState<{ itemId: string; label: string; multiplier: number }[]>([]);
  const needle = query.trim().toLowerCase().replace(/\s+/g, "");
  const filtered = props.items.filter((row) => `${row.code} ${row.name}`.toLowerCase().replace(/\s+/g, "").includes(needle));
  const searching = query.trim() !== "";
  const effectiveItem = searching
    ? (filtered.length > 0 ? filtered.find((row) => row.id === itemId) ?? filtered[0] : undefined)
    : props.items.find((row) => row.id === itemId) ?? props.items[0];
  const item = effectiveItem;
  const baseUom = item?.catchWeight ? item.pieceLabel : item?.uom || "ชิ้น";
  const cartonQty = item?.packsPerCarton || 0;
  const units = [
    { label: baseUom, multiplier: 1 },
    ...(cartonQty >= 2 ? [{ label: `${item?.cartonLabel || "ลัง"} (${cartonQty} ${baseUom})`, multiplier: cartonQty }] : []),
    ...conversions.filter((row) => row.itemId === item?.id && row.multiplier > 1),
  ].filter((row, index, list) => list.findIndex((other) => other.label === row.label) === index);
  const chosen = units.find((row) => row.label === unit) || units[0];
  function reload() {
    void listBranchLoanDeskAction(props.brand, props.branchCode, props.isManagerOrAdmin).then((loaded) => {
      setRows(loaded.data);
      if (loaded.error) toast.error(loaded.error);
    });
  }
  useEffect(() => { reload(); }, [props.brand, props.branchCode, props.isManagerOrAdmin]);
  useEffect(() => {
    if (effectiveFromBranch !== fromBranch) setFromBranch(effectiveFromBranch);
  }, [effectiveFromBranch, fromBranch]);
  useEffect(() => {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
    void listZoneCountDeskAction(props.branchCode, day).then((loaded) => {
      setConversions(loaded.data.conversions.map((row) => ({ itemId: row.itemId, label: row.label, multiplier: row.multiplier || 1 })));
    });
  }, [props.branchCode]);
  useEffect(() => { setUnit(baseUom); }, [item?.id, baseUom]);
  useEffect(() => {
    if (effectiveItem && effectiveItem.id !== itemId) setItemId(effectiveItem.id);
  }, [effectiveItem, itemId]);
  return (
    <section className="space-y-3">
      <form className="space-y-2 rounded-xl border bg-white p-3" onSubmit={(event) => {
        event.preventDefault();
        const typed = Number(qty) || 0;
        if (submitting || !effectiveFromBranch || !effectiveItem || typed <= 0) return;
        const factor = chosen?.multiplier || 1;
        setSubmitting(true);
        void createBranchStockRequestAction({ brand: props.brand, fromBranch: effectiveFromBranch, toBranch: props.branchCode, itemId: effectiveItem.id, qty: typed * factor, note, mode, requestedInputQty: typed, requestedInputUom: chosen?.label || baseUom }).then((saved) => {
          if (saved.error || !saved.data.requestNo) toast.error(saved.error || "สร้างคำขอไม่สำเร็จ");
          else { toast.success(`สร้าง ${saved.data.requestNo} แล้ว`); setQty(""); reload(); }
        }).finally(() => setSubmitting(false));
      }}>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={`rounded-full px-3 py-1 text-sm ${mode === "LOAN" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setMode("LOAN")}>🤝 ขอยืมสินค้า (ต้องคืนของ)</button>
          <button type="button" className={`rounded-full px-3 py-1 text-sm ${mode === "PERMANENT_TRANSFER" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setMode("PERMANENT_TRANSFER")}>🚚 โอนขาด (ไม่ต้องคืน)</button>
        </div>
        <select className="h-10 w-full rounded-md border px-2" value={effectiveFromBranch} disabled={peerOptions.length === 0} onChange={(event) => setFromBranch(event.target.value)}>{peerOptions.length === 0 ? <option value="">ยังไม่มีสาขาอื่นในแบรนด์เดียวกันที่เปิดโอนได้</option> : peerOptions.map((row) => <option key={row.code} value={row.code}>จาก {row.code} {row.name}</option>)}</select>
        <input className="h-10 w-full rounded-md border px-2" placeholder="🔍 พิมพ์ค้นหารหัส เช่น CJ หรือชื่อสินค้า" value={query} onChange={(event) => setQuery(event.target.value)} />
        <select className="h-10 w-full rounded-md border px-2" value={effectiveItem?.id || ""} onChange={(event) => setItemId(event.target.value)}>{(searching ? filtered : props.items).map((row) => <option key={row.id} value={row.id}>{row.code} {row.name}</option>)}</select>
        {searching && filtered.length === 0 ? <p className="text-sm text-red-700">⚠️ ไม่พบสินค้าที่ตรงกับคำค้นหา</p> : null}
        <div className="flex gap-2">
          <input className="h-10 min-w-0 flex-1 rounded-md border px-2" inputMode="decimal" placeholder={item?.catchWeight ? `จำนวน${item.pieceLabel}` : `จำนวน ${baseUom}`} value={qty} onChange={(event) => setQty(event.target.value)} />
          <select className="h-10 rounded-md border px-2" value={chosen?.label || ""} onChange={(event) => setUnit(event.target.value)}>{units.map((row) => <option key={row.label} value={row.label}>{row.label}</option>)}</select>
        </div>
        {(Number(qty) || 0) > 0 ? <p className="text-sm text-sky-900">คิดเป็นรวม {(Number(qty) || 0) * (chosen?.multiplier || 1)} {baseUom}</p> : null}
        <input className="h-10 w-full rounded-md border px-2" placeholder="หมายเหตุ เช่น ของหน้าบาร์ใกล้หมด" value={note} onChange={(event) => setNote(event.target.value)} />
        <button className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white disabled:opacity-50" disabled={submitting || !effectiveFromBranch || !effectiveItem || (Number(qty) || 0) <= 0}>{submitting ? "กำลังบันทึก..." : `สร้างคำขอ${mode === "LOAN" ? "ยืม" : "โอน"}: ${effectiveItem ? effectiveItem.code : ""}${(Number(qty) || 0) > 0 ? ` · ${qty} ${chosen?.label || baseUom}` : ""}`}</button>
      </form>
      {rows.filter((row) => row.status !== "CANCELLED").map((row) => <LoanCard key={row.id} row={row} branch={props.branchCode} manager={props.isManagerOrAdmin} onDone={reload} />)}
      {rows.some((row) => row.status === "CANCELLED") ? (
        <details className="rounded-xl border bg-slate-50 p-3 text-sm">
          <summary className="cursor-pointer font-semibold">ประวัติคำขอที่ยกเลิก ({rows.filter((row) => row.status === "CANCELLED").length})</summary>
          <div className="mt-2 space-y-2">{rows.filter((row) => row.status === "CANCELLED").map((row) => <LoanCard key={row.id} row={row} branch={props.branchCode} manager={props.isManagerOrAdmin} onDone={reload} />)}</div>
        </details>
      ) : null}
    </section>
  );
}

function LoanCard(props: { row: Card; branch: string; manager: boolean; onDone: () => void }) {
  const row = props.row;
  const [slot, setSlot] = useState<Slot>("BACKROOM");
  const [qty, setQty] = useState(String(row.approvedQty || row.qty));
  const [approvedQty, setApprovedQty] = useState(String(row.qty));
  const [lenderNote, setLenderNote] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [reason, setReason] = useState("");
  const [photoUrl, setPhotoUrl] = useState("");
  const [slipUrl, setSlipUrl] = useState("");
  const [rider, setRider] = useState("");
  const [damaged, setDamaged] = useState("");
  const lender = row.fromBranch === props.branch;
  const borrower = row.toBranch === props.branch;
  const waitingLender = row.status === "REQUESTED" && (row.governance === "PENDING_LENDER" || row.governance === "PENDING_QUORUM") && !row.lenderAt;
  const lenderReady = Boolean(row.lenderAt) || row.governance === "PENDING_EXEC_ACK" || row.governance === "EXEC_ACKNOWLEDGED" || row.governance === "QUORUM_APPROVED";
  const showLogistics = (lender && row.status === "REQUESTED" && lenderReady) || (borrower && row.status === "IN_TRANSIT") || (borrower && row.status === "ACTIVE_LOAN") || (lender && row.status === "RETURN_IN_TRANSIT");
  useEffect(() => { setQty(String(row.approvedQty || row.qty)); setApprovedQty(String(row.originalQty || row.qty)); }, [row.qty, row.approvedQty, row.originalQty]);
  const front = row.allowFront;
  const age = formatFnbAgeBadgeTH(row.requestedAt);
  const ageTone = age?.tone === "stale" ? "bg-red-800 text-white" : age?.tone === "warn" ? "bg-amber-200 text-amber-950" : "bg-emerald-100 text-emerald-900";
  async function upload(file: File | undefined, setter: (url: string) => void) {
    if (!file) return;
    const blob = file.type.startsWith("image/") ? await compressToWebpBlob(file) : file;
    const body = new FormData();
    body.set("file", new File([blob], "photo.jpg", { type: "image/jpeg" }));
    body.set("branchCode", props.branch);
    const data = await fetch("/api/fnb/upload-photo", { method: "POST", body }).then((response) => response.json()) as { publicUrl?: string; error?: string };
    if (!data.publicUrl) toast.error(data.error || "อัปโหลดรูปไม่สำเร็จ");
    else { setter(data.publicUrl); toast.success("แนบรูปแล้ว"); }
  }
  return (
    <article className={`space-y-2 rounded-xl border p-3 text-sm ${row.overdue ? "border-red-400 bg-red-50" : "bg-white"}`}>
      <p className="font-semibold">{row.requestNo} · {row.mode === "LOAN" ? "ยืม" : "โอนขาด"} · {row.status}</p>
      <p className="flex flex-wrap items-center gap-2 text-xs">🕒 ขอเมื่อ {formatFnbDateTimeTH(row.requestedAt)} · โดย {row.requestedBy} {age ? <span className={`rounded-full px-2 py-0.5 font-semibold ${ageTone}`}>{age.tone === "stale" ? "🔴 " : ""}{age.label}</span> : null}</p>
      {row.lenderAt ? <p className="text-xs text-emerald-800">✅ ต้นทางอนุมัติเมื่อ {formatFnbDateTimeTH(row.lenderAt)}{row.lenderName ? ` โดย ${row.lenderName}` : ""}</p> : null}
      {row.dispatchedAt ? <p className="text-xs">🛵 ส่งออกเมื่อ {formatFnbDateTimeTH(row.dispatchedAt)}{row.dispatchedBy ? ` โดย ${row.dispatchedBy}` : ""}</p> : null}
      {row.receivedAt ? <p className="text-xs">📥 รับเข้าเมื่อ {formatFnbDateTimeTH(row.receivedAt)}{row.receivedBy ? ` โดย ${row.receivedBy}` : ""}</p> : null}
      {row.rejectedAt ? <p className="text-xs text-red-800">✕ ยกเลิก/ปฏิเสธเมื่อ {formatFnbDateTimeTH(row.rejectedAt)}{row.rejectedBy ? ` โดย ${row.rejectedBy}` : ""}</p> : null}
      <p>{row.toBranch} ขอ {row.itemCode} {row.itemName} {row.originalQty || row.qty} {row.uom} จาก {row.fromBranch}{row.inputQty > 0 ? ` · กรอก ${row.inputQty} ${row.inputUom}` : ""}{row.note ? ` · ${row.note}` : ""}</p>
      {row.lenderName ? <p className="text-emerald-800">✅ สาขาต้นทางอนุมัติแล้วโดย {row.lenderName}{row.approvedQty > 0 && row.approvedQty < (row.originalQty || row.qty) ? ` (ปรับลดจาก ${row.originalQty || row.qty} ➡️ ให้ยืมได้จริง ${row.approvedQty} ${row.uom})` : ` (ให้ครบ ${row.approvedQty || row.qty} ${row.uom})`}{row.lenderNote ? ` · ${row.lenderNote}` : ""}</p> : null}
      {row.execAckBy || row.governance === "EXEC_ACKNOWLEDGED" ? <p className="font-semibold text-emerald-900">👁️✅ ผู้บริหารรับทราบแล้ว{row.execAckBy ? ` โดย ${row.execAckBy}` : ""}</p> : null}
      {row.rejectReason ? <p className="text-red-800">✕ ปฏิเสธโดย {row.rejectedBy}: {row.rejectReason}</p> : null}
      {(lender || props.manager) ? <p>{row.lenderStock}</p> : null}
      {row.status === "ACTIVE_LOAN" ? <p>ค้างคืน {row.remaining} {row.uom}{row.due ? ` ครบกำหนด ${formatFnbDateTH(row.due)}` : ""}</p> : null}
      {row.status === "COMPLETED" ? <p className="font-semibold text-emerald-800">🟢 คืนครบปิดรายการเรียบร้อย</p> : null}
      {showLogistics ? (
        <>
          <SlotPick value={slot} front={front} onChange={setSlot} />
          <input className="h-10 w-full rounded-md border px-2" value={qty} onChange={(event) => setQty(event.target.value)} />
          <label className="block text-xs">รูปของที่แพ็ก<input className="mt-1 block text-sm" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void upload(file, setPhotoUrl); }} /></label>
          {photoUrl ? <p className="text-xs text-emerald-800">แนบรูปแล้ว</p> : null}
          <label className="block text-xs">ค่ารายเดอร์ที่สำรองจ่าย (บาท)<input className="mt-1 h-10 w-full rounded-md border px-2" inputMode="decimal" value={rider} onChange={(event) => setRider(event.target.value)} /></label>
          <label className="block text-xs">สลิปไรเดอร์<input className="mt-1 block text-sm" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void upload(file, setSlipUrl); }} /></label>
        </>
      ) : null}
      {row.status === "REQUESTED" && (borrower || props.manager) ? <button type="button" className="rounded-md border border-red-300 px-3 py-2 text-red-800" onClick={() => { if (!window.confirm("ยกเลิกคำขอนี้ก่อนอีกสาขาแพ็กส่งของ?")) return; void cancelBranchStockRequestAction({ requestId: row.id, branchCode: props.branch }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "ยกเลิกคำขอไม่สำเร็จ") : (toast.success("ยกเลิกคำขอแล้ว"), props.onDone())); }}>[ ✕ ยกเลิกคำขอนี้ ]</button> : null}
      {lender && waitingLender ? (
        <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-2">
          <label className="block text-xs">จำนวนที่อนุมัติให้ยืมได้จริง ({row.uom})
            <input className="mt-1 h-10 w-full rounded-md border px-2" inputMode="decimal" value={approvedQty} onChange={(event) => setApprovedQty(event.target.value)} />
          </label>
          <label className="block text-xs">หมายเหตุสาขาต้นทาง
            <input className="mt-1 h-10 w-full rounded-md border px-2" value={lenderNote} onChange={(event) => setLenderNote(event.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-white" onClick={() => { void lenderDecideBranchRequestAction({ requestId: row.id, branchCode: props.branch, decision: "APPROVE", approvedQty: Number(approvedQty), note: lenderNote }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "อนุมัติไม่สำเร็จ") : (toast.success("อนุมัติให้ยืมแล้ว พร้อมแพ็กส่ง"), props.onDone())); }}>✅ อนุมัติให้ยืม (ส่งของตัดสต็อกได้ทันที + แจ้งพี่มะเส็งรับทราบ)</button>
            <input className="h-10 min-w-40 flex-1 rounded-md border px-2" placeholder="เหตุผลถ้าสินค้าไม่พอ" value={rejectReason} onChange={(event) => setRejectReason(event.target.value)} />
            <button type="button" className="rounded-md border border-red-300 px-3 py-2 text-red-800" onClick={() => { void lenderDecideBranchRequestAction({ requestId: row.id, branchCode: props.branch, decision: "REJECT", note: rejectReason }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "ปฏิเสธไม่สำเร็จ") : (toast.success("ปฏิเสธคำขอยืมแล้ว"), props.onDone())); }}>✕ ปฏิเสธคำขอยืม (สินค้าไม่พอ)</button>
          </div>
        </div>
      ) : null}
      {lender && row.status === "REQUESTED" && lenderReady ? <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-white" onClick={() => { void dispatchBranchRequestAction({ requestId: row.id, branchCode: props.branch, slot, qty: Number(qty), photoUrl }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "ส่งของไม่สำเร็จ") : (toast.success("ส่งมอบและตัดสต็อกต้นทางแล้ว"), props.onDone())); }}>🛵 ส่งของ / ตัดสต็อกคลังต้นทาง</button> : null}
      {borrower && row.status === "IN_TRANSIT" ? <div className="space-y-2"><input className="h-10 w-full rounded-md border px-2" inputMode="decimal" placeholder="จำนวนเสียหายระหว่างทาง" value={damaged} onChange={(event) => setDamaged(event.target.value)} /><button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-white" onClick={() => { void receiveBranchRequestAction({ requestId: row.id, branchCode: props.branch, goodQty: Number(qty), damagedQty: Number(damaged) || 0, slot, riderAmount: Number(rider) || 0, slipUrl, damagePhotoUrl: photoUrl }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "รับของไม่สำเร็จ") : (toast.success("รับสินค้าเข้าสาขาแล้ว"), props.onDone())); }}>📥 ยืนยันรับสินค้าเข้าสาขา</button></div> : null}
      {borrower && row.status === "ACTIVE_LOAN" ? <button type="button" className="rounded-md border px-3 py-2" onClick={() => { void sendLoanReturnAction({ requestId: row.id, branchCode: props.branch, qty: Number(qty), slot, photoUrl, riderAmount: Number(rider) || 0, slipUrl }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "ส่งคืนไม่สำเร็จ") : (toast.success("ส่งคืนแล้ว รอต้นทางรับ"), props.onDone())); }}>📤 ส่งคืนสินค้า</button> : null}
      {lender && row.status === "RETURN_IN_TRANSIT" ? <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-white" onClick={() => { void confirmLoanReturnReceiptAction({ requestId: row.id, branchCode: props.branch, qty: Number(qty), slot }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "รับคืนไม่สำเร็จ") : (toast.success("รับสินค้าคืนแล้ว"), props.onDone())); }}>✅ ยืนยันรับสินค้าคืน</button> : null}
      {props.manager && row.mode === "LOAN" && row.status !== "COMPLETED" && row.status !== "CANCELLED" && row.status !== "REJECTED" ? (
        <div className="flex gap-2">
          <input className="h-10 flex-1 rounded-md border px-2" placeholder="เหตุผลที่ไม่ส่งของคืน" value={reason} onChange={(event) => setReason(event.target.value)} />
          <button type="button" className="rounded-md border px-2" onClick={() => { void convertLoanToPermanentTransferAction({ requestId: row.id, branchCode: props.branch, reason }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "เปลี่ยนไม่สำเร็จ") : (toast.success("เปลี่ยนเป็นโอนขาดแล้ว"), props.onDone())); }}>⚖️ เปลี่ยนเป็นโอนขาด (ไม่ต้องส่งของคืน)</button>
        </div>
      ) : null}
    </article>
  );
}

function SlotPick(props: { value: Slot; front: boolean; onChange: (slot: Slot) => void }) {
  const slots: [Slot, string][] = [["BACKROOM", "📦 2. หลังร้าน"], ["SUB_STOCK", "🧊 ใต้เคาน์เตอร์"], ["WAREHOUSE", "🏢 3. ชั้น 2 / โกดัง"], ...(props.front ? [["FRONT_DISPLAY", "🏪 1. หน้าบาร์"] as [Slot, string]] : [])];
  return <div className="flex flex-wrap gap-1">{slots.map(([code, label]) => <button key={code} type="button" className={`rounded-full px-2 py-1 text-xs ${props.value === code ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => props.onChange(code)}>{label}</button>)}</div>;
}
