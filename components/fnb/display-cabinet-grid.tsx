"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { UnifiedCountRow } from "@/components/fnb/unified-count-row";
import { listOvernightCarryAction } from "@/lib/actions/fnb-closing-showcase";
import { replenishZoneAction, saveDisplaySectionCountsAction } from "@/lib/actions/fnb-store-day";
import { confirmStageSectionAction } from "@/lib/actions/fnb-stage";
import { postFnbInstantSave } from "@/lib/fnb/instant-client";
import { hhmm, UnsavedDraftBar } from "@/components/fnb/section-confirm-card";
import { crewAssist, useLiveBranch } from "@/components/fnb/shift-crew-bar";
import { formatFnbDateYYMMDD } from "@/lib/fnb/date-format";
import { addDays, bangkokHour } from "@/lib/fnb/stage-progress";
import { formatFnbQty } from "@/lib/utils/fnb-format";
import { compareDisplayFamily, resolveDisplayFamily } from "@/lib/fnb/display-order";
import { FNB_DISPLAY_SUB_GROUPS, type FnbDisplayLot, type FnbLiveZoneStock, type FnbStageConfirmation, type FnbZoneCountLine } from "@/types/fnb";

const BAKERY_GROUPS = new Set(["CROISSANT", "PUFF_PIE", "CAKE_MOUSSE", "HANJUKU"]);

function groupOf(line: FnbZoneCountLine): string {
  return resolveDisplayFamily({ category: line.category, subGroup: line.displaySubGroup, shortCode: line.shortCode });
}

const NIGHT_REASONS = ["กะเมื่อคืนนับคลาดเคลื่อน", "หยิบเติมหลังนับปิดร้าน", "พบของชำรุด/แตกหัก", "อื่นๆ"];

function isScoopIce(line: FnbZoneCountLine): boolean {
  return line.category === "ICE_CREAM" && line.shortCode !== "CONE" && line.shortCode !== "IC";
}

function rowHint(line: FnbZoneCountLine): string {
  if (isScoopIce(line)) return "";
  if (line.category === "CONE" || line.shortCode === "CONE" || line.nameTh.includes("โคน")) return "🍦 นับจำนวนโคนดีที่พร้อมขายเป็นรายโคน";
  return "";
}

function rowUnit(line: FnbZoneCountLine): string {
  if (line.category === "ICE_CREAM" && line.shortCode !== "CONE") return "กล่อง";
  return line.countUom || "ชิ้น";
}

function isBakeryIce(line: FnbZoneCountLine): boolean {
  return line.category === "BAKERY_FROZEN" || line.category === "ICE_CREAM" || line.category === "CONE" || groupOf(line) === "ICECREAM_CONE" || BAKERY_GROUPS.has(groupOf(line));
}

function isMerch(line: FnbZoneCountLine): boolean {
  return line.category === "MERCHANDISE" || groupOf(line) === "MERCH_DISPLAY";
}

type CountItem = { key: string; name: string; qty: number; uom: string; carry?: string };

