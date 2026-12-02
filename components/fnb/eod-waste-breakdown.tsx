"use client";

import { Fragment, useState } from "react";
import { formatFnbQty, formatTimeHHMM } from "@/lib/utils/fnb-format";
import type { FnbEodWasteBreakdown } from "@/types/fnb";

export function EodWasteBreakdown(props: { breakdown: FnbEodWasteBreakdown | null; showCost: boolean }) {
  const lines = props.breakdown?.lines ?? [];
  const total = props.breakdown?.totalCostThb ?? lines.reduce((sum, line) => sum + line.costThb, 0);
  const [open, setOpen] = useState(total > 0);
  const [formulas, setFormulas] = useState<Record<string, boolean>>({});
  const [photo, setPhoto] = useState("");
  const allOpen = lines.length > 0 && lines.every((line) => formulas[line.code]);
  function toggleAll() {
    if (allOpen) { setFormulas({}); return; }
    setFormulas(Object.fromEntries(lines.map((line) => [line.code, true])));
  }
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white text-sm">
      <div className="flex flex-wrap items-center gap-2 bg-slate-50 px-3 py-3">
        <div className="min-w-0 flex-1">
          <p className="font-semibold">หมวดปิดร้านที่ 4: บันทึกเททิ้งเบสและเลมอนสดท้ายวัน (EOD Waste)</p>
          <p className="text-xs text-slate-600">
            <span className="mr-2 rounded-full bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-white">{props.breakdown?.itemCount ?? lines.length} รายการ</span>
            ผู้บันทึก: {props.breakdown?.recordedBy || "—"} · {formatTimeHHMM(props.breakdown?.recordedAt)} น.
          </p>
        </div>
        {props.showCost ? <span className="rounded-full bg-red-600 px-3 py-1 text-xs font-bold text-white">รวมมูลค่าสูญเสีย {total.toFixed(2)} ฿</span> : null}
        <button type="button" className="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-semibold" onClick={() => setOpen((value) => !value)}>{open ? "[ หุบเก็บ ⌃ ]" : "[ 🔎 กางดูที่มาและมูลค่าย่อย ⌄ ]"}</button>
      </div>
      {open ? (
        lines.length === 0 ? <p className="px-3 py-3 text-slate-500">ยังไม่มีบันทึกของเสียท้ายวัน</p> : (
          <div className="overflow-auto">
            <table className="min-w-full text-left text-xs">
              <thead>
                <tr className="border-b bg-white text-slate-500">
                  <th className="px-2 py-2">รายการที่เททิ้ง</th>
                  <th className="px-2 py-2">เตรียมทั้งวัน</th>
                  <th className="px-2 py-2">ปริมาณที่เททิ้งจริง</th>
                  <th className="px-2 py-2">% เททิ้งเทียบที่เตรียม</th>
                  <th className="px-2 py-2">หลักฐานรูปถ่าย</th>
                  {props.showCost ? <th className="px-2 py-2">มูลค่าเสียหาย (฿)</th> : null}
                  <th className="px-2 py-2"><button type="button" className="font-semibold text-slate-700 underline" onClick={toggleAll}>{allOpen ? "[ หุบสูตรทุกตัว ]" : "[ กางสูตรคำนวณทุกตัว ]"}</button></th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line, index) => {
                  const hot = line.wastePct != null && line.wastePct > 25;
                  return (
                    <Fragment key={`${line.code}-${index}`}>
                      <tr className={index % 2 === 0 ? "bg-white" : "bg-slate-50/90"}>
                        <td className="px-2 py-2"><span className="font-bold">{line.code}</span> {line.nameTh !== line.code ? <span className="text-slate-600">{line.nameTh}</span> : null}</td>
                        <td className="px-2 py-2">{line.brewedTodayQty > 0 ? formatFnbQty(line.brewedTodayQty, line.uom) : "—"}</td>
                        <td className="px-2 py-2">{line.wastedQty === 0 ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-bold text-emerald-800">✨ หมดเกลี้ยง (0 {line.uom})</span> : <span className="rounded-full bg-red-50 px-2 py-0.5 font-bold text-red-700">{formatFnbQty(line.wastedQty, line.uom)}</span>}</td>
                        <td className="px-2 py-2">{line.wastedQty === 0 ? <span className="font-medium text-emerald-800">0% (ขายหมดพอดี)</span> : line.wastePct == null ? "—" : hot ? <span className="rounded bg-red-600 px-1.5 py-0.5 font-bold text-white">🔴 {line.wastePct.toFixed(0)}% (เตรียมเกิน!)</span> : <span className="font-medium text-emerald-800">{line.wastePct.toFixed(0)}%</span>}</td>
                        <td className="px-2 py-2">
                          <span className="flex gap-1">
                            {line.photoUrls.map((url) => (
                              <button key={url} type="button" onClick={() => setPhoto(url)}>
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={url} alt={line.code} className="h-12 w-12 rounded bg-slate-100 object-contain ring-1 ring-slate-200" />
                              </button>
                            ))}
                          </span>
                        </td>
                        {props.showCost ? <td className={`px-2 py-2 font-bold ${line.wastedQty === 0 ? "text-emerald-700" : "text-red-700"}`}>฿{line.costThb.toFixed(2)}</td> : null}
                        <td className="px-2 py-2"><button type="button" className="rounded border px-2 py-1 font-semibold" onClick={() => setFormulas((current) => ({ ...current, [line.code]: !current[line.code] }))}>{formulas[line.code] ? "[ หุบสูตร ⌃ ]" : "[ กางดูสูตรคำนวณ ⌄ ]"}</button></td>
                      </tr>
                      {formulas[line.code] ? (
                        <tr className="bg-white">
                          <td colSpan={props.showCost ? 7 : 6} className="px-2 py-1">
                            <div className="border-l-4 border-rose-400 bg-rose-50/50 px-4 py-2.5">
                              <p>วิธีคำนวณ: {line.formulaNote || "—"}</p>
                              {line.bom.length === 0 ? <p className="mt-1 text-slate-500">ยังไม่มีวัตถุดิบต้นทางในสูตรนี้</p> : line.bom.map((item) => (
                                <p key={`${line.code}-${item.shortCode}-${item.nameTh}`} className="mt-1">{item.shortCode} · {item.nameTh} | ปริมาณเทียบเท่า: {formatFnbQty(item.rawQty, item.uom)}{props.showCost ? ` | × ต้นทุนหน่วยละ ฿${item.unitCostThb.toFixed(2)} | = ฿${item.lineCostThb.toFixed(2)}` : ""}</p>
                              ))}
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : null}
      {photo ? (
        <button type="button" className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setPhoto("")}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo} alt="หลักฐานชั่งเททิ้ง" className="max-h-[90vh] max-w-full rounded-lg" />
        </button>
      ) : null}
    </section>
  );
}
