"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { listClosingShowcaseAction, saveClosingShowcaseItemAction } from "@/lib/actions/fnb-closing-showcase";
import type { FnbClosingSaveStatus, FnbClosingShowcaseBoard, FnbClosingShowcaseItem } from "@/types/fnb";

const REASONS = [
  { code: "FORGOT_MIDDAY_RESTOCK_LOG", label: "ลืมกดลงเบิกเติมตู้ระหว่างวัน" },
  { code: "FORGOT_WASTE_LOG", label: "ลืมแจ้งตัดของเสีย" },
  { code: "REMADE_OR_SAMPLE", label: "ทำผิด/ชิมเทสต์" },
  { code: "UNEXPLAINED_SHRINKAGE", label: "คลาดเคลื่อนจริง รอตรวจสอบ" },
];

function draftKey(branch: string, date: string, itemId: string): string {
  return `fnb-close:${branch}:${date}:${itemId}`;
}

function statusBadge(status: FnbClosingSaveStatus | "", reason: string): { text: string; className: string } | null {
  if (status === "WAITING_POS") return { text: "💾 บันทึกยอดนับจริงแล้ว (รอหักยอดขาย POS กะบ่าย)", className: "bg-sky-100 text-sky-900" };
  if (status === "MATCHED") return { text: "✅ บันทึกแล้ว · ยอดครบตรง", className: "bg-emerald-100 text-emerald-900" };
  if (status === "RECOUNT") return { text: "⚠️ ยอดที่นับได้ไม่ตรงกับความเคลื่อนไหววันนี้ กรุณาก้มตรวจนับในตู้ซ้ำอีกครั้ง", className: "bg-orange-100 text-orange-950" };
  if (status === "LOGGED") return { text: `บันทึกส่วนต่างแล้ว${reason ? ` · ${REASONS.find((item) => item.code === reason)?.label || reason}` : ""}`, className: "bg-amber-100 text-amber-950" };
  if (status === "BOX_SAVED") return { text: "💾 บันทึกจำนวนกล่องเต็มแล้ว", className: "bg-sky-100 text-sky-900" };
  return null;
}

