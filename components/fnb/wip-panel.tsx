"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { LiveWatermarkCamera } from "@/components/fnb/live-watermark-camera";
import { PhotoLightbox } from "@/components/fnb/photo-attachment-slot";
import { issueCatchWeightProduceSliceAction } from "@/lib/actions/fnb-produce";
import { closeWipBatchAction, issueWipBatchAction, listWipBoardAction } from "@/lib/actions/fnb-wip";
import { formatFnbDateYYMMDD } from "@/lib/fnb/date-format";
import { handleFnbClientActionError } from "@/lib/fnb/action-error-guard";
import { produceProfile } from "@/lib/utils/fnb-format";
import { ProduceSliceFields } from "@/components/fnb/produce-slice-form";
import { WarehouseToBackroomButton } from "@/components/fnb/warehouse-to-backroom-modal";
import { ShowcaseRestockPanel } from "@/components/fnb/showcase-restock-panel";
import { FranchisePauseBanner, ShortagePicker } from "@/components/fnb/shortage-picker";
import { ShiftDrinkRemakeModal } from "@/components/fnb/shift-incident-block";
import { WriteOffBreakdownCard, WriteOffButton } from "@/components/fnb/write-off-panel";
import { listBranchZonesAction } from "@/lib/actions/fnb-store-day";
import { listBranchStockVoidStatusesAction } from "@/lib/actions/fnb-stock-voids";
import { StockVoidRequestModal } from "@/components/fnb/stock-void-request-modal";
import { barItemLabel, barOpenItems, itemMatches, prepBaseLabel, prepBaseUnit } from "@/lib/fnb/item-search";
import { FnbQtyInput } from "@/components/fnb/fnb-qty-input";
import { useLiveBranch } from "@/components/fnb/shift-crew-bar";
import { SectionAuthorPicker } from "@/components/fnb/section-author-picker";
import type { FnbBrandCode, FnbWipBatchRow, FnbWipBoard } from "@/types/fnb";

function WipHistoryCard(props: { title: string; lines: string[]; photos: string[]; batchId: string; branch: string; brand: string; workDate: string; pending?: { requestNo: string; reason: string }; rejected?: { requestNo: string }; onDone: () => void }) {
  const [zoom, setZoom] = useState("");
  const [ask, setAsk] = useState(false);
  return (
    <article className="space-y-1 rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 text-sm">
      <p className="font-semibold">{props.title}</p>
      {props.lines.filter(Boolean).map((line) => <p key={line}>{line}</p>)}
      <div className="flex flex-wrap gap-2">
        {props.photos.map((url) => <button key={url} type="button" data-nav="1" onClick={() => setZoom(url)}><img src={url} alt="" className="h-16 w-16 rounded object-cover" /></button>)}
      </div>
      {props.pending ? <p className="rounded-md bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-950">⏳ รอผู้จัดการกะ/ผู้บริหารอนุมัติยกเลิก ({props.pending.requestNo} · เหตุผล: {props.pending.reason})</p> : <button type="button" className="rounded-md border border-red-300 px-2 py-1 text-xs" onClick={() => setAsk(true)}>[ 🚫 ขอยกเลิก / ลงใหม่ ]</button>}
      {props.rejected && !props.pending ? <p className="text-xs font-semibold text-red-800">✕ ไม่อนุมัติยกเลิก ({props.rejected.requestNo})</p> : null}
      <StockVoidRequestModal open={ask} onClose={() => setAsk(false)} branch={props.branch} brand={props.brand} workDate={props.workDate} targetType="BAR_WIP_BATCH" targetId={props.batchId} itemLabel={props.title} movementDetail={props.lines.filter(Boolean).join(" · ")} photoUrl={props.photos[0]} onDone={() => props.onDone()} />
      {zoom ? <PhotoLightbox src={zoom} label={props.title} onClose={() => setZoom("")} /> : null}
    </article>
  );
}

