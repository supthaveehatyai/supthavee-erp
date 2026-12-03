"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { compressToWebpBlob } from "@/lib/fnb/webp-upload";
import { approveOrAgreeBranchRequestAction, confirmLoanReturnReceiptAction, convertLoanToPermanentTransferAction, createBranchStockRequestAction, dispatchBranchRequestAction, listBranchLoanDeskAction, receiveBranchRequestAction, sendLoanReturnAction } from "@/lib/actions/fnb-branch-loans";
import { listShiftCheckersAction } from "@/lib/actions/fnb-pos-shift";

type Card = Awaited<ReturnType<typeof listBranchLoanDeskAction>>["data"][number];
type Slot = "FRONT_DISPLAY" | "BACKROOM" | "WAREHOUSE";

export function BranchLoanDesk(props: {
  brand: string;
  branchCode: string;
  branches: { code: string; name: string }[];
  items: { id: string; code: string; name: string; uom: string; catchWeight: boolean; pieceLabel: string; front: boolean }[];
  actorSource: "desktop" | "liff";
  isManagerOrAdmin: boolean;
}) {
  const [rows, setRows] = useState<Card[]>([]);
  const [mode, setMode] = useState<"LOAN" | "PERMANENT_TRANSFER">("LOAN");
  const [fromBranch, setFromBranch] = useState(props.branches.find((row) => row.code !== props.branchCode)?.code || "");
  const [itemId, setItemId] = useState(props.items[0]?.id || "");
  const [qty, setQty] = useState("");
  const [note, setNote] = useState("");
  const item = props.items.find((row) => row.id === itemId);
  function reload() {
    void listBranchLoanDeskAction(props.brand, props.branchCode, props.isManagerOrAdmin).then((loaded) => {
      setRows(loaded.data);
      if (loaded.error) toast.error(loaded.error);
    });
  }
  useEffect(() => { reload(); }, [props.brand, props.branchCode, props.isManagerOrAdmin]);
  return (
    <section className="space-y-3">
      <form className="space-y-2 rounded-xl border bg-white p-3" onSubmit={(event) => {
        event.preventDefault();
        void createBranchStockRequestAction({ brand: props.brand, fromBranch, toBranch: props.branchCode, itemId, qty: Number(qty), note, mode }).then((saved) => {
          if (saved.error || !saved.data.requestNo) toast.error(saved.error || "สร้างคำขอไม่สำเร็จ");
          else { toast.success(`สร้าง ${saved.data.requestNo} แล้ว`); setQty(""); reload(); }
        });
      }}>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={`rounded-full px-3 py-1 text-sm ${mode === "LOAN" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setMode("LOAN")}>🤝 ขอยืมสินค้า (ต้องคืนของ)</button>
          <button type="button" className={`rounded-full px-3 py-1 text-sm ${mode === "PERMANENT_TRANSFER" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setMode("PERMANENT_TRANSFER")}>🚚 โอนขาด (ไม่ต้องคืน)</button>
        </div>
        <select className="h-10 w-full rounded-md border px-2" value={fromBranch} onChange={(event) => setFromBranch(event.target.value)}>{props.branches.filter((row) => row.code !== props.branchCode).map((row) => <option key={row.code} value={row.code}>จาก {row.code} {row.name}</option>)}</select>
        <select className="h-10 w-full rounded-md border px-2" value={itemId} onChange={(event) => setItemId(event.target.value)}>{props.items.map((row) => <option key={row.id} value={row.id}>{row.code} {row.name}</option>)}</select>
        <input className="h-10 w-full rounded-md border px-2" inputMode="decimal" placeholder={item?.catchWeight ? `จำนวน${item.pieceLabel}` : `จำนวน ${item?.uom || ""}`} value={qty} onChange={(event) => setQty(event.target.value)} />
        <input className="h-10 w-full rounded-md border px-2" placeholder="หมายเหตุ เช่น ของหน้าบาร์ใกล้หมด" value={note} onChange={(event) => setNote(event.target.value)} />
        <button className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white">สร้างคำขอ</button>
      </form>
      {rows.map((row) => <LoanCard key={row.id} row={row} branch={props.branchCode} manager={props.isManagerOrAdmin} onDone={reload} />)}
    </section>
  );
}

function LoanCard(props: { row: Card; branch: string; manager: boolean; onDone: () => void }) {
  const row = props.row;
  const [slot, setSlot] = useState<Slot>("BACKROOM");
  const [qty, setQty] = useState(String(row.qty));
  const [pinUser, setPinUser] = useState("");
  const [pin, setPin] = useState("");
  const [reason, setReason] = useState("");
  const [photoUrl, setPhotoUrl] = useState("");
  const [slipUrl, setSlipUrl] = useState("");
  const [rider, setRider] = useState("");
  const [damaged, setDamaged] = useState("");
  const lender = row.fromBranch === props.branch;
  const borrower = row.toBranch === props.branch;
  const front = row.allowFront;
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
      <p>{row.toBranch} ขอ {row.itemCode} {row.itemName} {row.qty} {row.uom} จาก {row.fromBranch}{row.note ? ` · ${row.note}` : ""}</p>
      <p>อนุมัติแล้ว {row.approvers}/3 คน · ผู้จัดการ {row.managers}/2 {row.governance === "QUORUM_APPROVED" ? "· ครบเกณฑ์" : ""}</p>
      {row.status === "ACTIVE_LOAN" ? <p>ค้างคืน {row.remaining} {row.uom}{row.due ? ` ครบกำหนด ${row.due}` : ""}</p> : null}
      {row.status === "COMPLETED" ? <p className="font-semibold text-emerald-800">🟢 คืนครบปิดรายการเรียบร้อย</p> : null}
      <SlotPick value={slot} front={front} onChange={setSlot} />
      <input className="h-10 w-full rounded-md border px-2" value={qty} onChange={(event) => setQty(event.target.value)} />
      <label className="block text-xs">รูปของที่แพ็ก<input className="mt-1 block text-sm" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void upload(file, setPhotoUrl); }} /></label>
      {photoUrl ? <p className="text-xs text-emerald-800">แนบรูปแล้ว</p> : null}
      <label className="block text-xs">ค่ารายเดอร์ที่สำรองจ่าย (บาท)<input className="mt-1 h-10 w-full rounded-md border px-2" inputMode="decimal" value={rider} onChange={(event) => setRider(event.target.value)} /></label>
      <label className="block text-xs">สลิปไรเดอร์<input className="mt-1 block text-sm" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void upload(file, setSlipUrl); }} /></label>
      {lender && row.governance === "PENDING_QUORUM" ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-md border px-2 py-1" onClick={() => { void approveOrAgreeBranchRequestAction({ requestId: row.id, branchCode: props.branch }).then((saved) => saved.error ? toast.error(saved.error) : (toast.success("ตกลงให้ยืมแล้ว"), props.onDone())); }}>👍 ตกลงให้ยืม</button>
          <PartnerSelect branch={props.branch} value={pinUser} onChange={setPinUser} />
          <input className="h-10 w-28 rounded-md border px-2" inputMode="numeric" maxLength={6} placeholder="PIN 6 หลัก" value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 6))} />
          <button type="button" className="rounded-md border px-2 py-1" onClick={() => { void approveOrAgreeBranchRequestAction({ requestId: row.id, branchCode: props.branch, pinUserId: pinUser, pin }).then((saved) => saved.error ? toast.error(saved.error) : (toast.success("คู่กะลงชื่อแล้ว"), props.onDone())); }}>PIN คู่กะ</button>
          {props.manager ? <button type="button" className="rounded-md bg-slate-900 px-2 py-1 text-white" onClick={() => { void approveOrAgreeBranchRequestAction({ requestId: row.id, branchCode: props.branch }).then((saved) => saved.error ? toast.error(saved.error) : (toast.success("อนุมัติแล้ว"), props.onDone())); }}>🛡️ ผู้จัดการ/ผู้บริหารกดอนุมัติ</button> : null}
        </div>
      ) : null}
      {lender && row.status === "REQUESTED" && row.approvers >= 1 ? <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-white" onClick={() => { void dispatchBranchRequestAction({ requestId: row.id, branchCode: props.branch, slot, qty: Number(qty), photoUrl }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "ส่งของไม่สำเร็จ") : (toast.success("ส่งมอบออกนอกสาขาแล้ว"), props.onDone())); }}>🛵 ส่งของขึ้นไรเดอร์</button> : null}
      {borrower && row.status === "IN_TRANSIT" ? <div className="space-y-2"><input className="h-10 w-full rounded-md border px-2" inputMode="decimal" placeholder="จำนวนเสียหายระหว่างทาง" value={damaged} onChange={(event) => setDamaged(event.target.value)} /><button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-white" onClick={() => { void receiveBranchRequestAction({ requestId: row.id, branchCode: props.branch, goodQty: Number(qty), damagedQty: Number(damaged) || 0, slot, riderAmount: Number(rider) || 0, slipUrl, damagePhotoUrl: photoUrl }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "รับของไม่สำเร็จ") : (toast.success("รับสินค้าเข้าสาขาแล้ว"), props.onDone())); }}>📥 ยืนยันรับสินค้าเข้าสาขา</button></div> : null}
      {borrower && row.status === "ACTIVE_LOAN" ? <button type="button" className="rounded-md border px-3 py-2" onClick={() => { void sendLoanReturnAction({ requestId: row.id, branchCode: props.branch, qty: Number(qty), slot, photoUrl, riderAmount: Number(rider) || 0, slipUrl }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "ส่งคืนไม่สำเร็จ") : (toast.success("ส่งคืนแล้ว รอต้นทางรับ"), props.onDone())); }}>📤 ส่งคืนสินค้า</button> : null}
      {lender && row.status === "RETURN_IN_TRANSIT" ? <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-white" onClick={() => { void confirmLoanReturnReceiptAction({ requestId: row.id, branchCode: props.branch, qty: Number(qty), slot }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "รับคืนไม่สำเร็จ") : (toast.success("รับสินค้าคืนแล้ว"), props.onDone())); }}>✅ ยืนยันรับสินค้าคืน</button> : null}
      {props.manager && row.mode === "LOAN" && row.status !== "COMPLETED" ? (
        <div className="flex gap-2">
          <input className="h-10 flex-1 rounded-md border px-2" placeholder="เหตุผลที่ไม่ส่งของคืน" value={reason} onChange={(event) => setReason(event.target.value)} />
          <button type="button" className="rounded-md border px-2" onClick={() => { void convertLoanToPermanentTransferAction({ requestId: row.id, branchCode: props.branch, reason }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "เปลี่ยนไม่สำเร็จ") : (toast.success("เปลี่ยนเป็นโอนขาดแล้ว"), props.onDone())); }}>⚖️ เปลี่ยนเป็นโอนขาด (ไม่ต้องส่งของคืน)</button>
        </div>
      ) : null}
    </article>
  );
}

