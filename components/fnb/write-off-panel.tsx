"use client";

import { Fragment, useEffect, useState } from "react";
import { toast } from "sonner";
import { LiveWatermarkCamera } from "@/components/fnb/live-watermark-camera";
import { PhotoLightbox } from "@/components/fnb/photo-attachment-slot";
import { FnbQtyInput } from "@/components/fnb/fnb-qty-input";
import { listBranchWriteOffBreakdownAction, listVendorClaimsAction, recordItemWriteOffAction, reviseOrVoidItemWriteOffAction, settleVendorClaimAction } from "@/lib/actions/fnb-stage";
import { listBranchZonesAction } from "@/lib/actions/fnb-store-day";
import { listWipBoardAction } from "@/lib/actions/fnb-wip";
import { formatTimeHHMM } from "@/lib/utils/fnb-format";
import { FNB_WRITE_OFF_REASONS, type FnbBrandCode } from "@/types/fnb";

const field = "h-10 w-full rounded-md border border-slate-200 px-3 text-sm";
const NOTE_QUICK_CHIPS = ["กลิ่นหืน / กลิ่นผิดปกติ", "ชื้น / นิ่มไม่กรอบ", "สีหรือรสชาติเปลี่ยน", "ซองรั่ว / ซีลไม่สนิท"];

function appendNote(current: string, chip: string): string {
  const trimmed = current.trim();
  if (!trimmed) return chip;
  if (trimmed.includes(chip)) return trimmed;
  return `${trimmed}, ${chip}`;
}

