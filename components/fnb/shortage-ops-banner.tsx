"use client";

import { useEffect, useState } from "react";
import { listBranchShortagesAction } from "@/lib/actions/fnb-shortage";

export function ShortageOpsBanner(props: { brand: string; workDate: string }) {
  const [rows, setRows] = useState<{ branchCode: string; code: string; name: string; reason: string; status: string; mismatch: boolean; stockQty: number; hint: string }[]>([]);
  useEffect(() => {
    void listBranchShortagesAction(props.brand, props.workDate).then((listed) => setRows((listed.data ?? []).filter((row) => row.status !== "RESTOCKED_RESOLVED")));
  }, [props.brand, props.workDate]);
  if (rows.length === 0) return null;
  return (
    <div className="space-y-2 rounded-xl bg-red-50 p-3 text-sm text-red-950">
      {rows.map((row) => (
        <p key={`${row.branchCode}-${row.code}`}>
          ⚠️ {row.branchCode} ของหมด: {row.code} · {row.name} ({row.reason})
          {row.mismatch ? ` — พนักงานแจ้งของหมด แต่สต็อกในระบบยังมีคงเหลือ ${row.stockQty} หน่วย (โปรดตรวจเช็กของจริงหลังร้าน)` : ""}
          {row.hint ? ` ${row.hint}` : ""}
        </p>
      ))}
    </div>
  );
}