export function ClosingShowcaseDesk(props: { branch: string; workDate: string; actorSource: "desktop" | "liff"; brandLock: string }) {
  const blind = props.actorSource === "liff";
  const [board, setBoard] = useState<FnbClosingShowcaseBoard | null>(null);
  const [tab, setTab] = useState(0);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [qty, setQty] = useState<Record<string, string>>({});
  const [marks, setMarks] = useState<Record<string, FnbClosingSaveStatus | "">>({});
  const [busy, setBusy] = useState("");
  const [reasonFor, setReasonFor] = useState("");
  const [note, setNote] = useState("");

  function load() {
    void listClosingShowcaseAction(props.branch, props.workDate, props.actorSource, props.brandLock).then((listed) => {
      setBoard(listed.data);
      if (listed.error) toast.error(listed.error);
      setQty((current) => {
        const next = { ...current };
        for (const group of listed.data.groups) {
          for (const item of group.items) {
            if (next[item.itemId] != null && next[item.itemId] !== "") continue;
            const draft = window.localStorage.getItem(draftKey(props.branch, props.workDate, item.itemId));
            if (item.actual != null) next[item.itemId] = String(item.actual);
            else if (draft) next[item.itemId] = draft;
          }
        }
        return next;
      });
    });
  }

  useEffect(() => { load(); }, [props.branch, props.workDate, props.actorSource, props.brandLock]);

  const groups = board?.groups ?? [];
  const active = groups[tab] ?? groups[0];

  function remember(itemId: string, value: string) {
    setQty((current) => ({ ...current, [itemId]: value }));
    window.localStorage.setItem(draftKey(props.branch, props.workDate, itemId), value);
  }

  async function saveOne(item: FnbClosingShowcaseItem, reasonCode = "") {
    const raw = qty[item.itemId];
    if (raw == null || raw === "") { toast.error("กรอกยอดนับก่อนบันทึก"); return; }
    setBusy(item.itemId);
    const saved = await saveClosingShowcaseItemAction({
      branchCode: props.branch,
      workDate: props.workDate,
      itemId: item.itemId,
      actualQty: Number(raw),
      actorSource: props.actorSource,
      brandLock: props.brandLock,
      reasonCode,
      note,
    });
    setBusy("");
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกยอดนับไม่สำเร็จ"); return; }
    setMarks((current) => ({ ...current, [item.itemId]: saved.data.status }));
    if (saved.data.status === "NEED_REASON") setReasonFor(item.itemId);
    else setReasonFor("");
    if (saved.data.status === "RECOUNT") toast.warning("ยอดที่นับได้ไม่ตรงกับความเคลื่อนไหววันนี้ กรุณาก้มตรวจนับในตู้ซ้ำอีกครั้ง");
    else if (saved.data.status === "MATCHED") toast.success("ยอดครบตรง");
    else toast.success("บันทึกยอดนับแล้ว");
    load();
  }

  async function saveGroup(items: FnbClosingShowcaseItem[]) {
    const pending = items.filter((item) => qty[item.itemId] != null && qty[item.itemId] !== "");
    if (pending.length === 0) { toast.error("ยังไม่มีรายการที่กรอกยอด"); return; }
    setBusy("group");
    let ask = "";
    for (const item of pending) {
      const saved = await saveClosingShowcaseItemAction({
        branchCode: props.branch,
        workDate: props.workDate,
        itemId: item.itemId,
        actualQty: Number(qty[item.itemId]),
        actorSource: props.actorSource,
        brandLock: props.brandLock,
      });
      if (!saved.error && saved.data.ok) {
        setMarks((current) => ({ ...current, [item.itemId]: saved.data.status }));
        if (saved.data.status === "NEED_REASON" && !ask) ask = item.itemId;
      }
    }
    if (ask) setReasonFor(ask);
    setBusy("");
    toast.success("บันทึกทั้งตู้แล้ว");
    load();
  }

  function card(item: FnbClosingShowcaseItem) {
    const stored = item.actual == null
      ? ""
      : item.mode === "FULL_BOX_PAR_CHECK"
        ? "BOX_SAVED"
        : item.reasonCode
          ? "LOGGED"
          : !board?.posFinalized
            ? "WAITING_POS"
            : item.actual === item.expected
              ? "MATCHED"
              : "RECOUNT";
    const badge = statusBadge(marks[item.itemId] || stored, item.reasonCode);
    const variance = item.actual == null ? null : item.actual - item.expected;
    return (
      <article key={item.itemId} className="space-y-2 rounded-xl border bg-white p-3 text-sm">
        <div className="flex items-center gap-2">
          {item.imageUrl ? <img src={item.imageUrl} alt="" className="h-11 w-11 rounded-lg object-cover" /> : <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-amber-100 text-xs font-semibold text-amber-900">{item.code.slice(0, 2)}</span>}
          <p className="min-w-0 flex-1"><strong>{item.code}</strong> · {item.name}</p>
        </div>
        {blind ? null : item.mode === "FULL_BOX_PAR_CHECK" ? (
          <p>เปิดเช้า {item.opening} กล่องเต็ม • ปิดร้านเหลือ {qty[item.itemId] || item.actual || 0} กล่องเต็ม</p>
        ) : (
          <p>เปิดเช้า {item.opening} + เบิกเติม {item.restock} - ขาย POS {item.sold} - ตัดเสีย {item.waste} = ควรเหลือ {item.expected}</p>
        )}
        {blind ? null : !board?.posFinalized && item.mode === "PIECE_RECONCILE" ? <p className="rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-700">⏳ รอหักยอดขาย POS กะบ่าย</p> : null}
        {blind ? null : board?.posFinalized && item.mode === "PIECE_RECONCILE" && variance != null && variance !== 0 ? (
          <p className={`rounded-md px-2 py-1 text-xs font-semibold ${variance < 0 ? "bg-red-100 text-red-800" : "bg-orange-100 text-orange-900"}`}>{variance < 0 ? `ขาด ${variance} ชิ้น` : `เกิน +${variance} ชิ้น`}{item.recountAttempts > 0 ? ` · นับทวน ${item.recountAttempts} ครั้ง` : ""}{item.reasonCode ? ` · ${REASONS.find((reason) => reason.code === item.reasonCode)?.label}` : ""}</p>
        ) : null}
        {blind ? null : item.mode === "FULL_BOX_PAR_CHECK" && (qty[item.itemId] !== "" && qty[item.itemId] != null ? Number(qty[item.itemId]) : item.actual) === 0 ? <p className="rounded-md bg-orange-100 px-2 py-1 text-xs font-semibold text-orange-950">⚠️ เหลือ 0 กล่องเต็ม — เตรียมเบิกเติมพรุ่งนี้เช้า</p> : null}
        <label className="block text-xs">{item.mode === "FULL_BOX_PAR_CHECK" ? "จำนวนกล่องเต็มในตู้หน้า (ยังไม่แกะ)" : "ยอดนับจริงหน้าตู้"}
          <span className="mt-1 flex items-center gap-2">
            <input className="h-10 w-24 rounded-md border px-2" type="number" min={0} value={qty[item.itemId] ?? ""} onChange={(event) => remember(item.itemId, event.target.value)} />
            <span>{item.unitLabel}</span>
          </span>
        </label>
        {badge ? <p className={`rounded-md px-2 py-1 text-xs ${badge.className}`}>{badge.text}</p> : null}
        {reasonFor === item.itemId ? (
          <div className="space-y-2 rounded-lg bg-orange-50 p-2">
            <p className="text-xs font-semibold text-orange-950">นับทวนแล้วยืนยันค่าเดิม — เลือกสาเหตุ</p>
            <div className="flex flex-wrap gap-1">
              {REASONS.map((reason) => <button key={reason.code} type="button" className="rounded-full border bg-white px-2 py-1 text-xs" onClick={() => void saveOne(item, reason.code)}>{reason.label}</button>)}
            </div>
            <input className="h-10 w-full rounded-md border px-2 text-xs" placeholder="หมายเหตุเสริม" value={note} onChange={(event) => setNote(event.target.value)} />
          </div>
        ) : null}
        <button type="button" className="rounded-md border px-3 py-1" disabled={busy === item.itemId} onClick={() => void saveOne(item)}>{busy === item.itemId ? "กำลังบันทึก..." : "💾 บันทึก"}</button>
      </article>
    );
  }

  if (blind) {
    return (
      <section className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {groups.map((group, index) => {
            const saved = group.items.filter((item) => item.actual != null).length;
            return <button key={group.code} type="button" className={`rounded-full px-3 py-1 text-sm ${tab === index ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setTab(index)}>{group.title} ({saved}/{group.items.length})</button>;
          })}
        </div>
        {(active?.items ?? []).map(card)}
        <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" disabled={busy === "group"} onClick={() => void saveGroup(active?.items ?? [])}>{busy === "group" ? "กำลังบันทึก..." : "💾 บันทึกทั้งตู้"}</button>
      </section>
    );
  }

  return (
    <section className="space-y-3">
      <h3 className="font-semibold">โซนหน้าร้าน — นับทุกคืน</h3>
      {groups.map((group) => {
        const saved = group.items.filter((item) => item.actual != null).length;
        const shown = open[group.code] !== false;
        return (
          <div key={group.code} className="rounded-xl border">
            <button type="button" className="flex w-full items-center justify-between px-3 py-2 text-left font-semibold" onClick={() => setOpen((current) => ({ ...current, [group.code]: !shown }))}>{group.title} ({saved}/{group.items.length})</button>
            {shown ? <div className="space-y-2 border-t p-3">{group.items.map(card)}<button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" disabled={busy === "group"} onClick={() => void saveGroup(group.items)}>💾 บันทึกทั้งตู้</button></div> : null}
          </div>
        );
      })}
    </section>
  );
}