export function WriteOffButton(props: {
  branch: string;
  workDate: string;
  actorSource: "desktop" | "liff";
  brand: FnbBrandCode;
  staffName: string;
  locations: { locationCode: string; locationNameTh: string }[];
  shiftType?: "MORNING" | "AFTERNOON";
  label?: string;
  onDone?: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (!open) return <button type="button" className="rounded-md border border-red-300 bg-white px-3 py-2 text-sm" onClick={() => setOpen(true)}>{props.label || "🗑️ แจ้งตัดของเสีย / ขนส่งแตกหัก / ขึ้นรา / หมดอายุ"}</button>;
  return <WriteOffForm {...props} onClose={() => setOpen(false)} />;
}

function WriteOffForm(props: {
  branch: string;
  workDate: string;
  actorSource: "desktop" | "liff";
  brand: FnbBrandCode;
  staffName: string;
  locations: { locationCode: string; locationNameTh: string }[];
  shiftType?: "MORNING" | "AFTERNOON";
  onDone?: () => void;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("EXPIRED_DISPLAY");
  const [items, setItems] = useState<{ id: string; short_code: string; name_th: string; count_uom: string; item_category: string }[]>([]);
  const [itemId, setItemId] = useState("");
  const [itemQuery, setItemQuery] = useState("");
  const [qty, setQty] = useState("1");
  const [location, setLocation] = useState(props.locations[0]?.locationCode ?? "");
  const [zones, setZones] = useState(props.locations);
  const [destroyed, setDestroyed] = useState(false);
  const [claim, setClaim] = useState(false);
  const [expiry, setExpiry] = useState("");
  const [notes, setNotes] = useState("");
  const [photo, setPhoto] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  useEffect(() => {
    void listWipBoardAction({ branch_code: props.branch, work_date: props.workDate, actor_source: props.actorSource, brand_lock: props.brand }).then((loaded) => {
      const rows = (loaded.data?.items ?? []).map((item) => ({ id: item.id, short_code: item.short_code, name_th: item.name_th, count_uom: item.count_uom, item_category: item.item_category }));
      setItems(rows);
    });
  }, [props.branch, props.workDate, props.actorSource, props.brand]);
  useEffect(() => { setClaim(reason === "TRANSIT_BROKEN"); }, [reason]);
  useEffect(() => {
    if (props.locations.length > 0) { setZones(props.locations); setLocation(props.locations[0]?.locationCode ?? ""); return; }
    if (!props.branch) return;
    void listBranchZonesAction(props.branch).then((loaded) => {
      const next = loaded.data.map((row) => ({ locationCode: row.locationCode, locationNameTh: row.locationNameTh }));
      setZones(next);
      setLocation(next[0]?.locationCode ?? "");
    });
  }, [props.branch, props.locations]);
  const frontGroups = new Set(["BAKERY_FROZEN", "ICE_CREAM", "CONE", "MERCHANDISE"]);
  const needle = itemQuery.trim().toLowerCase();
  const shownItems = items.filter((item) => !needle || `${item.short_code} ${item.name_th}`.toLowerCase().includes(needle)).sort((left, right) => {
    if (reason !== "EXPIRED_DISPLAY") return left.short_code.localeCompare(right.short_code);
    return Number(frontGroups.has(right.item_category)) - Number(frontGroups.has(left.item_category)) || left.short_code.localeCompare(right.short_code);
  });
  const unit = items.find((item) => item.id === itemId)?.count_uom || "ชิ้น";
  return (
    <form className="space-y-2 rounded-xl border bg-white p-3" onSubmit={(event) => {
      event.preventDefault();
      if (submitting || uploadingPhoto) return;
      if (!itemId) { toast.error("กรุณาเลือกสินค้าที่ตัดของเสียก่อนบันทึก"); return; }
      if (!photo) { toast.error("ถ่ายรูปสดก่อนบันทึกของเสีย"); return; }
      if (reason === "EXPIRED_DISPLAY" && !destroyed) { toast.error("ยืนยันว่าแกะซองและทำลายสภาพแล้ว"); return; }
      setSubmitting(true);
      void recordItemWriteOffAction({
        branchCode: props.branch,
        locationCode: location,
        workDate: props.workDate,
        itemId,
        reason,
        qty: Math.trunc(Number(qty) || 0),
        observedExpiryDate: expiry,
        destroyedVerified: destroyed,
        vendorClaimable: claim,
        photoUrls: [photo],
        notes,
        shiftType: props.shiftType,
        actorSource: props.actorSource,
        brandLock: props.brand,
      }).then((saved) => {
        if (saved.error || !saved.data.ok) toast.error(saved.error || "บันทึกตัดของเสียไม่สำเร็จ");
        else { setPhoto(""); toast.success(saved.data.writeOffNo || "บันทึกตัดของเสียแล้ว"); props.onDone?.(); props.onClose(); }
      }).finally(() => setSubmitting(false));
    }}>
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">ตัดของเสีย</h3>
        <button type="button" className="text-sm" onClick={props.onClose}>ปิด</button>
      </div>
      <select className={field} value={reason} onChange={(event) => setReason(event.target.value)}>{FNB_WRITE_OFF_REASONS.map((row) => <option key={row.code} value={row.code}>{row.label}</option>)}</select>
      {reason === "EXPIRED_DISPLAY" ? (
        <div className="rounded-lg bg-red-50 p-2 text-sm text-red-900">
          <p>⚠️ กฎเหล็กป้องกันทุจริต: ต้องแกะขนมออกจากซอง และหั่นครึ่ง/บิทำลายสภาพใส่ถาดทิ้งให้เห็นชัดเจนก่อนถ่ายรูปสด (ห้ามถ่ายรูปขนมที่ยังอยู่ในซองสมบูรณ์)</p>
          <label className="mt-2 flex items-center gap-2"><input type="checkbox" checked={destroyed} onChange={(event) => setDestroyed(event.target.checked)} />ยืนยันว่าแกะซองและหั่น/บิทำลายสภาพเรียบร้อยแล้ว</label>
        </div>
      ) : null}
      {reason === "QUALITY_SENSORY" || reason === "MOLD_SPOILED" ? <p className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-950">แตะเลือกหรือพิมพ์อาการในช่องหมายเหตุด้านล่างได้ แนะนำให้หัก/บิใส่ถาดทิ้งก่อนถ่ายรูป</p> : null}
      <label className="text-sm">สินค้าที่ตัดของเสีย *
        <input className={field} value={itemQuery} placeholder="🔍 พิมพ์ค้นหารหัสหรือชื่อสินค้า (เช่น พาย, ครัวซองต์, นม)" onChange={(event) => setItemQuery(event.target.value)} />
        <select className={`${field} mt-1`} value={itemId} onChange={(event) => setItemId(event.target.value)}>
          <option value="">-- กรุณาแตะเลือกสินค้าที่ตัดของเสีย --</option>
          {shownItems.map((item) => <option key={item.id} value={item.id}>{item.short_code} {item.name_th}</option>)}
        </select>
      </label>
      <label className="text-sm">จำนวน<FnbQtyInput value={qty} onChange={setQty} unit={unit} /></label>
      <label className="text-sm">จุดจัดเก็บ<select className={field} value={location} onChange={(event) => setLocation(event.target.value)}>{zones.map((row) => <option key={row.locationCode} value={row.locationCode}>{row.locationNameTh}</option>)}</select></label>
      {reason === "MOLD_SPOILED" || reason === "QUALITY_SENSORY" ? <label className="text-sm">วันหมดอายุที่พิมพ์บนซอง (ไม่บังคับ — กรอกเฉพาะกรณีมีซองให้ดู)<input className={field} type="date" value={expiry} onChange={(event) => setExpiry(event.target.value)} /></label> : null}
      {reason === "TRANSIT_BROKEN" || reason === "MOLD_SPOILED" || reason === "QUALITY_SENSORY" ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={claim} onChange={(event) => setClaim(event.target.checked)} />📌 ตั้งเรื่องเคลมซัพพลายเออร์/ขนส่ง (รอรับของชดเชยหรือใบลดหนี้)</label> : null}
      <label className="text-sm">📝 หมายเหตุ / รายละเอียดอาการที่พบ (ไม่บังคับ)
        <input className={field} value={notes} placeholder="เช่น โคนไอศกรีมมีกลิ่นหืน, แป้งนิ่มไม่กรอบ (เว้นว่างได้)" onChange={(event) => setNotes(event.target.value)} />
      </label>
      <div className="flex flex-wrap gap-1">{NOTE_QUICK_CHIPS.map((chip) => <button key={chip} type="button" className="rounded-full border px-2 py-1 text-xs" onClick={() => setNotes((current) => appendNote(current, chip))}>{chip}</button>)}</div>
      <LiveWatermarkCamera branchCode={props.branch} stage="OPENING" staffName={props.staffName} taskTitle="หลักฐานของเสีย" liveCameraOnly value={photo} onUploadingChange={setUploadingPhoto} onUploaded={setPhoto} onRemoved={() => setPhoto("")} />
      {uploadingPhoto ? <p className="text-sm">⏳ กำลังอัปโหลดรูป...</p> : null}
      <button className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={submitting || uploadingPhoto}>{uploadingPhoto ? "⏳ กำลังอัปโหลดรูป..." : submitting ? "⏳ กำลังบันทึก..." : "บันทึกตัดของเสีย"}</button>
    </form>
  );
}

const CLAIM_LABEL: Record<string, string> = {
  PENDING_CLAIM: "รอเคลม",
  CLAIMED_REPLACED: "ได้รับของชดเชยแล้ว",
  CLAIMED_CREDIT_NOTE: "ได้รับส่วนลด/ใบลดหนี้แล้ว",
  CLAIM_REJECTED: "เคลมไม่ผ่าน",
  NOT_CLAIMABLE: "ไม่เคลม",
};

type WriteOffRow = Awaited<ReturnType<typeof listBranchWriteOffBreakdownAction>>["data"]["rows"][number];

export function WriteOffBreakdownCard(props: { branch: string; workDate: string; brand: string; actorSource: "desktop" | "liff"; showCost: boolean; onChanged?: () => void }) {
  const [pack, setPack] = useState<Awaited<ReturnType<typeof listBranchWriteOffBreakdownAction>>["data"] | null>(null);
  const [open, setOpen] = useState(true);
  const [formulas, setFormulas] = useState<Record<string, boolean>>({});
  const [photo, setPhoto] = useState("");
  const [editing, setEditing] = useState<WriteOffRow | null>(null);
  const [voiding, setVoiding] = useState<WriteOffRow | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!props.branch || !props.workDate) return;
    void listBranchWriteOffBreakdownAction({ branchCode: props.branch, workDate: props.workDate, actorSource: props.actorSource, brandLock: props.brand }).then((loaded) => {
      if (!loaded.error) setPack(loaded.data);
    });
  }, [props.branch, props.workDate, props.actorSource, props.brand, tick]);
  const rows = pack?.rows ?? [];
  function refresh() {
    setTick((value) => value + 1);
    props.onChanged?.();
  }
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white text-sm">
      <div className="flex flex-wrap items-center gap-2 bg-slate-50 px-3 py-3">
        <div className="min-w-0 flex-1">
          <p className="font-semibold">🗑️ สรุปรายการแจ้งตัดของเสีย / แตกหัก / ขึ้นรา / หมดอายุ</p>
          <p className="text-xs text-slate-600">
            <span className="mr-2 rounded-full bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-white">{rows.length} รายการ</span>
            ผู้บันทึกล่าสุด: {pack?.latestBy || "—"} · {formatTimeHHMM(pack?.latestAt)} น.
          </p>
        </div>
        {props.showCost ? <span className="rounded-full bg-red-600 px-3 py-1 text-xs font-bold text-white">รวมมูลค่าสูญเสีย {(pack?.totalCostThb ?? 0).toFixed(2)} ฿</span> : null}
        <button type="button" data-nav="1" className="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-semibold" onClick={() => setOpen((value) => !value)}>{open ? "[ หุบเก็บ ^ ]" : "[ กางดู ⌄ ]"}</button>
      </div>
      {open ? rows.length === 0 ? <p className="px-3 py-3 text-slate-500">ยังไม่มีรายการตัดของเสียของวันนี้</p> : (
        <div className="overflow-auto">
          <table className="min-w-full text-left text-xs">
            <thead>
              <tr className="border-b bg-white text-slate-500">
                <th className="px-2 py-2">รายการที่ตัดเสีย</th>
                <th className="px-2 py-2">สต็อกในจุดนี้</th>
                <th className="px-2 py-2">ปริมาณที่ตัดเสียจริง</th>
                <th className="px-2 py-2">สาเหตุ & สถานะทำลาย/เคลม</th>
                <th className="px-2 py-2">หลักฐานรูปถ่าย</th>
                {props.showCost ? <th className="px-2 py-2">มูลค่าเสียหาย (฿)</th> : null}
                <th className="px-2 py-2">จัดการ</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <Fragment key={row.id}>
                  <tr className={index % 2 === 0 ? "bg-white" : "bg-slate-50/90"}>
                    <td className="px-2 py-2">
                      <span className="font-bold">{row.itemCode}</span> <span className="text-slate-600">{row.itemName}</span>
                      <span className="block text-[10px] text-slate-500">{row.locationLabel} · {row.writeOffNo} · แจ้งโดย {row.staff || "—"} ({formatTimeHHMM(row.at)} น.)</span>
                      {row.editReason ? <span className="mt-1 block rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-700">✏️ แก้ไขโดย {row.updatedByName || "ผู้ตรวจ"}: {row.editReason}</span> : null}
                    </td>
                    <td className="px-2 py-2">{row.zoneOnHandQty} {row.uom}</td>
                    <td className="px-2 py-2"><span className="rounded-full bg-red-50 px-2 py-0.5 font-bold text-red-700">{row.qty} {row.uom}</span></td>
                    <td className="px-2 py-2">
                      <p className="font-semibold">{row.reasonLabel}</p>
                      <p>{row.destroyedVerified ? "ทำลายสภาพแล้ว" : "ยังไม่ยืนยันทำลาย"} · {CLAIM_LABEL[row.vendorClaimStatus] || "ไม่เคลม"}</p>
                      {row.notes ? <p className="mt-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-950">💬 หมายเหตุ: {row.notes}</p> : null}
                    </td>
                    <td className="px-2 py-2"><span className="flex gap-1">{row.photos.map((url) => <button key={url} type="button" data-nav="1" onClick={() => setPhoto(url)}><img src={url} alt={row.itemCode} className="h-12 w-12 rounded bg-slate-100 object-contain ring-1 ring-slate-200" /></button>)}</span></td>
                    {props.showCost ? <td className="px-2 py-2 font-bold text-red-700">฿{row.totalLossThb.toFixed(2)}</td> : null}
                    <td className="px-2 py-2">
                      <div className="flex flex-wrap gap-1">
                        <button type="button" className="rounded border px-2 py-1 font-semibold" onClick={() => setFormulas((current) => ({ ...current, [row.id]: !current[row.id] }))}>{formulas[row.id] ? "[ หุบสูตร ⌃ ]" : "[ กางดูสูตรคำนวณ ⌄ ]"}</button>
                        <button type="button" className="rounded border px-2 py-1" onClick={() => setEditing(row)}>[ ✏️ แก้ไข ]</button>
                        <button type="button" className="rounded border border-red-300 px-2 py-1 text-red-800" onClick={() => setVoiding(row)}>[ 🚫 ยกเลิก ]</button>
                      </div>
                    </td>
                  </tr>
                  {formulas[row.id] ? (
                    <tr className="bg-white">
                      <td colSpan={props.showCost ? 7 : 6} className="px-2 py-1">
                        <div className="border-l-4 border-rose-400 bg-rose-50/50 px-4 py-2.5">{(() => {
                          const costPerCount = row.qty > 0 ? row.totalLossThb / row.qty : 0;
                          return props.showCost
                            ? `ตัดจำหน่าย ${row.qty} ${row.uom} × ทุนเฉลี่ย ${costPerCount.toFixed(2)} ฿/${row.uom} = เสียหายรวม ${row.totalLossThb.toFixed(2)} ฿ · หักจากคลัง ${row.locationLabel}`
                            : `ตัดจำหน่าย ${row.qty} ${row.uom}${row.recipeQty ? ` (${row.recipeQty} ${row.recipeUom || ""})` : ""} · หักจากคลัง ${row.locationLabel}`;
                        })()}</div>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {photo ? <PhotoLightbox src={photo} label="หลักฐานของเสีย" onClose={() => setPhoto("")} /> : null}
      {editing ? <WriteOffEditModal row={editing} branch={props.branch} workDate={props.workDate} brand={props.brand} actorSource={props.actorSource} onClose={() => setEditing(null)} onDone={() => { setEditing(null); refresh(); }} /> : null}
      {voiding ? <WriteOffVoidModal row={voiding} branch={props.branch} workDate={props.workDate} brand={props.brand} actorSource={props.actorSource} onClose={() => setVoiding(null)} onDone={() => { setVoiding(null); refresh(); }} /> : null}
    </section>
  );
}

function WriteOffEditModal(props: { row: WriteOffRow; branch: string; workDate: string; brand: string; actorSource: "desktop" | "liff"; onClose: () => void; onDone: () => void }) {
  const [items, setItems] = useState<{ id: string; short_code: string; name_th: string; count_uom: string }[]>([]);
  const [zones, setZones] = useState<{ locationCode: string; locationNameTh: string }[]>([]);
  const [itemId, setItemId] = useState(props.row.itemId);
  const [itemQuery, setItemQuery] = useState("");
  const [location, setLocation] = useState(props.row.locationCode);
  const [reason, setReason] = useState(props.row.reasonCode);
  const [qty, setQty] = useState(String(props.row.qty));
  const [expiry, setExpiry] = useState(props.row.observedExpiryDate);
  const [claim, setClaim] = useState(props.row.vendorClaimable);
  const [notes, setNotes] = useState(props.row.notes);
  const [editReason, setEditReason] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void listWipBoardAction({ branch_code: props.branch, work_date: props.workDate, actor_source: props.actorSource, brand_lock: props.brand === "CHATORN" ? "CHATORN" : "LUCKY_CUP" }).then((loaded) => {
      setItems((loaded.data?.items ?? []).map((item) => ({ id: item.id, short_code: item.short_code, name_th: item.name_th, count_uom: item.count_uom })));
    });
    void listBranchZonesAction(props.branch).then((loaded) => setZones(loaded.data.map((row) => ({ locationCode: row.locationCode, locationNameTh: row.locationNameTh }))));
  }, [props.branch, props.workDate, props.actorSource, props.brand]);
  const needle = itemQuery.trim().toLowerCase();
  const shownItems = items.filter((item) => !needle || `${item.short_code} ${item.name_th}`.toLowerCase().includes(needle) || item.id === itemId);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={props.onClose}>
      <form className="max-h-[90vh] w-full max-w-lg space-y-2 overflow-auto rounded-xl bg-white p-4" onClick={(event) => event.stopPropagation()} onSubmit={(event) => {
        event.preventDefault();
        if (editReason.trim().length < 4) { toast.error("ระบุเหตุผลการแก้ไขอย่างน้อย 4 ตัวอักษร"); return; }
        if (!itemId) { toast.error("กรุณาเลือกสินค้าที่ตัดของเสียก่อนบันทึก"); return; }
        setBusy(true);
        void reviseOrVoidItemWriteOffAction({
          writeOffId: props.row.id,
          branchCode: props.branch,
          workDate: props.workDate,
          mode: "EDIT",
          reason: editReason.trim(),
          actorSource: props.actorSource,
          brandLock: props.brand,
          newItemId: itemId,
          newLocationCode: location,
          newWriteOffReason: reason,
          newQty: Math.trunc(Number(qty) || 0),
          newNotes: notes,
          newDestroyedVerified: props.row.destroyedVerified,
          newVendorClaimable: claim,
          newPhotoUrls: props.row.photos,
          newObservedExpiryDate: expiry,
        }).then((saved) => {
          if (saved.error || !saved.data.ok) toast.error(saved.error || "แก้ไขรายการไม่สำเร็จ");
          else { toast.success("แก้ไขรายการและปรับสต็อกแล้ว"); props.onDone(); }
        }).finally(() => setBusy(false));
      }}>
        <h3 className="font-semibold">แก้ไขรายการตัดของเสีย {props.row.writeOffNo}</h3>
        <label className="text-sm">สินค้าที่ตัดของเสีย *
          <input className={field} value={itemQuery} placeholder="🔍 พิมพ์ค้นหารหัสหรือชื่อสินค้า (เช่น พาย, ครัวซองต์, นม)" onChange={(event) => setItemQuery(event.target.value)} />
          <select className={`${field} mt-1`} value={itemId} onChange={(event) => setItemId(event.target.value)}>
            <option value="">-- กรุณาแตะเลือกสินค้าที่ตัดของเสีย --</option>
            {shownItems.map((item) => <option key={item.id} value={item.id}>{item.short_code} {item.name_th}</option>)}
          </select>
        </label>
        <label className="text-sm">จำนวน<FnbQtyInput value={qty} onChange={setQty} unit={items.find((item) => item.id === itemId)?.count_uom || props.row.uom} /></label>
        <label className="text-sm">จุดจัดเก็บ<select className={field} value={location} onChange={(event) => setLocation(event.target.value)}>{zones.map((row) => <option key={row.locationCode} value={row.locationCode}>{row.locationNameTh}</option>)}</select></label>
        <label className="text-sm">สาเหตุ<select className={field} value={reason} onChange={(event) => setReason(event.target.value)}>{FNB_WRITE_OFF_REASONS.map((row) => <option key={row.code} value={row.code}>{row.label}</option>)}</select></label>
        {reason === "QUALITY_SENSORY" || reason === "MOLD_SPOILED" ? <p className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-950">แตะเลือกหรือพิมพ์อาการในช่องหมายเหตุด้านล่างได้ แนะนำให้หัก/บิใส่ถาดทิ้งก่อนถ่ายรูป</p> : null}
        {reason === "MOLD_SPOILED" || reason === "QUALITY_SENSORY" ? <label className="text-sm">วันหมดอายุที่พิมพ์บนซอง (ไม่บังคับ — กรอกเฉพาะกรณีมีซองให้ดู)<input className={field} type="date" value={expiry.slice(0, 10)} onChange={(event) => setExpiry(event.target.value)} /></label> : null}
        {reason === "TRANSIT_BROKEN" || reason === "MOLD_SPOILED" || reason === "QUALITY_SENSORY" ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={claim} onChange={(event) => setClaim(event.target.checked)} />📌 ตั้งเรื่องเคลมซัพพลายเออร์/ขนส่ง (รอรับของชดเชยหรือใบลดหนี้)</label> : null}
        <label className="text-sm">📝 หมายเหตุ / รายละเอียดอาการที่พบ (ไม่บังคับ)
          <input className={field} value={notes} placeholder="เช่น โคนไอศกรีมมีกลิ่นหืน, แป้งนิ่มไม่กรอบ (เว้นว่างได้)" onChange={(event) => setNotes(event.target.value)} />
        </label>
        <div className="flex flex-wrap gap-1">{NOTE_QUICK_CHIPS.map((chip) => <button key={chip} type="button" className="rounded-full border px-2 py-1 text-xs" onClick={() => setNotes((current) => appendNote(current, chip))}>{chip}</button>)}</div>
        <label className="text-sm">เหตุผลการแก้ไข *
          <input className={field} value={editReason} onChange={(event) => setEditReason(event.target.value)} placeholder="อย่างน้อย 4 ตัวอักษร" />
        </label>
        <div className="flex flex-wrap gap-1">
          {["เลือกสินค้าผิดตัว", "กรอกจำนวนผิด", "เลือกจุดจัดเก็บผิด"].map((chip) => <button key={chip} type="button" className="rounded-full border px-2 py-1 text-xs" onClick={() => setEditReason(chip)}>{chip}</button>)}
        </div>
        <div className="flex gap-2">
          <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={props.onClose}>ปิด</button>
          <button className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busy}>{busy ? "กำลังบันทึก..." : "ยืนยันแก้ไข"}</button>
        </div>
      </form>
    </div>
  );
}

