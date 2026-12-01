"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { blockWindowFileDrop, fileToWebp } from "@/lib/fnb/client-webp";
import { ShiftIncidentBlock } from "@/components/fnb/shift-incident-block";
import { useLiveBranch } from "@/components/fnb/shift-crew-bar";
import { acknowledgeMorningCashHandoverAction, resubmitMorningDrawerAction, returnMorningCashForFixAction } from "@/lib/actions/fnb-shift-handover";
import { listPosAliasDeskAction, listPosSlipCatalogAction, listShiftCheckersAction, loadCurrentShiftDeskAction, loadMorningShiftFiguresAction, queueUnmappedMenuAction, returnShiftForEditAction, submitPosShiftAction, verifyShiftByPinAction, verifyShiftBySessionAction } from "@/lib/actions/fnb-pos-shift";
import type { FnbBrandCode } from "@/types/fnb";

type Catalog = Awaited<ReturnType<typeof listPosSlipCatalogAction>>["data"];
type Qty = { r: string; l: string };

const photoSlots = [
  ["pos", "รูปสลิป POS ยอดขายตามช่วงเวลา"],
  ["menu", "รูปสลิป POS รายงานยอดขายสินค้า (เมนู)"],
  ["lineman", "รูปสรุป LINE MAN"],
  ["grab", "รูปสรุป GrabFood"],
  ["seven", "รูปสลิปฝากเงิน 7-Eleven"],
] as const;

async function uploadWebp(file: File, branch: string): Promise<string> {
  const webp = await fileToWebp(file);
  const body = new FormData();
  body.set("file", new File([webp.blob], "slip.jpg", { type: "image/jpeg" }));
  body.set("branchCode", branch);
  const response = await fetch("/api/fnb/upload-photo", { method: "POST", body });
  const data = await response.json() as { publicUrl?: string; error?: string };
  if (!response.ok || !data.publicUrl) throw new Error(data.error || "อัปโหลดรูปไม่สำเร็จ");
  return data.publicUrl;
}

