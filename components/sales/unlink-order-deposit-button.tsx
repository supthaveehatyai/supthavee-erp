"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { unlinkCustomerDepositFromOrderAction } from "@/app/actions/finance/deposit-actions";

export function UnlinkOrderDepositButton({
  soDocumentId,
  depositId,
  depositDocNo,
  appliedAmount,
  disabled,
}: {
  soDocumentId: string;
  depositId: string;
  depositDocNo: string;
  appliedAmount: number;
  disabled?: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  async function unlink() {
    if (disabled || pending) return;
    const amount = appliedAmount.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (!window.confirm(`ปลด ${depositDocNo} ยอด ${amount} ฿ ออกจากใบสั่งขายนี้?`)) return;
    setPending(true);
    try {
      const result = await unlinkCustomerDepositFromOrderAction({ soDocumentId, depositId });
      if (!result.success) {
        toast.error(result.error ?? "ปลดมัดจำไม่สำเร็จ");
        return;
      }
      toast.success(`ปลด ${depositDocNo} แล้ว`);
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  return (
    <button
      type="button"
      disabled={disabled || pending}
      onClick={() => void unlink()}
      className="rounded-lg border border-rose-200 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-40"
    >
      {pending ? "กำลังปลด..." : "ปลดผูก"}
    </button>
  );
}