function WriteOffVoidModal(props: { row: WriteOffRow; branch: string; workDate: string; brand: string; actorSource: "desktop" | "liff"; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={props.onClose}>
      <form className="w-full max-w-md space-y-2 rounded-xl bg-white p-4" onClick={(event) => event.stopPropagation()} onSubmit={(event) => {
        event.preventDefault();
        if (reason.trim().length < 4) { toast.error("ระบุเหตุผลอย่างน้อย 4 ตัวอักษร"); return; }
        setBusy(true);
        void reviseOrVoidItemWriteOffAction({ writeOffId: props.row.id, branchCode: props.branch, workDate: props.workDate, mode: "VOID", reason: reason.trim(), actorSource: props.actorSource, brandLock: props.brand }).then((saved) => {
          if (saved.error || !saved.data.ok) toast.error(saved.error || "ยกเลิกรายการไม่สำเร็จ");
          else { toast.success("ยกเลิกรายการและคืนสต็อกแล้ว"); props.onDone(); }
        }).finally(() => setBusy(false));
      }}>
        <h3 className="font-semibold">ยกเลิก {props.row.itemCode} {props.row.itemName}</h3>
        <input className={field} value={reason} placeholder="เหตุผลการยกเลิกอย่างน้อย 4 ตัวอักษร" onChange={(event) => setReason(event.target.value)} />
        <div className="flex gap-2">
          <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={props.onClose}>ปิด</button>
          <button className="rounded-md bg-red-700 px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busy}>ยืนยันยกเลิกและคืนสต็อก</button>
        </div>
      </form>
    </div>
  );
}

