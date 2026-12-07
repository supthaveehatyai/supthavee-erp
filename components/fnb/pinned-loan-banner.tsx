"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { acknowledgeBranchLoanAction, lenderDecideBranchRequestAction, listBranchLoanDeskAction, sendLoanReturnAction } from "@/lib/actions/fnb-branch-loans";
import { formatFnbDateTH } from "@/lib/utils/fnb-format";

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
        const execAcked = row.governance === "EXEC_ACKNOWLEDGED" || Boolean(row.execAckAt);
        const lenderApproved = Boolean(row.lenderAt) || row.governance === "PENDING_EXEC_ACK" || row.governance === "EXEC_ACKNOWLEDGED" || row.governance === "QUORUM_APPROVED";
        const waiting = (row.governance === "PENDING_LENDER" || row.governance === "PENDING_QUORUM") && !row.lenderAt;
        const packingReady = lenderApproved && row.status === "REQUESTED";
        const title = waiting && lender
          ? `🔔 คำขอยืม/โอนใหม่จาก ${row.toBranch} — รอสาขาคุณ (${row.fromBranch}) กดตกลงให้ยืม`
          : waiting
            ? `⏳ คำขอยืม/โอน รอสาขาต้นทาง (${row.fromBranch}) กดอนุมัติให้ยืม`
            : packingReady && !execAcked
              ? `🟡 สาขาต้นทาง (${row.fromBranch}) อนุมัติแล้ว — รอแพ็กส่งตัดสต็อก · (รอผู้บริหารกดรับทราบ)`
              : packingReady && execAcked
                ? `🟢 ผู้บริหารรับทราบแล้ว${row.execAckBy ? ` (โดย ${row.execAckBy})` : ""} — รอพนักงานสาขา ${row.fromBranch} แพ็กส่งของ & กดตัดสต็อกต้นทาง`
                : row.status === "IN_TRANSIT"
                  ? `🛵 สาขา ${row.fromBranch} ส่งของตัดสต็อกแล้ว — รอสาขา ${row.toBranch} กดตรวจรับเข้าคลัง${!execAcked ? " · (รอผู้บริหารกดรับทราบ)" : ""}`
                  : row.status === "RETURN_IN_TRANSIT"
                    ? `🛵 สาขา ${row.toBranch} ส่งคืนสินค้าแล้ว — รอสาขา ${row.fromBranch} กดตรวจรับของคืน`
                    : row.status === "ACTIVE_LOAN"
                      ? `📌 รายการยืมสินค้าค้างคืน · ${row.toBranch} ค้างคืน ${row.fromBranch} จำนวน ${row.remaining} ${row.uom}${row.due ? ` (ครบกำหนด ${formatFnbDateTH(row.due)})` : ""}`
                      : "📌 การ์ดยืมสินค้าค้างคืน";
        const tone = packingReady && execAcked ? "border-emerald-300 bg-emerald-50 text-emerald-950" : row.overdue ? "border-red-500 bg-red-50" : "border-amber-200 bg-amber-50";
        return (
          <article key={row.id} className={`rounded-xl border px-3 py-2 text-sm ${tone}`}>
            <p className="font-semibold">{title}</p>
            <p>{row.fromBranch} → {row.toBranch} · {row.itemCode} {row.itemName} {row.qty} {row.uom}{row.remaining > 0 ? ` · ค้างคืน ${row.remaining} ${row.uom}` : ""}</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {props.isManagerOrAdmin && waiting && lender ? <button type="button" className="rounded-md bg-slate-900 px-2 py-1 text-xs text-white" onClick={() => { void lenderDecideBranchRequestAction({ requestId: row.id, branchCode: props.branchCode, decision: "APPROVE", approvedQty: row.originalQty || row.qty }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "อนุมัติไม่สำเร็จ") : (toast.success("อนุมัติให้ยืมแล้ว"), reload())); }}>🛡️ กดอนุมัติทันที</button> : null}
              {props.actorSource === "desktop" && props.isManagerOrAdmin && row.governance === "PENDING_EXEC_ACK" && !execAcked ? <button type="button" className="rounded-md bg-emerald-800 px-2 py-1 text-xs text-white" onClick={() => { void acknowledgeBranchLoanAction({ requestId: row.id }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "รับทราบไม่สำเร็จ") : (toast.success("รับทราบรายการแล้ว"), reload())); }}>[ 👁️✅ ผู้บริหารกดรับทราบรายการนี้ ]</button> : null}
              {borrower && row.status === "ACTIVE_LOAN" ? <button type="button" className="rounded-md border px-2 py-1 text-xs" onClick={() => { void sendLoanReturnAction({ requestId: row.id, branchCode: props.branchCode, qty: row.remaining, slot: "BACKROOM", photoUrl: "", riderAmount: 0, slipUrl: "" }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "ส่งคืนไม่สำเร็จ") : (toast.success("ส่งคืนแล้ว"), reload())); }}>📤 กดส่งคืนสินค้า</button> : null}
            </div>
          </article>
        );
      })}
    </div>
  );
}
