"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { StoreMenuProposalModal } from "@/components/fnb/store-menu-proposal-modal";
import { UnifiedCountRow } from "@/components/fnb/unified-count-row";
import { listClosingShowcaseAction, saveClosingCabinetBatchAction, saveClosingShowcaseItemAction } from "@/lib/actions/fnb-closing-showcase";
import { getConeTempCupSubstitutionStatusAction, toggleConeTempCupSubstitutionAction } from "@/lib/actions/fnb-shortage";
import { confirmStageSectionAction } from "@/lib/actions/fnb-stage";
import { useLiveBranch } from "@/components/fnb/shift-crew-bar";
import { hhmm } from "@/components/fnb/section-confirm-card";
import { useSectionAuthor } from "@/components/fnb/section-author-picker";
import type { FnbClosingSaveStatus, FnbClosingShowcaseBoard, FnbClosingShowcaseGroup, FnbClosingShowcaseItem } from "@/types/fnb";

const REASONS = [
  { code: "FORGOT_MIDDAY_RESTOCK_LOG", label: "ลืมกดลงเบิกเติมตู้ระหว่างวัน" },
  { code: "FORGOT_WASTE_LOG", label: "ลืมแจ้งตัดของเสีย" },
  { code: "REMADE_OR_SAMPLE", label: "ทำผิด/ชิมเทสต์" },
  { code: "CONE_BROKEN", label: "🍦 โคนแตกหัก/บิ่นในหลอด" },
  { code: "UNEXPLAINED_SHRINKAGE", label: "คลาดเคลื่อนจริง รอตรวจสอบ" },
];

function dormantItem(item: FnbClosingShowcaseItem): boolean {
  return item.opening === 0 && item.restock === 0 && item.sold === 0 && item.waste === 0;
}

function draftKey(branch: string, date: string, itemId: string): string {
  return `fnb-close:${branch}:${date}:${itemId}`;
}

function subDraftKey(branch: string, date: string, itemId: string): string {
  return `fnb-close-sub:${branch}:${date}:${itemId}`;
}

function iceOpenTub(raw: string): "0" | "1" | "" {
  if (raw === "") return "";
  return Number(raw) >= 1 ? "1" : "0";
}

function statusBadge(status: FnbClosingSaveStatus | "", reason: string): { text: string; className: string } | null {
  if (status === "WAITING_POS") return { text: "💾 บันทึกยอดนับจริงแล้ว (รอหักยอดขาย POS กะบ่าย)", className: "bg-sky-100 text-sky-900" };
  if (status === "MATCHED") return { text: "✅ บันทึกแล้ว · ยอดเหลือในตู้สัมพันธ์ตรงกับยอดขายสลิป POS พอดี", className: "bg-emerald-100 text-emerald-900" };
  if (status === "NEED_REASON") return { text: "⚠️ ยอดนับไม่ตรงกับความเคลื่อนไหววันนี้ — กรุณาเลือกสาเหตุหรือพิมพ์หมายเหตุด้านล่าง", className: "bg-orange-100 text-orange-950" };
  if (status === "RECOUNT") return { text: "⚠️ ยอดที่นับได้ไม่ตรงกับความเคลื่อนไหววันนี้ กรุณาก้มตรวจนับในตู้ซ้ำอีกครั้ง", className: "bg-orange-100 text-orange-950" };
  if (status === "LOGGED") return { text: `บันทึกส่วนต่างแล้ว${reason ? ` · ${REASONS.find((item) => item.code === reason)?.label || reason}` : ""}`, className: "bg-amber-100 text-amber-950" };
  if (status === "BOX_SAVED") return { text: "💾 บันทึกจำนวนกล่องเต็มแล้ว", className: "bg-sky-100 text-sky-900" };
  return null;
}