export function VendorClaimPanel({ brand }: { brand: FnbBrandCode }) {
  const [rows, setRows] = useState<{ id: string; writeOffNo: string; branchCode: string; itemLabel: string; reason: string; qty: number; uom: string; status: string }[]>([]);
  function reload() {
    void listVendorClaimsAction(brand).then((loaded) => setRows(loaded.data));
  }
  useEffect(() => { reload(); }, [brand]);
  return (
    <section className="space-y-2 rounded-xl border bg-white p-4">
      <h2 className="font-semibold">📋 รายการรอเคลมของเสียกับซัพพลายเออร์ (แตกหัก/ขึ้นรา)</h2>
      {rows.length === 0 ? <p className="text-sm text-slate-500">ยังไม่มีรายการเคลมของแบรนด์นี้</p> : null}
      {rows.map((row) => (
        <article key={row.id} className="rounded-lg bg-slate-50 p-3 text-sm">
          <p className="font-medium">{row.writeOffNo} · {row.branchCode} · {row.itemLabel}</p>
          <p>{row.reason} · {row.qty} {row.uom} · {CLAIM_LABEL[row.status] || row.status}</p>
          {row.status === "PENDING_CLAIM" ? (
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className="rounded-md border px-2 py-1" onClick={() => void settleVendorClaimAction(row.id, "CLAIMED_REPLACED").then((saved) => { if (saved.error) toast.error(saved.error); else { toast.success("ได้รับของชดเชยแล้ว"); reload(); } })}>ได้รับของชดเชยแล้ว</button>
              <button type="button" className="rounded-md border px-2 py-1" onClick={() => void settleVendorClaimAction(row.id, "CLAIMED_CREDIT_NOTE").then((saved) => { if (saved.error) toast.error(saved.error); else { toast.success("ได้รับส่วนลด/ใบลดหนี้แล้ว"); reload(); } })}>ได้รับส่วนลด/ใบลดหนี้แล้ว</button>
            </div>
          ) : null}
        </article>
      ))}
    </section>
  );
}
