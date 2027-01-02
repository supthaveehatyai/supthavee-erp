"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { confirmChatornMorningBaseCarryAction, getChatornBaseCarryContextAction, saveChatornClosingBaseCarryAction } from "@/lib/actions/fnb-chatorn-overnight";
import { chatornBrewPresetsForBase, computeChatornBaseBalance, formatChatornVolumeWithLiters, type ChatornBaseCarryItemContext } from "@/lib/system/pure/chatorn-base-carry";
import { LiveWatermarkCamera } from "@/components/fnb/live-watermark-camera";
import { FnbQtyInput } from "@/components/fnb/fnb-qty-input";
import { ProduceSliceFields } from "@/components/fnb/produce-slice-form";
import { ShortagePicker } from "@/components/fnb/shortage-picker";
import { LockedSectionCard } from "@/components/fnb/section-confirm-card";
import { crewAssist, useLiveBranch } from "@/components/fnb/shift-crew-bar";
import { useSectionAuthor } from "@/components/fnb/section-author-picker";
import type { FnbStageConfirmation } from "@/types/fnb";

const MAROON = "#6B0F1A";

type FruitLine = { itemId: string; code: string; name: string; label: string; usablePerPiece: number; pieces: number; grams: number };

function mlText(value: number, baseCode?: string): string {
  const rounded = Math.round(value);
  if (rounded >= 6000 || baseCode === "SJ" || baseCode === "PL") return formatChatornVolumeWithLiters(rounded, baseCode);
  const unit = baseCode === "SJ" ? "g" : "ml";
  return `${rounded.toLocaleString("th-TH")} ${unit}`;
}

function uomWord(baseCode?: string): string {
  return baseCode === "SJ" ? "กรัม (g)" : "ml";
}

function morningSummary(row: FnbStageConfirmation): string {
  const bases = Array.isArray(row.payload.bases) ? row.payload.bases : [];
  return bases.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const rec = item as Record<string, unknown>;
    const code = String(rec.code ?? "");
    const name = String(rec.name ?? code);
    const carry = Number(rec.carryFromNightMl) || 0;
    const added = Number(rec.morningAddedMl) || 0;
    const ready = Number(rec.ml) || carry + added;
    const extra = added > 0 ? ` + ทำเสริมเช้า ${mlText(added, code)}` : "";
    return [`${code} · ${name} -> พร้อมขาย ${mlText(ready, code)} (ยกมา ${mlText(carry, code)}${extra})`];
  }).join("\n") || "ตรวจรับเบสเปิดร้านแล้ว";
}

