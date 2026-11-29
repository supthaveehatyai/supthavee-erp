"use client";

import { useState } from "react";
import type { FnbShowcaseMove } from "@/types/fnb";

function clock(iso: string, seconds: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Bangkok",
    hour: "2-digit",
    minute: "2-digit",
    second: seconds ? "2-digit" : undefined,
    hourCycle: "h23",
  }).format(date);
}

export function ShowcaseRestockList(props: { rows: FnbShowcaseMove[]; onCancel?: (row: FnbShowcaseMove) => void }) {
  const [openId, setOpenId] = useState("");
  const groups = new Map<string, FnbShowcaseMove[]>();
  for (const row of props.rows) {
    const key = row.itemId || row.item;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const lines = [...groups.values()].map((rows) => {
    const latest = [...rows].sort((left, right) => right.at.localeCompare(left.at))[0];
    const qty = rows.reduce((sum, row) => sum + row.qty, 0);
    return { key: latest.itemId || latest.item, item: latest.item, qty, times: rows.length, at: latest.at, rows };
  });
  if (lines.length === 0) return <p className="text-sm text-slate-500">ยังไม่มีการเบิกเติม</p>;
  return (
    <div className="space-y-2 text-sm">
      {lines.map((line) => (
        <div key={line.key} className="rounded-lg border bg-white p-2">
          <button type="button" className="w-full text-left" onClick={() => setOpenId((current) => current === line.key ? "" : line.key)}>
            <span className="font-semibold">{line.item}</span>
            <span> — รวมเบิกเพิ่ม {line.qty} ชิ้น (เบิก {line.times} ครั้ง • ล่าสุด {clock(line.at, false)} น.)</span>
          </button>
          {openId === line.key ? (
            <ul className="mt-2 space-y-1">
              {[...line.rows].sort((left, right) => right.at.localeCompare(left.at)).map((row) => (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700">
                  <span>{row.qty} ชิ้น · {row.staff} · {clock(row.at, true)} น.</span>
                  {props.onCancel ? <button type="button" className="rounded-md border border-red-300 bg-red-50 px-2 py-1 text-red-700" onClick={() => props.onCancel?.(row)}>🚫 ยกเลิกรายการ</button> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ))}
    </div>
  );
}