export function ClosingShowcaseDesk(props: { branch: string; workDate: string; actorSource: "desktop" | "liff"; brandLock: string; onConfirmed?: () => void }) {
  const blind = props.actorSource === "liff";
  const live = useLiveBranch();
  const author = useSectionAuthor();
  const [board, setBoard] = useState<FnbClosingShowcaseBoard | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [qty, setQty] = useState<Record<string, string>>({});
  const [subQty, setSubQty] = useState<Record<string, string>>({});
  const [marks, setMarks] = useState<Record<string, FnbClosingSaveStatus | "">>({});
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [removeItem, setRemoveItem] = useState<FnbClosingShowcaseItem | null>(null);
  const [openReasons, setOpenReasons] = useState<Record<string, boolean>>({});
  const [confirmingGroup, setConfirmingGroup] = useState<Record<string, boolean>>({});
  const [dormantOpen, setDormantOpen] = useState<Record<string, boolean>>({});
  const cardRefs = useRef<Record<string, HTMLElement | null>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [pickedReasons, setPickedReasons] = useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  const [revising, setRevising] = useState(false);
  const [reviseReason, setReviseReason] = useState("");
  const [coneSub, setConeSub] = useState({ active: false, sinceDate: "", note: "" });
  const [coneBusy, setConeBusy] = useState(false);
  const [askRevise, setAskRevise] = useState(false);
  const timers = useRef<Record<string, number>>({});
  const editingIds = useRef<Set<string>>(new Set());

  function load() {
    void listClosingShowcaseAction(props.branch, props.workDate, props.actorSource, props.brandLock).then((listed) => {
      setBoard(listed.data);
      if (listed.error) toast.error(listed.error);
      setQty((current) => {
        const next = { ...current };
        for (const group of listed.data.groups) {
          for (const item of group.items) {
            if (editingIds.current.has(item.itemId)) continue;
            if (next[item.itemId] != null && next[item.itemId] !== "") continue;
            const draft = window.localStorage.getItem(draftKey(props.branch, props.workDate, item.itemId));
            if (item.actual != null) next[item.itemId] = item.mode === "FULL_BOX_PAR_CHECK" ? (item.actual >= 1 ? "1" : "0") : String(item.actual);
            else if (draft) next[item.itemId] = item.mode === "FULL_BOX_PAR_CHECK" ? (iceOpenTub(draft) || draft) : draft;
          }
        }
        return next;
      });
      setSubQty((current) => {
        const next = { ...current };
        for (const group of listed.data.groups) {
          for (const item of group.items) {
            if (item.mode !== "FULL_BOX_PAR_CHECK") continue;
            if (editingIds.current.has(item.itemId)) continue;
            if (next[item.itemId] != null && next[item.itemId] !== "") continue;
            const draft = window.localStorage.getItem(subDraftKey(props.branch, props.workDate, item.itemId));
            if (item.subStockActual != null) next[item.itemId] = String(Math.max(0, Math.trunc(item.subStockActual)));
            else if (draft) next[item.itemId] = draft;
          }
        }
        return next;
      });
      setPickedReasons((current) => {
        const next = { ...current };
        for (const group of listed.data.groups) for (const item of group.items) if (next[item.itemId] == null && item.reasonCode) next[item.itemId] = item.reasonCode;
        return next;
      });
      setNotes((current) => {
        const next = { ...current };
        for (const group of listed.data.groups) for (const item of group.items) if (next[item.itemId] == null && item.note) next[item.itemId] = item.note;
        return next;
      });
    });
  }

  const afternoonSubmitted = Boolean(live.snapshot?.closings.some((row) => row.shiftType === "AFTERNOON"));
  useEffect(() => { load(); }, [props.branch, props.workDate, props.actorSource, props.brandLock, afternoonSubmitted]);
  useEffect(() => {
    void getConeTempCupSubstitutionStatusAction(props.branch, props.workDate).then((loaded) => {
      if (loaded.data) setConeSub(loaded.data);
    });
  }, [props.branch, props.workDate]);

  const groups = board?.groups ?? [];

  async function saveOne(item: FnbClosingShowcaseItem, raw: string, reasonCode = "", noteText = notes[item.itemId] ?? item.note) {
    if (raw === "") return;
    setPending((current) => ({ ...current, [item.itemId]: true }));
    const saved = await saveClosingShowcaseItemAction({
      branchCode: props.branch,
      workDate: props.workDate,
      itemId: item.itemId,
      actualQty: item.mode === "FULL_BOX_PAR_CHECK" ? (Number(raw) >= 1 ? 1 : 0) : Number(raw),
      actorSource: props.actorSource,
      brandLock: props.brandLock,
      clientShiftSlot: live.shiftSlot,
      reasonCode,
      note: noteText,
      subStockQty: item.mode === "FULL_BOX_PAR_CHECK" ? Math.max(0, Math.trunc(Number(subQty[item.itemId]) || 0)) : null,
    });
    setPending((current) => ({ ...current, [item.itemId]: false }));
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกยอดนับไม่สำเร็จ"); return saved; }
    setMarks((current) => ({ ...current, [item.itemId]: saved.data.status }));
    if (saved.data.status === "NEED_REASON") setOpenReasons((current) => ({ ...current, [item.itemId]: true }));
    if (saved.data.status === "LOGGED" || saved.data.status === "BOX_SAVED") {
      setOpenReasons((current) => ({ ...current, [item.itemId]: false }));
      setPickedReasons((current) => ({ ...current, [item.itemId]: reasonCode || item.reasonCode }));
      setBoard((current) => current ? {
        ...current,
        groups: current.groups.map((group) => ({
          ...group,
          items: group.items.map((row) => row.itemId === item.itemId ? { ...row, actual: item.mode === "FULL_BOX_PAR_CHECK" ? (Number(raw) >= 1 ? 1 : 0) : Number(raw), subStockActual: item.mode === "FULL_BOX_PAR_CHECK" ? Math.max(0, Math.trunc(Number(subQty[item.itemId]) || 0)) : row.subStockActual, reasonCode: reasonCode || row.reasonCode, note: noteText } : row),
        })),
      } : current);
    }
    if (saved.data.status === "RECOUNT") toast.warning("ยอดที่นับได้ไม่ตรงกับความเคลื่อนไหววันนี้ กรุณาก้มตรวจนับในตู้ซ้ำอีกครั้ง");
    return saved;
  }

  function remember(item: FnbClosingShowcaseItem, value: string) {
    editingIds.current.add(item.itemId);
    setQty((current) => ({ ...current, [item.itemId]: value }));
    window.localStorage.setItem(draftKey(props.branch, props.workDate, item.itemId), value);
    setMarks((current) => ({ ...current, [item.itemId]: "" }));
    window.clearTimeout(timers.current[item.itemId]);
    if (openReasons[item.itemId] || marks[item.itemId] === "NEED_REASON") return;
    if (item.mode === "FULL_BOX_PAR_CHECK" && (subQty[item.itemId] == null || subQty[item.itemId] === "")) return;
    timers.current[item.itemId] = window.setTimeout(() => {
      delete timers.current[item.itemId];
      void saveOne(item, value).finally(() => {
        if (timers.current[item.itemId] == null) editingIds.current.delete(item.itemId);
      });
    }, 700);
  }

  function rememberSub(item: FnbClosingShowcaseItem, value: string) {
    editingIds.current.add(item.itemId);
    setSubQty((current) => ({ ...current, [item.itemId]: value }));
    window.localStorage.setItem(subDraftKey(props.branch, props.workDate, item.itemId), value);
    setMarks((current) => ({ ...current, [item.itemId]: "" }));
    window.clearTimeout(timers.current[item.itemId]);
    const front = qty[item.itemId];
    if (front == null || front === "" || value === "") return;
    timers.current[item.itemId] = window.setTimeout(() => {
      delete timers.current[item.itemId];
      void saveOne(item, front).finally(() => {
        if (timers.current[item.itemId] == null) editingIds.current.delete(item.itemId);
      });
    }, 700);
  }

  async function confirmCabinet(group: FnbClosingShowcaseGroup) {
    const lines: { itemId: string; actualQty: number; reasonCode?: string; note?: string; subStockQty?: number | null }[] = [];
    for (const item of group.items) {
      const typed = qty[item.itemId];
      const raw = typed != null && typed !== "" ? typed : item.actual != null ? String(item.actual) : dormantItem(item) ? "0" : "";
      if (raw === "") {
        toast.error(`กรุณากรอกจำนวนของ ${item.code} ${item.name}`);
        if (dormantItem(item)) setDormantOpen((current) => ({ ...current, [group.code]: true }));
        window.setTimeout(() => cardRefs.current[item.itemId]?.scrollIntoView({ behavior: "smooth", block: "center" }), 40);
        return;
      }
      if (item.mode === "FULL_BOX_PAR_CHECK") {
        const subRaw = subQty[item.itemId] != null && subQty[item.itemId] !== "" ? subQty[item.itemId] : item.subStockActual != null ? String(item.subStockActual) : dormantItem(item) ? "0" : "";
        if (subRaw === "") {
          toast.error(`กรุณากรอกกล่องสำรองใต้เคาน์เตอร์ของ ${item.code} ${item.name}`);
          if (dormantItem(item)) setDormantOpen((current) => ({ ...current, [group.code]: true }));
          window.setTimeout(() => cardRefs.current[item.itemId]?.scrollIntoView({ behavior: "smooth", block: "center" }), 40);
          return;
        }
        lines.push({ itemId: item.itemId, actualQty: Number(raw) >= 1 ? 1 : 0, reasonCode: pickedReasons[item.itemId] || item.reasonCode, note: notes[item.itemId] ?? item.note, subStockQty: Math.max(0, Math.trunc(Number(subRaw) || 0)) });
        continue;
      }
      lines.push({ itemId: item.itemId, actualQty: Number(raw), reasonCode: pickedReasons[item.itemId] || item.reasonCode, note: notes[item.itemId] ?? item.note });
    }
    setConfirmingGroup((current) => ({ ...current, [group.code]: true }));
    const saved = await saveClosingCabinetBatchAction({ branchCode: props.branch, workDate: props.workDate, cabinetCode: group.code, actorSource: props.actorSource, brandLock: props.brandLock, clientShiftSlot: live.shiftSlot, lines });
    setConfirmingGroup((current) => ({ ...current, [group.code]: false }));
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกยอดนับทั้งตู้ไม่สำเร็จ"); return; }
    setMarks((current) => ({ ...current, ...saved.data.statuses }));
    setBoard((current) => current ? { ...current, posFinalized: saved.data.posFinalized, groups: current.groups.map((row) => row.code === group.code ? { ...row, items: row.items.map((item) => { const line = lines.find((entry) => entry.itemId === item.itemId); return line ? { ...item, actual: line.actualQty, subStockActual: line.subStockQty ?? item.subStockActual, reasonCode: line.reasonCode || item.reasonCode, note: line.note || item.note } : item; }) } : row) } : current);
    if (saved.data.blockedItemIds.length > 0) {
      setOpenReasons((current) => ({ ...current, ...Object.fromEntries(saved.data.blockedItemIds.map((itemId) => [itemId, true])) }));
      const first = group.items.find((item) => saved.data.blockedItemIds.includes(item.itemId));
      if (first && dormantItem(first)) setDormantOpen((current) => ({ ...current, [group.code]: true }));
      toast.warning(first ? `กรุณาเลือกสาเหตุหรือพิมพ์หมายเหตุของ ${first.code} ${first.name}` : "มีรายการที่ต้องเลือกสาเหตุหรือพิมพ์หมายเหตุก่อนยืนยันตู้");
      window.setTimeout(() => { if (first) cardRefs.current[first.itemId]?.scrollIntoView({ behavior: "smooth", block: "center" }); }, 40);
      return;
    }
    const next = { ...confirmed, [group.code]: true };
    setConfirmed(next);
    toast.success(`ยืนยันยอดนับ ${group.title} แล้ว`);
    if (groups.every((row) => next[row.code])) {
      const confirmedSection = await confirmStageSectionAction({
        branchCode: props.branch,
        workDate: props.workDate,
        stageCode: "CLOSING",
        sectionKey: "CLOSE_3_SHOWCASE",
        sectionTitle: "หมวดที่ 3 ปิดร้าน: ตรวจนับสินค้าตู้หน้าร้าน",
        actorSource: props.actorSource,
        brandLock: props.brandLock,
        clientShiftSlot: live.shiftSlot,
        enteredByName: author.name,
        isEdit: revising,
        editReason: revising ? reviseReason : "",
      });
      if (confirmedSection.error) toast.error(confirmedSection.error);
      else { toast.success("ยืนยันหมวดตรวจนับตู้หน้าร้านครบ 3 ตู้แล้ว"); props.onConfirmed?.(); }
    }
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
              : "NEED_REASON";
    const chosenReason = pickedReasons[item.itemId] || item.reasonCode;
    const chosenNote = notes[item.itemId] ?? item.note;
    const reasonLabel = REASONS.find((reason) => reason.code === chosenReason)?.label || chosenReason;
    const explained = REASONS.some((reason) => reason.code === chosenReason) || Boolean((notes[item.itemId] ?? item.note ?? "").trim());
    const logged = (marks[item.itemId] || stored) === "LOGGED" && openReasons[item.itemId] !== true && explained;
    const needReasonBox = openReasons[item.itemId] === true || (marks[item.itemId] || stored) === "NEED_REASON";
    const badge = statusBadge(marks[item.itemId] || stored, chosenReason);
    const variance = item.actual == null ? null : item.actual - item.expected;
    const typed = qty[item.itemId] !== "" && qty[item.itemId] != null ? Number(qty[item.itemId]) : item.actual;
    const mark = pending[item.itemId] ? "⏳" : badge ? "☁️ บันทึกแล้ว" : "";
    const openChoice = iceOpenTub(qty[item.itemId] ?? (item.actual != null ? String(item.actual) : ""));
    const subTyped = subQty[item.itemId] ?? (item.subStockActual != null ? String(item.subStockActual) : "");
    return (
      <article key={item.itemId} ref={(node) => { cardRefs.current[item.itemId] = node; }} className="space-y-2 rounded-xl border bg-white p-3 text-sm">
        {item.mode === "FULL_BOX_PAR_CHECK" ? (
          <div className="space-y-3">
            <div className="flex items-start gap-2">
              {item.imageUrl ? <img src={item.imageUrl} alt="" className="h-14 w-14 rounded-lg object-cover" /> : <span className="flex h-14 w-14 items-center justify-center rounded-lg bg-slate-100 text-xl">🍨</span>}
              <div>
                <p className="font-semibold">{item.code} {item.name}</p>
                <p className="text-xs text-slate-500">{mark}</p>
              </div>
            </div>
            <div className="space-y-2 rounded-lg bg-emerald-50 p-2">
              <p className="text-xs font-semibold text-emerald-950">🍨 ตู้หน้า (ถังที่แกะเปิดตักขายอยู่ — ไม่เกิน 1 กล่อง)</p>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" className={`rounded-xl px-3 py-3 text-sm font-semibold ${openChoice === "1" ? "bg-emerald-600 text-white" : "bg-white ring-1 ring-emerald-200"}`} onClick={() => remember(item, "1")}>1 กล่อง (มีเปิดตักอยู่)</button>
                <button type="button" className={`rounded-xl px-3 py-3 text-sm font-semibold ${openChoice === "0" ? "bg-orange-600 text-white" : "bg-white ring-1 ring-orange-200"}`} onClick={() => remember(item, "0")}>0 (หมดเกลี้ยง)</button>
              </div>
              {!blind && item.frontOpenGrams != null ? <p className="text-[11px] text-slate-600">น้ำหนักคงเหลือในระบบ ~{Math.round(item.frontOpenGrams).toLocaleString("th-TH")} g / 6,000 g</p> : null}
            </div>
            <div className="space-y-2 rounded-lg bg-sky-50 p-2">
              <p className="text-xs font-semibold text-sky-950">🧊 ใต้เคาน์เตอร์ (สต็อกสำรองยังไม่แกะ — หน่วยนับกล่อง)</p>
              <p className="text-[11px] text-slate-600">เฉพาะกล่องที่ยังไม่แกะฝาในตู้แช่สำรองใต้เคาน์เตอร์</p>
              <div className="flex items-center gap-2">
                <button type="button" className="h-11 w-11 rounded-lg border bg-white text-lg" onClick={() => rememberSub(item, String(Math.max(0, Math.trunc(Number(subTyped) || 0) - 1)))}>-</button>
                <input type="text" inputMode="numeric" className="h-11 w-20 rounded-lg border text-center text-base font-semibold tabular-nums" value={subTyped} onChange={(event) => rememberSub(item, event.target.value.replace(/[^\d]/g, ""))} />
                <span className="text-sm font-semibold">กล่อง</span>
                <button type="button" className="h-11 w-11 rounded-lg border bg-white text-lg" onClick={() => rememberSub(item, String(Math.max(0, Math.trunc(Number(subTyped) || 0) + 1)))}>+</button>
              </div>
              {!blind && item.subStockExpected != null ? <p className="text-[11px] text-slate-600">ระบบคาดไว้ {item.subStockExpected} กล่อง</p> : null}
            </div>
          </div>
        ) : (
          <>
            <p className="text-xs font-semibold text-slate-700">จำนวนที่เหลือจริงในตู้</p>
            <UnifiedCountRow name={item.name} code={item.code} imageUrl={item.imageUrl} unit={item.unitLabel} hint={item.code === "CONE" || item.name.includes("โคน") ? "🍦 นับจำนวนโคนดีที่พร้อมขายเป็นรายโคน" : undefined} value={qty[item.itemId] ?? ""} mark={mark} onChange={(value) => remember(item, value)} />
            {item.code === "IC" || item.code === "CONE" || item.name.includes("โคนกรอบ") ? (
              <div className="space-y-2">
                {coneSub.active ? (
                  <>
                    <p className="rounded-md bg-sky-100 px-2 py-2 text-xs font-semibold text-sky-950">🍨 เปิดโหมดตักใส่แก้วสำรองชั่วคราวอยู่ — ระบบตัดเฉพาะเนื้อไอศกรีม งดหักสต็อกโคนจนกว่าโคนใหม่จะเข้าคลัง</p>
                    <button type="button" className="w-full rounded-md bg-emerald-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-60" disabled={coneBusy} onClick={() => {
                      setConeBusy(true);
                      void toggleConeTempCupSubstitutionAction({ branchCode: props.branch, brandCode: props.brandLock, workDate: props.workDate, active: false, actorSource: props.actorSource }).then((saved) => {
                        setConeBusy(false);
                        if (saved.error || !saved.data.ok) toast.error(saved.error || "ปิดโหมดแก้วสำรองไม่สำเร็จ");
                        else { setConeSub({ active: false, sinceDate: "", note: "" }); toast.success("กลับมาตัดสต็อกโคนตามปกติแล้ว"); }
                      });
                    }}>[ ✅ มีโคนเข้าคลังแล้ว · กลับมาตัดโคนปกติ ]</button>
                  </>
                ) : (
                  <button type="button" className="w-full rounded-md bg-sky-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-60" disabled={coneBusy} onClick={() => {
                    setConeBusy(true);
                    void toggleConeTempCupSubstitutionAction({ branchCode: props.branch, brandCode: props.brandLock, workDate: props.workDate, active: true, actorSource: props.actorSource }).then((saved) => {
                      setConeBusy(false);
                      if (saved.error || !saved.data.ok) toast.error(saved.error || "เปิดโหมดแก้วสำรองไม่สำเร็จ");
                      else { setConeSub({ active: true, sinceDate: props.workDate, note: "" }); toast.success("เปิดโหมดตักใส่แก้วสำรองชั่วคราวแล้ว"); }
                    });
                  }}>🍨 โคนหมดคลัง · ขายใส่แก้วสำรองชั่วคราว</button>
                )}
              </div>
            ) : null}
          </>
        )}
        <button type="button" className="rounded-md border border-red-200 px-2 py-1 text-xs font-semibold text-red-800" onClick={() => setRemoveItem(item)}>🚫 แจ้งไม่มีสินค้านี้ / เลิกขาย</button>
        {blind ? null : item.mode === "FULL_BOX_PAR_CHECK" ? (
          <p>ตู้หน้าเปิดตัก {openChoice || typed || 0} · สำรองใต้เคาน์เตอร์ {subTyped || 0} กล่อง</p>
        ) : (
          <p>เปิดเช้า {item.opening} + เบิกเติม {item.restock} - ขาย POS {item.sold} - ตัดเสีย {item.waste} = ควรเหลือ {item.expected}</p>
        )}
        {blind ? null : !board?.posFinalized && item.mode === "PIECE_RECONCILE" ? <p className="rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-700">⏳ รอหักยอดขาย POS กะบ่าย</p> : null}
        {blind ? null : board?.posFinalized && item.mode === "PIECE_RECONCILE" && variance != null && variance !== 0 ? (
          <p className={`rounded-md px-2 py-1 text-xs font-semibold ${variance < 0 ? "bg-red-100 text-red-800" : "bg-orange-100 text-orange-900"}`}>{variance < 0 ? `ขาด ${variance} ชิ้น` : `เกิน +${variance} ชิ้น`}{item.recountAttempts > 0 ? ` · นับทวน ${item.recountAttempts} ครั้ง` : ""}{item.reasonCode ? ` · ${REASONS.find((reason) => reason.code === item.reasonCode)?.label}` : ""}</p>
        ) : null}
        {logged ? (
          <p className="flex flex-wrap items-center gap-2 rounded-md bg-amber-100 px-2 py-1 text-xs text-amber-950">✅ ยืนยันยอดนับ {qty[item.itemId] || item.actual} {item.unitLabel} แล้ว · สาเหตุ: {reasonLabel}{chosenNote ? ` (${chosenNote})` : ""} <button type="button" className="underline" onClick={() => setOpenReasons((current) => ({ ...current, [item.itemId]: true }))}>[แก้ไขสาเหตุ]</button></p>
        ) : null}
        {badge && !logged && (marks[item.itemId] === "RECOUNT" || marks[item.itemId] === "NEED_REASON" || stored === "NEED_REASON") ? <p className={`rounded-md px-2 py-1 text-xs ${badge.className}`}>{badge.text}</p> : null}
        {needReasonBox ? (
          <div className="space-y-2 rounded-lg bg-orange-50 p-2">
            <p className="text-xs font-semibold text-orange-950">ยอดไม่ตรงตั้งแต่รอบแรก — เลือกสาเหตุหรือพิมพ์หมายเหตุสั้นๆ แล้วยืนยันได้เลย</p>
            <button type="button" className="rounded-full border bg-white px-2 py-1 text-xs" onClick={() => setPickedReasons((current) => ({ ...current, [item.itemId]: "FORGOT_MIDDAY_RESTOCK_LOG" }))}>➕ บันทึกเบิกเติมย้อนหลัง</button>
            <div className="flex flex-wrap gap-1">
              {REASONS.map((reason) => {
                const picked = chosenReason === reason.code;
                return <button key={reason.code} type="button" className={picked ? "rounded-full border border-amber-700 bg-amber-600 px-2 py-1 text-xs font-semibold text-white ring-2 ring-amber-300" : "rounded-full border bg-white px-2 py-1 text-xs"} onClick={() => setPickedReasons((current) => ({ ...current, [item.itemId]: reason.code }))}>{reason.label}</button>;
              })}
            </div>
            <input className="h-10 w-full rounded-md border px-2 text-base" placeholder="หมายเหตุ เช่น ตรงหน้าร้าน" value={notes[item.itemId] ?? ""} onChange={(event) => setNotes((current) => ({ ...current, [item.itemId]: event.target.value }))} />
            <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-60" disabled={pending[item.itemId] === true || (!chosenReason && !(notes[item.itemId] || "").trim())} onClick={() => { void saveOne(item, qty[item.itemId] ?? "", chosenReason, notes[item.itemId] ?? ""); }}>✅ ยืนยันสาเหตุรายการนี้</button>
          </div>
        ) : null}
      </article>
    );
  }

  const savedRow = (live.snapshot?.confirmations ?? []).find((row) => row.stageCode === "CLOSING" && row.sectionKey === "CLOSE_3_SHOWCASE");
  const cabinetsDone = groups.length > 0 && groups.every((group) => confirmed[group.code]);
  const showSummary = (Boolean(savedRow) || cabinetsDone) && !revising;
  function summaryLabel(code: string): string {
    if (code === "BAKERY_SHOWCASE") return "🥐 เบเกอรี่";
    if (code === "ICE_CREAM_FREEZER") return "🍦 ไอศกรีม & โคน";
    return "🎁 ของพรีเมียม";
  }
  return (
    <section className="space-y-3">
      <h3 className="font-semibold">หมวดที่ 3 ปิดร้าน: ตรวจนับสินค้าตู้หน้าร้านประจำวัน</h3>
      {!board?.posFinalized ? <p className="rounded-md bg-sky-50 px-3 py-2 text-[11px] leading-snug text-sky-900">💡 แนะนำให้ส่งสลิปปิดยอดกะบ่าย (แท็บ 3) ก่อนนับหมวดนี้ เพื่อให้ระบบเทียบยอดขาย POS อัตโนมัติ (หรือบันทึกยอดนับจริงไว้ก่อนได้)</p> : null}
      {showSummary ? (
        <article className="space-y-3 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-950">
          <p className="font-semibold">📋 สรุปยอดนับตู้หน้าร้านปิดร้านที่บันทึกแล้ว (ยืนยันโดย {savedRow?.confirmedByName || author.name || "พนักงานกะ"}{savedRow?.confirmedAt ? ` · ${hhmm(savedRow.confirmedAt)}` : ""})</p>
          {groups.map((group) => (
            <div key={group.code}>
              <p className="font-semibold">{summaryLabel(group.code)}</p>
              <ul className="space-y-1">
                {group.items.filter((item) => item.actual != null || (qty[item.itemId] != null && qty[item.itemId] !== "")).map((item) => (
                  <li key={item.itemId} className="flex justify-between gap-2"><span>{item.code} {item.name}</span><span>{item.mode === "FULL_BOX_PAR_CHECK" ? `ตู้หน้าเปิดตัก ${qty[item.itemId] || item.actual || 0} · สำรองใต้เคาน์เตอร์ ${subQty[item.itemId] || item.subStockActual || 0} กล่อง` : `${qty[item.itemId] || item.actual} ${item.unitLabel}`}</span></li>
                ))}
              </ul>
            </div>
          ))}
          <button type="button" className="w-full rounded-md border border-emerald-700 px-3 py-2 font-semibold" onClick={() => setAskRevise(true)}>[ ✏️ แก้ไขยอดนับตู้หน้าร้าน ]</button>
          {askRevise ? (
            <div className="space-y-2">
              <label className="text-sm">เหตุผลการแก้ไข *
                <input className="mt-1 h-10 w-full rounded-md border px-2" value={reviseReason} placeholder="อย่างน้อย 4 ตัวอักษร" onChange={(event) => setReviseReason(event.target.value)} />
              </label>
              <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" onClick={() => { if (reviseReason.trim().length < 4) { toast.error("ระบุเหตุผลการแก้ไขอย่างน้อย 4 ตัวอักษร"); return; } setRevising(true); setAskRevise(false); }}>ยืนยันเหตุผลและเปิดแก้ไข</button>
            </div>
          ) : null}
        </article>
      ) : null}
      {board !== null && !showSummary && groups.every((g) => g.items.length === 0) ? (
        <article className="space-y-2 rounded-xl border p-3 text-sm">
          <p>สาขานี้ไม่มีสินค้าตู้โชว์หน้าร้านที่ต้องนับปิดร้าน</p>
          <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" onClick={() => {
            void confirmStageSectionAction({
              branchCode: props.branch,
              workDate: props.workDate,
              stageCode: "CLOSING",
              sectionKey: "CLOSE_3_SHOWCASE",
              sectionTitle: "หมวดที่ 3 ปิดร้าน: ตรวจนับสินค้าตู้หน้าร้าน",
              actorSource: props.actorSource,
              brandLock: props.brandLock,
              clientShiftSlot: live.shiftSlot,
              enteredByName: author.name,
            }).then((saved) => {
              if (saved.error || !saved.data.ok) toast.error(saved.error || "ยืนยันหมวดที่ 3 ไม่สำเร็จ");
              else { toast.success("ยืนยันหมวดที่ 3 แล้ว"); props.onConfirmed?.(); }
            });
          }}>✅ ยืนยันผ่านหมวดที่ 3</button>
        </article>
      ) : null}
      {showSummary ? null : groups.map((group) => {
        const saved = group.items.filter((item) => (qty[item.itemId] != null && qty[item.itemId] !== "") || item.actual != null).length;
        const shown = open[group.code] !== false;
        return (
          <div key={group.code} className="rounded-xl border">
            <button type="button" className="flex w-full items-center justify-between px-3 py-2 text-left font-semibold" onClick={() => setOpen((current) => ({ ...current, [group.code]: current[group.code] === false }))}>{group.title} ({saved}/{group.items.length})</button>
            {shown ? (
              <div className="space-y-2 border-t p-3">
                {group.items.filter((item) => !dormantItem(item)).map(card)}
                <details className="rounded-lg bg-slate-50 p-2 text-sm" open={dormantOpen[group.code] === true} onToggle={(event) => setDormantOpen((current) => ({ ...current, [group.code]: event.currentTarget.open }))}>
                  <summary className="cursor-pointer">📂 รายการที่ไม่มีของหน้าตู้ตลอดวันนี้ · ตั้งค่า 0 อัตโนมัติ — แตะเพื่อแก้ไขหากพบของจริง</summary>
                  <div className="mt-2 space-y-2">{group.items.filter(dormantItem).map(card)}</div>
                </details>
                <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={confirmingGroup[group.code] === true} onClick={() => void confirmCabinet(group)}>{confirmingGroup[group.code] ? "⏳ กำลังบันทึกยืนยันยอดนับ..." : confirmed[group.code] ? `ยืนยัน ${group.title} แล้ว` : `💾 บันทึกยืนยันยอดนับ ${group.title}`}</button>
              </div>
            ) : null}
          </div>
        );
      })}
      {removeItem ? <StoreMenuProposalModal brand={props.brandLock} branch={props.branch} preset={{ mode: "REMOVE_NONEXISTENT", itemId: removeItem.itemId, name: `${removeItem.code} ${removeItem.name}` }} onClose={() => setRemoveItem(null)} onSaved={() => { setRemoveItem(null); void listClosingShowcaseAction(props.branch, props.workDate, props.actorSource, props.brandLock).then((loaded) => { if (loaded.data) setBoard(loaded.data); }); }} /> : null}
    </section>
  );
}
