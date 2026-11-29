"use client";

import { useState } from "react";
import { toast } from "sonner";
import { confirmSauceLotAction } from "@/lib/actions/fnb-opening-precision";
import { FranchisePauseBanner, ShortagePicker } from "@/components/fnb/shortage-picker";
import type { FnbSauceWatch } from "@/types/fnb";

function thaiDate(iso: string): string {
  if (!iso) return "-";
  const date = new Date(iso.length <= 10 ? `${iso}T12:00:00+07:00` : iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

function shortDate(iso: string): string {
  if (!iso) return "-";
  const [year, month, day] = iso.slice(0, 10).split("-");
  return year && month && day ? `${day}/${month}/${year}` : iso;
}

function fullDate(iso: string): string {
  if (!iso) return "-";
  const [year, month, day] = iso.slice(0, 10).split("-");
  return year && month && day ? `${day}/${month}/${year}` : iso;
}

export type SauceDeskRow = { code: string; name: string; badge: string; tone: "green" | "blue" | "slate" | "orange" | "red"; date: string };

export function sauceDeskRows(sauces: FnbSauceWatch[], workDate: string, shortageCodes: string[] = []): SauceDeskRow[] {
  return sauces.filter((sauce) => sauce.code !== "LEM").map((sauce) => {
    const lot = sauce.activeLot;
    const date = fullDate(lot?.expiresDate || sauce.expiresAt || "");
    const days = lot?.expiresDate ? Math.ceil((Date.parse(`${lot.expiresDate.slice(0, 10)}T12:00:00+07:00`) - Date.parse(`${workDate}T12:00:00+07:00`)) / 86400000) : 99;
    if (shortageCodes.includes(sauce.code) || shortageCodes.includes(sauce.itemId || "")) return { code: sauce.code, name: sauce.nameTh, badge: "วัตถุดิบหมดคลัง", tone: "red", date };
    if (!lot) return { code: sauce.code, name: sauce.nameTh, badge: "ตั้งค่าเริ่มต้น", tone: "slate", date };
    if (lot.expired) return { code: sauce.code, name: sauce.nameTh, badge: "เททิ้งหมดอายุ", tone: "red", date };
    if (days <= 1) return { code: sauce.code, name: sauce.nameTh, badge: "ใกล้หมดอายุ", tone: "orange", date };
    const fresh = lot.openedDate === workDate && (lot.openMode === "NEW_BOTTLE_STOCK_DEDUCT" || lot.openMode === "FRESH_ISSUE");
    if (fresh) return { code: sauce.code, name: sauce.nameTh, badge: "แกะใหม่", tone: "blue", date };
    if (lot.openMode === "INITIAL_BAR_SETUP_NO_DEDUCT" || lot.openMode === "BASELINE") return { code: sauce.code, name: sauce.nameTh, badge: "ตั้งค่าเริ่มต้น", tone: "slate", date };
    return { code: sauce.code, name: sauce.nameTh, badge: "พร้อมใช้", tone: "green", date };
  });
}

const toneClass: Record<SauceDeskRow["tone"], string> = {
  green: "bg-emerald-100 text-emerald-900",
  blue: "bg-blue-100 text-blue-900",
  slate: "bg-teal-50 text-teal-900",
  orange: "bg-orange-100 text-orange-950",
  red: "bg-red-100 text-red-800",
};

export function SauceZebraList({ rows }: { rows: SauceDeskRow[] }) {
  if (rows.length === 0) return <p className="text-sm text-slate-500">ยังไม่มีซอสหน้าบาร์</p>;
  return (
    <ul className="overflow-hidden rounded-lg border text-sm">
      {rows.map((row) => (
        <li key={row.code} className="flex items-center justify-between gap-2 px-2 py-1.5 odd:bg-white even:bg-emerald-50/60">
          <span><strong>{row.code}</strong> · {row.name}</span>
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${toneClass[row.tone]}`}>{row.badge} · {row.date}</span>
        </li>
      ))}
    </ul>
  );
}

export function sauceDeskSummary(sauces: FnbSauceWatch[], workDate: string): string {
  return sauceDeskRows(sauces, workDate).map((row) => `${row.code} · ${row.name} · ${row.badge} ${row.date}`).join("\n") || "ยังไม่มีซอสหน้าบาร์";
}

export function OpeningSauceCards(props: {
  sauces: FnbSauceWatch[];
  branch: string;
  workDate: string;
  actorSource: "desktop" | "liff";
  brand: string;
  staffName: string;
  onDone: () => void;
}) {
  const sauces = props.sauces.filter((sauce) => sauce.code !== "LEM" && !sauce.nameTh.includes("เลมอน"));
  return (
    <div className="grid gap-2 md:grid-cols-2">
      {sauces.map((sauce) => (
        <SauceLotCard key={sauce.code} sauce={sauce} {...props} />
      ))}
    </div>
  );
}

function SauceLotCard(props: { sauce: FnbSauceWatch; branch: string; workDate: string; actorSource: "desktop" | "liff"; brand: string; onDone: () => void }) {
  const sauce = props.sauce;
  const lot = sauce.activeLot;
  const [mode, setMode] = useState<"VIEW" | "SEED" | "NEW" | "DUMP">(lot ? "VIEW" : "SEED");
  const [openedDate, setOpenedDate] = useState(props.workDate);
  const [sticker, setSticker] = useState("");
  const [mfg, setMfg] = useState("");
  const [waste, setWaste] = useState("");
  const [busy, setBusy] = useState(false);
  const name = `${sauce.code} · ${sauce.nameTh}`;
  if (sauce.availabilityMode === "FRANCHISE_SHORTAGE_PAUSED") {
    return <article className="space-y-2 rounded-xl border bg-white p-3 text-sm"><p className="font-semibold">{name}</p><FranchisePauseBanner note={sauce.shortageNote} /></article>;
  }
  async function run(next: "SEED" | "READY" | "NEW" | "DUMP", openNewAfterDump = false) {
    if (!sauce.itemId) { toast.error("ยังไม่พบวัตถุดิบนี้ในคลัง"); return; }
    setBusy(true);
    const saved = await confirmSauceLotAction({
      branchCode: props.branch,
      brandCode: props.brand,
      workDate: props.workDate,
      itemId: sauce.itemId,
      mode: next,
      openedDate,
      stickerExpiry: sticker,
      mfgDate: mfg,
      wasteQty: Number(waste),
      openNewAfterDump,
      actorSource: props.actorSource,
      brandLock: props.brand,
    });
    setBusy(false);
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกขวดซอสไม่สำเร็จ"); return; }
    if (saved.data.expiresDate) toast.success(`${name} หมดอายุ ${thaiDate(saved.data.expiresDate)} — เขียนแปะขวด`);
    else toast.success(`บันทึก ${name} แล้ว`);
    props.onDone();
  }
  return (
    <article className="space-y-2 rounded-xl border bg-white p-3 text-sm">
      <p className="font-semibold">{name}</p>
      {lot?.expired ? <p className="rounded-md bg-red-100 px-2 py-1 text-red-900">⚠️ ขวดเดิมหมดอายุแล้ว — ห้ามใช้ขาย</p> : null}
      {lot && !lot.expired ? <p>เปิดเมื่อ {shortDate(lot.openedDate)} • หมดอายุ {thaiDate(lot.expiresDate)} (เหลืออีก {lot.daysLeft} วัน)</p> : null}
      {!lot ? <p className="text-slate-600">🛠️ ตั้งค่าขวดที่เปิดค้างอยู่หน้าบาร์เริ่มต้น (ไม่ตัดสต็อกคลังซ้ำ)</p> : null}
      {mode === "SEED" || !lot ? (
        <div className="grid gap-2">
          <label>วันที่แกะเปิดขวดนี้<input className="mt-1 h-10 w-full rounded-md border px-2" type="date" value={openedDate} onChange={(event) => setOpenedDate(event.target.value)} /></label>
          <label>วันหมดอายุบนสติกเกอร์ขวดปัจจุบัน<input className="mt-1 h-10 w-full rounded-md border px-2" type="date" value={sticker} onChange={(event) => setSticker(event.target.value)} /></label>
          <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-white disabled:opacity-60" disabled={busy} onClick={() => void run("SEED")}>บันทึกขวดเริ่มต้น</button>
        </div>
      ) : null}
      {lot && !lot.expired ? <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-white disabled:opacity-60" disabled={busy} onClick={() => void run("READY")}>✅ พร้อมใช้ (ขวดเดิม)</button> : null}
      <button type="button" className="rounded-md border px-3 py-2" onClick={() => setMode("NEW")}>🔄 ขวดเดิมหมด → เบิกแกะขวดใหม่ 1 ขวด</button>
      {mode === "NEW" ? (
        <label>วันผลิตบนฉลาก (วัน/เดือน/ปี)
          <input className="mt-1 h-10 w-full rounded-md border px-2" type="date" value={mfg} onChange={(event) => setMfg(event.target.value)} />
          <button type="button" className="mt-2 rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-white disabled:opacity-60" disabled={busy} onClick={() => void run("NEW")}>เบิกและคำนวณวันหมดอายุ</button>
        </label>
      ) : null}
      <ShortagePicker branch={props.branch} brand={props.brand} workDate={props.workDate} actorSource={props.actorSource} section="SEC_3" targetKey={sauce.itemId || sauce.code} itemId={sauce.itemId || undefined} code={sauce.code} name={sauce.nameTh} />
      {lot?.expired ? (
        <div className="grid gap-2">
          <label>ปริมาณที่เหลือทิ้งโดยประมาณ<input className="mt-1 h-10 w-full rounded-md border px-2" type="number" min="0.1" step="0.1" value={waste} onChange={(event) => setWaste(event.target.value)} /></label>
          <button type="button" className="rounded-md bg-red-700 px-3 py-2 text-white disabled:opacity-60" disabled={busy} onClick={() => void run("DUMP")}>🗑️ เททิ้งของหมดอายุ</button>
          <button type="button" className="rounded-md border px-3 py-2" disabled={busy} onClick={() => { if (!mfg) { setMode("NEW"); return; } void run("DUMP", true); }}>เททิ้งแล้วเบิกขวดใหม่ต่อ</button>
        </div>
      ) : null}
    </article>
  );
}

