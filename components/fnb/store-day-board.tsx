"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { EodWasteBreakdown } from "@/components/fnb/eod-waste-breakdown";
import { LiveWatermarkCamera } from "@/components/fnb/live-watermark-camera";
import { postFnbInstantSave, readSectionDraft, writeSectionDraft } from "@/lib/fnb/instant-client";
import {
  getStoreDayBoardAction,
  listShowcaseMovesAction,
  saveDisplaySectionCountsAction,
  saveShowcaseRestockBatchAction,
  saveZoneCountsAction,
} from "@/lib/actions/fnb-store-day";
import { ShowcaseRestockList } from "@/components/fnb/showcase-restock-list";
import { issueCatchWeightProduceSliceAction } from "@/lib/actions/fnb-produce";
import { issueWipBatchAction, listWipBoardAction, voidMorningOpeningBatchesForReviseAction } from "@/lib/actions/fnb-wip";
import { ProduceSliceFields, ProduceSliceForm } from "@/components/fnb/produce-slice-form";
import { ClosingShowcaseDesk } from "@/components/fnb/closing-showcase-desk";
import { produceProfile } from "@/lib/utils/fnb-format";
import { FnbQtyInput } from "@/components/fnb/fnb-qty-input";
import { CashFloatConfirm } from "@/components/fnb/cash-float-confirm";
import { ZoneCountDesk } from "@/components/fnb/zone-count-desk";
import { WarehouseToBackroomButton } from "@/components/fnb/warehouse-to-backroom-modal";
import { CleaningSpots } from "@/components/fnb/cleaning-spots";
import { CoworkerBanner } from "@/components/fnb/coworker-banner";
import { DisplayCabinetGrid } from "@/components/fnb/display-cabinet-grid";
import { ShiftDrinkRemakeModal } from "@/components/fnb/shift-incident-block";
import { WriteOffBreakdownCard, WriteOffButton } from "@/components/fnb/write-off-panel";
import { confirmStageSectionAction, listStageConfirmationsAction, stampDailyWasteEditReasonAction } from "@/lib/actions/fnb-stage";
import { ChatornClosingOvernightBaseDesk, ChatornOpeningBaseCarryCard } from "@/components/fnb/chatorn-overnight-base-desk";
import { findSection, hhmm, LockedSectionCard, UnsavedDraftBar } from "@/components/fnb/section-confirm-card";
import { bangkokWeekday } from "@/lib/fnb/stage-progress";
import { crewAssist, useLiveBranch } from "@/components/fnb/shift-crew-bar";
import { useCrossShiftLocked } from "@/components/fnb/shift-write-lock";
import { SectionAuthorPicker } from "@/components/fnb/section-author-picker";
import { barItemLabel, barOpenItems, itemMatches, prepBaseLabel } from "@/lib/fnb/item-search";
import { EquipmentHeadsForm, EquipLockedSummary } from "@/components/fnb/equipment-heads-form";
import { FranchisePauseBanner, ShortageMenuBox, ShortagePicker } from "@/components/fnb/shortage-picker";
import { OpeningSauceCards, SauceZebraList, sauceDeskRows } from "@/components/fnb/opening-sauce-cards";
import { confirmSauceLotAction } from "@/lib/actions/fnb-opening-precision";
import type { FnbBrandCode, FnbSauceWatch, FnbShowcaseMove, FnbStageConfirmation, FnbStoreDayBoard, FnbZoneCountLine } from "@/types/fnb";

const field = "h-10 w-full rounded-md border border-slate-200 px-3 text-sm";

function foldOpen(collapsed: Record<number, boolean>, no: number, done: boolean, firstPending: number | null): boolean {
  if (collapsed[no] === true) return false;
  if (collapsed[no] === false) return true;
  if (done) return true;
  return no === firstPending;
}

function mergeStageRows(liveRows: FnbStageConfirmation[], localRows: FnbStageConfirmation[]): FnbStageConfirmation[] {
  const map = new Map<string, FnbStageConfirmation>();
  for (const row of localRows) map.set(row.sectionKey, row);
  for (const row of liveRows) {
    const prev = map.get(row.sectionKey);
    if (!prev || String(prev.confirmedAt) <= String(row.confirmedAt)) map.set(row.sectionKey, row);
  }
  return [...map.values()];
}

function SectionFold(props: { title: string; open: boolean; status: string; onToggle: () => void; children: ReactNode; anchorRef?: (node: HTMLElement | null) => void }) {
  const locked = useCrossShiftLocked();
  const shown = props.open || locked;
  return (
    <article ref={props.anchorRef} className="rounded-xl border border-slate-200 bg-white">
      <button type="button" data-nav="1" className="flex w-full items-center justify-between gap-3 px-3 py-3 text-left" onClick={props.onToggle}>
        <span className="font-semibold">{props.title}</span>
        <span className="shrink-0 text-xs font-medium">{props.open ? "พับย่อ ⌃" : props.status}</span>
      </button>
      {shown ? locked ? <fieldset disabled className="min-w-0 space-y-2 border-0 border-t px-3 py-3 [&_button:not([data-nav])]:hidden">{props.children}</fieldset> : <div className="space-y-2 border-t px-3 py-3">{props.children}</div> : null}
    </article>
  );
}

function sectionStatus(saved: { confirmedByName: string; confirmedAt: string } | null, partial?: { done: number; total: number }): string {
  if (saved) return `🟢 เสร็จแล้ว · ${saved.confirmedByName} · ${hhmm(saved.confirmedAt)} (แตะดู ⌄)`;
  if (partial && partial.total > 0 && partial.done > 0 && partial.done < partial.total) return `🟡 กำลังทำ (${partial.done}/${partial.total})`;
  return "⚪ แตะเพื่อเปิดทำ";
}

function useBoard(branch: string, workDate: string, actorSource: string, brandLock: string) {
  const [board, setBoard] = useState<FnbStoreDayBoard | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void getStoreDayBoardAction(branch, workDate, actorSource, brandLock).then((loaded) => {
      if (!active) return;
      setBoard(loaded.data);
      setError(loaded.error ?? "");
    });
    return () => { active = false; };
  }, [branch, workDate, actorSource, brandLock]);
  return { board, error, reload: () => void getStoreDayBoardAction(branch, workDate, actorSource, brandLock).then((loaded) => { setBoard(loaded.data); setError(loaded.error ?? ""); }) };
}

function prepLines(row: FnbStageConfirmation, activeCodes: Set<string>, names: Map<string, string>) {
  const bases = Array.isArray(row.payload.bases) ? row.payload.bases : [];
  const lines = bases.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const rec = item as Record<string, unknown>;
    const code = String(rec.code ?? "");
    const ml = Number(rec.ml) || 0;
    if (activeCodes.size > 0 && !activeCodes.has(code) && ml <= 0) return [];
    const name = names.get(code) || String(rec.name ?? code);
    if (rec.portion === "CARRY_OVER") return [{ code, name, badge: ml > 0 ? `ยกยอดพร้อมขาย ${ml} ml` : "มีของเดิม" }];
    if (rec.portion === "SKIP" || rec.portion === "SKIP_EXISTING") return [{ code, name, badge: "มีของเดิม" }];
    const pct = Math.round(Number(rec.portion) * 100);
    return [{ code, name, badge: `${pct}% · ${ml} ml` }];
  });
  const produce = Array.isArray(row.payload.produce) ? row.payload.produce : [];
  if (produce.length > 0) {
    for (const item of produce) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const pieces = Number(rec.pieces) || 0;
      if (pieces <= 0) continue;
      const netG = Number(rec.grams) > 0 ? Number(rec.grams) : Number(rec.usable) || 0;
      const modeTxt = rec.estimated === true ? "ค่าเฉลี่ย" : "ชั่งจริง";
      lines.push({ code: String(rec.code || "LEM"), name: String(rec.name || "เลมอนสด"), badge: netG > 0 ? `${pieces} ${String(rec.label || "ลูก")} · เนื้อ ${netG} g (${modeTxt})` : `${pieces} ${String(rec.label || "ลูก")}` });
    }
  } else {
    const lemons = Number(row.payload.lemons);
    if (Number.isFinite(lemons) && lemons > 0) lines.push({ code: "LEM", name: "เลมอนสด", badge: `${lemons} ลูก` });
  }
  return lines;
}

function PrepLineList(props: { lines: { code: string; name: string; badge: string }[] }) {
  return (
    <ul className="overflow-hidden rounded-lg border border-emerald-200">
      {props.lines.map((line) => (
        <li key={`${line.code}-${line.badge}`} className="flex items-center justify-between gap-2 px-2 py-1.5 odd:bg-white even:bg-emerald-50/60">
          <span><strong>{line.code}</strong> · {line.name}</span>
          <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold">{line.badge}</span>
        </li>
      ))}
    </ul>
  );
}

