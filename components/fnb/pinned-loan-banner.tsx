"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { approveOrAgreeBranchRequestAction, listBranchLoanDeskAction, sendLoanReturnAction } from "@/lib/actions/fnb-branch-loans";

export function PinnedLoanBanner(props: { brand: string; branchCode: string; actorSource: "desktop" | "liff"; isManagerOrAdmin: boolean }) {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof listBranchLoanDeskAction>>["data"]>([]);
  function reload() {
    if (!props.branchCode) return;
    void listBranchLoanDeskAction(props.brand, props.branchCode, props.isManagerOrAdmin).then((loaded) => setRows(loaded.data.filter((row) => row.status !== "COMPLETED")));
  }
  useEffect(() => { reload(); }, [props.brand, props.branchCode, props.isManagerOrAdmin]);
  if (rows.length === 0) return null;
  return (
    <div className="space-y-2">
      {rows.map((row) => {
        const lender = row.fromBranch === props.branchCode;
        const borrower = row.toBranch === props.branchCode;
        const title = row.governance === "PENDING_QUORUM" && lender ? "🔔 คำขอยืม/โอนใหม่รอสาขาคุณกดตกลงให้ยืม" : row.status === "IN_TRANSIT" && borrower ? "🛵 สินค้ากำลังเดินทางมาสาขาคุณ — รอกดตรวจรับ" : row.status === "RETURN_IN_TRANSIT" && lender ? "🛵 ของส่งคืนกำลังเดินทางมาสาขาคุณ — รอกดตรวจรับ" : row.governance === "PENDING_QUORUM" ? `⏳ รายการยืม/โอนรอผู้จัดการกดอนุมัติ (อนุมัติแล้ว ${row.approvers}/3 คน · ผู้จัดการ ${row.managers}/2)` : `📌 การ์ดยืมสินค้าค้างคืน`;
        return (
          <article key={row.id} className={`rounded-xl border px-3 py-2 text-sm ${row.overdue ? "border-red-500 bg-red-50" : "border-amber-200 bg-amber-50"}`}>
            <p className="font-semibold">{title}</p>
            <p>{row.fromBranch} → {row.toBranch} · {row.itemCode} {row.itemName} {row.qty} {row.uom}{row.remaining > 0 ? ` · ค้างคืน ${row.remaining} ${row.uom}` : ""}</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {props.isManagerOrAdmin && row.governance === "PENDING_QUORUM" ? <button type="button" className="rounded-md bg-slate-900 px-2 py-1 text-xs text-white" onClick={() => { void approveOrAgreeBranchRequestAction({ requestId: row.id, branchCode: props.branchCode }).then((saved) => saved.error ? toast.error(saved.error) : (toast.success("อนุมัติแล้ว"), reload())); }}>🛡️ กดอนุมัติทันที</button> : null}
              {borrower && row.status === "ACTIVE_LOAN" ? <button type="button" className="rounded-md border px-2 py-1 text-xs" onClick={() => { void sendLoanReturnAction({ requestId: row.id, branchCode: props.branchCode, qty: row.remaining, slot: "BACKROOM", photoUrl: "", riderAmount: 0, slipUrl: "" }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "ส่งคืนไม่สำเร็จ") : (toast.success("ส่งคืนแล้ว"), reload())); }}>📤 กดส่งคืนสินค้า</button> : null}
            </div>
          </article>
        );
      })}
    </div>
  );
}