export function ChatornOpeningBaseCarryCard(props: {
  branch: string;
  workDate: string;
  actorSource: "desktop" | "liff";
  staffName: string;
  fruits: FruitLine[];
  savedRow: FnbStageConfirmation | null;
  canRevise: boolean;
  reopen: boolean;
  onRequestRevise: () => void;
  onConfirmed: () => void;
}) {
  const live = useLiveBranch();
  const author = useSectionAuthor();
  const [busy, start] = useTransition();
  const [bases, setBases] = useState<ChatornBaseCarryItemContext[]>([]);
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<Record<string, number>>({});
  const [slices, setSlices] = useState<Record<string, { pieces: string; grams: string }>>({});
  const [basePhoto, setBasePhoto] = useState("");
  const [producePhoto, setProducePhoto] = useState("");
  const [openBases, setOpenBases] = useState<Set<string>>(() => new Set());
  const [fruitsOpen, setFruitsOpen] = useState(false);
  useEffect(() => {
    let active = true;
    void getChatornBaseCarryContextAction({ branchCode: props.branch, workDate: props.workDate, actorSource: props.actorSource }).then((loaded) => {
      if (!active) return;
      setBases(loaded.data.bases);
      setError(loaded.error ?? "");
      const nextConfirmed: Record<string, string> = {};
      const nextAdded: Record<string, number> = {};
      for (const base of loaded.data.bases) {
        nextConfirmed[base.baseCode] = String(base.morningConfirmedMl ?? base.carryFromLastNightMl);
        nextAdded[base.baseCode] = base.morningAddedMl || 0;
      }
      setConfirmed(nextConfirmed);
      setAdded(nextAdded);
    });
    return () => { active = false; };
  }, [props.branch, props.workDate, props.actorSource, props.reopen]);
  if (props.savedRow && !props.reopen) {
    return <LockedSectionCard hideTitle row={props.savedRow} summary={morningSummary(props.savedRow)} onRevise={props.canRevise ? props.onRequestRevise : undefined} />;
  }
  const needsMorningPhoto = bases.some((base) => (added[base.baseCode] || 0) > 0);
  const sliced = props.fruits.filter((fruit) => Math.trunc(Number(slices[fruit.itemId]?.pieces) || 0) > 0);
  return (
    <div className="space-y-3">
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
      {bases.map((base) => {
        const carry = Math.max(0, Math.round(base.carryFromLastNightMl));
        const morningAddMl = added[base.baseCode] || 0;
        const isOpen = openBases.has(base.baseCode);
        return (
          <article key={base.baseCode} className="space-y-2 rounded-xl border border-[#6B0F1A]/20 bg-[#6B0F1A]/5 p-3 text-sm">
            <button
              type="button"
              className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
              onClick={() => setOpenBases((current) => {
                const next = new Set(current);
                if (next.has(base.baseCode)) next.delete(base.baseCode);
                else next.add(base.baseCode);
                return next;
              })}
            >
              <p className="font-bold" style={{ color: MAROON }}>{base.baseCode} · {base.baseNameTh}</p>
              <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-[#6B0F1A] ring-1 ring-[#6B0F1A]/20">
                พร้อมขาย {mlText((Math.max(0, Math.round(Number(confirmed[base.baseCode]) || 0)) + morningAddMl), base.baseCode)} · {isOpen ? "พับ ⌃" : "กาง ⌄"}
              </span>
            </button>
            <div className={isOpen ? "space-y-2 pt-2 border-t border-[#6B0F1A]/15" : "hidden"}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              {base.carrySourceDate ? (
                <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-[#6B0F1A] ring-1 ring-[#6B0F1A]/20">
                  🌙 ยกยอดจากปิดร้านเมื่อคืน: {mlText(carry, base.baseCode)} · เหลือเดิม {mlText(base.lastNightLeftoverMl, base.baseCode)} + ต้มบ่มเมื่อคืน {mlText(base.lastNightOvernightBrewedMl, base.baseCode)}
                </span>
              ) : (
                <span className="rounded-full bg-white px-2 py-0.5 text-xs text-slate-600 ring-1 ring-slate-200">ยังไม่มีบันทึกยกยอดจากเมื่อคืน</span>
              )}
            </div>
            <label className="block text-sm">ตรวจรับเบสในตู้เย็นพร้อมขายเช้านี้ ({uomWord(base.baseCode)})
              <span className="mt-1 flex items-center gap-2">
                <FnbQtyInput className="h-10 w-28" value={confirmed[base.baseCode] ?? String(carry)} onChange={(value) => setConfirmed((current) => ({ ...current, [base.baseCode]: value }))} />
                <strong>{base.baseCode === "SJ" ? "g" : "ml"}</strong>
              </span>
            </label>
            <div>
              <p className="mb-1 text-xs font-semibold text-slate-700">ต้ม/ชงเสริมตอนเช้า (เฉพาะกรณีของเมื่อคืนไม่พอ)</p>
              <div className="flex flex-wrap gap-1">
                {chatornBrewPresetsForBase(base.baseCode, base.yieldQtyMl).map((preset) => (
                  <button key={`${base.baseCode}-${preset.ml}`} type="button" className={`rounded-full px-3 py-1 text-xs ${morningAddMl === preset.ml ? "text-white" : "bg-white ring-1 ring-slate-200"}`} style={morningAddMl === preset.ml ? { backgroundColor: MAROON } : undefined} onClick={() => setAdded((current) => ({ ...current, [base.baseCode]: preset.ml }))}>
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
            <ShortagePicker branch={props.branch} brand="CHATORN" workDate={props.workDate} actorSource={props.actorSource} section="SEC_1" targetKey={base.baseCode} code={base.baseCode} name={base.baseNameTh} onReported={() => { void live.refresh(); }} />
            </div>
          </article>
        );
      })}
      {needsMorningPhoto ? (
        <div>
          <p className="mb-1 text-xs text-slate-600">📷 รูปเบสที่ต้มเสริมตอนเช้า</p>
          <LiveWatermarkCamera branchCode={props.branch} stage="OPENING" staffName={props.staffName} taskTitle="ต้มเสริมเบสเปิดร้าน" taskKey="CHATORN_MORNING_ADD" liveCameraOnly value={basePhoto} onUploaded={setBasePhoto} onRemoved={() => setBasePhoto("")} />
        </div>
      ) : null}
      {props.fruits.length > 0 ? (
        <div className="space-y-2 rounded-xl border border-[#6B0F1A]/20 bg-[#6B0F1A]/5 p-3">
          <button type="button" className="flex w-full items-center justify-between gap-2 text-left text-sm font-semibold" onClick={() => setFruitsOpen((current) => !current)}>
            <span>🍋 หั่นผลไม้สดเปิดร้าน ({sliced.length > 0 ? `บันทึกแล้ว ${sliced.length} รายการ` : "กดกางเมื่อมีการหั่น"}) · {fruitsOpen ? "พับ ⌃" : "กาง ⌄"}</span>
          </button>
          <div className={fruitsOpen ? "space-y-2 pt-2 border-t border-[#6B0F1A]/15" : "hidden"}>
          {props.fruits.map((fruit) => {
            const row = slices[fruit.itemId] ?? { pieces: "0", grams: "" };
            return (
              <div key={fruit.itemId} className="rounded-lg bg-slate-50 p-2">
                <p className="mb-1 text-sm font-semibold">{fruit.code} · {fruit.name}</p>
                <ProduceSliceFields
                  label={fruit.label}
                  usablePerPiece={fruit.usablePerPiece}
                  pieces={row.pieces}
                  grams={row.grams}
                  onPieces={(value) => setSlices((current) => ({ ...current, [fruit.itemId]: { pieces: value, grams: current[fruit.itemId]?.grams ?? "" } }))}
                  onGrams={(value) => setSlices((current) => ({ ...current, [fruit.itemId]: { pieces: current[fruit.itemId]?.pieces ?? "0", grams: value } }))}
                />
              </div>
            );
          })}
          {sliced.length > 0 ? (
            <div>
              <p className="mb-1 text-xs text-slate-600">📷 รูปชั่งผลไม้หั่นบนตาชั่งดิจิทัล</p>
              <LiveWatermarkCamera branchCode={props.branch} stage="OPENING" staffName={props.staffName} taskTitle="หั่นผลไม้เปิดร้าน" taskKey="CHATORN_MORNING_FRUIT" liveCameraOnly value={producePhoto} onUploaded={setProducePhoto} onRemoved={() => setProducePhoto("")} />
            </div>
          ) : null}
          </div>
        </div>
      ) : null}
      <button type="button" className="rounded-md px-3 py-2 text-sm text-white disabled:opacity-60" style={{ backgroundColor: MAROON }} disabled={busy} onClick={() => start(async () => {
        if (needsMorningPhoto && !basePhoto) { toast.error("กรุณาถ่ายรูปเบสที่ต้มเสริมตอนเช้าก่อนยืนยัน"); return; }
        if (sliced.length > 0 && !producePhoto) { toast.error("กรุณาถ่ายรูปผลไม้หั่นก่อนยืนยัน"); return; }
        const assist = crewAssist(live);
        const saved = await confirmChatornMorningBaseCarryAction({
          branchCode: props.branch,
          workDate: props.workDate,
          actorSource: props.actorSource,
          clientShiftSlot: live.shiftSlot,
          enteredByName: author.name,
          isEdit: props.reopen || Boolean(assist.isEdit),
          editReason: props.reopen ? live.assistReason : assist.editReason,
          assistReason: assist.assistReason,
          basePhotoUrl: basePhoto || undefined,
          producePhotoUrl: producePhoto || undefined,
          lines: bases.map((base) => ({
            baseCode: base.baseCode,
            confirmedCarryMl: Math.max(0, Math.round(Number(confirmed[base.baseCode]) || 0)),
            morningAddMl: added[base.baseCode] || 0,
          })),
          fruits: props.fruits.map((fruit) => ({
            ...fruit,
            pieces: Math.trunc(Number(slices[fruit.itemId]?.pieces) || 0),
            grams: Number(slices[fruit.itemId]?.grams) || 0,
          })),
        });
        if (saved.error || !saved.data.ok) { toast.error(saved.error || "ยืนยันรับยอดเบสเปิดร้านไม่สำเร็จ"); return; }
        if (saved.data.stickers.length > 0) toast.success(saved.data.stickers.join(" · "));
        toast.success("ยืนยันรับยอดเบสเปิดร้านแล้ว");
        props.onConfirmed();
      })}>{busy ? "กำลังบันทึก..." : "💾 ยืนยันรับยอดเบสเปิดร้าน (หมวดที่ 1)"}</button>
    </div>
  );
}

export function ChatornClosingOvernightBaseDesk(props: {
  branch: string;
  workDate: string;
  actorSource: "desktop" | "liff";
  staffName: string;
  savedConfirmation: FnbStageConfirmation | null;
  onConfirmed: () => void;
}) {
  const live = useLiveBranch();
  const author = useSectionAuthor();
  const [busy, start] = useTransition();
  const [bases, setBases] = useState<ChatornBaseCarryItemContext[]>([]);
  const [photos, setPhotos] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [askEdit, setAskEdit] = useState(false);
  const [editReason, setEditReason] = useState("");
  const [leftover, setLeftover] = useState<Record<string, string>>({});
  const [discarded, setDiscarded] = useState<Record<string, string>>({});
  const [brewed, setBrewed] = useState<Record<string, number>>({});
  const [customBrew, setCustomBrew] = useState<Record<string, string>>({});
  const [customLeafKg, setCustomLeafKg] = useState<Record<string, string>>({});
  const [showDiscard, setShowDiscard] = useState<Record<string, boolean>>({});
  const [photoUrl, setPhotoUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [stickers, setStickers] = useState<string[]>([]);
  const [openBases, setOpenBases] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let active = true;
    void getChatornBaseCarryContextAction({ branchCode: props.branch, workDate: props.workDate, actorSource: props.actorSource }).then((loaded) => {
      if (!active) return;
      setBases(loaded.data.bases);
      setPhotos(loaded.data.closingPhotoUrls);
      setError(loaded.error ?? "");
      const nextLeftover: Record<string, string> = {};
      const nextDiscarded: Record<string, string> = {};
      const nextBrewed: Record<string, number> = {};
      for (const base of loaded.data.bases) {
        nextLeftover[base.baseCode] = String(base.savedTonight?.leftoverGoodMl ?? 0);
        nextDiscarded[base.baseCode] = String(base.savedTonight?.discardedExpiredMl ?? 0);
        nextBrewed[base.baseCode] = Math.max(0, (base.savedTonight?.brewedTonightMl ?? 0) - (base.preLoggedEveningSteepMl || 0));
      }
      setLeftover(nextLeftover);
      setDiscarded(nextDiscarded);
      setBrewed(nextBrewed);
      if (loaded.data.closingPhotoUrls[0]) setPhotoUrl(loaded.data.closingPhotoUrls[0]);
    });
    return () => { active = false; };
  }, [props.branch, props.workDate, props.actorSource, props.savedConfirmation?.confirmedAt, editing]);
  const confirmed = Boolean(props.savedConfirmation) && !editing;
  if (confirmed) {
    return (
      <article className="space-y-2 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-950">
        {error ? <p className="text-sm text-red-700">{error}</p> : null}
        <p className="font-semibold">สรุปเบสคงเหลือยกยอดและต้มบ่มข้ามคืน</p>
        {bases.map((base) => {
          const saved = base.savedTonight;
          const leftoverMl = saved?.leftoverGoodMl ?? 0;
          const brewedMl = saved?.brewedTonightMl ?? 0;
          const carryMl = saved?.carryToTomorrowMl ?? leftoverMl + brewedMl;
          return (
            <p key={base.baseCode}>
              <strong>{base.baseCode} · {base.baseNameTh}</strong> · คงเหลือวันนี้ {mlText(leftoverMl, base.baseCode)} + ต้มเพิ่มคืนนี้ {mlText(brewedMl, base.baseCode)} = ยกยอดไปพรุ่งนี้ {mlText(carryMl, base.baseCode)} · ใช้ขายวันนี้ ~{mlText(saved?.impliedConsumedMl ?? 0, base.baseCode)}
            </p>
          );
        })}
        {stickers.length > 0 ? <p className="text-xs">สติกเกอร์: {stickers.join(" · ")}</p> : null}
        {photos[0] ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={photos[0]} alt="" className="h-20 w-20 rounded-lg object-cover" />
        ) : null}
        <button type="button" className="font-semibold underline" onClick={() => { setAskEdit(true); setEditReason(""); }}>✏️ แก้ไขยอดเบสคงเหลือ / ยอดต้มข้ามคืน</button>
        {askEdit ? (
          <div className="space-y-2">
            <label className="block text-sm">เหตุผลการแก้ไข *
              <input className="mt-1 h-10 w-full rounded-md border px-2" value={editReason} placeholder="อย่างน้อย 4 ตัวอักษร" onChange={(event) => setEditReason(event.target.value)} />
            </label>
            <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" onClick={() => {
              if (editReason.trim().length < 4) { toast.error("ระบุเหตุผลการแก้ไขอย่างน้อย 4 ตัวอักษร"); return; }
              setEditing(true);
              setAskEdit(false);
            }}>ยืนยันเหตุผลและเปิดแก้ไข</button>
          </div>
        ) : null}
      </article>
    );
  }
  return (
    <div className="space-y-3">
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
      {bases.map((base) => {
        const leftoverGoodMl = Math.max(0, Math.round(Number(leftover[base.baseCode]) || 0));
        const discardedExpiredMl = Math.max(0, Math.round(Number(discarded[base.baseCode]) || 0));
        const additionalClosingBrewMl = Math.max(0, Math.round(brewed[base.baseCode] || Number(customBrew[base.baseCode]) || 0));
        const preLoggedEveningSteepMl = Math.max(0, Math.round(base.preLoggedEveningSteepMl || 0));
        const totalOvernightBrewMl = preLoggedEveningSteepMl + additionalClosingBrewMl;
        const bal = computeChatornBaseBalance({
          openingAvailableMl: base.openingAvailableMl,
          middayBrewedMl: base.middayBrewedMl,
          leftoverGoodMl,
          discardedExpiredMl,
          preLoggedEveningSteepMl,
          brewedTonightMl: additionalClosingBrewMl,
        });
        const isOpen = openBases.has(base.baseCode);
        return (
          <article key={base.baseCode} className="space-y-2 rounded-xl border border-[#6B0F1A]/20 bg-[#6B0F1A]/5 p-3 text-sm">
            <button
              type="button"
              className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
              onClick={() => setOpenBases((current) => {
                const next = new Set(current);
                if (next.has(base.baseCode)) next.delete(base.baseCode);
                else next.add(base.baseCode);
                return next;
              })}
            >
              <p className="font-bold" style={{ color: MAROON }}>{base.baseCode} · {base.baseNameTh}</p>
              <span className="flex flex-wrap items-center justify-end gap-1">
                {preLoggedEveningSteepMl > 0 ? (
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-950 ring-1 ring-emerald-200">
                    ✅ ต้มบ่มล่วงหน้า {formatChatornVolumeWithLiters(preLoggedEveningSteepMl, base.baseCode)}
                  </span>
                ) : null}
                <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-emerald-900 ring-1 ring-emerald-200">
                  🌅 ยกยอดพรุ่งนี้ {mlText(bal.carryToTomorrowMl, base.baseCode)} (เหลือ {mlText(leftoverGoodMl, base.baseCode)} + ต้มบ่ม {mlText(totalOvernightBrewMl, base.baseCode)}) · {isOpen ? "พับ ⌃" : "กาง ⌄"}
                </span>
              </span>
            </button>
            <div className={isOpen ? "space-y-2 pt-2 border-t border-[#6B0F1A]/15" : "hidden"}>
            <p className="rounded-lg bg-white px-2 py-1 text-xs text-slate-700">ยอดต้นวัน {mlText(base.openingAvailableMl, base.baseCode)} + ทำเพิ่มระหว่างวัน {mlText(base.middayBrewedMl, base.baseCode)} = รวมเบสวันนี้ {mlText(bal.totalPoolTodayMl, base.baseCode)}</p>
            {preLoggedEveningSteepMl > 0 ? (
              <p className="rounded-lg bg-emerald-100 px-2 py-1 text-xs font-semibold text-emerald-950">✅ บันทึกต้มบ่มล่วงหน้าไว้แล้วจากหน้าต้มเบส: {formatChatornVolumeWithLiters(preLoggedEveningSteepMl, base.baseCode)} (ตัดสต็อกใบชาแล้ว — ไม่ต้องกดซ้ำด้านล่าง เว้นแต่มีต้มเพิ่มอีกรอบ)</p>
            ) : null}
            <div className="space-y-1">
              <p className="font-semibold">🫙 เบสคงเหลือวันนี้ที่เก็บใช้ต่อพรุ่งนี้ ({uomWord(base.baseCode)})</p>
              <div className="flex flex-wrap items-center gap-2">
                <FnbQtyInput className="h-10 w-28" value={leftover[base.baseCode] ?? "0"} onChange={(value) => setLeftover((current) => ({ ...current, [base.baseCode]: value }))} />
                <button type="button" className="rounded-full bg-white px-3 py-1 text-xs ring-1 ring-slate-200" onClick={() => setLeftover((current) => ({ ...current, [base.baseCode]: "0" }))}>✨ ขายหมดเกลี้ยง (0 {base.baseCode === "SJ" ? "g" : "ml"})</button>
              </div>
              <button type="button" className="text-xs font-semibold underline" onClick={() => setShowDiscard((current) => ({ ...current, [base.baseCode]: !current[base.baseCode] }))}>[+ มีเททิ้งเนื่องจากเสื่อม/ครบอายุ]</button>
              {showDiscard[base.baseCode] ? (
                <label className="block text-xs">เททิ้งเนื่องจากเสื่อม/ครบอายุ ({uomWord(base.baseCode)})
                  <span className="mt-1 flex items-center gap-2">
                    <FnbQtyInput className="h-10 w-28" value={discarded[base.baseCode] ?? "0"} onChange={(value) => setDiscarded((current) => ({ ...current, [base.baseCode]: value }))} />
                    <strong>{base.baseCode === "SJ" ? "g" : "ml"}</strong>
                  </span>
                </label>
              ) : null}
            </div>
            <div className="space-y-1">
              <p className="font-semibold">{preLoggedEveningSteepMl > 0 ? "🫖 ต้มบ่มเพิ่มอีกรอบตอนปิดร้าน (เฉพาะส่วนที่ยังไม่ได้กดในหน้าต้มเบส)" : "🫖 ต้ม/ชงเพิ่มรอบปิดร้านคืนนี้ (แช่เย็นบ่มไว้ขายพรุ่งนี้ — รองรับใบชา 1–4 กก.)"}</p>
              <div className="flex flex-wrap gap-1">
                {chatornBrewPresetsForBase(base.baseCode, base.yieldQtyMl).map((preset) => (
                  <button key={`${base.baseCode}-night-${preset.ml}`} type="button" className={`rounded-full px-3 py-1 text-xs ${additionalClosingBrewMl === preset.ml && !customBrew[base.baseCode] ? "text-white" : "bg-white ring-1 ring-slate-200"}`} style={additionalClosingBrewMl === preset.ml && !customBrew[base.baseCode] ? { backgroundColor: MAROON } : undefined} onClick={() => { setBrewed((current) => ({ ...current, [base.baseCode]: preset.ml })); setCustomBrew((current) => ({ ...current, [base.baseCode]: "" })); setCustomLeafKg((current) => ({ ...current, [base.baseCode]: "" })); }}>
                    {preset.label}
                  </button>
                ))}
              </div>
              <label className="block text-xs">หรือกรอกเอง ({uomWord(base.baseCode)})
                <FnbQtyInput className="mt-1 h-10 w-28" value={customBrew[base.baseCode] ?? ""} onChange={(value) => { setCustomBrew((current) => ({ ...current, [base.baseCode]: value })); setBrewed((current) => ({ ...current, [base.baseCode]: Math.max(0, Math.round(Number(value) || 0)) })); setCustomLeafKg((current) => ({ ...current, [base.baseCode]: "" })); }} />
              </label>
              {base.baseCode === "BT" ? (
                <label className="block text-xs">หรือระบุ กก. ใบชาไทย:
                  <span className="mt-1 flex items-center gap-2">
                    <input className="h-10 w-28 rounded-md border px-2" type="number" step="0.1" min="0.1" max="15" value={customLeafKg[base.baseCode] ?? ""} onChange={(event) => {
                      const kgText = event.target.value;
                      const kg = Number(kgText);
                      const ml = kg > 0 ? Math.round(kg * Math.max(base.yieldQtyMl, 1)) : 0;
                      setCustomLeafKg((current) => ({ ...current, [base.baseCode]: kgText }));
                      setCustomBrew((current) => ({ ...current, [base.baseCode]: ml > 0 ? String(ml) : "" }));
                      setBrewed((current) => ({ ...current, [base.baseCode]: ml }));
                    }} />
                    <span>กก. = {Math.max(0, Math.round(Number(customLeafKg[base.baseCode]) * Math.max(base.yieldQtyMl, 1) || 0)).toLocaleString("th-TH")} ml</span>
                  </span>
                </label>
              ) : null}
            </div>
            <p className="rounded-lg bg-white px-2 py-1 text-xs font-semibold text-emerald-900">
              🌅 ยกยอดพร้อมขายพรุ่งนี้รวม: {mlText(bal.carryToTomorrowMl, base.baseCode)} [คงเหลือวันนี้ {mlText(leftoverGoodMl, base.baseCode)} + ต้มบ่มเย็นนี้ {mlText(totalOvernightBrewMl, base.baseCode)}] · ใช้ขายวันนี้ ~{mlText(bal.impliedConsumedMl, base.baseCode)}
            </p>
            {bal.needsFefoSplit ? (
              <p className="rounded-lg bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-950">🏷️ แยกขวดเดิม ({mlText(leftoverGoodMl, base.baseCode)}) ไว้ด้านหน้าเพื่อใช้ก่อนขวดที่ต้มใหม่คืนนี้ ({mlText(totalOvernightBrewMl, base.baseCode)})</p>
            ) : null}
            </div>
          </article>
        );
      })}
      <div>
        <p className="mb-1 text-xs text-slate-600">📷 ถ่ายรูปชุดขวดเบสคงเหลือและเบสที่ต้มบ่มแช่เย็นเตรียมขายพรุ่งนี้</p>
        <LiveWatermarkCamera branchCode={props.branch} stage="CLOSING" staffName={props.staffName} taskTitle="เบสคงเหลือและต้มบ่มข้ามคืน" taskKey="CHATORN_OVERNIGHT_BASE" liveCameraOnly value={photoUrl} onUploaded={setPhotoUrl} onRemoved={() => setPhotoUrl("")} />
      </div>
      <label className="block text-sm">หมายเหตุ
        <input className="mt-1 h-10 w-full rounded-md border px-2" value={notes} onChange={(event) => setNotes(event.target.value)} />
      </label>
      <button type="button" className="rounded-md px-3 py-2 text-sm text-white disabled:opacity-60" style={{ backgroundColor: MAROON }} disabled={busy} onClick={() => start(async () => {
        if (!photoUrl) { toast.error("กรุณาถ่ายรูปชุดขวดเบสคงเหลือและเบสที่ต้มบ่มแช่เย็นก่อนบันทึก"); return; }
        const assist = crewAssist(live);
        const saved = await saveChatornClosingBaseCarryAction({
          branchCode: props.branch,
          workDate: props.workDate,
          actorSource: props.actorSource,
          clientShiftSlot: live.shiftSlot,
          enteredByName: author.name,
          isEdit: editing || Boolean(assist.isEdit),
          editReason: editing ? editReason : assist.editReason,
          assistReason: assist.assistReason,
          photoUrl,
          notes,
          lines: bases.map((base) => ({
            baseCode: base.baseCode,
            leftoverGoodMl: Math.max(0, Math.round(Number(leftover[base.baseCode]) || 0)),
            discardedExpiredMl: Math.max(0, Math.round(Number(discarded[base.baseCode]) || 0)),
            brewedTonightMl: Math.max(0, Math.round(brewed[base.baseCode] || 0)),
          })),
        });
        if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกเบสคงเหลือข้ามคืนไม่สำเร็จ"); return; }
        setStickers(saved.data.stickers);
        if (saved.data.stickers.length > 0) toast.success(saved.data.stickers.join(" · "));
        toast.success("บันทึกเบสคงเหลือและยอดต้มข้ามคืนแล้ว");
        setEditing(false);
        props.onConfirmed();
      })}>{busy ? "กำลังบันทึก..." : "💾 บันทึกเบสคงเหลือ & ยอดต้มข้ามคืน (ยืนยันหมวดที่ 4)"}</button>
    </div>
  );
}
