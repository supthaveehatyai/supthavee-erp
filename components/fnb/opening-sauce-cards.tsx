"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { confirmSauceLotAction } from "@/lib/actions/fnb-opening-precision";
import { listBranchZonesAction } from "@/lib/actions/fnb-store-day";
import { formatFnbDateYYMMDD } from "@/lib/fnb/date-format";
import { FranchisePauseBanner, ShortagePicker } from "@/components/fnb/shortage-picker";
import { ShortageCancelButton } from "@/components/fnb/shortage-ops-banner";
import type { FnbSauceWatch } from "@/types/fnb";

export type SauceDeskRow = { code: string; name: string; badge: string; tone: "green" | "blue" | "slate" | "orange" | "red"; date: string };

export function sauceDeskRows(sauces: FnbSauceWatch[], workDate: string, shortageCodes: string[] = []): SauceDeskRow[] {
  return sauces.filter((sauce) => sauce.code !== "LEM").map((sauce) => {
    const lot = sauce.activeLot;
    const date = formatFnbDateYYMMDD(lot?.expiresDate || sauce.expiresAt || "");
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
  shortageCodes?: string[];
}) {
  const sauces = props.sauces.filter((sauce) => sauce.code !== "LEM" && !sauce.nameTh.includes("เลมอน"));
  const [zones, setZones] = useState<{ back: string; warehouse: string; subStock: string }>({ back: "", warehouse: "", subStock: "" });
  useEffect(() => {
    void listBranchZonesAction(props.branch).then((loaded) => {
      const rows = loaded.data ?? [];
      setZones({
        back: rows.find((row) => row.zoneType === "BACKROOM")?.locationCode || "",
        warehouse: rows.find((row) => row.zoneType === "WAREHOUSE")?.locationCode || "",
        subStock: rows.find((row) => row.zoneType === "SUB_STOCK")?.locationCode || "",
      });
    });
  }, [props.branch]);
  return (
    <div className="space-y-2">
      <p className="text-[11px] leading-snug text-slate-500">💡 เช็กป้ายวันหมดอายุขวดเปิดหน้าบาร์: กด &quot;พร้อมใช้&quot; สำหรับขวดเดิม (ไม่ตัดสต็อกซ้ำ) · หากแกะขวดใหม่ ระบบจะย้ายสต็อกจากคลังที่เลือกมาตั้งไว้ที่โซนหน้าบาร์เพื่อรอตัดตามสูตรขาย POS</p>
      <div className="grid gap-2 md:grid-cols-2">
        {sauces.map((sauce) => (
          <SauceLotCard key={sauce.code} sauce={sauce} backroomCode={zones.back} warehouseCode={zones.warehouse} subStockCode={zones.subStock} {...props} />
        ))}
      </div>
    </div>
  );
}

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T12:00:00+07:00`);
  date.setUTCDate(date.getUTCDate() + Math.max(0, days));
  return date.toISOString().slice(0, 10);
}

function SauceLotCard(props: { sauce: FnbSauceWatch; branch: string; workDate: string; actorSource: "desktop" | "liff"; brand: string; backroomCode: string; warehouseCode: string; subStockCode?: string; onDone: () => void; shortageCodes?: string[] }) {
  const sauce = props.sauce;
  const lot = sauce.activeLot;
  const [mode, setMode] = useState<"VIEW" | "SEED" | "NEW" | "DUMP">(lot ? "VIEW" : "SEED");
  const [openedDate, setOpenedDate] = useState(props.workDate);
  const [sticker, setSticker] = useState("");
  const [mfg, setMfg] = useState("");
  const [waste, setWaste] = useState("");
  const [previousMode, setPreviousMode] = useState<"CONSUMED_EMPTY" | "EXPIRED_DUMPED">("CONSUMED_EMPTY");
  const [sourceCode, setSourceCode] = useState("");
  const fromCode = sourceCode || props.backroomCode;
  const autoExpiry = addDays(props.workDate, sauce.openDays || 1);
  const shortageCodes = props.shortageCodes ?? [];
  const flagged = shortageCodes.includes(sauce.code) || Boolean(sauce.itemId && shortageCodes.includes(sauce.itemId));
  const freshlyOpened = Boolean(lot && lot.openedDate === props.workDate && (lot.openMode === "NEW_BOTTLE_STOCK_DEDUCT" || lot.openMode === "FRESH_ISSUE"));
  const shortageHold = flagged && !freshlyOpened;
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
      stickerExpiry: next === "NEW" ? (sticker || autoExpiry) : sticker,
      mfgDate: mfg,
      wasteQty: Number(waste) || 0,
      openNewAfterDump,
      fromLocationCode: fromCode,
      previousBottleMode: previousMode,
      actorSource: props.actorSource,
      brandLock: props.brand,
    });
    setBusy(false);
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกขวดซอสไม่สำเร็จ"); return; }
    if (saved.data.expiresDate) toast.success(`${name} หมดอายุ ${formatFnbDateYYMMDD(saved.data.expiresDate)} — เขียนแปะขวด`);
    else toast.success(`บันทึก ${name} แล้ว`);
    props.onDone();
  }
  return (
    <article className="space-y-2 rounded-xl border bg-white p-3 text-sm">
      <p className="font-semibold">{name}</p>
      {lot?.expired ? <p className="rounded-md bg-red-100 px-2 py-1 text-red-900">⚠️ ขวดเดิมหมดอายุแล้ว — ห้ามใช้ขาย</p> : null}
      {lot && !lot.expired ? <p>เปิดเมื่อ {formatFnbDateYYMMDD(lot.openedDate)} • หมดอายุ {formatFnbDateYYMMDD(lot.expiresDate)} (เหลืออีก {lot.daysLeft} วัน)</p> : null}
      {!lot && !shortageHold ? <p className="text-slate-600">🛠️ ตั้งค่าขวดที่เปิดค้างอยู่หน้าบาร์เริ่มต้น (ไม่ตัดสต็อกคลังซ้ำ)</p> : null}
      {shortageHold ? (
        <div className="space-y-2 rounded-md bg-red-50 px-2 py-2 text-red-900">
          <p>🚫 แจ้งวัตถุดิบหมดคลังสาขาแล้ววันนี้ — เมื่อของเข้าหรือรับโอนแล้ว กด &quot;🔄 แกะขวด/ถุงใหม่ 1 หน่วย&quot; ได้ทันที</p>
          <ShortageCancelButton brand={props.brand} branch={props.branch} workDate={props.workDate} actorSource={props.actorSource} targetCode={sauce.code} targetKey={sauce.itemId || sauce.code} itemId={sauce.itemId || undefined} onDone={props.onDone} />
        </div>
      ) : null}
      {!shortageHold && (mode === "SEED" || !lot) ? (
        <div className="grid gap-2">
          <label>วันที่แกะเปิดขวดนี้<input className="mt-1 h-10 w-full rounded-md border px-2" type="date" value={openedDate} onChange={(event) => setOpenedDate(event.target.value)} /></label>
          <label>วันหมดอายุบนสติกเกอร์ขวดปัจจุบัน<input className="mt-1 h-10 w-full rounded-md border px-2" type="date" value={sticker} onChange={(event) => setSticker(event.target.value)} /></label>
          <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-white disabled:opacity-60" disabled={busy} onClick={() => void run("SEED")}>บันทึกขวดเริ่มต้น</button>
        </div>
      ) : null}
      {lot && !lot.expired ? <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-white disabled:opacity-60" disabled={busy} onClick={() => void run("READY")}>✅ พร้อมใช้ (ขวดเดิม)</button> : null}
      <button type="button" className="rounded-md border px-3 py-2" onClick={() => setMode("NEW")}>🔄 แกะขวด/ถุงใหม่ 1 หน่วย</button>
      {mode === "NEW" ? (
        <div className="space-y-2">
          {lot ? (
            <div className="flex flex-wrap gap-1">
              <button type="button" className={`rounded-full border px-2 py-1 ${previousMode === "CONSUMED_EMPTY" ? "bg-emerald-700 text-white" : ""}`} onClick={() => setPreviousMode("CONSUMED_EMPTY")}>✅ ขวดเดิมใช้หมดปกติ</button>
              <button type="button" className={`rounded-full border px-2 py-1 ${previousMode === "EXPIRED_DUMPED" ? "bg-rose-700 text-white" : ""}`} onClick={() => setPreviousMode("EXPIRED_DUMPED")}>🗑️ ขวดเดิมหมดอายุ / เททิ้ง</button>
            </div>
          ) : null}
          {lot && previousMode === "EXPIRED_DUMPED" ? <input className="h-10 w-full rounded-md border px-2" inputMode="decimal" placeholder="ปริมาณเนื้อซอสที่เททิ้งเป็น กรัม หรือ มล. (เช่น 250 — ไม่รวมขวดเปล่า)" value={waste} onChange={(event) => setWaste(event.target.value)} /> : null}
          <div className="flex flex-wrap gap-1">
            <button type="button" className={`rounded-full border px-2 py-1 ${fromCode === props.backroomCode ? "bg-slate-900 text-white" : ""}`} onClick={() => setSourceCode(props.backroomCode)}>📦 คลังหลังร้าน</button>
            {props.subStockCode ? <button type="button" className={`rounded-full border px-2 py-1 ${fromCode === props.subStockCode ? "bg-slate-900 text-white" : ""}`} onClick={() => setSourceCode(props.subStockCode || "")}>🧊 ใต้เคาน์เตอร์</button> : null}
            <button type="button" className={`rounded-full border px-2 py-1 ${fromCode === props.warehouseCode ? "bg-slate-900 text-white" : ""}`} disabled={!props.warehouseCode} onClick={() => setSourceCode(props.warehouseCode)}>🏢 ชั้น 2 / โกดัง</button>
          </div>
          <p className="text-sm">วันหมดอายุป้าย {formatFnbDateYYMMDD(autoExpiry)}</p>
          <p className="text-[11px] leading-snug text-slate-500">คำนวณวันหมดอายุหลังเปิดให้อัตโนมัติ (แก้เฉพาะกรณีวันหมดอายุจริงบนฉลากสั้นกว่านี้)</p>
          <label className="block text-[11px] text-slate-500">แก้เฉพาะกรณีฉลากสั้นกว่านี้<input className="mt-1 h-10 w-full rounded-md border px-2 text-sm" type="date" value={sticker} onChange={(event) => setSticker(event.target.value)} /></label>
          <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-white disabled:opacity-60" disabled={busy} onClick={() => void run("NEW")}>ยืนยันแกะขวดใหม่</button>
        </div>
      ) : null}
      <ShortagePicker branch={props.branch} brand={props.brand} workDate={props.workDate} actorSource={props.actorSource} section="SEC_3" targetKey={sauce.itemId || sauce.code} itemId={sauce.itemId || undefined} code={sauce.code} name={sauce.nameTh} onReported={props.onDone} />
      {lot?.expired ? (
        <div className="grid gap-2">
          <label>ปริมาณเนื้อซอสที่เหลือทิ้ง (หน่วย กรัม หรือ มล. — ไม่รวมขวดเปล่า)<input className="mt-1 h-10 w-full rounded-md border px-2" type="number" min="0.1" step="0.1" value={waste} onChange={(event) => setWaste(event.target.value)} /></label>
          <button type="button" className="rounded-md bg-red-700 px-3 py-2 text-white disabled:opacity-60" disabled={busy} onClick={() => void run("DUMP")}>🗑️ เททิ้งของหมดอายุ</button>
          <button type="button" className="rounded-md border px-3 py-2" disabled={busy} onClick={() => { if (!mfg) { setMode("NEW"); return; } void run("DUMP", true); }}>เททิ้งแล้วเบิกขวดใหม่ต่อ</button>
        </div>
      ) : null}
    </article>
  );
}