function clock(iso: string): string {
  return new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

function badge(expiresAt: string): { label: string; className: string } {
  const hours = (new Date(expiresAt).getTime() - Date.now()) / 3600000;
  if (hours < 0) return { label: "เลยเวลาหมดอายุ — ต้องเคลียร์ทิ้งทันที!", className: "bg-red-100 text-red-800" };
  if (hours < 24) return { label: "ครบอายุวันนี้", className: "bg-amber-100 text-amber-900" };
  return { label: "ปกติ", className: "bg-emerald-100 text-emerald-800" };
}

export function WipPanel({
  branch,
  workDate,
  brand,
  actorSource,
  actorName,
  enableShift3,
}: {
  branch: string;
  workDate: string;
  brand: FnbBrandCode;
  actorSource: "desktop" | "liff";
  actorName: string;
  enableShift3: boolean;
}) {
  const [board, setBoard] = useState<FnbWipBoard | null>(null);
  const [sticker, setSticker] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [locations, setLocations] = useState<{ locationCode: string; locationNameTh: string }[]>([]);
  const [voids, setVoids] = useState<{ targetId: string; status: string; requestNo: string; reason: string }[]>([]);
  const [, start] = useTransition();
  const live = useLiveBranch();
  const hasShowcaseCatalog = (board?.items ?? []).some((item) => ["BAKERY_FROZEN", "ICE_CREAM", "CONE", "MERCHANDISE"].includes(item.item_category || ""));

  function reload() {
    void listWipBoardAction({ branch_code: branch, work_date: workDate, brand_lock: brand, actor_source: actorSource }).then((loaded) => {
      setBoard(loaded.data);
      if (loaded.error) setMessage(loaded.error);
    }).catch((error) => {
      const note = handleFnbClientActionError(error);
      if (note) setMessage(note);
    });
  }

  useEffect(() => { reload(); }, [branch, workDate, brand, actorSource]);
  useEffect(() => {
    void listBranchZonesAction(branch).then((loaded) => setLocations(loaded.data.map((row) => ({ locationCode: row.locationCode, locationNameTh: row.locationNameTh })))).catch((error) => {
      const note = handleFnbClientActionError(error);
      if (note) setMessage(note);
    });
    void listBranchStockVoidStatusesAction(branch, workDate).then((loaded) => setVoids(loaded.data ?? [])).catch((error) => {
      const note = handleFnbClientActionError(error);
      if (note) setMessage(note);
    });
  }, [branch, workDate]);

  return (
    <SectionAuthorPicker shift={live.shiftSlot}>
    <div className="space-y-4">
      <h2 className="text-xl font-bold">🫖 ต้มเบส · เปิดซอส · เบิกของเติมตู้</h2>
      <p className="text-sm text-slate-600">ผู้ปฏิบัติงาน: {actorName || "บัญชีที่ล็อกอิน"} · เปิดได้ทุกช่วงกะ ไม่ล็อกวันละครั้ง</p>
      {message ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{message}</p> : null}
      {sticker ? <p className="rounded-lg bg-slate-900 px-3 py-3 text-sm font-semibold text-white">🏷️ เขียนป้ายติดภาชนะ: {sticker}</p> : null}
      <section className="space-y-2 rounded-xl border bg-white p-4">
        <h3 className="font-semibold">{brand === "CHATORN" ? "🫖 ต้มเบส · กวนซอสสตรอว์เบอร์รี่ · ต้มไข่มุกระหว่างวัน" : "🫖 ต้มเบสชา / มัทฉะเพิ่มระหว่างวัน"}</h3>
        {(board?.brews ?? []).length === 0 ? <p className="text-sm text-slate-500">ยังไม่มีรอบต้มของวันนี้</p> : board?.brews.map((row, index) => (
          <WipHistoryCard key={row.id} batchId={row.id} branch={branch} brand={brand} workDate={workDate} pending={voids.find((item) => item.targetId === row.id && item.status === "PENDING_APPROVAL")} rejected={voids.find((item) => item.targetId === row.id && item.status === "REJECTED")} onDone={() => { reload(); void listBranchStockVoidStatusesAction(branch, workDate).then((loaded) => setVoids(loaded.data ?? [])).catch((error) => { const note = handleFnbClientActionError(error); if (note) setMessage(note); }); }} title={`รอบที่ ${index + 1} · ${clock(row.opened_at)} น.`} lines={[`${row.item_label} · ${row.actual_usable_qty.toFixed(0)} ${brand === "CHATORN" && (row.prep_base_code === "SJ" || row.prep_base_code === "PL") ? "g" : (row.recipe_uom || "ml")} · ${brewPortionLabel(row)}`, row.sticker_label_text || "", `ผู้ต้ม ${row.opened_by_name}`]} photos={row.photo_urls ?? []} />
        ))}
        <BrewForm brand={brand} actorSource={actorSource} branch={branch} workDate={workDate} actorName={actorName} enableShift3={enableShift3} bases={board?.bases ?? []} busy={busy} onDone={(label) => { setSticker(label); toast.success(`🏷️ เขียนป้ายติดภาชนะ: ${label}`); reload(); }} onError={(note) => { toast.error(note); setMessage(note); }} />
      </section>
      <section className="space-y-2 rounded-xl border border-sky-200 bg-sky-50 p-3">
        <h3 className="text-sm font-semibold text-sky-950">🧊 ย้ายของยังไม่แกะเติมคลังย่อย (เช่น หลังร้าน / โกดัง ➡️ ใต้เคาน์เตอร์)</h3>
        <p className="text-xs leading-snug text-sky-900">ยังไม่แกะซีล = กดปุ่มย้ายของในร้านตรงนี้ · แกะฝาเปิดใช้ชงบนบาร์ = กดเบิกเปิดขึ้นบาร์ด้านล่าง</p>
        <WarehouseToBackroomButton branch={branch} brand={brand} actorSource={actorSource} items={[]} buttonLabel="🔁 ย้ายของระหว่างคลังเก็บ (ยังไม่แกะ)" showTodayHistory onMoved={reload} />
      </section>
      <section className="space-y-2 rounded-xl border bg-white p-4">
        <h3 className="font-semibold">🥫 เบิกเปิดซอส · นม · เมล็ดกาแฟ · หั่นเลมอนขึ้นบาร์ (เฉพาะวัตถุดิบชงเครื่องดื่ม)</h3>
        <p className="text-[11px] leading-snug text-slate-500">💡 เฉพาะของที่ &quot;แกะฝา/ฉีกซองเปิดใช้ชงบนบาร์จริง&quot; (ระบบจะออกป้ายวันหมดอายุหลังเปิดและปิดขวดเดิม) · หากเพียงหยิบของที่ยังไม่แกะมาแช่/เก็บสำรองไว้ที่ &quot;ใต้เคาน์เตอร์&quot; ให้กดปุ่ม &quot;🔁 ย้ายของระหว่างคลังเก็บ (ยังไม่แกะ)&quot; ด้านบนแทน</p>
        {hasShowcaseCatalog || brand !== "CHATORN" ? <p className="text-sm text-slate-500">สำหรับยกไอศกรีม โคน เบเกอรี่ หรือของพรีเมียมมาเติมตู้หน้าร้าน ให้ใช้หมวดที่ 3 ด้านล่าง</p> : null}
        <div className="space-y-2 rounded-lg bg-emerald-50 p-3">
          <p className="font-semibold text-emerald-950">✅ รายการเบิกเปิดขึ้นบาร์และหั่นผลไม้ที่บันทึกแล้ววันนี้ ({(board?.todayOpenedItems ?? []).length} รายการ)</p>
          {(board?.todayOpenedItems ?? []).length === 0 ? <p className="text-sm text-emerald-900">ยังไม่มีรายการเบิกเปิดของวันนี้</p> : (board?.todayOpenedItems ?? []).map((row) => (
            <WipHistoryCard key={row.id} batchId={row.id} branch={branch} brand={brand} workDate={workDate} pending={voids.find((item) => item.targetId === row.id && item.status === "PENDING_APPROVAL")} rejected={voids.find((item) => item.targetId === row.id && item.status === "REJECTED")} onDone={() => { reload(); void listBranchStockVoidStatusesAction(branch, workDate).then((loaded) => setVoids(loaded.data ?? [])).catch((error) => { const note = handleFnbClientActionError(error); if (note) setMessage(note); }); }} title={`${row.item_label} · ${row.actual_usable_qty.toLocaleString()} ${row.recipe_uom || row.packs_deducted}`} lines={[`ป้าย ${row.sticker_label_text || formatFnbDateYYMMDD(row.expires_at)}`, `ผู้บันทึก ${row.opened_by_name} · ${clock(row.opened_at)} น.`]} photos={row.photo_urls ?? []} />
          ))}
        </div>
        <OpenItemForm brand={brand} actorSource={actorSource} branch={branch} workDate={workDate} actorName={actorName} enableShift3={enableShift3} items={board?.items ?? []} busy={busy} onDone={(label) => { setSticker(label); toast.success(`🏷️ ป้ายวันหมดอายุหลังเปิด: ${label}`); reload(); }} onError={(note) => { toast.error(note); setMessage(note); }} />
      </section>
      {hasShowcaseCatalog || brand !== "CHATORN" ? (
      <section className="space-y-3 rounded-xl border bg-white p-4">
        <h3 className="font-semibold">🍦🥐 เบิกไอศกรีม · โคน · เบเกอรี่ · ของพรีเมียม เติมตู้หน้าร้าน (คลังหลังร้าน → ตู้หน้าร้าน)</h3>
        <ShowcaseRestockPanel items={board?.items ?? []} branch={branch} workDate={workDate} actorSource={actorSource} brandLock={brand} onDone={reload} />
      </section>
      ) : null}
      <section className="space-y-3 rounded-xl border bg-white p-4">
        <h3 className="font-semibold">🫙 ขวดซอสและนมที่เปิดค้างหน้าบาร์</h3>
        <div className="flex flex-wrap gap-2">
          <RemakeButton branch={branch} workDate={workDate} actorSource={actorSource} brand={brand} staffName={actorName} />
          <WriteOffButton branch={branch} workDate={workDate} actorSource={actorSource} brand={brand} staffName={actorName} locations={locations} label="🗑️ แจ้งตัดของเสีย" onDone={reload} />
          <WriteOffBreakdownCard branch={branch} workDate={workDate} brand={brand} actorSource={actorSource} showCost={false} onChanged={reload} />
        </div>
        {(board?.containers ?? []).slice().sort((left, right) => left.expires_at.localeCompare(right.expires_at)).map((row) => (
          <ContainerCard key={row.id} row={row} brand={brand} actorSource={actorSource} branch={branch} workDate={workDate} actorName={actorName} busy={busy} start={start} onDone={(note) => { toast.success(note); setMessage(note); reload(); }} onError={(note) => { toast.error(note); setMessage(note); }} />
        ))}
        {(board?.containers ?? []).length === 0 ? <p className="text-sm text-slate-500">ไม่มีภาชนะหลายวันที่ยังเปิดอยู่</p> : null}
      </section>
    </div>
    </SectionAuthorPicker>
  );
}

function brewPortionLabel(row: FnbWipBatchRow): string {
  if (row.brew_portion_mode === "HALF_LIQUID_FULL_PACK") return "ครึ่งหม้อ (ตัดใบชาเต็มถุง)";
  const r = row.packs_deducted || 1;
  const code = row.prep_base_code || "";
  if (code === "BT") {
    if (Math.abs(r - 1 / 6) < 0.01) return "1 กระป๋อง";
    if (Math.abs(r - 2 / 6) < 0.01) return "2 กระป๋อง";
    if (Math.abs(r - 0.5) < 0.01) return "ครึ่งหม้อ";
    if (Math.abs(r - 1) < 0.01) return "เต็มหม้อ";
    if (r > 1) return `ใบชา ${Number(r.toFixed(2))} กก. (${Math.round(row.actual_usable_qty).toLocaleString("th-TH")} ml)`;
  }
  if (code === "MT") {
    if (Math.abs(r - 0.5) < 0.01) return "ครึ่งกระป๋อง";
    if (Math.abs(r - 1) < 0.01) return "1 กระป๋อง";
    if (Math.abs(r - 2) < 0.01) return "2 กระป๋อง";
  }
  if (code === "CM" || code === "CS") {
    if (Math.abs(r - 0.5) < 0.01) return "ครึ่งสูตร";
    if (Math.abs(r - 1) < 0.01) return "1 สูตร";
    if (r === 2 || Math.abs(r - 2) < 0.01) return "2 สูตร";
  }
  if (code === "SJ") {
    if (Math.abs(r - 1) < 0.01) return "กวน 1 กก.";
    if (Math.abs(r - 2) < 0.01) return "กวน 2 กก.";
  }
  if (code === "PL") {
    if (Math.abs(r - 0.5) < 0.01) return "ต้มครึ่งถุง";
    if (Math.abs(r - 1) < 0.01) return "ต้มเต็มถุง";
  }
  const pct = Math.round(r * 100);
  if (pct === 100) return "100% (เต็มสูตร)";
  return `สัดส่วน ${pct}% (ตัดวัตถุดิบ ${pct}% ของสูตร)`;
}

function chatornBrewDeductionSummary(baseCode: string, ratio: number, yieldQty: number): string {
  const uom = prepBaseUnit(baseCode);
  const outQty = Math.round(yieldQty * ratio).toLocaleString("th-TH");
  if (baseCode === "BT") {
    const ml = Math.round(yieldQty * ratio);
    const grams = Math.round(1000 * ratio);
    const liters = (ml / 1000).toFixed(1);
    const kg = (grams / 1000).toFixed(1);
    return `ได้เบสชาไทย ${ml.toLocaleString("th-TH")} ml (${liters} ลิตร) · ระบบตัดใบชาไทย (BT-LEAF) ${grams.toLocaleString("th-TH")} g (${kg} กก.)`;
  }
  if (baseCode === "MT") return `ได้เบสชานมไต้หวัน ${outQty} ml · ระบบตัดใบชาไต้หวัน (MT-LEAF) ${Math.round(100 * ratio).toLocaleString("th-TH")} g`;
  if (baseCode === "CM") return `ได้นมสดสูตรชาทร ${outQty} ml · ระบบตัดนมข้นหวาน ${Math.round(470 * ratio)} ml + ครีมเทียม ${Math.round(200 * ratio)} g + น้ำตาล ${Math.round(200 * ratio)} g + น้ำแดง ${Math.round(10 * ratio)} ml`;
  if (baseCode === "CS") return `ได้น้ำหวานสูตรชาทร ${outQty} ml · ระบบตัดน้ำตาลทราย ${Math.round(2000 * ratio).toLocaleString("th-TH")} g`;
  if (baseCode === "SJ") return `ได้ซอสสตรอว์เบอร์รี่กวน ~${outQty} g · ระบบตัดสตรอว์เบอร์รี่แช่แข็ง ${Math.round(1000 * ratio).toLocaleString("th-TH")} g + น้ำตาล ${Math.round(500 * ratio).toLocaleString("th-TH")} g + มะนาว ${Math.round(15 * ratio)} ml + เกลือ ${(7.5 * ratio).toFixed(1).replace(/\.0$/, "")} g`;
  if (baseCode === "PL") return `ได้ไข่มุกต้มสุก ~${outQty} g (เคลียร์สิ้นวัน) · ระบบตัดเม็ดไข่มุกดิบ ${Math.round(1000 * ratio).toLocaleString("th-TH")} g`;
  return `ได้ปริมาณรวม ${outQty} ${uom} · ตัดวัตถุดิบตามสัดส่วนสูตรจริง`;
}

function chatornMiddayPresets(baseCode: string, yieldQty: number): { ratio: number; label: string }[] {
  if (baseCode === "BT") return [
    { ratio: Number((1000 / Math.max(yieldQty, 1)).toFixed(6)), label: "1 กระป๋อง (1,000 ml)" },
    { ratio: Number((2000 / Math.max(yieldQty, 1)).toFixed(6)), label: "2 กระป๋อง (2,000 ml)" },
    { ratio: 0.5, label: "ครึ่งหม้อ · ใบชา 0.5 กก. (3,000 ml)" },
    { ratio: 1, label: "เต็มหม้อ · ใบชา 1 กก. (6,000 ml)" },
    { ratio: 1.5, label: "ใบชา 1.5 กก. (9,000 ml)" },
    { ratio: 2, label: "ใบชา 2 กก. (12,000 ml)" },
    { ratio: 2.5, label: "ใบชา 2.5 กก. (15,000 ml)" },
    { ratio: 3, label: "ใบชา 3 กก. (18,000 ml)" },
    { ratio: 3.5, label: "ใบชา 3.5 กก. (21,000 ml)" },
    { ratio: 4, label: "ใบชา 4 กก. (24,000 ml)" },
  ];
  if (baseCode === "MT") return [{ ratio: 0.5, label: "ครึ่งกระป๋อง (500 ml)" }, { ratio: 1, label: "1 กระป๋อง (1,000 ml)" }, { ratio: 2, label: "2 กระป๋อง (2,000 ml)" }, { ratio: 3, label: "3 กระป๋อง (3,000 ml)" }, { ratio: 4, label: "4 กระป๋อง (4,000 ml)" }];
  if (baseCode === "CM") return [{ ratio: 0.5, label: "ครึ่งสูตร (1,500 ml)" }, { ratio: 1, label: "1 สูตร (3,000 ml)" }, { ratio: 2, label: "2 สูตร (6,000 ml)" }, { ratio: 3, label: "3 สูตร (9,000 ml)" }];
  if (baseCode === "CS") return [{ ratio: 0.5, label: "น้ำตาล 1 กก. (1,400 ml)" }, { ratio: 1, label: "น้ำตาล 2 กก. (2,800 ml)" }, { ratio: 2, label: "น้ำตาล 4 กก. (5,600 ml)" }];
  if (baseCode === "SJ") return [{ ratio: 1, label: "กวน 1 กก. (~1,450 g)" }, { ratio: 2, label: "กวน 2 กก. (~2,900 g)" }];
  if (baseCode === "PL") return [{ ratio: 0.5, label: "ต้มครึ่งถุง 500g (~1,000 g)" }, { ratio: 1, label: "ต้มเต็มถุง 1 กก. (~2,000 g)" }];
  return [0.5, 1, 2].map((r) => ({ ratio: r, label: `${Math.round(yieldQty * r).toLocaleString("th-TH")} ml` }));
}

function ShiftSlotSelect({ enableShift3 }: { enableShift3: boolean }) {
  const live = useLiveBranch();
  return <select className="h-10 w-full rounded-md border px-3 text-sm" name="shift_instance" defaultValue={live.shiftSlot}><option value="SHIFT_1">กะแรก</option><option value="SHIFT_2">กะสอง</option>{enableShift3 ? <option value="SHIFT_3">กะสาม</option> : null}</select>;
}

function BrewForm(props: {
  brand: FnbBrandCode;
  actorSource: "desktop" | "liff";
  branch: string;
  workDate: string;
  actorName: string;
  enableShift3: boolean;
  bases: FnbWipBoard["bases"];
  busy: boolean;
  onDone: (label: string) => void;
  onError: (note: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [urls, setUrls] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [portion, setPortion] = useState<"FULL_RECIPE" | "HALF_LIQUID_FULL_PACK">("FULL_RECIPE");
  const [pct, setPct] = useState(1);
  const [customLeafKg, setCustomLeafKg] = useState("");
  const [brewPurpose, setBrewPurpose] = useState<"TODAY_USE" | "OVERNIGHT_TOMORROW">("TODAY_USE");
  const [purposeTouched, setPurposeTouched] = useState(false);
  const [baseCode, setBaseCode] = useState(props.bases[0]?.base_code ?? "BT");
  const bangkokHour = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Asia/Bangkok" }).format(new Date()));
  const overnightCarryBase = ["BT", "MT", "CM", "CS"].includes(baseCode);
  useEffect(() => {
    if (purposeTouched) return;
    setBrewPurpose(bangkokHour >= 14 || pct > 1 ? "OVERNIGHT_TOMORROW" : "TODAY_USE");
  }, [bangkokHour, pct, purposeTouched]);
  useEffect(() => {
    if (props.bases.length > 0 && !props.bases.some((base) => base.base_code === baseCode)) setBaseCode(props.bases[0].base_code);
  }, [props.bases, baseCode]);
  const selected = props.bases.find((base) => base.base_code === baseCode) ?? props.bases[0];
  const shortage = selected ? <ShortagePicker branch={props.branch} brand={props.brand} workDate={props.workDate} actorSource={props.actorSource} section="MIDDAY" targetKey={selected.base_code} code={selected.base_code} name={selected.base_name_th || selected.base_code} label="🚫 วัตถุดิบเบสหมดคลังสาขา" /> : null;
  if (!open) return <div className="flex flex-wrap items-center gap-2"><button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" onClick={() => setOpen(true)}>{props.brand === "CHATORN" ? "➕ ต้มเบส / กวนซอส / ต้มไข่มุกเพิ่ม" : "➕ ต้มเบสเพิ่ม"}</button>{shortage}</div>;
  return (
    <form className="space-y-2 rounded-lg bg-red-50 p-3" onSubmit={(event) => {
      event.preventDefault();
      if (submitting || uploadingPhoto) return;
      const body = new FormData(event.currentTarget);
      body.set("actor_source", props.actorSource);
      body.set("brand_lock", props.brand);
      body.set("branch_code", props.branch);
      body.set("work_date", props.workDate);
      body.set("batch_kind", "PREP_BASE");
      body.set("brew_portion_mode", portion);
      body.set("pack_qty", portion === "FULL_RECIPE" ? String(pct) : "1");
      body.set("photo_urls", urls.join("|"));
      if (props.brand === "CHATORN" && overnightCarryBase) body.set("brew_purpose", brewPurpose);
      setSubmitting(true);
      void issueWipBatchAction(body).then((saved) => {
        if (saved.error || !saved.data.ok) props.onError(saved.error || saved.data.message || "ต้มเบสไม่สำเร็จ");
        else { setUrls([]); setOpen(false); props.onDone(saved.data.sticker || "ติดป้ายตามเวลาที่ระบบคำนวณ"); }
      }).catch((error) => {
        const note = handleFnbClientActionError(error);
        if (note) props.onError(note);
      }).finally(() => setSubmitting(false));
    }}>
      <select className="h-10 w-full rounded-md border px-3 text-base" name="prep_base_code" value={baseCode} onChange={(event) => {
        const next = event.target.value;
        setBaseCode(next);
        if (props.brand === "CHATORN") {
          const nextBase = props.bases.find((base) => base.base_code === next);
          const presets = chatornMiddayPresets(next, nextBase?.yield_qty_ml ?? 0);
          setPct(presets.some((item) => item.ratio === 1) ? 1 : (presets[0]?.ratio ?? 1));
          setCustomLeafKg("");
          setPurposeTouched(false);
          setPortion("FULL_RECIPE");
        }
      }}>{[...props.bases].sort((left, right) => left.sort_order - right.sort_order || left.base_code.localeCompare(right.base_code)).map((base) => <option key={base.base_code} value={base.base_code}>{prepBaseLabel(base)}</option>)}</select>
      {selected?.availability_mode === "FRANCHISE_SHORTAGE_PAUSED" ? <FranchisePauseBanner note={selected.shortage_pause_note} /> : null}
      {selected ? <ShortagePicker branch={props.branch} brand={props.brand} workDate={props.workDate} actorSource={props.actorSource} section="MIDDAY" targetKey={selected.base_code} code={selected.base_code} name={selected.base_name_th || selected.base_code} label="🚫 วัตถุดิบเบสหมดคลังสาขา" /> : null}
      {portion === "FULL_RECIPE" ? <div className="flex flex-wrap gap-2">{props.brand === "CHATORN" ? chatornMiddayPresets(selected?.base_code ?? baseCode, selected?.yield_qty_ml ?? 0).map((preset) => <button key={`${preset.ratio}-${preset.label}`} type="button" className={`rounded-full px-3 py-1 text-sm ${pct === preset.ratio ? "bg-[var(--fnb-brand)] text-white" : "bg-white"}`} onClick={() => { setPct(preset.ratio); setCustomLeafKg(""); }}>{preset.label}</button>) : [0.25, 0.5, 0.75, 1].map((part) => <button key={part} type="button" className={`rounded-full px-3 py-1 text-sm ${pct === part ? "bg-[var(--fnb-brand)] text-white" : "bg-white"}`} onClick={() => setPct(part)}>{Math.round(part * 100)}% ({Math.round((selected?.yield_qty_ml ?? 0) * part)} ml)</button>)}</div> : null}
      {props.brand === "CHATORN" && (selected?.base_code ?? baseCode) === "BT" && portion === "FULL_RECIPE" ? (
        <label className="block text-sm">ระบุน้ำหนักใบชาไทยที่ใช้ต้มเอง (กิโลกรัม):
          <span className="mt-1 flex items-center gap-2">
            <input className="h-10 w-28 rounded-md border px-3 text-sm" type="number" step="0.1" min="0.1" max="15" value={customLeafKg} onChange={(event) => {
              const next = event.target.value;
              setCustomLeafKg(next);
              const kg = Number(next);
              if (kg > 0) setPct(kg);
            }} />
            <span>กก.</span>
          </span>
        </label>
      ) : null}
      {props.brand === "CHATORN" && overnightCarryBase ? (
        <div className="space-y-1">
          <div className="flex flex-wrap gap-2">
            <button type="button" className={`rounded-full px-3 py-1 text-sm ${brewPurpose === "TODAY_USE" ? "bg-[var(--fnb-brand)] text-white" : "bg-white"}`} onClick={() => { setPurposeTouched(true); setBrewPurpose("TODAY_USE"); }}>☀️ ต้มเติมใช้ขายวันนี้</button>
            <button type="button" className={`rounded-full px-3 py-1 text-sm ${brewPurpose === "OVERNIGHT_TOMORROW" ? "bg-[var(--fnb-brand)] text-white" : "bg-white"}`} onClick={() => { setPurposeTouched(true); setBrewPurpose("OVERNIGHT_TOMORROW"); }}>🌙 ต้มช่วงเย็นบ่มไว้ขายพรุ่งนี้</button>
          </div>
          {brewPurpose === "OVERNIGHT_TOMORROW" ? <p className="rounded-lg bg-white px-3 py-2 text-xs text-slate-700">🌙 ระบบจะตัดสต็อกใบชาในรอบนี้ทันที และส่งยอดน้ำเบสไปรอในหน้า &quot;ปิดร้าน — ยกยอดเบสไปพรุ่งนี้&quot; ให้อัตโนมัติ (ตอนปิดร้านไม่ต้องกดต้มซ้ำ)</p> : null}
        </div>
      ) : null}
      <ShiftSlotSelect enableShift3={props.enableShift3} />
      {props.brand === "CHATORN" ? <p className="rounded-lg bg-white px-3 py-2 text-sm font-medium text-slate-800">✅ {chatornBrewDeductionSummary(selected?.base_code ?? baseCode, pct, selected?.yield_qty_ml ?? 0)}</p> : <label className="flex gap-2 text-sm"><input type="radio" checked={portion === "FULL_RECIPE"} onChange={() => setPortion("FULL_RECIPE")} />ต้มตามสัดส่วน % ที่เลือก ({Math.round(pct * 100)}% · ได้น้ำเบส {Math.round((selected?.yield_qty_ml ?? 0) * pct)} ml · ระบบตัดวัตถุดิบ {Math.round(pct * 100)}% ตามจริง)</label>}
      <p className="text-xs text-slate-600">💡 หากนำวัตถุดิบที่เหลือจากซอง/กล่องเดิมที่แกะค้างไว้มาต้มต่อ ระบบจะหักเฉพาะ % ที่ต้มเพิ่มในรอบนี้เท่านั้น (ไม่ต้องกด &quot;เบิกเปิดของขึ้นบาร์&quot; ซ้ำ)</p>
      {props.brand === "CHATORN" ? null : <label className="flex gap-2 text-sm"><input type="radio" checked={portion === "HALF_LIQUID_FULL_PACK"} onChange={() => setPortion("HALF_LIQUID_FULL_PACK")} />ต้มครึ่งสูตรช่วงเย็นใกล้ปิดร้าน (ได้น้ำเบสครึ่งหม้อ — ระบบตัดสต็อกเต็ม 1 ถุงตามมาตรฐานแฟรนไชส์)</label>}
      {props.brand !== "CHATORN" && portion === "HALF_LIQUID_FULL_PACK" ? <p className="text-sm text-amber-900">เหมาะสำหรับช่วงเย็น เช่น 16:00 น. ก่อนร้านปิด 20:00 น. เพื่อลดน้ำชาเหลือทิ้ง โดยระบบยังคงตัดสต็อกใบชาเต็ม 1 ถุงตามเกณฑ์แฟรนไชส์</p> : null}
      <LiveWatermarkCamera branchCode={props.branch} stage="WIP" staffName={props.actorName} taskTitle="ต้มเบสเพิ่ม" liveCameraOnly onUploadingChange={setUploadingPhoto} onUploaded={(url) => setUrls((current) => [...current, url])} />
      {uploadingPhoto ? <p className="text-sm">⏳ กำลังอัปโหลดรูป...</p> : null}
      <button className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={props.busy || submitting || uploadingPhoto}>{uploadingPhoto ? "⏳ กำลังอัปโหลดรูป..." : submitting || props.busy ? "⏳ กำลังบันทึก..." : props.brand === "CHATORN" ? "💾 บันทึกรอบต้มเบส / กวนซอส / ต้มไข่มุก" : "บันทึกต้มเบสเพิ่ม"}</button>
    </form>
  );
}

function subStockButtonLabel(row: { locationNameTh: string; shortLabel?: string }): string {
  const name = row.locationNameTh || "";
  if (name.includes("ใต้เคาน์เตอร์")) return name.replace(/\s*\([^)]*\)\s*$/, "").trim() || "ใต้เคาน์เตอร์";
  return (row.shortLabel || "").trim() || "ใต้เคาน์เตอร์";
}

function cleanZoneDropdownLabel(rawName: string | undefined, fallback: string): string {
  const cleaned = (rawName || "").replace(/\s*\([^)]*\)\s*$/, "").trim();
  return cleaned || fallback;
}

function OpenItemForm(props: {
  brand: FnbBrandCode;
  actorSource: "desktop" | "liff";
  branch: string;
  workDate: string;
  actorName: string;
  enableShift3: boolean;
  items: FnbWipBoard["items"];
  busy: boolean;
  onDone: (label: string) => void;
  onError: (note: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [urls, setUrls] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [qty, setQty] = useState("1");
  const [pieces, setPieces] = useState("1");
  const [grams, setGrams] = useState("");
  const [itemId, setItemId] = useState("");
  const [zones, setZones] = useState<{ back: string; subStock: string; subLabel: string; warehouse: string; fullNames: Record<string, string> }>({ back: "", subStock: "", subLabel: "ใต้เคาน์เตอร์ & ตู้แช่เย็น", warehouse: "", fullNames: {} });
  const [sourceCode, setSourceCode] = useState("");
  const [zonesLoaded, setZonesLoaded] = useState(false);
  const [zoneBranch, setZoneBranch] = useState(props.branch);
  if (zoneBranch !== props.branch) {
    setZoneBranch(props.branch);
    setSourceCode("");
    setZonesLoaded(false);
  }
  useEffect(() => {
    let active = true;
    void listBranchZonesAction(props.branch).then((loaded) => {
      if (!active) return;
      const rows = loaded.data ?? [];
      const sub = rows.find((row) => row.zoneType === "SUB_STOCK");
      const fullNames: Record<string, string> = {};
      for (const row of rows) if (row.locationCode) fullNames[row.locationCode] = row.locationNameTh;
      setZones({
        back: rows.find((row) => row.zoneType === "BACKROOM")?.locationCode || "",
        subStock: sub?.locationCode || "",
        subLabel: sub ? subStockButtonLabel(sub) : "ใต้เคาน์เตอร์ & ตู้แช่เย็น",
        warehouse: rows.find((row) => row.zoneType === "WAREHOUSE")?.locationCode || "",
        fullNames,
      });
      setZonesLoaded(true);
    }).catch((error) => {
      if (!active) return;
      const note = handleFnbClientActionError(error);
      if (note) props.onError(note);
      setZonesLoaded(true);
    });
    return () => {
      active = false;
    };
  }, [props.branch]);
  const availableCodes = [zones.subStock, zones.back, zones.warehouse].filter(Boolean);
  const defaultSource = zones.subStock || zones.back || zones.warehouse;
  const validSource = sourceCode && availableCodes.includes(sourceCode) ? sourceCode : "";
  const fromCode = validSource || defaultSource;
  const isNonDefaultSource = Boolean(zones.subStock && fromCode && fromCode !== zones.subStock);
  const visible = barOpenItems(props.items).filter((item) => itemMatches(query, item)).slice(0, 80);
  const selected = visible.find((item) => item.id === itemId) ?? visible[0];
  const profile = produceProfile(selected);
  return (
    <form className="space-y-2" onSubmit={(event) => {
      event.preventDefault();
      if (submitting || uploadingPhoto) return;
      const body = new FormData(event.currentTarget);
      if (profile.enabled && selected) {
        const pieceCount = Math.trunc(Number(pieces) || 0);
        if (grams !== "" && Number(grams) > 0 && pieceCount > 0) {
          const avgNetPerPiece = Number(grams) / pieceCount;
          if (avgNetPerPiece > 125 || avgNetPerPiece < 40) {
            const ok = window.confirm(`น้ำหนักเนื้อหลังหั่นเฉลี่ย ${Math.round(avgNetPerPiece)} g/${profile.label} (${Number(grams)} g จาก ${pieceCount} ${profile.label}) ${avgNetPerPiece > 125 ? "สูงกว่าปกติ — กรุณาตรวจว่ากดปุ่ม Tare ตัดน้ำหนักกล่อง/ภาชนะบนตาชั่งแล้ว" : "ต่ำกว่าปกติ"}\nกด "ตกลง" หากน้ำหนักเนื้อล้วนถูกต้องแล้ว หรือกด "ยกเลิก" เพื่อชั่งใหม่`);
            if (!ok) return;
          }
        }
        setSubmitting(true);
        void issueCatchWeightProduceSliceAction({
          branch_code: props.branch,
          work_date: props.workDate,
          shift_instance: String(body.get("shift_instance") || "SHIFT_1"),
          item_id: selected.id,
          piece_count: pieceCount,
          actual_sliced_grams: grams === "" ? null : Number(grams),
          photo_urls: urls,
          notes: `หั่น${selected.name_th}`,
          actor_source: props.actorSource,
          brand_lock: props.brand,
          from_location_code: fromCode || null,
        }).then((saved) => {
          if (saved.error || !saved.data.ok) props.onError(saved.error || saved.data.message || "บันทึกหั่นผลไม้ไม่สำเร็จ");
          else { setUrls([]); setSourceCode(""); props.onDone(saved.data.sticker || `บันทึกหั่น${selected.name_th}แล้ว`); }
        }).catch((error) => {
          const note = handleFnbClientActionError(error);
          if (note) props.onError(note);
        }).finally(() => setSubmitting(false));
        return;
      }
      body.set("actor_source", props.actorSource);
      body.set("brand_lock", props.brand);
      body.set("branch_code", props.branch);
      body.set("work_date", props.workDate);
      body.set("batch_kind", "OPEN_ITEM");
      body.set("brew_portion_mode", "FULL_RECIPE");
      body.set("photo_urls", urls.join("|"));
      const numericPackQty = selected?.allow_decimal_count_qty ? (Number(qty) || 0) : Math.trunc(Number(qty) || 0);
      const warnThreshold = selected?.item_category === "PACKAGING" ? 4 : 2;
      if (selected && numericPackQty >= warnThreshold) {
        const confirmed = window.confirm(`คุณกำลังบันทึก "แกะเปิดใช้บนบาร์" ${selected.short_code} ${selected.name_th} พร้อมกันถึง ${numericPackQty} ${selected.count_uom || "หน่วย"} (ระบบจะโอนเข้าตู้หน้าและเริ่มนับวันหมดอายุหลังเปิดทันที)\n\n• หากต้องการย้ายของที่ "ยังไม่แกะซีล" ไปเก็บไว้ที่ "ใต้เคาน์เตอร์" กรุณากด "ยกเลิก" แล้วใช้ปุ่ม "🔁 ย้ายของระหว่างคลังเก็บ (ยังไม่แกะ)" ด้านบนแทน\n• กด "ตกลง" เฉพาะกรณีแกะเปิดใช้จริงบนบาร์พร้อมกันเท่านั้น`);
        if (!confirmed) return;
      }
      body.set("pack_qty", selected?.allow_decimal_count_qty ? qty : String(Math.trunc(Number(qty) || 0)));
      body.set("from_location_code", fromCode);
      setSubmitting(true);
      void issueWipBatchAction(body).then((saved) => {
        if (saved.error || !saved.data.ok) props.onError(saved.error || saved.data.message || "เบิกเปิดของไม่สำเร็จ");
        else { setUrls([]); setSourceCode(""); props.onDone(saved.data.sticker || "ติดป้ายวันหมดอายุ"); }
      }).catch((error) => {
        const note = handleFnbClientActionError(error);
        if (note) props.onError(note);
      }).finally(() => setSubmitting(false));
    }}>
      <div className="space-y-1">
        <label className="block text-xs font-medium text-slate-600">
          ตัดสต็อกต้นทางจากคลัง
          <select
            className={`mt-1 h-10 w-full rounded-md border px-3 text-sm font-medium transition-colors ${
              isNonDefaultSource
                ? "border-amber-400 bg-amber-50 text-amber-950"
                : "border-slate-200 bg-white text-slate-900"
            }`}
            value={fromCode}
            disabled={!zonesLoaded || availableCodes.length === 0}
            onChange={(event) => setSourceCode(event.target.value)}
          >
            {zones.subStock ? (
              <option value={zones.subStock}>
                🧊 {zones.subLabel} (ค่าเริ่มต้น)
              </option>
            ) : null}
            {zones.back ? (
              <option value={zones.back}>
                📦 {cleanZoneDropdownLabel(zones.fullNames[zones.back], "คลังหลังร้าน")}
              </option>
            ) : null}
            {zones.warehouse ? (
              <option value={zones.warehouse}>
                🏢 {cleanZoneDropdownLabel(zones.fullNames[zones.warehouse], "ชั้น 2 / โกดัง")}
              </option>
            ) : null}
          </select>
        </label>
        {isNonDefaultSource ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
            <span>
              ⚠️ รอบนี้เลือกตัดจาก <strong>{cleanZoneDropdownLabel(zones.fullNames[fromCode], fromCode)}</strong> (หลังบันทึกจะกลับเป็น {zones.subLabel} อัตโนมัติ)
            </span>
            <button
              type="button"
              className="font-semibold text-amber-950 underline"
              onClick={() => setSourceCode(zones.subStock)}
            >
              กลับค่าเริ่มต้น
            </button>
          </div>
        ) : null}
      </div>
      <div className="grid grid-cols-1 items-end gap-3 md:grid-cols-12">
        <label className="text-sm md:col-span-5">วัตถุดิบที่เบิกเปิดขึ้นบาร์
          <input className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={query} placeholder="ค้นหา LEM MK CMK" onChange={(event) => setQuery(event.target.value)} />
          <select className="mt-1 h-10 w-full rounded-md border px-3 text-sm" name="item_id" value={selected?.id ?? ""} onChange={(event) => setItemId(event.target.value)}>{visible.map((item) => <option key={item.id} value={item.id}>{barItemLabel(item)}</option>)}</select>
        </label>
        <div className="text-sm md:col-span-4">
          {profile.enabled ? <ProduceSliceFields label={profile.label} usablePerPiece={profile.usablePerPiece} pieces={pieces} grams={grams} onPieces={setPieces} onGrams={setGrams} /> : <label>จำนวน<span className="mt-1 block"><FnbQtyInput value={qty} onChange={setQty} unit={selected?.count_uom || "ชิ้น"} allowDecimal={selected?.allow_decimal_count_qty === true} /></span></label>}
        </div>
        <label className="text-sm md:col-span-2">กะงาน
          <ShiftSlotSelect enableShift3={props.enableShift3} />
        </label>
        <div className="space-y-2 md:col-span-3">
          <p className="text-sm">ถ่ายรูปสด</p>
          <LiveWatermarkCamera branchCode={props.branch} stage="WIP" staffName={props.actorName} taskTitle="เบิกเปิดของขึ้นบาร์" liveCameraOnly onUploadingChange={setUploadingPhoto} onUploaded={(url) => setUrls((current) => [...current, url])} />
          {uploadingPhoto ? <p className="text-sm">⏳ กำลังอัปโหลดรูป...</p> : null}
          <button className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={props.busy || submitting || uploadingPhoto || !zonesLoaded || !fromCode}>{uploadingPhoto ? "⏳ กำลังอัปโหลดรูป..." : submitting || props.busy ? "⏳ กำลังบันทึก..." : profile.enabled ? `💾 บันทึกหั่น${selected?.name_th ?? "ผลไม้สด"}` : "เบิกขึ้นบาร์"}</button>
        </div>
      </div>
    </form>
  );
}

function ContainerCard(props: {
  row: FnbWipBatchRow;
  brand: FnbBrandCode;
  actorSource: "desktop" | "liff";
  branch: string;
  workDate: string;
  actorName: string;
  busy: boolean;
  start: (task: () => void) => void;
  onDone: (note: string) => void;
  onError: (note: string) => void;
}) {
  const [dump, setDump] = useState(false);
  const [urls, setUrls] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const state = badge(props.row.expires_at);
  function close(mode: "CONSUMED_EMPTY" | "EXPIRED_DUMPED", wasteQty: number) {
    if (submitting || uploadingPhoto) return;
    const body = new FormData();
    body.set("actor_source", props.actorSource);
    body.set("brand_lock", props.brand);
    body.set("branch_code", props.branch);
    body.set("batch_id", props.row.id);
    body.set("close_mode", mode);
    body.set("waste_qty", String(wasteQty));
    body.set("photo_urls", urls.join("|"));
    setSubmitting(true);
    props.start(() => {
      void closeWipBatchAction(body).then((saved) => {
        if (saved.error || !saved.data.ok) props.onError(saved.error || saved.data.message || "ปิดภาชนะไม่สำเร็จ");
        else {
          setUrls([]);
          setDump(false);
          if (mode === "EXPIRED_DUMPED") props.onDone(props.actorSource === "liff" ? `เคลียร์ทิ้งเรียบร้อยแล้ว (สูญเสีย ${saved.data.loss_pct.toFixed(1)}% ของภาชนะ)` : `เคลียร์ทิ้งแล้ว ทุนของเสีย ${saved.data.waste_cost_thb.toFixed(2)} บาท (${saved.data.loss_pct.toFixed(1)}% สูญเสียต่อกระป๋อง)`);
          else props.onDone("ใช้หมดเกลี้ยงแล้ว ไม่มีของเสีย");
        }
      }).catch((error) => {
        const note = handleFnbClientActionError(error);
        if (note) props.onError(note);
      }).finally(() => setSubmitting(false));
    });
  }
  return (
    <article className="space-y-2 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">{props.row.item_label} · เปิดโดย {props.row.opened_by_name}</p>
        <span className={`rounded-full px-2 py-1 text-xs ${state.className}`}>{state.label}</span>
      </div>
      <p>หมดอายุ {formatFnbDateYYMMDD(props.row.expires_at)} · {props.row.sticker_label_text}</p>
      <button type="button" className="rounded-md border px-3 py-1" onClick={() => close("CONSUMED_EMPTY", 0)}>ใช้หมดเกลี้ยงแล้ว (0 ของเสีย)</button>
      <button type="button" className="ml-2 rounded-md border px-3 py-1" onClick={() => setDump(true)}>ครบอายุ — ชั่งของเหลือเคลียร์ทิ้ง</button>
      {dump ? (
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          close("EXPIRED_DUMPED", Number(new FormData(event.currentTarget).get("waste_qty") ?? 0));
        }}>
          <input className="h-10 w-full rounded-md border px-3" name="waste_qty" type="number" min="0" step="0.01" placeholder={`ของเหลือ ${props.row.recipe_uom}`} required />
          <LiveWatermarkCamera branchCode={props.branch} stage="WIP" staffName={props.actorName} taskTitle={props.row.item_label} liveCameraOnly onUploadingChange={setUploadingPhoto} onUploaded={(url) => setUrls((current) => [...current, url])} />
          {uploadingPhoto ? <p className="text-sm">⏳ กำลังอัปโหลดรูป...</p> : null}
          <button className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-white disabled:opacity-60" disabled={props.busy || submitting || uploadingPhoto}>{uploadingPhoto ? "⏳ กำลังอัปโหลดรูป..." : submitting || props.busy ? "⏳ กำลังบันทึก..." : "บันทึกของเสีย"}</button>
        </form>
      ) : null}
    </article>
  );
}

function RemakeButton(props: { branch: string; workDate: string; actorSource: "desktop" | "liff"; brand: FnbBrandCode; staffName: string }) {
  const [open, setOpen] = useState(false);
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Asia/Bangkok" }).format(new Date()));
  return (
    <>
      <button type="button" className="rounded-md border border-red-300 bg-white px-3 py-2 text-sm" onClick={() => setOpen(true)}>🥤 แจ้งทำเมนูผิด / ชงใหม่</button>
      <ShiftDrinkRemakeModal open={open} onClose={() => setOpen(false)} branch={props.branch} workDate={props.workDate} brand={props.brand} actorSource={props.actorSource} staffName={props.staffName} shiftType={hour >= 14 ? "AFTERNOON" : "MORNING"} onDone={() => setOpen(false)} />
    </>
  );
}
