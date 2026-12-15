"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { listRosterDeviationCardsAction } from "@/app/actions/fnb/schedule-actions";
import { wfmRequestLabel, type FnbRosterDeviationCard } from "@/types/fnb-wfm";
import { formatFnbDateTimeTH } from "@/lib/utils/fnb-format";
import type { FnbBrandCode } from "@/types/fnb";

export function DeviationApprovalBanner({ brand }: { brand: FnbBrandCode }) {
  const [rows, setRows] = useState<FnbRosterDeviationCard[]>([]);
  useEffect(() => {
    void listRosterDeviationCardsAction(brand).then((loaded) => setRows(loaded.data));
  }, [brand]);
  if (rows.length === 0) return null;
  return (
    <section className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-amber-950">รายการเข้างานนอกตารางรออนุมัติย้อนหลัง</h2>
        <Link href={`/fnb/approvals?brand=${brand}&tab=shift`} className="text-xs font-semibold text-amber-950 underline">เปิดหน้าอนุมัติ</Link>
      </div>
      {rows.map((row) => (
        <article key={row.id} className={`rounded-lg bg-white px-3 py-2 text-sm ${row.status.toUpperCase() === "PENDING_EXEC_APPROVAL" || row.status.toUpperCase() === "PENDING_EXECUTIVE" ? "ring-2 ring-amber-500" : ""}`}>
          <p className="font-semibold">{row.requestNo} · {row.targetDate} · {row.branchCode} {row.shiftCode} · {wfmRequestLabel(row.requestType)}</p>
          <p className="text-xs text-slate-600">🕒 ส่งคำขอเมื่อ {formatFnbDateTimeTH(row.createdAt)}</p>
          {row.checkInLabel ? <p className="text-xs font-semibold text-amber-900">🌅 เช็กอินหน้าร้านจริงเวลา {row.checkInLabel} น.</p> : null}
          <p className="text-xs">แผนเดิม: {row.plannedName} ➡️ เข้าทำจริง: {row.actualName}</p>
          <p className="text-xs text-slate-500">{row.status}</p>
        </article>
      ))}
    </section>
  );
}