export function PosShiftDesk(props: { branch: string; workDate: string; brand: string; shiftType: "MORNING" | "AFTERNOON"; staffName: string; actorSource?: "desktop" | "liff"; cashFloat?: number }) {
  const [catalog, setCatalog] = useState<Catalog>({ categories: [], rows: [] });
  const [morning, setMorning] = useState<Awaited<ReturnType<typeof loadMorningShiftFiguresAction>>["data"] | null>(null);
  const [desk, setDesk] = useState<Awaited<ReturnType<typeof loadCurrentShiftDeskAction>>["data"]>(null);
  const [checkers, setCheckers] = useState<{ id: string; name: string }[]>([]);
  const [scope, setScope] = useState<"SHIFT_ONLY" | "FULL_DAY">("SHIFT_ONLY");
  const [makerId, setMakerId] = useState("");
  const [query, setQuery] = useState("");
  const [qty, setQty] = useState<Record<string, Qty>>({});
  const [photos, setPhotos] = useState<Record<string, string[]>>({});
  const [money, setMoney] = useState({ orders: "", gross: "", free: "", instant: "", gap: "", net: "", cash: "", qr: "", lineman: "", grab: "", counted: "", reason: "", footer: "" });
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [checkerId, setCheckerId] = useState("");
  const [pin, setPin] = useState("");
  const [pinOpen, setPinOpen] = useState(false);
  const [aliasText, setAliasText] = useState("");
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState("");
  const [confirmHigh, setConfirmHigh] = useState(false);
  const [noWaste, setNoWaste] = useState(false);
  const [deposit, setDeposit] = useState<"SEVEN_ELEVEN_EOD" | "BANK_DIRECT" | "SAFE_OVERNIGHT">("SEVEN_ELEVEN_EOD");
  const live = useLiveBranch();
  const float = props.cashFloat || 1200;
  const brandCode: FnbBrandCode = props.brand === "CHATORN" ? "CHATORN" : "LUCKY_CUP";
  const morningClose = live.snapshot?.closings.find((row) => row.shiftType === "MORNING");
  const returned = props.shiftType === "MORNING" && morningClose?.handoverStatus === "RETURNED_FOR_FIX";
  useEffect(() => blockWindowFileDrop(), []);
  useEffect(() => {
    void listPosSlipCatalogAction(props.brand).then((loaded) => setCatalog(loaded.data));
    void loadCurrentShiftDeskAction(props.branch, props.workDate, props.shiftType).then((loaded) => setDesk(loaded.data));
    if (props.shiftType === "AFTERNOON") void loadMorningShiftFiguresAction(props.branch, props.workDate).then((loaded) => setMorning(loaded.data));
  }, [props.brand, props.branch, props.workDate, props.shiftType]);
  useEffect(() => {
    void listShiftCheckersAction(props.branch, makerId).then((loaded) => setCheckers(loaded.data));
  }, [props.branch, makerId]);
  const fullDay = props.shiftType === "AFTERNOON" && scope === "FULL_DAY" && morning?.verified === true;
  const number = (value: string) => Number(value) || 0;
  const netOf = (value: string, morningValue: number) => Math.max(0, number(value) - (fullDay ? morningValue : 0));
  const tenders = netOf(money.cash, morning?.cash || 0) + netOf(money.qr, morning?.qr || 0) + netOf(money.lineman, morning?.lineman || 0) + netOf(money.grab, morning?.grab || 0);
  const netSales = netOf(money.net, morning?.net || 0);
  const balanced = Math.abs(tenders - netSales) < 0.5;
  const keyed = useMemo(() => catalog.rows.reduce((sum, row) => {
    const prior = fullDay ? morning?.lines.find((line) => line.key === row.key) : undefined;
    return sum + Math.max(0, number(qty[row.key]?.r || "") - (prior?.qtyR || 0)) + Math.max(0, number(qty[row.key]?.l || "") - (prior?.qtyL || 0));
  }, 0), [catalog.rows, fullDay, morning, qty]);
  async function addPhoto(slot: string, file: File) {
    try {
      const url = await uploadWebp(file, props.branch);
      setPhotos((current) => ({ ...current, [slot]: [...(current[slot] || []), url] }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "อัปโหลดรูปไม่สำเร็จ");
    }
  }
  const actualDrawer = Number(drawer) || 0;
  const expectedDrawer = float + netOf(money.cash, morning?.cash || 0);
  const depositCash = Math.max(0, actualDrawer - float);
  async function submit(mode: "PENDING_CO_WORKER" | "PENDING_MANAGER_SOLO") {
    if (!balanced) { toast.error("รวม 4 ช่องทางรับเงินต้องเท่ากับยอดขายสุทธิ"); return; }
    if (!makerId) { toast.error("เลือกชื่อผู้คีย์ก่อนส่ง"); return; }
    if (!noWaste) { toast.error("ยืนยันรายการทำเมนูผิดหรือติ๊กว่าไม่มีของเสียหายก่อนส่ง"); return; }
    if (props.shiftType === "MORNING" && actualDrawer > expectedDrawer + 900 && !confirmHigh) {
      toast.error("ยอดเงินในเก๊ะสูงกว่ายอดที่ควรมีเกิน 900 บาท กรุณากดยืนยันว่าไม่ได้บวกเงินทอนซ้ำ");
      setConfirmHigh(true);
      return;
    }
    if (returned) {
      setBusy(true);
      const resent = await resubmitMorningDrawerAction({ branchCode: props.branch, workDate: props.workDate, actualDrawer, openingFloat: float, cashPos: number(money.cash), brandLock: props.brand });
      setBusy(false);
      if (resent.error || !resent.data.ok) { toast.error(resent.error || "ส่งยอดที่แก้แล้วไม่สำเร็จ"); return; }
      toast.success("ส่งยอดที่แก้ไขแล้วให้กะบ่ายยืนยันรับอีกครั้ง");
      void live.refresh();
      return;
    }
    setBusy(true);
    const saved = await submitPosShiftAction({
      branchCode: props.branch,
      workDate: props.workDate,
      shiftType: props.shiftType,
      staffName: props.staffName,
      periodScope: scope,
      orderCount: number(money.orders),
      grossSales: number(money.gross),
      freeBillDiscount: number(money.free),
      instantDiscount: number(money.instant),
      deliveryGap: number(money.gap),
      netSales: number(money.net),
      cashPos: number(money.cash),
      qr: number(money.qr),
      lineman: number(money.lineman),
      grab: number(money.grab),
      cashCounted: props.shiftType === "MORNING" ? Math.max(0, actualDrawer - float) : number(money.counted),
      cashReason: money.reason,
      footerQty: number(money.footer),
      lines: catalog.rows.map((row) => ({ key: row.key, label: row.label, menuIdR: row.menuIdR, menuIdL: row.menuIdL, itemId: row.itemId, qtyR: number(qty[row.key]?.r || ""), qtyL: number(qty[row.key]?.l || ""), categoryCode: row.categoryCode, categoryName: catalog.categories.find((category) => category.code === row.categoryCode)?.name || "" })),
      photos: { pos: photos.pos || [], menu: photos.menu || [], lineman: photos.lineman || [], grab: photos.grab || [], seven: photos.seven || [] },
      mode,
      makerEmployeeId: makerId,
      brandCode: props.brand,
      openingFloat: float,
      actualDrawer,
      depositChannel: deposit,
    });
    setBusy(false);
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกไม่สำเร็จ"); return; }
    toast.success(mode === "PENDING_MANAGER_SOLO" ? "ส่งให้หัวหน้าสาขาตรวจแล้ว" : "ส่งให้คู่กะตรวจทานแล้ว");
    const loaded = await loadCurrentShiftDeskAction(props.branch, props.workDate, props.shiftType);
    setDesk(loaded.data);
  }
  const pending = desk?.status === "PENDING_CO_WORKER";
  return (
    <div className="space-y-3">
      {desk?.status === "VERIFIED_BY_CO_WORKER" ? <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">บันทึกโดย: {desk.makerName} • ตรวจอนุมัติโดย: {desk.checkerName} ({desk.checkerMethod === "SAME_DEVICE_PIN" ? "PIN" : "เครื่องตัวเอง"})</p> : null}
      {pending ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">⏳ รอคุณตรวจทานยืนยันยอดร่วมกับ {desk?.makerName}</p> : null}
      {props.shiftType === "AFTERNOON" ? (
        <article className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">
          <p className="font-semibold">🤝 ตรวจสอบและกดรับยอดเงินสดในเก๊ะจากกะเช้า</p>
          <p>กะเช้านับในเก๊ะ {((morningClose?.actualDrawer || morningClose?.drawerTotal || 0)).toLocaleString()} บาท · สถานะ {morningClose?.handoverStatus || "ยังไม่ส่ง"}</p>
          <button type="button" className="w-full rounded-md bg-emerald-700 px-3 py-2 text-sm text-white" onClick={() => { void acknowledgeMorningCashHandoverAction({ branchCode: props.branch, workDate: props.workDate, countedDrawerCash: morningClose?.actualDrawer || morningClose?.drawerTotal || 0, photoUrl: "", note: "", brandLock: brandCode, actorSource: props.actorSource || "desktop" }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "รับยอดไม่สำเร็จ") : (toast.success("รับมอบเงินสดกะเช้าแล้ว"), void live.refresh())); }}>✅ ยืนยันตรวจนับและรับมอบเงินสดกะเช้า</button>
          <button type="button" className="w-full rounded-md border px-3 py-2 text-sm" onClick={() => { const reason = window.prompt("สาเหตุที่ตีกลับให้กะเช้าแก้", "") || ""; void returnMorningCashForFixAction({ branchCode: props.branch, workDate: props.workDate, reason, brandLock: props.brand }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "ตีกลับไม่สำเร็จ") : (toast.success("ตีกลับให้กะเช้าแล้ว"), void live.refresh())); }}>↩️ ตีกลับให้กะเช้าแก้ไขยอดที่คีย์ผิด</button>
        </article>
      ) : null}
      {props.shiftType === "AFTERNOON" ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={`rounded-full px-3 py-1 text-sm ${scope === "SHIFT_ONLY" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setScope("SHIFT_ONLY")}>🌤️ สลิปเฉพาะช่วงกะบ่าย</button>
          <button type="button" className={`rounded-full px-3 py-1 text-sm ${scope === "FULL_DAY" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setScope("FULL_DAY")}>📊 สลิปยอดรวมทั้งวัน (00:00–23:59)</button>
        </div>
      ) : null}
      {scope === "FULL_DAY" ? <p className="text-sm text-sky-900">{morning?.verified ? `ยอดทั้งวัน − กะเช้า = ยอดสุทธิกะบ่าย (หักยอดสุทธิกะเช้า ${morning.net.toLocaleString()} บาท)` : "กะเช้ายังไม่ถูกตรวจอนุมัติ จึงยังไม่หักออก"}</p> : null}
      <MakerSelect branch={props.branch} value={makerId} onChange={setMakerId} />
      <div className="grid gap-2">
        {photoSlots.filter(([slot]) => props.shiftType === "AFTERNOON" || slot !== "seven").map(([slot, label]) => (
          <label key={slot} className="rounded-lg border border-dashed p-3 text-sm" onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }} onDrop={(event) => { event.preventDefault(); event.stopPropagation(); const file = event.dataTransfer.files[0]; if (file) void addPhoto(slot, file); }}>
            {label} ({(photos[slot] || []).length} รูป)
            <input className="mt-1 block text-base" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { const file = event.target.files?.[0]; if (file) void addPhoto(slot, file); }} />
            <span className="mt-1 flex gap-1">{(photos[slot] || []).map((url) => <a key={url} href={url} target="_blank" rel="noreferrer"><img src={url} alt="" className="h-12 w-12 rounded object-cover" /></a>)}</span>
          </label>
        ))}
      </div>
      <div className="grid gap-2 md:grid-cols-2">
        <Money label="จำนวนออเดอร์รวม (บิล)" value={money.orders} onChange={(value) => setMoney({ ...money, orders: value })} hint={fullDay ? `สุทธิ ${Math.max(0, number(money.orders) - (morning?.orderCount || 0))}` : ""} />
        <Money label="ยอดขายรวม (หักบิลยกเลิก / ก่อนส่วนลด)" value={money.gross} onChange={(value) => setMoney({ ...money, gross: value })} hint={fullDay ? `สุทธิ ${netOf(money.gross, morning?.gross || 0)}` : ""} />
        <Money label="ฟรีทั้งบิล" value={money.free} onChange={(value) => setMoney({ ...money, free: value })} />
        <Money label="ลดทันที" value={money.instant} onChange={(value) => setMoney({ ...money, instant: value })} />
        <Money label="ส่วนต่างราคาเดลิเวอรี่" value={money.gap} onChange={(value) => setMoney({ ...money, gap: value })} />
        <Money label="ยอดขายสุทธิ (ยอดรวมที่รับจริง)" value={money.net} onChange={(value) => setMoney({ ...money, net: value })} hint={fullDay ? `สุทธิกะบ่าย ${netSales}` : ""} />
        <Money label="1. เงินสด POS (Cash)" value={money.cash} onChange={(value) => setMoney({ ...money, cash: value })} />
        <Money label="2. เงินโอน (THAI QR)" value={money.qr} onChange={(value) => setMoney({ ...money, qr: value })} />
        <Money label="3. LINEMAN" value={money.lineman} onChange={(value) => setMoney({ ...money, lineman: value })} />
        <Money label="4. GRABFOOD" value={money.grab} onChange={(value) => setMoney({ ...money, grab: value })} />
        <Money label="ยอดเงินสดรวมทั้งหมดที่นับได้จริงในเก๊ะ (รวมเงินทอน 1,200 ฿ แล้ว)" value={drawer} onChange={(value) => { setDrawer(value); setConfirmHigh(false); }} />
        <Money label="จำนวนสินค้ารวมท้ายสลิป" value={money.footer} onChange={(value) => setMoney({ ...money, footer: value })} />
      </div>
      {props.shiftType === "MORNING" ? (
        <article className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
          <p>เงินทอนตั้งต้น {float.toLocaleString()} ฿ + ขายสด POS (Cash) {netOf(money.cash, 0).toLocaleString()} ฿ = ยอดเงินสดรวมที่ควรมีในเก๊ะ {expectedDrawer.toLocaleString()} ฿</p>
          {returned ? <p className="mt-1 rounded-md bg-orange-100 px-2 py-1">กะบ่ายตีกลับให้แก้ยอด: {morningClose?.handoverReturnReason || "ตรวจยอดในเก๊ะอีกครั้ง"}</p> : null}
          {confirmHigh ? <p className="mt-1 font-semibold">ยืนยันแล้วว่าไม่ได้บวกเงินทอนซ้ำ กดส่งอีกครั้ง</p> : null}
        </article>
      ) : (
        <article className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
          <p>ยอดเงินสดรวมทั้งวันในเก๊ะ {actualDrawer.toLocaleString()} ฿ - เก็บเงินทอนติดเก๊ะไว้พรุ่งนี้ {float.toLocaleString()} ฿ = ยอดเงินสดขายรวม (เช้า + บ่าย) ที่ต้องนำไปฝาก {depositCash.toLocaleString()} ฿</p>
          <label className="flex gap-2"><input type="radio" checked={deposit === "SEVEN_ELEVEN_EOD"} onChange={() => setDeposit("SEVEN_ELEVEN_EOD")} />ฝาก 7-Eleven หลังปิดร้าน ค่าธรรมเนียม 15 ฿</label>
          <label className="flex gap-2"><input type="radio" checked={deposit === "BANK_DIRECT"} onChange={() => setDeposit("BANK_DIRECT")} />ฝากธนาคาร</label>
          <label className="flex gap-2"><input type="radio" checked={deposit === "SAFE_OVERNIGHT"} onChange={() => setDeposit("SAFE_OVERNIGHT")} />เก็บตู้เซฟ</label>
        </article>
      )}
      <p className={`rounded-md px-2 py-1 text-sm ${balanced ? "bg-emerald-50 text-emerald-900" : "bg-red-50 font-semibold text-red-800"}`}>รวม 4 ช่องทางรับเงิน {tenders.toLocaleString()} {balanced ? "เท่ากับยอดขายสุทธิ" : `ไม่เท่ากับยอดขายสุทธิ ${netSales.toLocaleString()}`}</p>
      {Math.abs(number(money.counted) - netOf(money.cash, morning?.cash || 0)) >= 0.5 ? <input className="h-10 w-full rounded-md border px-2 text-sm" placeholder="สาเหตุส่วนต่างเงินสด" value={money.reason} onChange={(event) => setMoney({ ...money, reason: event.target.value })} /> : null}
      <input className="h-10 w-full rounded-md border px-3 text-sm" placeholder="🔍 ค้นหาด่วน (พิมพ์ชื่อเมนูหรือรหัสย่อ)" value={query} onChange={(event) => setQuery(event.target.value)} />
      {catalog.categories.map((category) => {
        const rows = catalog.rows.filter((row) => row.categoryCode === category.code && `${row.label} ${row.shortCode}`.toLowerCase().includes(query.toLowerCase()));
        const total = rows.reduce((sum, row) => sum + number(qty[row.key]?.r || "") + number(qty[row.key]?.l || ""), 0);
        return (
          <section key={category.code} className="rounded-xl border bg-white">
            <button type="button" className="flex w-full items-center justify-between px-3 py-2 text-left text-sm font-semibold" onClick={() => setOpen((current) => ({ ...current, [category.code]: current[category.code] === false }))}>
              <span>{category.header}</span><span>ยอดรวม {total} ชิ้น</span>
            </button>
            {open[category.code] !== false ? rows.map((row) => (
              <div key={row.key} className="flex items-center justify-between gap-2 border-t px-3 py-2 text-sm odd:bg-white even:bg-slate-50">
                <span><strong>{row.shortCode}</strong> {row.label}</span>
                <span className="flex gap-2">
                  <label>R <input className="h-10 w-16 rounded-md border px-1 text-base" type="text" inputMode="numeric" value={qty[row.key]?.r || ""} onChange={(event) => setQty((current) => ({ ...current, [row.key]: { r: event.target.value, l: current[row.key]?.l || "" } }))} /></label>
                  {row.menuIdL ? <label>L <input className="h-10 w-16 rounded-md border px-1 text-base" type="text" inputMode="numeric" value={qty[row.key]?.l || ""} onChange={(event) => setQty((current) => ({ ...current, [row.key]: { r: current[row.key]?.r || "", l: event.target.value } }))} /></label> : null}
                </span>
              </div>
            )) : null}
          </section>
        );
      })}
      <p className={`text-sm ${number(money.footer) > 0 && keyed === number(money.footer) ? "text-emerald-800" : "text-slate-700"}`}>คีย์แล้ว {keyed} / ท้ายสลิป {number(money.footer)} ชิ้น {number(money.footer) > 0 && keyed === number(money.footer) ? "✅ ครบตรงเป๊ะ" : ""}</p>
      <div className="grid gap-2 md:grid-cols-[1fr_auto]">
        <input className="h-10 rounded-md border px-2 text-sm" placeholder="ชื่อบนสลิปที่ยังจับคู่ไม่ได้" value={aliasText} onChange={(event) => setAliasText(event.target.value)} />
        <button type="button" className="rounded-md border px-3 text-sm" onClick={() => { if (!aliasText.trim()) return; void queueUnmappedMenuAction({ brand: props.brand, branchCode: props.branch, workDate: props.workDate, label: aliasText, categoryCode: catalog.categories[0]?.code || "OTHER", qty: 0 }).then((saved) => saved.error ? toast.error(saved.error) : toast.success("ส่งเข้าคิวให้ผู้บริหารผูกสูตรแล้ว")); }}>+ แจ้งเมนูใหม่บนสลิป</button>
      </div>
      <ShiftIncidentBlock branch={props.branch} workDate={props.workDate} brand={brandCode} actorSource={props.actorSource === "liff" ? "liff" : "desktop"} staffName={props.staffName} shiftType={props.shiftType} confirmed={noWaste} onConfirmed={setNoWaste} />
      <button type="button" className="w-full rounded-md bg-[#DC2626] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busy} onClick={() => void submit("PENDING_CO_WORKER")}>{busy ? "กำลังบันทึก..." : returned ? "📨 ส่งยอดที่แก้ไขแล้วให้กะบ่ายยืนยันรับอีกครั้ง" : "📨 บันทึกข้อมูล & ส่งให้คู่กะตรวจทาน"}</button>
      <button type="button" className="w-full rounded-md border px-3 py-2 text-sm" disabled={busy} onClick={() => void submit("PENDING_MANAGER_SOLO")}>ยืนยันส่งกะกรณีปฏิบัติงานคนเดียว (ส่งให้หัวหน้าสาขา/ฝ่ายบัญชีตรวจรูปอนุมัติ)</button>
      {pending ? (
        <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3">
          <button type="button" className="w-full rounded-md bg-emerald-700 px-3 py-2 text-sm text-white" onClick={() => { void verifyShiftBySessionAction({ branchCode: props.branch, workDate: props.workDate, shiftType: props.shiftType }).then(async (saved) => { if (saved.error || !saved.data.ok) toast.error(saved.error || "ยืนยันไม่สำเร็จ"); else { toast.success("ตรวจทานอนุมัติแล้ว"); setDesk((await loadCurrentShiftDeskAction(props.branch, props.workDate, props.shiftType)).data); } }); }}>✅ ตรวจทานตรงตามสลิป — ยืนยันอนุมัติ</button>
          <button type="button" className="w-full rounded-md border px-3 py-2 text-sm" onClick={() => { void returnShiftForEditAction({ branchCode: props.branch, workDate: props.workDate, shiftType: props.shiftType, note: "ส่งกลับให้แก้" }).then((saved) => saved.error ? toast.error(saved.error) : toast.success("ส่งกลับให้แก้แล้ว")); }}>✏️ แก้ไข / ส่งกลับให้แก้</button>
          <button type="button" className="text-sm underline" onClick={() => setPinOpen(true)}>🔐 ให้คู่กะตรวจทานและกดรหัส PIN 6 หลักยืนยันบนเครื่องนี้</button>
          {pinOpen ? (
            <div className="space-y-2">
              <select className="h-10 w-full rounded-md border px-2" value={checkerId} onChange={(event) => setCheckerId(event.target.value)}>
                <option value="">เลือกคู่กะผู้ตรวจทาน</option>
                {checkers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
              </select>
              <input className="h-10 w-full rounded-md border px-2" inputMode="numeric" maxLength={6} placeholder="PIN 6 หลัก" value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 6))} />
              <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" onClick={() => { void verifyShiftByPinAction({ branchCode: props.branch, workDate: props.workDate, shiftType: props.shiftType, checkerEmployeeId: checkerId, pin }).then(async (saved) => { if (saved.error || !saved.data.ok) toast.error(saved.error || "PIN ไม่ผ่าน"); else { toast.success("ยืนยันด้วย PIN แล้ว"); setDesk((await loadCurrentShiftDeskAction(props.branch, props.workDate, props.shiftType)).data); } }); }}>ยืนยัน PIN</button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Money(props: { label: string; value: string; hint?: string; onChange: (value: string) => void }) {
  return <label className="text-sm">{props.label}<input className="mt-1 h-10 w-full rounded-md border px-2 text-base" type="text" inputMode="decimal" value={props.value} onChange={(event) => props.onChange(event.target.value)} />{props.hint ? <span className="text-xs text-sky-800">{props.hint}</span> : null}</label>;
}

function MakerSelect(props: { branch: string; value: string; onChange: (id: string) => void }) {
  const [rows, setRows] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => { void listShiftCheckersAction(props.branch, "").then((loaded) => setRows(loaded.data)); }, [props.branch]);
  return <select className="h-10 w-full rounded-md border px-2 text-sm" value={props.value} onChange={(event) => props.onChange(event.target.value)}><option value="">เลือกชื่อผู้คีย์</option>{rows.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select>;
}

export function PosAliasPanel(props: { brand: string }) {
  const [desk, setDesk] = useState<Awaited<ReturnType<typeof listPosAliasDeskAction>>["data"]>({ aliases: [], queue: [] });
  useEffect(() => { void listPosAliasDeskAction(props.brand).then((loaded) => setDesk(loaded.data)); }, [props.brand]);
  return (
    <section className="space-y-2 rounded-xl border bg-white p-4 text-sm">
      <h2 className="font-semibold">ชื่อบนสลิป POS ที่รอจับคู่</h2>
      {desk.queue.length === 0 ? <p className="text-slate-500">ไม่มีเมนูใหม่รอผูกสูตร</p> : desk.queue.map((row) => <p key={row.id} className="rounded bg-amber-50 px-2 py-1">{row.branch}: {row.label} · {row.qty} ชิ้น</p>)}
      {desk.aliases.slice(0, 8).map((row) => <p key={row.id} className="text-slate-600">{row.slip}</p>)}
    </section>
  );
}