export function OpeningChecklist(props: { branch: string; workDate: string; actorSource: "desktop" | "liff"; brandLock: FnbBrandCode | null; staffName: string; cashFloat?: number }) {
  const brand = props.brandLock ?? "";
  const live = useLiveBranch();
  const { board, error, reload } = useBoard(props.branch, props.workDate, props.actorSource, brand);
  const [busy, start] = useTransition();
  const [bases, setBases] = useState<{ base_code: string; base_name_th?: string; yield_qty_ml: number; sort_order?: number; availability_mode?: string; shortage_pause_note?: string }[]>([]);
  const [fruits, setFruits] = useState<{ id: string; short_code: string; name_th: string; is_catch_weight_produce?: boolean; piece_uom_label?: string; avg_gross_grams_per_piece?: number; prep_yield_pct?: number }[]>([]);
  const [portion, setPortion] = useState<Record<string, string>>({});
  const [slices, setSlices] = useState<Record<string, { pieces: string; grams: string }>>({});
  const [basePhoto, setBasePhoto] = useState(() => {
    const draft = readSectionDraft(props.branch, props.workDate, "SEC_1_PREP");
    return draft.basePhoto || draft.photo || "";
  });
  const [producePhoto, setProducePhoto] = useState(() => readSectionDraft(props.branch, props.workDate, "SEC_1_PREP").producePhoto || "");
  const [missingBase, setMissingBase] = useState("");
  const [missingPhotoKind, setMissingPhotoKind] = useState<"base" | "produce" | null>(null);
  const [reopen, setReopen] = useState<string | null>(null);
  const [reviseKey, setReviseKey] = useState<string | null>(null);
  const [reviseReason, setReviseReason] = useState("");
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const baseCameraRef = useRef<HTMLDivElement | null>(null);
  const produceCameraRef = useRef<HTMLDivElement | null>(null);
  const prefilled = useRef(false);
  const [confirms, setConfirms] = useState<FnbStageConfirmation[]>([]);
  const [confirmTick, setConfirmTick] = useState(0);
  const [authorName, setAuthorName] = useState("");
  const [confirmLoaded, setConfirmLoaded] = useState(false);
  const [collapsedOpen, setCollapsedOpen] = useState<Record<number, boolean>>({});
  const sectionRefs = useRef<Record<number, HTMLElement | null>>({});
  useEffect(() => {
    void listStageConfirmationsAction(props.branch, props.workDate, "OPENING", props.actorSource, brand).then((loaded) => {
      setConfirms(loaded.data);
      setConfirmLoaded(true);
    });
  }, [props.branch, props.workDate, props.actorSource, brand, confirmTick]);
  function bump() { setConfirmTick((value) => value + 1); reload(); }
  useEffect(() => {
    void listWipBoardAction({ branch_code: props.branch, work_date: props.workDate, actor_source: props.actorSource, brand_lock: props.brandLock }).then((loaded) => {
      setBases(loaded.data?.bases ?? []);
      setFruits((loaded.data?.items ?? []).filter((item) => item.is_catch_weight_produce === true));
    });
  }, [props.branch, props.workDate, props.actorSource, props.brandLock]);
  const openingConfirms = live.snapshot ? live.snapshot.confirmations.filter((row) => row.stageCode === "OPENING") : confirms;
  const shownBases = live.snapshot?.prepBases.length ? live.snapshot.prepBases.map((base) => ({ base_code: base.baseCode, base_name_th: base.baseNameTh, yield_qty_ml: base.yieldQtyMl, sort_order: base.sortOrder, availability_mode: base.availabilityMode, shortage_note: base.shortageNote })) : bases.map((base) => ({ base_code: base.base_code, base_name_th: base.base_name_th, yield_qty_ml: base.yield_qty_ml, sort_order: base.sort_order, availability_mode: base.availability_mode || "AVAILABLE", shortage_note: base.shortage_pause_note || "" }));
  const prepSaved = findSection(openingConfirms, ["SEC_1_PREP"]);
  const equipSaved = findSection(openingConfirms, ["SEC_2_EQUIP", "SEC_2_EQUIPMENT"]);
  const sauceSaved = findSection(openingConfirms, ["SEC_3_SAUCE"]);
  const sec4Saved = findSection(openingConfirms, ["SEC_4_BAKERY_ICE"]);
  const sec5Saved = findSection(openingConfirms, ["SEC_5_MERCH"]);
  const cashSaved = findSection(openingConfirms, ["SEC_6_CASH_FLOAT"]);
  const cleanSaved = findSection(openingConfirms, ["SEC_7_CLEANING"]);
  const dueSpots = (board?.openingSpots ?? []).filter((spot) => spot.scheduleType !== "WEEKLY" || spot.weekdays.length === 0 || spot.weekdays.includes(bangkokWeekday(props.workDate)));
  const cleanDone = (live.snapshot?.cleaningSpotLogs ?? []).filter((row) => row.stageCode === "OPENING" && row.photoUrls.length > 0 && dueSpots.some((spot) => spot.id === row.spotId)).length;
  const headTotal = (board?.equipmentHeads ?? []).filter((head) => head.isActive).length;
  const headDone = (board?.calibration?.heads ?? []).length;
  function sectionDone(no: number): boolean {
    if (no === 1) return Boolean(prepSaved && reopen !== "SEC_1_PREP");
    if (no === 2) return Boolean(equipSaved && reopen !== "SEC_2_EQUIP");
    if (no === 3) return Boolean(sauceSaved && reopen !== "SEC_3_SAUCE");
    if (no === 4) return Boolean(sec4Saved && reopen !== "SEC_4_BAKERY_ICE");
    if (no === 5) return Boolean(sec5Saved && reopen !== "SEC_5_MERCH");
    if (no === 6) return Boolean(cashSaved);
    return Boolean(cleanSaved);
  }
  const hasSec4 = board ? (board.frontOpeningLines ?? []).some((row) => row.category !== "MERCHANDISE") : brand !== "CHATORN";
  const hasSec5 = board ? (board.frontOpeningLines ?? []).some((row) => row.category === "MERCHANDISE") : brand !== "CHATORN";
  const showSec4 = hasSec4 || Boolean(sec4Saved);
  const showSec5 = hasSec5 || Boolean(sec5Saved);
  const activeOpeningNos = [1, 2, 3, ...(showSec4 ? [4] : []), ...(showSec5 ? [5] : []), 6, 7];
  const firstPending = activeOpeningNos.find((no) => !sectionDone(no)) ?? null;
  function isOpen(no: number): boolean {
    return foldOpen(collapsedOpen, no, sectionDone(no), firstPending);
  }
  function advance(from: number) {
    const next = activeOpeningNos.find((no) => no !== from && !sectionDone(no)) ?? null;
    setCollapsedOpen((current) => ({ ...current, [from]: false, ...(next == null ? {} : { [next]: false }) }));
    if (next != null) window.setTimeout(() => sectionRefs.current[next]?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 120);
  }
  const prepDirty = !prepSaved && (
    shownBases.some((base) => Boolean(portion[base.base_code]) && !(base.base_code === "CCF" && portion[base.base_code] === "SKIP_EXISTING"))
    || fruits.some((item) => {
      const row = slices[item.id];
      return Boolean(row && row.pieces !== "" && row.pieces !== "0");
    })
    || Boolean(basePhoto || producePhoto)
  );
  function portionOf(code: string): string {
    if (portion[code]) return portion[code];
    return code === "CCF" ? "SKIP_EXISTING" : "";
  }
  function isSkip(part: string): boolean {
    return part === "SKIP" || part === "SKIP_EXISTING";
  }
  const activeShortages = live.snapshot?.shortages ?? [];
  const hasBrewedBase = shownBases.some((base) => {
    if (base.availability_mode === "FRANCHISE_SHORTAGE_PAUSED") return false;
    if (activeShortages.some((row) => row.status !== "RESTOCKED_RESOLVED" && row.targetCode === base.base_code)) return false;
    const part = portionOf(base.base_code);
    return Boolean(part) && !isSkip(part);
  });
  const hasSlicedProduce = fruits.some((item) => Math.trunc(Number(slices[item.id]?.pieces) || 0) > 0);
  function assist() {
    return crewAssist(live);
  }
  const viewerId = live.snapshot?.viewer.userId ?? "";
  const inCrew = (live.snapshot?.rosters ?? []).filter((roster) => roster.shiftSlot === "SHIFT_1").some((roster) => roster.members.some((member) => member.userId === viewerId));
  const canRevise = live.snapshot?.viewer.isSuperAdmin === true || live.snapshot?.viewer.workspaceRole === "FNB_BRANCH_MANAGER" || inCrew;
  useEffect(() => {
    if (reopen !== "SEC_1_PREP") { prefilled.current = false; return; }
    if (prefilled.current || !prepSaved) return;
    prefilled.current = true;
    const next: Record<string, string> = {};
    const bases = Array.isArray(prepSaved.payload.bases) ? prepSaved.payload.bases : [];
    for (const item of bases) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const code = String(rec.code ?? "");
      if (code) next[code] = String(rec.portion ?? "");
    }
    setPortion(next);
    const savedProduce = Array.isArray(prepSaved.payload.produce) ? prepSaved.payload.produce : [];
    const nextSlices: Record<string, { pieces: string; grams: string }> = {};
    for (const item of savedProduce) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const id = String(rec.id ?? "");
      if (id) nextSlices[id] = { pieces: String(rec.pieces ?? "0"), grams: Number(rec.grams) > 0 ? String(rec.grams) : "" };
    }
    if (Object.keys(nextSlices).length === 0 && prepSaved.payload.lemons != null) {
      const first = fruits[0];
      if (first) nextSlices[first.id] = { pieces: String(prepSaved.payload.lemons ?? "0"), grams: Number(prepSaved.payload.lemonGrams) > 0 ? String(prepSaved.payload.lemonGrams) : "" };
    }
    setSlices(nextSlices);
    setBasePhoto(String(prepSaved.payload.basePhotoUrl || prepSaved.photoUrls?.[0] || ""));
    setProducePhoto(String(prepSaved.payload.producePhotoUrl || ""));
  }, [prepSaved, reopen]);
  const front = board?.locations.find((row) => row.zoneType === "FRONT_DISPLAY");
  const back = board?.locations.find((row) => row.zoneType === "BACKROOM");
  return (
    <SectionAuthorPicker shift="SHIFT_1" onChange={(name) => setAuthorName(name)}>
    <section className="space-y-4 rounded-xl border border-red-100 bg-white p-4">
      <CoworkerBanner branch={props.branch} workDate={props.workDate} stage="OPENING" actorSource={props.actorSource} brandLock={brand} reloadToken={confirmTick} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{`ช่วงที่ 1 — เปิดร้าน ${activeOpeningNos.length} หมวด`}</h2>
        <div className="flex gap-1">
          <button type="button" className="rounded-full border px-2 py-1 text-xs" onClick={() => setCollapsedOpen({ 1: false, 2: false, 3: false, 4: false, 5: false, 6: false, 7: false })}>[ 🔽 กางดูทุกหมวด ]</button>
          <button type="button" className="rounded-full border px-2 py-1 text-xs" onClick={() => setCollapsedOpen({ 1: true, 2: true, 3: true, 4: true, 5: true, 6: true, 7: true })}>[ 🔼 พับย่อทั้งหมด ]</button>
        </div>
      </div>
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
      <SectionFold title={brand === "CHATORN" ? "หมวดที่ 1: ตรวจรับเบสบ่มข้ามคืนและเตรียมวัตถุดิบเปิดร้าน" : "หมวดที่ 1: เตรียมวัตถุดิบเบสและหั่นเลมอน"} open={isOpen(1)} status={sectionStatus(sectionDone(1) ? prepSaved : null)} onToggle={() => setCollapsedOpen((current) => ({ ...current, 1: isOpen(1) }))} anchorRef={(node) => { sectionRefs.current[1] = node; }}>
        {brand === "CHATORN" ? <ChatornOpeningBaseCarryCard branch={props.branch} workDate={props.workDate} actorSource={props.actorSource} staffName={props.staffName} fruits={fruits.map((item) => { const profile = produceProfile(item); return { itemId: item.id, code: item.short_code, name: item.name_th, label: profile.label, usablePerPiece: profile.usablePerPiece, pieces: 0, grams: 0 }; })} savedRow={prepSaved} canRevise={canRevise} reopen={reopen === "SEC_1_PREP"} onRequestRevise={() => { setReviseReason(""); setReviseKey("SEC_1_PREP"); }} onConfirmed={() => { setReopen(null); advance(1); void live.refresh(); bump(); }} /> : prepSaved && reopen !== "SEC_1_PREP" ? <LockedSectionCard hideTitle row={prepSaved} summary={<PrepLineList lines={prepLines(prepSaved, new Set(shownBases.map((base) => base.base_code)), new Map(shownBases.map((base) => [base.base_code, base.base_name_th || base.base_code])))} />} onRevise={canRevise ? () => { setReviseReason(""); setReviseKey("SEC_1_PREP"); } : undefined} /> : <div className="space-y-2">
          {[...shownBases].sort((left, right) => (left.sort_order ?? 0) - (right.sort_order ?? 0) || left.base_code.localeCompare(right.base_code)).map((base) => {
            const paused = base.availability_mode === "FRANCHISE_SHORTAGE_PAUSED";
            const shortage = (live.snapshot?.shortages ?? []).find((row) => row.status !== "RESTOCKED_RESOLVED" && row.targetCode === base.base_code);
            return (
            <div key={base.base_code} ref={(node) => { rowRefs.current[base.base_code] = node; }} className={`space-y-2 rounded-lg bg-slate-50 p-2 text-sm ${missingBase === base.base_code ? "ring-2 ring-red-600" : ""}`}>
              <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-44">
                <p className="font-bold">{base.base_code} · {base.base_name_th || base.base_code}</p>
                <p className="text-xs text-slate-500">(เต็มสูตร {base.yield_qty_ml.toLocaleString("th-TH", { maximumFractionDigits: 0 })} ml)</p>
              </div>
              {paused ? <FranchisePauseBanner note={base.shortage_note} /> : ["0.25", "0.5", "0.75", "1", "SKIP_EXISTING"].map((part) => (
                <button key={part} type="button" className={`rounded-full px-3 py-1 ${portionOf(base.base_code) === part ? "bg-[#DC2626] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => { setMissingBase(""); setPortion((current) => ({ ...current, [base.base_code]: part })); }}>
                  {part === "SKIP_EXISTING" ? "มีของเดิม/ยังไม่ต้ม" : `${Math.round(Number(part) * 100)}% (${Math.round(base.yield_qty_ml * Number(part))} ml)`}
                </button>
              ))}
              </div>
              {paused ? null : <ShortagePicker branch={props.branch} brand={brand} workDate={props.workDate} actorSource={props.actorSource} section="SEC_1" targetKey={base.base_code} code={base.base_code} name={base.base_name_th || base.base_code} onReported={() => { void live.refresh(); bump(); }} />}
              {shortage ? <ShortageMenuBox menus={shortage.menus} mismatch={shortage.mismatch} stockQty={shortage.stockQty} hint={shortage.hint} /> : null}
            </div>
            );
          })}
          {hasBrewedBase || basePhoto ? (
            <div ref={baseCameraRef} className={missingPhotoKind === "base" ? "rounded-xl ring-2 ring-red-600" : ""}>
              <p className="mb-1 text-xs text-slate-600">📷 รูปชุดภาชนะเบสที่ต้มเสร็จเช้านี้ (วางเรียงถ่ายรวมในเฟรมเดียว 1 ใบ)</p>
              <LiveWatermarkCamera branchCode={props.branch} stage="OPENING" staffName={props.staffName} taskTitle="ต้มเบสเปิดร้าน" taskKey="SEC1_BASE" liveCameraOnly value={basePhoto} onUploaded={(url) => { setMissingPhotoKind((kind) => kind === "base" ? null : kind); setBasePhoto(url); writeSectionDraft(props.branch, props.workDate, "SEC_1_PREP", { basePhoto: url }); }} onRemoved={() => { setBasePhoto(""); writeSectionDraft(props.branch, props.workDate, "SEC_1_PREP", { basePhoto: "" }); }} />
            </div>
          ) : null}
          {fruits.map((item) => {
            const profile = produceProfile(item);
            const row = slices[item.id] ?? { pieces: "0", grams: "" };
            return (
              <div key={item.id} className="rounded-lg bg-slate-50 p-2">
                <p className="mb-1 text-sm font-semibold">{item.short_code} · {item.name_th}</p>
                <ProduceSliceFields
                  label={profile.label}
                  usablePerPiece={profile.usablePerPiece}
                  pieces={row.pieces}
                  grams={row.grams}
                  onPieces={(value) => setSlices((current) => ({ ...current, [item.id]: { pieces: value, grams: current[item.id]?.grams ?? "" } }))}
                  onGrams={(value) => setSlices((current) => ({ ...current, [item.id]: { pieces: current[item.id]?.pieces ?? "0", grams: value } }))}
                />
                <ShortagePicker branch={props.branch} brand={brand} workDate={props.workDate} actorSource={props.actorSource} section="CAT1_FRESH_FRUIT" targetKey={item.short_code} itemId={item.id} code={item.short_code} name={item.name_th} onReported={() => { void live.refresh(); bump(); }} />
              </div>
            );
          })}
          {hasSlicedProduce || producePhoto ? (
            <div ref={produceCameraRef} className={missingPhotoKind === "produce" ? "rounded-xl ring-2 ring-red-600" : ""}>
              <p className="mb-1 text-xs text-slate-600">📷 รูปชั่งเลมอน/ผลไม้หั่นบนตาชั่งดิจิทัล (ให้เห็นตัวเลขกรัมบนหน้าปัดตาชั่งชัดเจน)</p>
              <LiveWatermarkCamera branchCode={props.branch} stage="OPENING" staffName={props.staffName} taskTitle="หั่นและชั่งเลมอนสด" taskKey="SEC1_PRODUCE" liveCameraOnly value={producePhoto} onUploaded={(url) => { setMissingPhotoKind((kind) => kind === "produce" ? null : kind); setProducePhoto(url); writeSectionDraft(props.branch, props.workDate, "SEC_1_PREP", { producePhoto: url }); }} onRemoved={() => { setProducePhoto(""); writeSectionDraft(props.branch, props.workDate, "SEC_1_PREP", { producePhoto: "" }); }} />
            </div>
          ) : null}
          <button type="button" className="rounded-md bg-[#DC2626] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busy} onClick={() => start(async () => {
            const missing = shownBases.find((base) => base.availability_mode !== "FRANCHISE_SHORTAGE_PAUSED" && !(live.snapshot?.shortages ?? []).some((row) => row.status !== "RESTOCKED_RESOLVED" && row.targetCode === base.base_code) && !portionOf(base.base_code));
            if (missing) {
              setMissingBase(missing.base_code);
              rowRefs.current[missing.base_code]?.scrollIntoView({ behavior: "smooth", block: "center" });
              toast.error(`กรุณาเลือกสัดส่วนการต้มของ ${missing.base_name_th || missing.base_code}`);
              return;
            }
            if (hasBrewedBase && !basePhoto) {
              setMissingPhotoKind("base");
              baseCameraRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
              toast.error("กรุณาถ่ายรูปชุดภาชนะเบสที่ต้มเสร็จ 1 ใบก่อนบันทึก");
              return;
            }
            if (hasSlicedProduce && !producePhoto) {
              setMissingPhotoKind("produce");
              produceCameraRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
              toast.error("กรุณาถ่ายรูปเลมอน/ผลไม้หั่นบนตาชั่ง 1 ใบก่อนบันทึก");
              return;
            }
            if (reopen === "SEC_1_PREP") {
              const cleared = await voidMorningOpeningBatchesForReviseAction({ branchCode: props.branch, workDate: props.workDate, reason: live.assistReason || "แก้ไขหมวดที่ 1" });
              if (cleared.error || !cleared.data.ok) { toast.error(cleared.error || "คืนสต็อกชุดเดิมไม่สำเร็จ"); return; }
            }
            for (const base of shownBases) {
              const chosen = portionOf(base.base_code);
              if (isSkip(chosen)) continue;
              const body = new FormData();
              body.set("actor_source", props.actorSource);
              body.set("brand_lock", brand);
              body.set("branch_code", props.branch);
              body.set("work_date", props.workDate);
              body.set("batch_kind", "PREP_BASE");
              body.set("brew_portion_mode", "FULL_RECIPE");
              body.set("prep_base_code", base.base_code);
              body.set("pack_qty", chosen);
              body.set("photo_urls", basePhoto);
              body.set("shift_instance", "SHIFT_1");
              const saved = await issueWipBatchAction(body);
              if (saved.error || !saved.data.ok) { toast.error(saved.error || saved.data.message || `ต้ม ${base.base_code} ไม่สำเร็จ`); return; }
            }
            const sliced = fruits.flatMap((item) => {
              const profile = produceProfile(item);
              const row = slices[item.id];
              const pieces = Math.trunc(Number(row?.pieces) || 0);
              const grams = row?.grams === "" || row?.grams == null ? 0 : Number(row.grams) || 0;
              return pieces > 0 ? [{ item, profile, pieces, grams }] : [];
            });
            for (const row of sliced) {
              const saved = await issueCatchWeightProduceSliceAction({
                branch_code: props.branch,
                work_date: props.workDate,
                shift_instance: "SHIFT_1",
                item_id: row.item.id,
                piece_count: row.pieces,
                actual_sliced_grams: row.grams > 0 ? row.grams : null,
                photo_urls: producePhoto ? [producePhoto] : [],
                notes: `หั่น${row.item.name_th} ${row.pieces} ${row.profile.label}`,
                actor_source: props.actorSource,
                brand_lock: brand,
              });
              if (saved.error || !saved.data.ok) { toast.error(saved.error || saved.data.message || `บันทึกหั่น${row.item.name_th}ไม่สำเร็จ`); return; }
            }
            const confirmed = await confirmStageSectionAction({
              branchCode: props.branch, workDate: props.workDate, stageCode: "OPENING", sectionKey: "SEC_1_PREP", sectionTitle: "หมวดที่ 1: เตรียมวัตถุดิบเบสและหั่นเลมอน",
              photoUrls: [basePhoto, producePhoto].filter(Boolean), actorSource: props.actorSource, brandLock: brand, shiftSlot: "SHIFT_1", clientShiftSlot: live.shiftSlot, enteredByName: authorName, ...assist(), isEdit: reopen === "SEC_1_PREP" || Boolean(assist().isEdit), editReason: reopen === "SEC_1_PREP" ? live.assistReason : assist().editReason,
              payload: {
                bases: shownBases.map((base) => ({ code: base.base_code, portion: portionOf(base.base_code), ml: isSkip(portionOf(base.base_code)) ? 0 : Math.round(base.yield_qty_ml * Number(portionOf(base.base_code))) })),
                lemons: sliced[0]?.pieces ?? 0,
                lemonGrams: sliced[0]?.grams ?? 0,
                basePhotoUrl: basePhoto || null,
                producePhotoUrl: producePhoto || null,
                produce: sliced.map((row) => ({ id: row.item.id, code: row.item.short_code, name: row.item.name_th, pieces: row.pieces, grams: row.grams, label: row.profile.label, usable: row.grams > 0 ? row.grams : row.pieces * row.profile.usablePerPiece, estimated: row.grams <= 0 })),
              },
            });
            if (confirmed.error || !confirmed.data.ok) { toast.error(confirmed.error || "ยืนยันหมวดที่ 1 ไม่สำเร็จ"); return; }
            toast.success("บันทึกหมวดที่ 1 แล้ว");
            setReopen(null);
            advance(1);
            void live.refresh();
            bump();
          })}>{busy ? "กำลังบันทึก..." : "💾 บันทึกยืนยันหมวดที่ 1"}</button>
          {prepDirty ? <UnsavedDraftBar sectionNo={1} /> : null}
        </div>}
      </SectionFold>
      <SectionFold title="หมวดที่ 2: ตรวจสอบมาตรฐานอุปกรณ์" open={isOpen(2)} status={sectionStatus(sectionDone(2) ? equipSaved : null, { done: headDone, total: headTotal })} onToggle={() => setCollapsedOpen((current) => ({ ...current, 2: isOpen(2) }))} anchorRef={(node) => { sectionRefs.current[2] = node; }}>
        {equipSaved && reopen !== "SEC_2_EQUIP" ? (
          <EquipLockedSummary hideTitle row={equipSaved} heads={live.snapshot?.calibration?.heads ?? []} warnings={live.snapshot?.calibration?.warnings ?? []} onRevise={canRevise ? () => { setReviseReason(""); setReviseKey("SEC_2_EQUIP"); } : undefined} />
        ) : <EquipmentHeadsForm branch={props.branch} workDate={props.workDate} brand={brand} actorSource={props.actorSource} staffName={props.staffName} heads={board?.equipmentHeads ?? []} saved={board?.calibration?.heads ?? []} assist={assist} onDone={() => { void live.refresh(); bump(); advance(2); }} />}
      </SectionFold>
      <SectionFold title="หมวดที่ 3: ซอสและวัตถุดิบเปิดใช้หน้าบาร์" open={isOpen(3)} status={sectionStatus(sectionDone(3) ? sauceSaved : null)} onToggle={() => setCollapsedOpen((current) => ({ ...current, 3: isOpen(3) }))} anchorRef={(node) => { sectionRefs.current[3] = node; }}>
        {sauceSaved && reopen !== "SEC_3_SAUCE" ? <LockedSectionCard hideTitle row={sauceSaved} summary={<SauceZebraList rows={sauceDeskRows(board?.sauces ?? [], props.workDate, (live.snapshot?.shortages ?? []).filter((row) => row.status !== "RESTOCKED_RESOLVED").map((row) => row.targetCode))} />} onRevise={canRevise ? () => { setReviseReason(""); setReviseKey("SEC_3_SAUCE"); } : undefined} /> : <>
        <OpeningSauceCards sauces={board?.sauces ?? []} branch={props.branch} workDate={props.workDate} actorSource={props.actorSource} brand={brand} staffName={props.staffName} shortageCodes={(live.snapshot?.shortages ?? []).filter((row) => row.status !== "RESTOCKED_RESOLVED").map((row) => row.targetCode)} onDone={() => { void live.refresh(); bump(); }} />
        <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" onClick={() => start(async () => {
          const saved = await confirmStageSectionAction({ branchCode: props.branch, workDate: props.workDate, stageCode: "OPENING", sectionKey: "SEC_3_SAUCE", sectionTitle: "หมวดที่ 3: ซอสและวัตถุดิบเปิดใช้หน้าบาร์", actorSource: props.actorSource, brandLock: brand, shiftSlot: "SHIFT_1", clientShiftSlot: live.shiftSlot, enteredByName: authorName, payload: { sauces: (board?.sauces ?? []).map((sauce) => ({ code: sauce.code, name: sauce.nameTh, expiresAt: sauce.expiresAt })) }, ...assist() });
          if (saved.error || !saved.data.ok) toast.error(saved.error || "ยืนยันหมวด 3 ไม่สำเร็จ");
          else { toast.success("ยืนยันหมวดที่ 3 แล้ว"); void live.refresh(); bump(); advance(3); }
        })}>💾 บันทึกยืนยันหมวดที่ 3</button>
        </>}
      </SectionFold>
      {showSec4 ? (
      <SectionFold title="หมวดที่ 4: ตู้แช่เบเกอรี่และตู้ไอศกรีมหน้าร้าน" open={isOpen(4)} status={sectionStatus(sectionDone(4) ? sec4Saved : null)} onToggle={() => setCollapsedOpen((current) => ({ ...current, 4: isOpen(4) }))} anchorRef={(node) => { sectionRefs.current[4] = node; }}>
        <DisplayCabinetGrid
          onlySection={4}
          lines={board?.frontOpeningLines ?? []}
          lots={board?.displayLots ?? []}
          today={props.workDate}
          branch={props.branch}
          workDate={props.workDate}
          actorSource={props.actorSource}
          brand={brand}
          frontCode={front?.locationCode ?? ""}
          backCode={back?.locationCode ?? ""}
          reopen={reopen}
          onRevise={canRevise ? (key) => { setReviseReason(""); setReviseKey(key); setCollapsedOpen((current) => ({ ...current, [key === "SEC_5_MERCH" ? 5 : 4]: false })); } : undefined}
          onDone={(key) => { setReopen(null); bump(); if (key === "SEC_4_BAKERY_ICE") advance(4); }}
        />
      </SectionFold>
      ) : null}
      {showSec5 ? (
      <SectionFold title="หมวดที่ 5: ชั้นโชว์ของพรีเมียมหน้าร้าน" open={isOpen(5)} status={sectionStatus(sectionDone(5) ? sec5Saved : null)} onToggle={() => setCollapsedOpen((current) => ({ ...current, 5: isOpen(5) }))} anchorRef={(node) => { sectionRefs.current[5] = node; }}>
        <DisplayCabinetGrid
          onlySection={5}
          lines={board?.frontOpeningLines ?? []}
          lots={board?.displayLots ?? []}
          today={props.workDate}
          branch={props.branch}
          workDate={props.workDate}
          actorSource={props.actorSource}
          brand={brand}
          frontCode={front?.locationCode ?? ""}
          backCode={back?.locationCode ?? ""}
          reopen={reopen}
          onRevise={canRevise ? (key) => { setReviseReason(""); setReviseKey(key); setCollapsedOpen((current) => ({ ...current, 5: false })); } : undefined}
          onDone={(key) => { setReopen(null); bump(); if (key === "SEC_5_MERCH") advance(5); }}
        />
      </SectionFold>
      ) : null}
      <WriteOffButton branch={props.branch} workDate={props.workDate} actorSource={props.actorSource} brand={props.brandLock ?? "LUCKY_CUP"} staffName={props.staffName} locations={board?.locations ?? []} onDone={bump} />
      <WriteOffBreakdownCard branch={props.branch} workDate={props.workDate} brand={props.brandLock ?? "LUCKY_CUP"} actorSource={props.actorSource} showCost={false} onChanged={bump} />
      <SectionFold title="หมวดที่ 6: เงินสดตั้งต้นในเก๊ะ" open={isOpen(6)} status={sectionStatus(sectionDone(6) ? cashSaved : null)} onToggle={() => setCollapsedOpen((current) => ({ ...current, 6: isOpen(6) }))} anchorRef={(node) => { sectionRefs.current[6] = node; }}>
        <CashFloatConfirm title={`หมวดที่ 6: เงินสดตั้งต้นในเก๊ะ ${(props.cashFloat && props.cashFloat > 0 ? props.cashFloat : 1200).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} บาท`} sectionKey="SEC_6_CASH_FLOAT" stage="OPENING" expected={props.cashFloat && props.cashFloat > 0 ? props.cashFloat : 1200} branch={props.branch} workDate={props.workDate} actorSource={props.actorSource} brand={brand} staffName={props.staffName} saved={cashSaved} onDone={() => { void live.refresh(); bump(); advance(6); }} />
      </SectionFold>
      <SectionFold title="หมวดที่ 7: ความสะอาดเปิดร้าน" open={isOpen(7)} status={sectionStatus(sectionDone(7) ? cleanSaved : null, { done: cleanDone, total: dueSpots.length })} onToggle={() => setCollapsedOpen((current) => ({ ...current, 7: isOpen(7) }))} anchorRef={(node) => { sectionRefs.current[7] = node; }}>
        <CleaningSpots title="หมวดที่ 7: ความสะอาดเปิดร้าน" stage="OPENING" spots={board?.openingSpots ?? []} confirmations={confirms} branch={props.branch} workDate={props.workDate} actorSource={props.actorSource} brand={brand} staffName={props.staffName} onDone={bump} onConfirmed={() => advance(7)} />
      </SectionFold>
      {reviseKey ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center">
          <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-4">
            <h3 className="text-lg font-bold">เหตุผลการเข้าช่วยเหลือ/แก้ไข</h3>
            <input className="h-11 w-full rounded-md border px-3" value={reviseReason} onChange={(event) => setReviseReason(event.target.value)} placeholder="อย่างน้อย 3 ตัวอักษร" />
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="rounded-xl border px-3 py-3 text-sm" onClick={() => setReviseKey(null)}>ย้อนกลับ</button>
              <button type="button" className="rounded-xl bg-[#DC2626] px-3 py-3 text-sm font-bold text-white" onClick={() => {
                if (!live.armAssist(reviseReason)) { toast.error("ระบุเหตุผลการเข้าช่วยเหลือ/แก้ไข (อย่างน้อย 3 ตัวอักษร)"); return; }
                setReopen(reviseKey);
                const reopenSection = reviseKey === "SEC_1_PREP" ? 1 : reviseKey === "SEC_2_EQUIP" ? 2 : reviseKey === "SEC_3_SAUCE" ? 3 : reviseKey === "SEC_4_BAKERY_ICE" ? 4 : reviseKey === "SEC_5_MERCH" ? 5 : null;
                if (reopenSection) setCollapsedOpen((current) => ({ ...current, [reopenSection]: false }));
                setReviseKey(null);
              }}>ยืนยันและแก้ไขหมวดนี้</button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
    </SectionAuthorPicker>
  );
}

function lockedShift(): "MORNING" | "AFTERNOON" {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Asia/Bangkok" }).format(new Date()));
  return hour >= 14 ? "AFTERNOON" : "MORNING";
}

function RemakeShortcut(props: { branch: string; workDate: string; actorSource: "desktop" | "liff"; brand: FnbBrandCode; staffName: string }) {
  const [open, setOpen] = useState(false);
  const shift = lockedShift();
  return (
    <>
      <button type="button" className="rounded-md border border-red-300 bg-white px-3 py-2 text-sm" onClick={() => setOpen(true)}>🥤 แจ้งทำเมนูผิด / ชงใหม่</button>
      <ShiftDrinkRemakeModal open={open} onClose={() => setOpen(false)} branch={props.branch} workDate={props.workDate} brand={props.brand} actorSource={props.actorSource} staffName={props.staffName} shiftType={shift} onDone={() => setOpen(false)} />
    </>
  );
}

export function MiddayShortcuts(props: { branch: string; workDate: string; actorSource: "desktop" | "liff"; brandLock: FnbBrandCode | null; staffName: string; brand: FnbBrandCode }) {
  const brandLock = props.brandLock ?? "";
  const { board, reload } = useBoard(props.branch, props.workDate, props.actorSource, brandLock);
  const live = useLiveBranch();
  const [open, setOpen] = useState<"base" | "sauce" | "lemon" | "move" | null>(null);
  const [pct, setPct] = useState(1);
  const [items, setItems] = useState<{ id: string; short_code: string; name_th: string; count_uom?: string; alias_codes: string[]; external_code: string | null; item_category?: string; has_open_shelf_rule?: boolean; is_catch_weight_produce?: boolean; piece_uom_label?: string; avg_gross_grams_per_piece?: number; prep_yield_pct?: number }[]>([]);
  const [query, setQuery] = useState("");
  const [sauceId, setSauceId] = useState("");
  const [sauceSource, setSauceSource] = useState<"back" | "sub" | "warehouse">("back");
  const [baseCode, setBaseCode] = useState("JT");
  const [bases, setBases] = useState<{ base_code: string; base_name_th?: string; yield_qty_ml: number; sort_order?: number; availability_mode?: string; shortage_pause_note?: string }[]>([]);
  useEffect(() => {
    void listWipBoardAction({ branch_code: props.branch, work_date: props.workDate, actor_source: props.actorSource, brand_lock: props.brand }).then((loaded) => {
      setBases(loaded.data?.bases ?? []);
      setItems(loaded.data?.items ?? []);
    });
  }, [props.branch, props.workDate, props.actorSource, props.brand]);
  const orderedBases = [...bases].sort((left, right) => (left.sort_order ?? 0) - (right.sort_order ?? 0) || left.base_code.localeCompare(right.base_code));
  const selected = orderedBases.find((base) => base.base_code === baseCode) ?? orderedBases[0];
  const barItems = barOpenItems(items).filter((item) => itemMatches(query, item));
  const sauceItem = barItems.find((item) => item.id === sauceId) ?? barItems[0];
  const front = board?.locations.find((row) => row.zoneType === "FRONT_DISPLAY");
  const back = board?.locations.find((row) => row.zoneType === "BACKROOM");
  const subStock = board?.locations.find((row) => row.zoneType === "SUB_STOCK");
  const warehouse = board?.locations.find((row) => row.zoneType === "WAREHOUSE");
  const sauceFromCode = sauceSource === "warehouse" && warehouse?.locationCode ? warehouse.locationCode : sauceSource === "sub" && subStock?.locationCode ? subStock.locationCode : back?.locationCode || "";
  function brew(kind: "PREP_BASE" | "OPEN_ITEM", extra: { prep?: string; itemId?: string; pack: number; notes?: string; fromLocationCode?: string }) {
    const body = new FormData();
    body.set("actor_source", props.actorSource);
    body.set("brand_lock", props.brand);
    body.set("branch_code", props.branch);
    body.set("work_date", props.workDate);
    body.set("batch_kind", kind);
    body.set("brew_portion_mode", "FULL_RECIPE");
    body.set("pack_qty", String(extra.pack));
    body.set("shift_instance", "SHIFT_1");
    if (extra.prep) body.set("prep_base_code", extra.prep);
    if (extra.itemId) body.set("item_id", extra.itemId);
    if (extra.notes) body.set("notes", extra.notes);
    if (extra.fromLocationCode) body.set("from_location_code", extra.fromLocationCode);
    void issueWipBatchAction(body).then((saved) => {
      if (saved.error || !saved.data.ok) toast.error(saved.error || saved.data.message || "บันทึกไม่สำเร็จ");
      else toast.success(saved.data.sticker || "ติดป้ายตามเวลาที่ระบบคำนวณ");
      reload();
    });
  }
  return (
    <section className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
      <h2 className="font-semibold">⚡ เติมเบส / เทซอส / หั่นเลมอน / เบิกของหลังร้านเติมหน้าร้าน</h2>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded-full bg-white px-3 py-1 text-sm" onClick={() => setOpen("base")}>ต้มเบสเพิ่ม</button>
        <button type="button" className="rounded-full bg-white px-3 py-1 text-sm" onClick={() => setOpen("sauce")}>เทซอสขวดใหม่</button>
        <button type="button" className="rounded-full bg-white px-3 py-1 text-sm" onClick={() => setOpen("lemon")}>🍋 หั่นเลมอนเพิ่ม / หั่นผลไม้สด</button>
        <button type="button" className="rounded-full bg-white px-3 py-1 text-sm" onClick={() => setOpen("move")}>เบิกย้ายจุดจัดเก็บ</button>
        <WriteOffButton branch={props.branch} workDate={props.workDate} actorSource={props.actorSource} brand={props.brand} staffName={props.staffName} locations={board?.locations ?? []} shiftType={lockedShift()} onDone={reload} />
        <WriteOffBreakdownCard branch={props.branch} workDate={props.workDate} brand={props.brand} actorSource={props.actorSource} showCost={false} onChanged={reload} />
        <RemakeShortcut branch={props.branch} workDate={props.workDate} actorSource={props.actorSource} brand={props.brand} staffName={props.staffName} />
      </div>
      {open === "base" ? (
        <div className="space-y-2">
          <select className={field} value={selected?.base_code ?? baseCode} onChange={(event) => setBaseCode(event.target.value)}>{orderedBases.map((base) => <option key={base.base_code} value={base.base_code}>{prepBaseLabel(base)}</option>)}</select>
          <div className="flex flex-wrap gap-2">
            {[0.25, 0.5, 0.75, 1].map((part) => (
              <button key={part} type="button" className={`rounded-full px-3 py-1 text-sm ${pct === part ? "bg-[var(--fnb-brand)] text-white" : "bg-white"}`} onClick={() => setPct(part)}>{Math.round(part * 100)}% ({Math.round((selected?.yield_qty_ml ?? 0) * part)} ml)</button>
            ))}
          </div>
          {selected?.availability_mode === "FRANCHISE_SHORTAGE_PAUSED" ? <FranchisePauseBanner note={selected.shortage_pause_note} /> : <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" onClick={() => brew("PREP_BASE", { prep: baseCode, pack: pct })}>บันทึกต้มเบส {Math.round(pct * 100)}%</button>}
          {selected ? <ShortagePicker branch={props.branch} brand={props.brand} workDate={props.workDate} actorSource={props.actorSource} section="MIDDAY" targetKey={selected.base_code} code={selected.base_code} name={selected.base_name_th || selected.base_code} /> : null}
        </div>
      ) : null}
      {open === "lemon" ? (
        <ProduceSliceForm
          items={items}
          branch={props.branch}
          workDate={props.workDate}
          actorSource={props.actorSource}
          brand={props.brand}
          staffName={props.staffName}
          shiftInstance={live.shiftSlot || "SHIFT_1"}
          locations={subStock ? board?.locations : undefined}
          onSaved={reload}
        />
      ) : null}
      {open === "sauce" ? (
        <div className="space-y-2">
          <input className={field} value={query} placeholder="ค้นรหัสหรือชื่อวัตถุดิบชง" onChange={(event) => setQuery(event.target.value)} />
          <select className={field} value={sauceItem?.id ?? ""} onChange={(event) => setSauceId(event.target.value)}>{barItems.map((item) => <option key={item.id} value={item.id}>{barItemLabel(item)}</option>)}</select>
          {subStock ? (
            <div className="flex flex-wrap gap-1">
              <button type="button" className={`rounded-full border px-2.5 py-1 text-xs ${sauceFromCode === back?.locationCode ? "bg-slate-900 text-white" : ""}`} onClick={() => setSauceSource("back")}>📦 คลังหลังร้าน</button>
              <button type="button" className={`rounded-full border px-2.5 py-1 text-xs ${sauceFromCode === subStock.locationCode ? "bg-slate-900 text-white" : ""}`} onClick={() => setSauceSource("sub")}>🧊 ใต้เคาน์เตอร์ & ตู้แช่เย็น</button>
              <button type="button" className={`rounded-full border px-2.5 py-1 text-xs ${sauceFromCode === warehouse?.locationCode ? "bg-slate-900 text-white" : ""}`} disabled={!warehouse?.locationCode} onClick={() => setSauceSource("warehouse")}>🏢 ชั้น 2 / โกดัง</button>
            </div>
          ) : null}
          <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" onClick={() => {
            const item = sauceItem;
            if (!item) return;
            brew("OPEN_ITEM", { itemId: item.id, pack: 1, notes: "เทซอสขวดใหม่", fromLocationCode: subStock ? sauceFromCode : undefined });
          }}>{`เทขวดใหม่ ${sauceItem?.short_code ?? ""}`}</button>
          {sauceItem ? <ShortagePicker branch={props.branch} brand={props.brand} workDate={props.workDate} actorSource={props.actorSource} section="SEC_3" targetKey={sauceItem.id} itemId={sauceItem.id} code={sauceItem.short_code} name={sauceItem.name_th} /> : null}
        </div>
      ) : null}
      {open === "move" ? (
        <div className="space-y-3">
          <WarehouseToBackroomButton branch={props.branch} brand={props.brand} actorSource={props.actorSource} items={[]} buttonLabel="🔁 ย้ายวัตถุดิบ/แก้วระหว่างคลังเก็บ (หลังร้าน ↔ ใต้เคาน์เตอร์)" showTodayHistory onMoved={reload} />
          {back && front ? <ShowcaseMoveForm
          items={items}
          branch={props.branch}
          workDate={props.workDate}
          actorSource={props.actorSource}
          brandLock={brandLock}
          fromCode={back.locationCode}
          warehouseCode={warehouse?.locationCode || ""}
          subStockCode={subStock?.locationCode || ""}
          toCode={front.locationCode}
          onDone={reload}
        /> : null}
        </div>
      ) : null}
    </section>
  );
}

const SHOWCASE_GROUPS = [
  { title: "🥐 ตู้แช่เบเกอรี่", categories: ["BAKERY_FROZEN"] },
  { title: "🍦 ตู้แช่ไอศกรีม", categories: ["ICE_CREAM", "CONE"] },
  { title: "🎁 ชั้นโชว์ของพรีเมียม", categories: ["MERCHANDISE"] },
];

function ShowcaseMoveForm(props: {
  items: { id: string; short_code: string; name_th: string; item_category?: string }[];
  branch: string;
  workDate: string;
  actorSource: "desktop" | "liff";
  brandLock: string;
  fromCode: string;
  warehouseCode: string;
  subStockCode?: string;
  toCode: string;
  onDone: () => void;
}) {
  const [qty, setQty] = useState<Record<string, number>>({});
  const [moves, setMoves] = useState<FnbShowcaseMove[]>([]);
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState<"back" | "sub" | "warehouse">("back");
  const activeSource = source === "sub" && !props.subStockCode ? "back" : source;
  const fromCode = activeSource === "warehouse" && props.warehouseCode ? props.warehouseCode : activeSource === "sub" && props.subStockCode ? props.subStockCode : props.fromCode;
  function reloadMoves() {
    void listShowcaseMovesAction(props.branch, props.workDate, props.actorSource, props.brandLock).then((listed) => setMoves(listed.data));
  }
  useEffect(() => { reloadMoves(); }, [props.branch, props.workDate, props.actorSource, props.brandLock]);
  const chosen = props.items.filter((item) => (qty[item.id] ?? 0) > 0);
  const pieces = chosen.reduce((sum, item) => sum + (qty[item.id] ?? 0), 0);
  function bump(id: string, delta: number) {
    setQty((current) => ({ ...current, [id]: Math.max(0, (current[id] ?? 0) + delta) }));
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 text-sm">
        <button type="button" className={`rounded-full px-3 py-1 ${activeSource === "back" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setSource("back")}>📦 2. คลังหลังร้าน</button>
        {props.subStockCode ? <button type="button" className={`rounded-full px-3 py-1 ${activeSource === "sub" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} onClick={() => setSource("sub")}>🧊 ใต้เคาน์เตอร์ & ตู้แช่เย็น</button> : null}
        <button type="button" className={`rounded-full px-3 py-1 ${activeSource === "warehouse" ? "bg-slate-900 text-white" : "bg-white ring-1"}`} disabled={!props.warehouseCode} onClick={() => setSource("warehouse")}>🏢 3. ชั้น 2 / โกดัง</button>
      </div>
      {SHOWCASE_GROUPS.map((group) => {
        const rows = props.items.filter((item) => group.categories.includes(item.item_category || ""));
        if (rows.length === 0) return null;
        return (
          <div key={group.title}>
            <p className="text-sm font-semibold">{group.title}</p>
            {rows.map((item) => (
              <div key={item.id} className="mt-1 flex items-center justify-between gap-2 rounded-lg bg-white px-2 py-1 text-sm">
                <span className="min-w-0 flex-1">{item.short_code} · {item.name_th}</span>
                <span className="flex items-center gap-1">
                  <button type="button" className="h-9 w-9 rounded-md border" onClick={() => bump(item.id, -1)}>-</button>
                  <span className="w-8 text-center font-semibold">{qty[item.id] ?? 0}</span>
                  <button type="button" className="h-9 w-9 rounded-md border" onClick={() => bump(item.id, 1)}>+</button>
                </span>
              </div>
            ))}
          </div>
        );
      })}
      <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busy || chosen.length === 0} onClick={() => {
        setBusy(true);
        void saveShowcaseRestockBatchAction({
          branchCode: props.branch,
          workDate: props.workDate,
          fromLocationCode: fromCode,
          toLocationCode: props.toCode,
          actorSource: props.actorSource,
          brandLock: props.brandLock,
          lines: chosen.map((item) => ({ itemId: item.id, qty: qty[item.id] ?? 0 })),
        }).then((saved) => {
          setBusy(false);
          if (saved.error || !saved.data.ok) toast.error(saved.error || "บันทึกเบิกเติมไม่สำเร็จ");
          else {
            toast.success(`บันทึกเบิกเติม ${saved.data.saved} รายการ`);
            setQty({});
            reloadMoves();
            props.onDone();
          }
        });
      }}>{busy ? "กำลังบันทึก..." : `📦 บันทึกเบิกเติมตู้โชว์ (${chosen.length} รายการ รวม ${pieces} ชิ้น)`}</button>
      <ShowcaseRestockList rows={moves} branch={props.branch} workDate={props.workDate} brand={props.brandLock} onChanged={() => { reloadMoves(); props.onDone(); }} />
    </div>
  );
}

export function NightCloseCount(props: { branch: string; workDate: string; actorSource: "desktop" | "liff"; brandLock: FnbBrandCode | null; staffName: string; warehouseOnly?: boolean; cashFloat?: number }) {
  const live = useLiveBranch();
  const brand = props.brandLock ?? "";
  const { board, error, reload } = useBoard(props.branch, props.workDate, props.actorSource, brand);
  const [confirms, setConfirms] = useState<FnbStageConfirmation[]>([]);
  const [confirmTick, setConfirmTick] = useState(0);
  const [authorName, setAuthorName] = useState("");
  const [closeLoaded, setCloseLoaded] = useState(false);
  const [collapsedClose, setCollapsedClose] = useState<Record<number, boolean>>({});
  const closeRefs = useRef<Record<number, HTMLElement | null>>({});
  const [wasteProgress, setWasteProgress] = useState({ done: 0, total: 0 });
  const wasteLock = useRef(false);
  useEffect(() => {
    void listStageConfirmationsAction(props.branch, props.workDate, "CLOSING", props.actorSource, brand).then((loaded) => {
      setConfirms(loaded.data);
      setCloseLoaded(true);
    });
  }, [props.branch, props.workDate, props.actorSource, brand, confirmTick]);
  const closingRows = mergeStageRows((live.snapshot?.confirmations ?? []).filter((row) => row.stageCode === "CLOSING"), confirms);
  const closeCash = findSection(closingRows, ["CLOSE_1_CASH", "SEC_1_CASH_FLOAT"]);
  const closeClean = findSection(closingRows, ["CLOSE_2_CLEANING"]);
  const closeShowcase = findSection(closingRows, ["CLOSE_3_SHOWCASE"]);
  const closeWaste = findSection(closingRows, ["CLOSE_4_WASTE"]);
  const closeSpotTotal = board?.closingSpots.length ?? 0;
  const closeSpotDone = (live.snapshot?.cleaningSpotLogs ?? []).filter((row) => row.stageCode === "CLOSING" && row.photoUrls.length > 0).length;
  function closeDone(no: number): boolean {
    if (no === 1) return Boolean(closeCash);
    if (no === 2) return Boolean(closeClean);
    if (no === 3) return Boolean(closeShowcase);
    return Boolean(closeWaste);
  }
  const hasCloseShowcase = board ? (board.frontLines ?? []).length > 0 : brand !== "CHATORN";
  const showClose3 = hasCloseShowcase || Boolean(closeShowcase);
  const activeClosingNos = [1, 2, ...(showClose3 ? [3] : []), 4];
  const firstClosePending = activeClosingNos.find((no) => !closeDone(no)) ?? null;
  function closeOpen(no: number): boolean {
    return foldOpen(collapsedClose, no, closeDone(no), firstClosePending);
  }
  function advanceClose(from: number) {
    const next = activeClosingNos.find((no) => no !== from && !closeDone(no)) ?? null;
    setCollapsedClose((current) => ({ ...current, [from]: false, ...(next == null ? {} : { [next]: false }) }));
    if (next != null) window.setTimeout(() => closeRefs.current[next]?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 120);
  }
  async function confirmWasteSection() {
    if (wasteLock.current || closeWaste) return;
    if (wasteProgress.total === 0 || wasteProgress.done < wasteProgress.total) {
      toast.error("กรุณาบันทึกเททิ้งหรือขายหมดเกลี้ยงให้ครบทุกรายการก่อนยืนยันหมวดที่ 4");
      return;
    }
    wasteLock.current = true;
    const saved = await confirmStageSectionAction({
      branchCode: props.branch,
      workDate: props.workDate,
      stageCode: "CLOSING",
      sectionKey: "CLOSE_4_WASTE",
      sectionTitle: "หมวดที่ 4 ปิดร้าน: บันทึกเททิ้งเบสและผลไม้",
      actorSource: props.actorSource,
      brandLock: brand,
      clientShiftSlot: live.shiftSlot,
      enteredByName: authorName,
    });
    wasteLock.current = false;
    setConfirmTick((value) => value + 1);
    void live.refresh();
    if (!saved.error && saved.data.ok) advanceClose(4);
    else if (saved.error) toast.error(saved.error);
  }
  useEffect(() => {
    if (brand === "CHATORN") return;
    if (closeWaste || wasteProgress.total === 0 || wasteProgress.done < wasteProgress.total) return;
    void confirmWasteSection();
  }, [wasteProgress, closeWaste, brand]);
  return (
    <SectionAuthorPicker shift="SHIFT_2" onChange={(name) => setAuthorName(name)}>
    <section className="space-y-4 rounded-xl border border-red-100 bg-white p-4">
      {props.warehouseOnly ? null : <CoworkerBanner branch={props.branch} workDate={props.workDate} stage="CLOSING" actorSource={props.actorSource} brandLock={brand} reloadToken={confirmTick} />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{props.warehouseOnly ? "รอบนับโกดัง" : "🌙 ช่วงที่ 4 — ปิดร้านและตรวจนับสินค้า"}</h2>
        {props.warehouseOnly ? null : (
          <div className="flex gap-1">
            <button type="button" className="rounded-full border px-2 py-1 text-xs" onClick={() => setCollapsedClose({ 1: false, 2: false, 3: false, 4: false })}>[ 🔽 กางดูทุกหมวด ]</button>
            <button type="button" className="rounded-full border px-2 py-1 text-xs" onClick={() => setCollapsedClose({ 1: true, 2: true, 3: true, 4: true })}>[ 🔼 พับย่อทั้งหมด ]</button>
          </div>
        )}
      </div>
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
      {props.warehouseOnly ? <ZoneCountDesk branch={props.branch} workDate={props.workDate} brand={brand || "LUCKY_CUP"} staffName={props.staffName} stage="CLOSING" /> : (
        <>
          <SectionFold title="หมวดที่ 1: เงินสดคงเหลือติดเก๊ะ" open={closeOpen(1)} status={sectionStatus(closeDone(1) ? closeCash : null)} onToggle={() => setCollapsedClose((current) => ({ ...current, 1: closeOpen(1) }))} anchorRef={(node) => { closeRefs.current[1] = node; }}>
            <CashFloatConfirm title="หมวดที่ 1 ปิดร้าน: เงินสดคงเหลือติดเก๊ะ" sectionKey="CLOSE_1_CASH" stage="CLOSING" expected={props.cashFloat && props.cashFloat > 0 ? props.cashFloat : 1200} branch={props.branch} workDate={props.workDate} actorSource={props.actorSource} brand={brand} staffName={props.staffName} saved={closeCash} onDone={() => { void live.refresh(); setConfirmTick((value) => value + 1); advanceClose(1); }} />
          </SectionFold>
          <SectionFold title="หมวดที่ 2: ความสะอาดปิดร้าน" open={closeOpen(2)} status={sectionStatus(closeDone(2) ? closeClean : null, { done: closeSpotDone, total: closeSpotTotal })} onToggle={() => setCollapsedClose((current) => ({ ...current, 2: closeOpen(2) }))} anchorRef={(node) => { closeRefs.current[2] = node; }}>
            <CleaningSpots title={`หมวดที่ 2 ปิดร้าน: ความสะอาดและล้างอุปกรณ์ปิดร้าน (${closeSpotTotal} จุด)`} stage="CLOSING" spots={board?.closingSpots ?? []} confirmations={closingRows} branch={props.branch} workDate={props.workDate} actorSource={props.actorSource} brand={brand} staffName={props.staffName} onDone={() => { void live.refresh(); setConfirmTick((value) => value + 1); }} onConfirmed={() => { void live.refresh(); advanceClose(2); }} />
          </SectionFold>
          {showClose3 ? (
          <SectionFold title="หมวดที่ 3: ตรวจนับสินค้าตู้หน้าร้าน" open={closeOpen(3)} status={sectionStatus(closeDone(3) ? closeShowcase : null)} onToggle={() => setCollapsedClose((current) => ({ ...current, 3: closeOpen(3) }))} anchorRef={(node) => { closeRefs.current[3] = node; }}>
            <ClosingShowcaseDesk branch={props.branch} workDate={props.workDate} actorSource={props.actorSource} brandLock={brand} onConfirmed={() => { void live.refresh(); setConfirmTick((value) => value + 1); advanceClose(3); }} />
          </SectionFold>
          ) : null}
          <SectionFold title={brand === "CHATORN" ? "หมวดที่ 4: บันทึกเบสคงเหลือยกยอด & ต้มเบสบ่มข้ามคืน" : "หมวดที่ 4: บันทึกเททิ้งเบสและผลไม้"} open={closeOpen(4)} status={sectionStatus(closeDone(4) ? closeWaste : null)} onToggle={() => setCollapsedClose((current) => ({ ...current, 4: closeOpen(4) }))} anchorRef={(node) => { closeRefs.current[4] = node; }}>
            {brand === "CHATORN" ? (
              <>
                <ChatornClosingOvernightBaseDesk branch={props.branch} workDate={props.workDate} actorSource={props.actorSource} staffName={props.staffName} savedConfirmation={closeWaste} onConfirmed={() => { void live.refresh(); setConfirmTick((value) => value + 1); advanceClose(4); }} />
                <WriteOffButton branch={props.branch} workDate={props.workDate} actorSource={props.actorSource} brand={props.brandLock ?? "LUCKY_CUP"} staffName={props.staffName} locations={board?.locations ?? []} onDone={() => { void live.refresh(); setConfirmTick((value) => value + 1); reload(); }} />
                <WriteOffBreakdownCard branch={props.branch} workDate={props.workDate} brand={props.brandLock ?? "LUCKY_CUP"} actorSource={props.actorSource} showCost={false} onChanged={() => { void live.refresh(); reload(); }} />
                <p className="text-[11px] leading-snug text-slate-500">ขวดซอสหน้าบาร์ที่ป้ายสติกเกอร์ครบกำหนดวันนี้: ใช้หมดพอดีจะไม่ตัดของเสีย หรือชั่งก้นขวดที่เททิ้งเป็นกรัม/มล.จริง</p>
                {(board?.sauces ?? []).filter((sauce) => (sauce.expiresAt || "").slice(0, 10) === props.workDate).map((sauce) => (
                  <ExpiredSauceClear key={sauce.code} sauce={sauce} branch={props.branch} brand={brand || "LUCKY_CUP"} workDate={props.workDate} actorSource={props.actorSource} onDone={() => { void live.refresh(); reload(); }} />
                ))}
              </>
            ) : (
              <>
            <EodWasteBreakdown breakdown={live.snapshot?.eodWaste ?? null} showCost={props.actorSource !== "liff" && live.snapshot?.viewer.canViewCostPrice === true} />
            <BaseWasteList branch={props.branch} workDate={props.workDate} staffName={props.staffName} onProgress={setWasteProgress} onConfirm={() => { void confirmWasteSection(); }} />
            <WriteOffButton branch={props.branch} workDate={props.workDate} actorSource={props.actorSource} brand={props.brandLock ?? "LUCKY_CUP"} staffName={props.staffName} locations={board?.locations ?? []} onDone={() => { void live.refresh(); setConfirmTick((value) => value + 1); reload(); }} />
            <WriteOffBreakdownCard branch={props.branch} workDate={props.workDate} brand={props.brandLock ?? "LUCKY_CUP"} actorSource={props.actorSource} showCost={false} onChanged={() => { void live.refresh(); reload(); }} />
            <p className="text-[11px] leading-snug text-slate-500">ขวดซอสหน้าบาร์ที่ป้ายสติกเกอร์ครบกำหนดวันนี้: ใช้หมดพอดีจะไม่ตัดของเสีย หรือชั่งก้นขวดที่เททิ้งเป็นกรัม/มล.จริง</p>
            {(board?.sauces ?? []).filter((sauce) => (sauce.expiresAt || "").slice(0, 10) === props.workDate).map((sauce) => (
              <ExpiredSauceClear key={sauce.code} sauce={sauce} branch={props.branch} brand={brand || "LUCKY_CUP"} workDate={props.workDate} actorSource={props.actorSource} onDone={() => { void live.refresh(); reload(); }} />
            ))}
              </>
            )}
          </SectionFold>
        </>
      )}
    </section>
    </SectionAuthorPicker>
  );
}

function CountRow(props: { line: FnbZoneCountLine; qty: Record<string, string>; setQty: (value: Record<string, string>) => void; onRetro?: (qty: number) => void; instant?: { branch: string; workDate: string; stage: "OPENING" | "CLOSING" } }) {
  const key = `${props.line.locationCode}|${props.line.itemId}`;
  const timer = useRef(0);
  const [mark, setMark] = useState("");
  function remember(value: string) {
    props.setQty({ ...props.qty, [key]: value });
    if (!props.instant) return;
    setMark("⏳");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void postFnbInstantSave({
        action: "DISPLAY_ITEM_COUNT",
        branchCode: props.instant?.branch,
        workDate: props.instant?.workDate,
        stageCode: props.instant?.stage,
        itemId: props.line.itemId,
        locationCode: props.line.locationCode,
        countedQty: Number(value) || 0,
      }).then((saved) => setMark(saved.ok ? "☁️ บันทึกแล้ว" : ""));
    }, 700);
  }
  const [carton, setCarton] = useState(false);
  const typed = props.qty[key];
  const counted = typed === undefined || typed === "" ? props.line.countedQty : Number(typed);
  const missing = counted == null || Number.isNaN(counted) ? 0 : props.line.expectedQty - counted;
  const extra = counted == null || Number.isNaN(counted) ? 0 : counted - props.line.expectedQty;
  const unit = props.line.isCatchWeight ? (props.line.pieceLabel || "ลูก") : "ชิ้น";
  return (
    <div className={`rounded-lg border-l-4 p-3 text-sm odd:bg-white even:bg-slate-50 ${missing > 0 ? "!bg-red-50/95 border-l-red-600 text-red-950" : extra > 0 ? "!bg-amber-50/90 border-l-amber-500" : "border-l-emerald-500"}`}>
      <p className="font-medium">{props.line.shortCode} {props.line.nameTh}</p>
      {props.line.isCatchWeight ? <p>ควรเหลือ {props.line.expectedQty} {unit}</p> : <p>เปิดเช้า {props.line.openingQty} + เบิกเติม {props.line.replenishedQty} − ขาย POS {props.line.posSoldQty} − ตัดเสีย {props.line.writeOffQty} = ควรเหลือ {props.line.expectedQty}</p>}
      {props.line.writeOffQty > 0 ? <p className="font-semibold text-red-600">ตัดเสีย {props.line.writeOffQty}</p> : null}
      {missing > 0 ? <p className="font-semibold text-red-600">🔴 ขาด -{missing} {unit}</p> : extra > 0 ? <p className="font-semibold text-amber-700">🟠 เกิน +{extra} {unit}</p> : counted != null ? <p className="font-semibold text-emerald-700">🟢 ครบตรง</p> : null}
      {props.line.isCatchWeight ? (
        <div className="mt-2 space-y-2">
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={carton} onChange={(event) => setCarton(event.target.checked)} /> นับลังปิดเป็น กก.</label>
          {carton ? (
            <FnbQtyInput allowDecimal unit="กก." onChange={(value) => {
              const pieces = Math.round(((Number(value) || 0) * 1000) / (props.line.avgGrossGrams || 110));
              remember(String(pieces));
            }} />
          ) : (
            <FnbQtyInput value={props.qty[key] ?? (props.line.countedQty == null ? "" : String(props.line.countedQty))} unit={unit} onChange={remember} />
          )}
          {carton && props.qty[key] ? <p>คิดเป็น {props.qty[key]} {unit}</p> : null}
        </div>
      ) : <span className="mt-2 flex items-center gap-2"><input className={field} type="number" step={props.line.allowDecimal ? "0.01" : "1"} placeholder="ยอดนับจริง" value={props.qty[key] ?? (props.line.countedQty ?? "")} onChange={(event) => remember(event.target.value)} onBlur={(event) => remember(event.target.value)} />{mark ? <span className="text-xs text-emerald-700">{mark}</span> : null}</span>}
      {extra > 0 && props.onRetro ? <button type="button" className="mt-2 rounded-md border px-2 py-1" onClick={() => props.onRetro?.(extra)}>➕ บันทึกเบิกเติมจากคลังหลังร้านย้อนหลัง {extra} {unit}</button> : null}
    </div>
  );
}

const NIGHT_WASTE = [
  { code: "JT", name: "เบสชามะลิ", uom: "ml" },
  { code: "BT", name: "เบสชาดำ", uom: "ml" },
  { code: "MMK", name: "เบสมัทฉะนม", uom: "ml" },
  { code: "ML", name: "เบสมัทฉะเพียว", uom: "ml" },
  { code: "LEM", name: "เลมอนสด (เนื้อหั่นเหลือ ชั่งเป็นกรัม)", uom: "g" },
] as const;

function BaseWasteList(props: { branch: string; workDate: string; staffName: string; onProgress: (progress: { done: number; total: number }) => void; onConfirm: () => void }) {
  const live = useLiveBranch();
  const [localSaved, setLocalSaved] = useState<Record<string, boolean>>({});
  const rows = NIGHT_WASTE.map((item) => {
    const shortage = (live.snapshot?.shortages ?? []).find((row) => row.status !== "RESTOCKED_RESOLVED" && row.targetCode === item.code);
    const savedRow = (live.snapshot?.waste ?? []).find((row) => row.itemCode === item.code && (row.photoUrl || row.isSoldOutZero));
    return { ...item, shortage: Boolean(shortage), saved: Boolean(savedRow) || localSaved[item.code] === true, savedQty: savedRow?.qty ?? 0, savedPhoto: savedRow?.photoUrl ?? "", soldOut: savedRow?.isSoldOutZero === true };
  });
  const required = rows.filter((item) => !item.shortage);
  const done = required.filter((item) => item.saved).length;
  useEffect(() => {
    props.onProgress({ done, total: required.length });
  }, [done, required.length, props.onProgress]);
  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold text-slate-700">บันทึกแล้ว {done} / {required.length} รายการ</p>
      {rows.map((item) => {
        if (item.shortage) return <p key={item.code} className="rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-600">{item.code} · {item.name} · เททิ้ง 0 {item.uom} · ของหมดคลังสาขา</p>;
        return <BaseWasteRow key={item.code} {...item} branch={props.branch} workDate={props.workDate} staffName={props.staffName} onSaved={() => setLocalSaved((current) => ({ ...current, [item.code]: true }))} />;
      })}
      <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" onClick={props.onConfirm}>ยืนยันหมวดที่ 4</button>
    </div>
  );
}

function BaseWasteRow(props: { code: string; name: string; uom: string; branch: string; workDate: string; staffName: string; savedQty: number; savedPhoto: string; soldOut: boolean; onSaved?: () => void }) {
  const draft = readSectionDraft(props.branch, props.workDate, `WASTE_${props.code}`);
  const fromServer = Boolean(props.savedPhoto);
  const [qty, setQty] = useState(fromServer ? String(props.savedQty) : draft.qty || "");
  const [photo, setPhoto] = useState(props.savedPhoto || draft.photo || "");
  const [isSoldOut, setIsSoldOut] = useState(fromServer ? props.soldOut || props.savedQty === 0 : draft.soldOut === "1");
  const [saved, setSaved] = useState(fromServer || draft.saved === "1");
  const [busy, setBusy] = useState(false);
  const [editReason, setEditReason] = useState("");
  useEffect(() => {
    if (!props.savedPhoto || photo) return;
    setPhoto(props.savedPhoto);
    setQty(String(props.savedQty));
    setIsSoldOut(props.soldOut || props.savedQty === 0);
    setSaved(true);
  }, [props.savedPhoto, props.savedQty, props.soldOut, photo]);
  async function commit() {
    if (qty.trim() === "") { toast.error("กรุณากรอกปริมาณที่เททิ้ง หรือกดปุ่ม ✨ ขายหมดเกลี้ยง"); return; }
    if (!photo) { toast.error("กรุณาถ่ายรูปชั่งของเหลือ (หรือรูปเหยือก/ภาชนะเปล่ากรณีขายหมดเกลี้ยง) ก่อนกดบันทึก"); return; }
    const amount = Number(qty);
    if (!Number.isFinite(amount) || amount < 0) { toast.error("กรุณากรอกปริมาณที่เททิ้ง หรือกดปุ่ม ✨ ขายหมดเกลี้ยง"); return; }
    const revising = fromServer && (qty !== String(props.savedQty) || photo !== props.savedPhoto);
    if (revising && editReason.trim().length < 4) { toast.error("ระบุเหตุผลการแก้ไขอย่างน้อย 4 ตัวอักษร"); return; }
    setBusy(true);
    const result = await postFnbInstantSave({
      action: "SINGLE_WASTE_ITEM",
      branchCode: props.branch,
      workDate: props.workDate,
      itemCode: props.code,
      qty: amount,
      uom: props.uom,
      photoUrl: photo,
    });
    setBusy(false);
    if (!result.ok) { toast.error(result.error || "บันทึกเททิ้งไม่สำเร็จ"); return; }
    if (revising) {
      const stamped = await stampDailyWasteEditReasonAction({ branchCode: props.branch, workDate: props.workDate, reason: editReason.trim() });
      if (stamped.error || !stamped.data.ok) { toast.error(stamped.error || "บันทึกเหตุผลการแก้ไขไม่สำเร็จ"); return; }
    }
    writeSectionDraft(props.branch, props.workDate, `WASTE_${props.code}`, { qty, photo, saved: "1", soldOut: amount === 0 ? "1" : "" });
    props.onSaved?.();
    setSaved(true);
    setIsSoldOut(amount === 0);
  }
  return (
    <div className={`space-y-2 rounded-lg border p-3 ${saved ? "border-emerald-500 bg-emerald-50" : "bg-white"}`}>
      <p className="font-semibold">{props.code} · {props.name}</p>
      <div className="flex flex-wrap items-center gap-2">
        <FnbQtyInput allowDecimal value={qty} unit={props.uom} onChange={(value) => { setQty(value); setSaved(false); if (value.trim() !== "0") setIsSoldOut(false); }} />
        <button type="button" className={`rounded-md px-3 py-2 text-sm font-semibold ${isSoldOut ? "bg-emerald-600 text-white" : "border border-emerald-600 text-emerald-800"}`} onClick={() => { setQty("0"); setIsSoldOut(true); setSaved(false); }}>✨ ขายหมดเกลี้ยง (0 {props.uom})</button>
      </div>
      {isSoldOut ? <p className="text-sm font-medium text-emerald-800">📷 กรุณาถ่ายรูปเหยือก/ภาชนะเปล่าแนบเป็นหลักฐาน (มาตรฐานเดียวกับการชั่งเททิ้ง)</p> : null}
      <LiveWatermarkCamera branchCode={props.branch} stage="CLOSING" staffName={props.staffName} taskTitle={`เททิ้ง ${props.code}`} liveCameraOnly value={photo} onUploaded={(url) => { setPhoto(url); setSaved(false); }} onRemoved={() => { setPhoto(""); setSaved(false); }} />
      {fromServer && (qty !== String(props.savedQty) || photo !== props.savedPhoto) ? <label className="text-sm">เหตุผลการแก้ไข *<input className="mt-1 h-10 w-full rounded-md border px-2" value={editReason} placeholder="อย่างน้อย 4 ตัวอักษร" onChange={(event) => setEditReason(event.target.value)} /></label> : null}
      <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" disabled={busy} onClick={() => { void commit(); }}>{busy ? "กำลังบันทึก..." : "💾 บันทึกรายการนี้"}</button>
      {saved && Number(qty) === 0 ? <p className="text-sm font-semibold text-emerald-800">✅ บันทึกแล้ว · ✨ ขายหมดเกลี้ยง (0 {props.uom}) พร้อมรูปภาชนะเปล่า</p> : saved ? <p className="text-sm font-semibold text-emerald-800">✅ บันทึกแล้ว · เททิ้ง {qty} {props.uom}</p> : null}
    </div>
  );
}

function ExpiredSauceClear(props: { sauce: FnbSauceWatch; branch: string; brand: string; workDate: string; actorSource: "desktop" | "liff"; onDone: () => void }) {
  const [waste, setWaste] = useState("");
  const [busy, setBusy] = useState(false);
  const [weigh, setWeigh] = useState(false);
  async function dump(qty: number) {
    if (!props.sauce.itemId) { toast.error("ยังไม่พบวัตถุดิบของขวดนี้"); return; }
    setBusy(true);
    const saved = await confirmSauceLotAction({
      branchCode: props.branch,
      brandCode: props.brand,
      workDate: props.workDate,
      itemId: props.sauce.itemId,
      mode: "DUMP",
      wasteQty: qty,
      note: qty > 0 ? "ชั่งของเหลือเททิ้ง" : "ใช้หมดขวดพอดี",
      actorSource: props.actorSource,
      brandLock: props.brand,
    });
    setBusy(false);
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกขวดซอสไม่สำเร็จ"); return; }
    toast.success(qty > 0 ? `เททิ้ง ${props.sauce.code} ${qty} ${props.sauce.countUom}` : `${props.sauce.code} ใช้หมดขวดพอดี`);
    props.onDone();
  }
  return (
    <article className="space-y-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm">
      <p className="font-semibold">{props.sauce.code} · {props.sauce.nameTh}</p>
      <p className="text-[11px] leading-snug text-slate-600">ป้ายสติกเกอร์ครบกำหนดวันนี้ เคลียร์ขวดหน้าบาร์: ใช้หมดพอดีไม่ตัดของเสีย หรือชั่งก้นขวดที่เททิ้งเป็นกรัม/มล.จริง</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-white disabled:opacity-60" disabled={busy} onClick={() => void dump(0)}>✅ ใช้หมดขวดพอดี</button>
        <button type="button" className="rounded-md border px-3 py-2" onClick={() => setWeigh(true)}>🗑️ ชั่งของเหลือเททิ้ง (กรัม/มล.)</button>
      </div>
      {weigh ? (
        <div className="flex flex-wrap items-center gap-2">
          <input className="h-10 w-28 rounded-md border px-2" inputMode="decimal" placeholder={props.sauce.countUom || "กรัม"} value={waste} onChange={(event) => setWaste(event.target.value)} />
          <button type="button" className="rounded-md bg-rose-700 px-3 py-2 text-white disabled:opacity-60" disabled={busy} onClick={() => void dump(Math.max(0, Number(waste) || 0))}>บันทึกเททิ้ง</button>
        </div>
      ) : null}
    </article>
  );
}
