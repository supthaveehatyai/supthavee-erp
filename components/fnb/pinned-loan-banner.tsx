"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { lenderDecideBranchRequestAction, listBranchLoanDeskAction, sendLoanReturnAction } from "@/lib/actions/fnb-branch-loans";

export function PinnedLoanBanner(props: { brand: string; branchCode: string; actorSource: "desktop" | "liff"; isManagerOrAdmin: boolean }) {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof listBranchLoanDeskAction>>["data"]>([]);
  function reload() {
    if (!props.branchCode) return;
    void listBranchLoanDeskAction(props.brand, props.branchCode, props.isManagerOrAdmin).then((loaded) => setRows(loaded.data.filter((row) => !["COMPLETED", "REJECTED", "CANCELLED"].includes(row.status) && !["REJECTED", "CANCELLED"].includes(row.governance))));
  }
  useEffect(() => { reload(); }, [props.brand, props.branchCode, props.isManagerOrAdmin]);
  if (rows.length === 0) return null;
  return (
    <div className="space-y-2">
      {rows.map((row) => {
        const lender = row.fromBranch === props.branchCode;
        const borrower = row.toBranch === props.branchCode;
        const lenderApproved = Boolean(row.lenderAt) || row.governance === "PENDING_EXEC_ACK" || row.governance === "EXEC_ACKNOWLEDGED" || row.governance === "QUORUM_APPROVED";
        const waiting = (row.governance === "PENDING_LENDER" || row.governance === "PENDING_QUORUM") && !row.lenderAt;
        const title = waiting && lender ? "🔔 คำขอยืม/โอนใหม่รอสาขาคุณกดตกลงให้ยืม" : lenderApproved && row.status === "REQUESTED" ? "✅ สาขาต้นทางอนุมัติแล้ว — พร้อมแพ็กส่งของตัดสต็อก & รอผู้บริหารกดรับทราบ" : row.status === "IN_TRANSIT" && borrower ? "🛵 สินค้ากำลังเดินทางมาสาขาคุณ — รอกดตรวจรับ" : row.status === "RETURN_IN_TRANSIT" && lender ? "🛵 ของส่งคืนกำลังเดินทางมาสาขาคุณ — รอกดตรวจรับ" : waiting ? "⏳ รายการยืม/โอนรอสาขาต้นทางกดอนุมัติ" : "📌 การ์ดยืมสินค้าค้างคืน";
        return (
          <article key={row.id} className={`rounded-xl border px-3 py-2 text-sm ${row.overdue ? "border-red-500 bg-red-50" : "border-amber-200 bg-amber-50"}`}>
            <p className="font-semibold">{title}</p>
            <p>{row.fromBranch} → {row.toBranch} · {row.itemCode} {row.itemName} {row.qty} {row.uom}{row.remaining > 0 ? ` · ค้างคืน ${row.remaining} ${row.uom}` : ""}</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {props.isManagerOrAdmin && waiting && lender ? <button type="button" className="rounded-md bg-slate-900 px-2 py-1 text-xs text-white" onClick={() => { void lenderDecideBranchRequestAction({ requestId: row.id, branchCode: props.branchCode, decision: "APPROVE", approvedQty: row.originalQty || row.qty }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "อนุมัติไม่สำเร็จ") : (toast.success("อนุมัติให้ยืมแล้ว"), reload())); }}>🛡️ กดอนุมัติทันที</button> : null}
              {borrower && row.status === "ACTIVE_LOAN" ? <button type="button" className="rounded-md border px-2 py-1 text-xs" onClick={() => { void sendLoanReturnAction({ requestId: row.id, branchCode: props.branchCode, qty: row.remaining, slot: "BACKROOM", photoUrl: "", riderAmount: 0, slipUrl: "" }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "ส่งคืนไม่สำเร็จ") : (toast.success("ส่งคืนแล้ว"), reload())); }}>📤 กดส่งคืนสินค้า</button> : null}
            </div>
          </article>
        );
      })}
    </div>
  );
}