function carryLabel(nightQty: number, morningQty: number, uom: string): string {
  const unit = (uom || "ชิ้น").trim() || "ชิ้น";
  return `(เมื่อคืนปิดร้านนับได้ ${nightQty} -> เช้านี้ ${morningQty}) · ${morningQty} ${unit}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

function payloadItems(row: FnbStageConfirmation | null, catalog: FnbZoneCountLine[]): CountItem[] {
  const raw = Array.isArray(row?.payload.items) ? row.payload.items : Array.isArray(row?.payload.lines) ? row.payload.lines : [];
  return raw.flatMap((item) => {
    const rec = asRecord(item);
    if (!rec) return [];
    const key = String(rec.item_id ?? rec.itemId ?? rec.code ?? "");
    const known = catalog.find((line) => line.itemId === key || line.shortCode === key);
    const qty = Number(rec.counted_qty ?? rec.countedQty ?? rec.qty ?? 0);
    return [{
      key: key || known?.itemId || "",
      name: String(rec.name_th ?? rec.nameTh ?? rec.name ?? known?.nameTh ?? rec.code ?? "รายการ"),
      qty: Number.isFinite(qty) ? qty : 0,
      uom: String(rec.count_uom ?? rec.uom ?? rec.countUom ?? known?.countUom ?? "ชิ้น"),
    }];
  });
}

function stockItems(rows: FnbLiveZoneStock[], lines: FnbZoneCountLine[]): CountItem[] {
  const ids = new Set(lines.map((line) => line.itemId));
  return rows.filter((row) => row.countStage === "OPENING" && ids.has(row.itemId)).map((row) => {
    const known = lines.find((line) => line.itemId === row.itemId);
    return {
      key: row.itemId,
      name: row.nameTh || known?.nameTh || row.shortCode || "รายการ",
      qty: row.countedQty,
      uom: row.countUom || known?.countUom || "ชิ้น",
    };
  });
}

function LotBadges({ lots, today }: { lots: FnbDisplayLot[]; today: string }) {
  if (lots.length === 0) return <span className="text-xs text-slate-400">ยังไม่มีล็อตในตู้</span>;
  const due = lots.filter((lot) => lot.displayExpiryDate.slice(0, 10) <= today).reduce((sum, lot) => sum + lot.remainingQty, 0);
  return (
    <span className="flex flex-wrap items-center gap-1 text-xs">
      <span>ล็อตในตู้:</span>
      {lots.map((lot) => (
        <span key={lot.id} className={`rounded-full px-2 py-0.5 ${lot.displayExpiryDate.slice(0, 10) <= today ? "bg-red-100 text-red-800" : "bg-white"}`}>
          {lot.remainingQty} ชิ้น หมด {formatFnbDateYYMMDD(lot.displayExpiryDate)}
        </span>
      ))}
      {due > 0 ? <span className="font-semibold text-red-700">🚨 ครบกำหนดทิ้งวันนี้ {due} ชิ้น!</span> : null}
    </span>
  );
}

function CabinetRows(props: {
  lines: FnbZoneCountLine[];
  lots: FnbDisplayLot[];
  today: string;
  night: Record<string, number>;
  qty: Record<string, string>;
  subQty?: Record<string, string>;
  marks?: Record<string, string>;
  onQty: (itemId: string, value: string) => void;
  onSubQty?: (itemId: string, value: string) => void;
  bakery: boolean;
  evening: boolean;
  setEvening: (value: boolean) => void;
  onReplenish: (line: FnbZoneCountLine, qty: number) => void;
  reasons: Record<string, { reason: string; note: string }>;
  onReason: (itemId: string, reason: string, note?: string) => void;
  onFillZero: () => void;
}) {
  const groups = FNB_DISPLAY_SUB_GROUPS.filter((group) => props.lines.some((line) => groupOf(line) === group.code));
  const loose = props.lines.filter((line) => !groups.some((group) => group.code === groupOf(line)));
  const blocks = [
    ...groups.map((group) => ({ code: group.code, label: group.label, lines: props.lines.filter((line) => groupOf(line) === group.code) })),
    ...(loose.length ? [{ code: "OTHER", label: "รายการอื่น", lines: loose }] : []),
  ];
  return (
    <div className="space-y-3">
      <button type="button" className="rounded-full border px-2 py-1 text-xs" onClick={props.onFillZero}>⚡ เติม 0 รายการที่เมื่อคืนหมดตู้</button>
      {blocks.map((group) => (
        <div key={group.code}>
          <p className="text-xs font-semibold text-slate-500">{group.label}</p>
          {group.lines.slice().sort((left, right) => compareDisplayFamily({ family: groupOf(left), walk: left.displayWalkOrder, name: left.nameTh }, { family: groupOf(right), walk: right.displayWalkOrder, name: right.nameTh })).map((line) => {
            const life = line.shelfLifeDays || 4;
            const start = props.evening ? addDays(props.today, 1) : props.today;
            const expiry = addDays(start, life - 1);
            const unit = rowUnit(line);
            const nightQty = props.night[line.itemId];
            const typed = props.qty[line.itemId];
            const differs = nightQty != null && typed !== "" && typed != null && Number(typed) !== nightQty;
            const chosen = props.reasons[line.itemId];
            const scoop = isScoopIce(line);
            const openChoice = typed === "1" || typed === "0" ? typed : "";
            const subTyped = props.subQty?.[line.itemId] ?? "";
            return (
              <div key={line.itemId} className="mt-1 space-y-1 rounded-lg bg-slate-50 px-2 py-1.5">
                {scoop ? (
                  <div className="space-y-2">
                    <p className="text-sm font-semibold">{line.shortCode} {line.nameTh}</p>
                    <div className="space-y-1 rounded-md bg-emerald-50 p-2">
                      <p className="text-xs font-semibold text-emerald-950">ตู้หน้า (ถังเปิดตักอยู่ ไม่เกิน 1 กล่อง)</p>
                      <div className="grid grid-cols-2 gap-2">
                        <button type="button" className={`rounded-xl px-3 py-3 text-sm font-semibold ${openChoice === "1" ? "bg-emerald-600 text-white" : "bg-white ring-1 ring-emerald-200"}`} onClick={() => props.onQty(line.itemId, "1")}>1 กล่อง</button>
                        <button type="button" className={`rounded-xl px-3 py-3 text-sm font-semibold ${openChoice === "0" ? "bg-orange-600 text-white" : "bg-white ring-1 ring-orange-200"}`} onClick={() => props.onQty(line.itemId, "0")}>0 กล่อง</button>
                      </div>
                    </div>
                    <div className="space-y-1 rounded-md bg-sky-50 p-2">
                      <p className="text-xs font-semibold text-sky-950">ใต้เคาน์เตอร์ (กล่องสำรองยังไม่แกะ)</p>
                      <div className="flex items-center gap-2">
                        <button type="button" className="h-10 w-10 rounded-lg border bg-white" onClick={() => props.onSubQty?.(line.itemId, String(Math.max(0, Math.trunc(Number(subTyped) || 0) - 1)))}>-</button>
                        <input type="text" inputMode="numeric" className="h-10 w-16 rounded-lg border text-center text-base font-semibold" value={subTyped} onChange={(event) => props.onSubQty?.(line.itemId, event.target.value.replace(/[^\d]/g, ""))} />
                        <span className="text-sm font-semibold">กล่อง</span>
                        <button type="button" className="h-10 w-10 rounded-lg border bg-white" onClick={() => props.onSubQty?.(line.itemId, String(Math.max(0, Math.trunc(Number(subTyped) || 0) + 1)))}>+</button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <UnifiedCountRow name={line.nameTh} code={line.shortCode} unit={unit} hint={rowHint(line)} value={typed ?? ""} mark={props.marks?.[line.itemId] || ""} onChange={(value) => props.onQty(line.itemId, value)} />
                )}
                {nightQty != null ? <p className="text-[11px] text-slate-500">🌙 ปิดเมื่อคืน: {nightQty} {unit}</p> : null}
                {differs ? (
                  <div className="space-y-1 rounded-md bg-amber-50 px-2 py-1">
                    <p className="text-xs font-semibold text-orange-800">{carryLabel(nightQty, Number(typed), unit)}</p>
                    <div className="flex flex-wrap gap-1">
                      {NIGHT_REASONS.map((reason) => <button key={reason} type="button" className={`rounded-full border px-2 py-1 text-[11px] ${chosen?.reason === reason ? "bg-amber-700 text-white" : "bg-white"}`} onClick={() => props.onReason(line.itemId, reason)}>{reason}</button>)}
                    </div>
                    <input className="h-8 w-full rounded border px-2 text-xs" placeholder="หมายเหตุสั้นๆ" value={chosen?.note || ""} onChange={(event) => props.onReason(line.itemId, chosen?.reason || "อื่นๆ", event.target.value)} />
                  </div>
                ) : null}
                {props.bakery ? <LotBadges lots={props.lots.filter((lot) => lot.itemId === line.itemId)} today={props.today} /> : null}
                {props.bakery ? (
                  <button type="button" className="rounded-md border px-2 py-1 text-xs" onClick={() => {
                    const typed = window.prompt(`จำนวนที่เบิก ${line.nameTh} เข้าตู้`, "1");
                    const count = Math.trunc(Number(typed) || 0);
                    if (count > 0) props.onReplenish(line, count);
                  }}>➕ เบิกเติมเข้าตู้โชว์</button>
                ) : null}
                {props.bakery ? <span className="text-xs text-slate-500">สติ๊กเกอร์หมด {formatFnbDateYYMMDD(expiry)}</span> : null}
              </div>
            );
          })}
        </div>
      ))}
      {props.bakery ? (
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={props.evening} onChange={(event) => props.setEvening(event.target.checked)} />
          🌙 เติมช่วงเย็นเตรียมขายพรุ่งนี้ (นับพรุ่งนี้เป็นวันที่ 1)
        </label>
      ) : null}
    </div>
  );
}

function CountLockedCard(props: { sectionNo: number; row: FnbStageConfirmation; items: CountItem[]; groups?: { title: string; items: CountItem[] }[]; onRevise?: () => void }) {
  const [showZero, setShowZero] = useState(false);
  const positive = props.items.filter((item) => item.qty > 0);
  const zeros = props.items.filter((item) => item.qty <= 0);
  const blocks = props.groups ?? [{ title: "", items: positive }];
  return (
    <div className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-950">
      {positive.length > 0 ? (
        <>
          {blocks.map((block) => {
            const shown = block.items.filter((item) => item.qty > 0);
            if (!block.title && shown.length === 0) return null;
            return (
              <div key={block.title || "all"} className="mb-2">
                {block.title ? <p className="mb-1 font-semibold">{block.title}</p> : null}
                <div className="space-y-1">
                  {shown.map((item) => <p key={item.key} className="rounded-full bg-white px-2 py-1 font-semibold">{item.name}: {item.carry || formatFnbQty(item.qty, item.uom, false)}</p>)}
                </div>
              </div>
            );
          })}
          <p className={`mt-2 text-xs ${zeros.length > 0 ? "font-semibold text-orange-800" : ""}`}>{zeros.length === 0 ? `(มีของหน้าตู้ครบทั้ง ${props.items.length} รายการ)` : `(มีของหน้าตู้ ${positive.length}/${props.items.length} รายการ · หมดหน้าตู้ ${zeros.length} รายการ)`}</p>
        </>
      ) : props.items.length === 0 ? <p>ยังไม่บันทึกยอดนับ</p> : <p className="font-semibold text-orange-800">(มีของหน้าตู้ 0/{props.items.length} รายการ · หมดหน้าตู้ {zeros.length} รายการ)</p>}
      {zeros.length > 0 && positive.length > 0 ? (
        <button type="button" className="mt-2 rounded-full bg-orange-100 px-2 py-1 text-xs text-orange-900" onClick={() => setShowZero((value) => !value)}>ดูรายการที่หมดหน้าตู้ ({zeros.length} รายการ)</button>
      ) : null}
      {showZero ? <p className="mt-1 text-xs">{zeros.map((item) => item.name).join(", ")}</p> : null}
      <p className="mt-2">✅ บันทึกยืนยันหมวดที่ {props.sectionNo} แล้วโดย: {props.row.confirmedByName} · เวลา {hhmm(props.row.confirmedAt)}</p>
      {props.onRevise ? <button type="button" className="mt-2 font-semibold underline" onClick={props.onRevise}>✏️ แก้ไขพร้อมระบุเหตุผล</button> : null}
    </div>
  );
}

export function DisplayCabinetGrid(props: {
  lines: FnbZoneCountLine[];
  lots: FnbDisplayLot[];
  today: string;
  branch: string;
  workDate: string;
  actorSource: "desktop" | "liff";
  brand: string;
  frontCode: string;
  backCode: string;
  reopen?: string | null;
  onRevise?: (sectionKey: string) => void;
  onDone: (sectionKey?: string) => void;
  onlySection?: 4 | 5;
}) {
  const live = useLiveBranch();
  const dirty = useRef(new Set<string>());
  const [qty, setQty] = useState<Record<string, string>>({});
  const [subQty, setSubQty] = useState<Record<string, string>>({});
  const [night, setNight] = useState<Record<string, number>>({});
  const [evening, setEvening] = useState(bangkokHour() >= 17);
  const [busyKey, setBusyKey] = useState("");
  const confirms = (live.snapshot?.confirmations ?? []).filter((row) => row.stageCode === "OPENING");
  const sec4 = confirms.find((row) => row.sectionKey === "SEC_4_BAKERY_ICE") ?? null;
  const sec5 = confirms.find((row) => row.sectionKey === "SEC_5_MERCH") ?? null;
  const ice = props.lines.filter((line) => !isMerch(line) && (line.category === "ICE_CREAM" || line.category === "CONE" || groupOf(line) === "ICECREAM_CONE"));
  const bakery = props.lines.filter((line) => isBakeryIce(line) && !isMerch(line) && !ice.some((row) => row.itemId === line.itemId));
  const bakeryIce = [...bakery, ...ice];
  const merch = props.lines.filter((line) => isMerch(line));
  useEffect(() => {
    const saved = new Map<string, string>();
    for (const row of [sec4, sec5]) {
      for (const item of payloadItems(row, props.lines)) {
        if (item.key) saved.set(item.key, String(Math.round(item.qty)));
      }
    }
    const rows = (live.snapshot?.zoneStockCounts ?? []).filter((row) => row.countStage === "OPENING");
    if (rows.length === 0 && saved.size === 0) return;
    setQty((current) => {
      let changed = false;
      const next = { ...current };
      const apply = (itemId: string, shown: string) => {
        if (!itemId || dirty.current.has(itemId) || next[itemId] === shown) return;
        next[itemId] = shown;
        changed = true;
      };
      for (const row of rows) {
        if (props.frontCode && row.locationCode && row.locationCode !== props.frontCode) continue;
        apply(row.itemId, String(Math.round(row.countedQty)));
      }
      for (const [itemId, shown] of saved) apply(itemId, shown);
      return changed ? next : current;
    });
    setSubQty((current) => {
      let changed = false;
      const next = { ...current };
      for (const row of rows) {
        if (!props.frontCode || !row.locationCode || row.locationCode === props.frontCode) continue;
        if (dirty.current.has(`sub:${row.itemId}`) || next[row.itemId] === String(Math.round(row.countedQty))) continue;
        next[row.itemId] = String(Math.round(row.countedQty));
        changed = true;
      }
      return changed ? next : current;
    });
  }, [live.snapshot, sec4, sec5, props.lines, props.frontCode]);
  useEffect(() => {
    void listOvernightCarryAction(props.branch, props.workDate, props.actorSource, props.brand).then((listed) => {
      const next: Record<string, number> = {};
      for (const row of listed.data) next[row.itemId] = row.nightQty;
      setNight(next);
    });
  }, [props.branch, props.workDate, props.actorSource, props.brand]);
  const saveTimer = useRef<Record<string, number>>({});
  const [marks, setMarks] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, { reason: string; note: string }>>({});
  function onReason(itemId: string, reason: string, note?: string) {
    setReasons((current) => ({ ...current, [itemId]: { reason, note: note ?? current[itemId]?.note ?? "" } }));
  }
  function fillZero(lines: FnbZoneCountLine[]) {
    setQty((current) => {
      const next = { ...current };
      for (const line of lines) if (night[line.itemId] === 0) next[line.itemId] = "0";
      return next;
    });
  }
  function onQty(itemId: string, value: string) {
    dirty.current.add(itemId);
    setQty((current) => ({ ...current, [itemId]: value }));
    setMarks((current) => ({ ...current, [itemId]: "⏳" }));
    window.clearTimeout(saveTimer.current[itemId]);
    saveTimer.current[itemId] = window.setTimeout(() => {
      const line = props.lines.find((row) => row.itemId === itemId);
      const scoop = Boolean(line && isScoopIce(line));
      void postFnbInstantSave({
        action: "DISPLAY_ITEM_COUNT",
        branchCode: props.branch,
        workDate: props.workDate,
        stageCode: "OPENING",
        sectionKey: line && (line.category === "MERCHANDISE") ? "SEC_5_MERCH" : "SEC_4_BAKERY_ICE",
        itemId,
        locationCode: props.frontCode,
        countedQty: scoop ? (Number(value) >= 1 ? 1 : 0) : Math.trunc(Number(value) || 0),
      }).then((saved) => {
        setMarks((current) => ({ ...current, [itemId]: saved.ok ? "☁️ บันทึกแล้ว" : "⚠️ ยังไม่ขึ้นคลาวด์" }));
      });
    }, 700);
  }
  function onSubQty(itemId: string, value: string) {
    dirty.current.add(`sub:${itemId}`);
    setSubQty((current) => ({ ...current, [itemId]: value }));
  }
  async function replenish(line: FnbZoneCountLine, count: number) {
    if (!props.backCode || !props.frontCode) { toast.error("ยังไม่พบจุดคลังหลังร้านหรือตู้โชว์"); return; }
    const saved = await replenishZoneAction({
      branchCode: props.branch,
      workDate: props.workDate,
      fromLocationCode: props.backCode,
      toLocationCode: props.frontCode,
      itemId: line.itemId,
      qty: count,
      actorSource: props.actorSource,
      brandLock: props.brand,
      eveningForTomorrow: evening,
      notes: evening ? "เติมเย็นเตรียมขายพรุ่งนี้" : "เบิกเติมเข้าตู้โชว์",
    });
    if (saved.error || !saved.data.ok) toast.error(saved.error || "เบิกเติมไม่สำเร็จ");
    else toast.success(saved.data.expiryDate ? `ติดสติ๊กเกอร์หมดอายุ ${formatFnbDateYYMMDD(saved.data.expiryDate)}` : "เบิกเติมเข้าตู้โชว์แล้ว");
    props.onDone();
  }
  function counted(line: FnbZoneCountLine): number {
    const typed = qty[line.itemId];
    if (typed !== undefined && typed !== "") return Math.trunc(Number(typed) || 0);
    const remote = (live.snapshot?.zoneStockCounts ?? []).find((row) => row.itemId === line.itemId && row.countStage === "OPENING" && (!props.frontCode || row.locationCode === props.frontCode));
    const qtyNow = remote ? Math.round(remote.countedQty) : 0;
    return isScoopIce(line) ? (qtyNow >= 1 ? 1 : 0) : qtyNow;
  }
  async function saveSection(key: "SEC_4_BAKERY_ICE" | "SEC_5_MERCH", title: string, lines: FnbZoneCountLine[]) {
    if (lines.length === 0) {
      if (busyKey) return;
      setBusyKey(key);
      const saved = await confirmStageSectionAction({
        branchCode: props.branch,
        workDate: props.workDate,
        stageCode: "OPENING",
        sectionKey: key,
        sectionTitle: title,
        actorSource: props.actorSource,
        brandLock: props.brand,
        shiftSlot: "SHIFT_1",
        clientShiftSlot: live.shiftSlot,
        payload: { items: [], no_showcase_items: true },
        ...crewAssist(live),
      });
      setBusyKey("");
      if (saved.error || saved.data.ok !== true) { toast.error(saved.error || "ยืนยันหมวดไม่สำเร็จ"); return; }
      toast.success(key === "SEC_4_BAKERY_ICE" ? "บันทึกยืนยันหมวดที่ 4 แล้ว" : "บันทึกยืนยันหมวดที่ 5 แล้ว");
      void live.refresh();
      props.onDone(key);
      return;
    }
    if (!props.frontCode) { toast.error("ยังไม่พบจุดคลังหลังร้านหรือตู้โชว์"); return; }
    if (busyKey) return;
    for (const line of lines) {
      if (!isScoopIce(line)) continue;
      const front = qty[line.itemId];
      if (front !== "0" && front !== "1") { toast.error(`กรุณาเลือกถังเปิดตักในตู้หน้าของ ${line.shortCode} ${line.nameTh}`); return; }
      if (subQty[line.itemId] == null || subQty[line.itemId] === "") { toast.error(`กรุณากรอกกล่องสำรองใต้เคาน์เตอร์ของ ${line.shortCode} ${line.nameTh}`); return; }
    }
    setBusyKey(key);
    const rows = lines.map((line) => ({
      itemId: line.itemId,
      locationCode: props.frontCode,
      countedQty: counted(line),
      openingQty: line.openingQty,
      replenishedQty: line.replenishedQty,
      posSoldQty: line.posSoldQty,
      nameTh: line.nameTh,
      uom: line.countUom || "ชิ้น",
      category: line.category,
    }));
    const existing = key === "SEC_4_BAKERY_ICE" ? sec4 : sec5;
    const assist = crewAssist(live);
    const saved = await saveDisplaySectionCountsAction({
      branchCode: props.branch,
      workDate: props.workDate,
      stageCode: "OPENING",
      sectionKey: key,
      sectionTitle: title,
      items: rows.map((line) => {
        const source = lines.find((row) => row.itemId === line.itemId);
        const scoop = Boolean(source && isScoopIce(source));
        return { itemId: line.itemId, countedQty: scoop ? (line.countedQty >= 1 ? 1 : 0) : line.countedQty, subStockQty: scoop ? Math.max(0, Math.trunc(Number(subQty[line.itemId]) || 0)) : null };
      }),
      actorSource: props.actorSource,
      brandLock: props.brand,
      isEdit: Boolean(existing),
      editReason: assist.editReason || "",
      extraPayload: {
        overnight_variances: lines.flatMap((line) => {
          const nightQty = night[line.itemId];
          const morningQty = counted(line);
          if (nightQty == null || morningQty === nightQty) return [];
          const picked = reasons[line.itemId];
          return [{ itemId: line.itemId, code: line.shortCode, name: line.nameTh, nightQty, morningQty, reason: picked?.reason || "", note: picked?.note || "" }];
        }),
      },
    });
    setBusyKey("");
    if (saved.error || saved.data.ok !== true) { toast.error(saved.error || "บันทึกยอดนับไม่สำเร็จ"); return; }
    toast.success(key === "SEC_4_BAKERY_ICE" ? "บันทึกยืนยันหมวดที่ 4 แล้ว" : "บันทึกยืนยันหมวดที่ 5 แล้ว");
    lines.forEach((line) => dirty.current.delete(line.itemId));
    void live.refresh();
    props.onDone(key);
  }
  const stock = live.snapshot?.zoneStockCounts ?? [];
  function shownItems(row: FnbStageConfirmation | null, lines: FnbZoneCountLine[]): CountItem[] {
    const payload = payloadItems(row, lines);
    const remote = stockItems(stock, lines);
    if (!row) return remote;
    const merged = new Map<string, CountItem>();
    for (const item of remote) merged.set(item.key, item);
    for (const item of payload) merged.set(item.key || item.name, item);
    return (merged.size > 0 ? [...merged.values()] : payload).map((item) => {
      const prior = night[item.key];
      if (prior == null || Math.abs(prior - item.qty) < 0.001) return item;
      return { ...item, carry: carryLabel(prior, item.qty, item.uom) };
    });
  }
  function familyBlocks(items: CountItem[], lines: FnbZoneCountLine[]) {
    const titles = new Map<string, string>(FNB_DISPLAY_SUB_GROUPS.map((group) => [group.code, group.label]));
    const sorted = items.slice().sort((left, right) => {
      const a = lines.find((line) => line.itemId === left.key);
      const b = lines.find((line) => line.itemId === right.key);
      return compareDisplayFamily({ family: a ? groupOf(a) : "", walk: a?.displayWalkOrder || 0, name: left.name }, { family: b ? groupOf(b) : "", walk: b?.displayWalkOrder || 0, name: right.name });
    });
    const groups: { title: string; items: CountItem[] }[] = [];
    for (const item of sorted) {
      const line = lines.find((row) => row.itemId === item.key);
      const title = titles.get(line ? groupOf(line) : "") || "รายการอื่น";
      const block = groups.find((group) => group.title === title);
      if (block) block.items.push(item);
      else groups.push({ title, items: [item] });
    }
    return groups;
  }
  const sec4Items = shownItems(sec4, bakeryIce);
  const sec5Items = shownItems(sec5, merch);
  const show4 = props.onlySection !== 5;
  const show5 = props.onlySection !== 4;
  return (
    <div className="space-y-4">
      {show4 ? <article className="space-y-2 rounded-xl border p-3">
        {props.onlySection ? null : <h3 className="font-semibold">หมวดที่ 4: ตู้แช่เบเกอรี่และตู้ไอศกรีมหน้าร้าน</h3>}
        {sec4 && props.reopen !== "SEC_4_BAKERY_ICE" ? (
          <CountLockedCard sectionNo={4} row={sec4} items={sec4Items.length ? sec4Items : stockItems(stock, bakeryIce)} groups={familyBlocks(sec4Items.length ? sec4Items : stockItems(stock, bakeryIce), bakeryIce)} onRevise={props.onRevise ? () => props.onRevise?.("SEC_4_BAKERY_ICE") : undefined} />
        ) : (
          <>
            {bakeryIce.length === 0 ? <p className="text-sm text-slate-600">สาขานี้ไม่มีรายการสินค้าตู้โชว์ในหมวดนี้ — กดปุ่มด้านล่างเพื่อยืนยันผ่านหมวดนี้ได้ทันที</p> : <p className="text-[11px] leading-snug text-slate-500">💡 กรอกจำนวนที่นับได้จริงเช้านี้ · หากไม่ตรงกับยอดปิดร้านเมื่อคืน สามารถเลือกสาเหตุ/พิมพ์หมายเหตุสั้นๆ แล้วยืนยันผ่านได้เลย</p>}
            {bakeryIce.length === 0 ? null : <h4 className="font-semibold">🥐 ตู้แช่โชว์เบเกอรี่</h4>}
            {bakeryIce.length === 0 ? null : <CabinetRows lines={bakery} lots={props.lots} today={props.today} night={night} qty={qty} onQty={onQty} marks={marks} bakery evening={evening} setEvening={setEvening} onReplenish={(line, count) => void replenish(line, count)} reasons={reasons} onReason={onReason} onFillZero={() => fillZero(bakery)} />}
            {bakeryIce.length === 0 ? null : <h4 className="font-semibold">🍦 ตู้แช่แข็งไอศกรีม & โคน</h4>}
            {bakeryIce.length === 0 ? null : <CabinetRows lines={ice} lots={props.lots} today={props.today} night={night} qty={qty} subQty={subQty} onQty={onQty} onSubQty={onSubQty} marks={marks} bakery={false} evening={evening} setEvening={setEvening} onReplenish={() => undefined} reasons={reasons} onReason={onReason} onFillZero={() => fillZero(ice)} />}
            <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busyKey !== ""} onClick={() => void saveSection("SEC_4_BAKERY_ICE", "หมวดที่ 4: ตู้แช่เบเกอรี่และตู้ไอศกรีมหน้าร้าน", bakeryIce)}>{busyKey === "SEC_4_BAKERY_ICE" ? "กำลังบันทึก..." : "💾 บันทึกยืนยันหมวดที่ 4 (เบเกอรี่และไอศกรีม)"}</button>
            {bakeryIce.some((line) => dirty.current.has(line.itemId)) ? <UnsavedDraftBar sectionNo={4} /> : null}
          </>
        )}
      </article> : null}
      {show5 ? <article className="space-y-2 rounded-xl border p-3">
        {props.onlySection ? null : <h3 className="font-semibold">หมวดที่ 5: ชั้นโชว์ของพรีเมียมหน้าร้าน</h3>}
        {sec5 && props.reopen !== "SEC_5_MERCH" ? (
          <CountLockedCard sectionNo={5} row={sec5} items={sec5Items.length ? sec5Items : stockItems(stock, merch)} onRevise={props.onRevise ? () => props.onRevise?.("SEC_5_MERCH") : undefined} />
        ) : (
          <>
            {merch.length === 0 ? <p className="text-sm text-slate-600">สาขานี้ไม่มีรายการสินค้าตู้โชว์ในหมวดนี้ — กดปุ่มด้านล่างเพื่อยืนยันผ่านหมวดนี้ได้ทันที</p> : <p className="text-[11px] leading-snug text-slate-500">💡 กรอกจำนวนที่นับได้จริงเช้านี้ · หากไม่ตรงกับยอดปิดร้านเมื่อคืน สามารถเลือกสาเหตุ/พิมพ์หมายเหตุสั้นๆ แล้วยืนยันผ่านได้เลย</p>}
            {merch.length === 0 ? null : <CabinetRows lines={merch} lots={props.lots} today={props.today} night={night} qty={qty} onQty={onQty} marks={marks} bakery={false} evening={evening} setEvening={setEvening} onReplenish={() => undefined} reasons={reasons} onReason={onReason} onFillZero={() => fillZero(merch)} />}
            <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busyKey !== ""} onClick={() => void saveSection("SEC_5_MERCH", "หมวดที่ 5: ชั้นโชว์ของพรีเมียมหน้าร้าน", merch)}>{busyKey === "SEC_5_MERCH" ? "กำลังบันทึก..." : "💾 บันทึกยืนยันหมวดที่ 5 (ชั้นโชว์ของพรีเมียม)"}</button>
            {merch.some((line) => dirty.current.has(line.itemId)) ? <UnsavedDraftBar sectionNo={5} /> : null}
          </>
        )}
      </article> : null}
    </div>
  );
}