function PartnerSelect(props: { branch: string; value: string; onChange: (id: string) => void }) {
  const [rows, setRows] = useState<{ id: string; name: string; userId: string }[]>([]);
  useEffect(() => { void listShiftCheckersAction(props.branch, "").then((loaded) => setRows(loaded.data)); }, [props.branch]);
  return (
    <select className="h-10 min-w-40 rounded-md border px-2" value={props.value} onChange={(event) => props.onChange(event.target.value)}>
      <option value="">เลือกเพื่อนพนักงานในสาขา</option>
      {rows.map((row) => <option key={row.id} value={row.userId || row.id}>{row.name}</option>)}
    </select>
  );
}

function SlotPick(props: { value: Slot; front: boolean; onChange: (slot: Slot) => void }) {
  const slots: [Slot, string][] = [["BACKROOM", "📦 2. หลังร้าน"], ["WAREHOUSE", "🏢 3. ชั้น 2 / โกดัง"], ...(props.front ? [["FRONT_DISPLAY", "🏪 1. หน้าบาร์"] as [Slot, string]] : [])];
  return <div className="flex flex-wrap gap-1">{slots.map(([code, label]) => <button key={code} type="button" className={`rounded-full px-2 py-1 text-xs ${props.value === code ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => props.onChange(code)}>{label}</button>)}</div>;
}
