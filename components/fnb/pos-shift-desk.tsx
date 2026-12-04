"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { blockWindowFileDrop } from "@/lib/fnb/client-webp";
import { PhotoAttachmentSlot, type FnbPhotoShot } from "@/components/fnb/photo-attachment-slot";
import { ShiftIncidentBlock } from "@/components/fnb/shift-incident-block";
import { useLiveBranch } from "@/components/fnb/shift-crew-bar";
import { useCrossShiftLocked } from "@/components/fnb/shift-write-lock";
import { MenuProposalBanner, StoreMenuProposalModal } from "@/components/fnb/store-menu-proposal-modal";
import { acknowledgeMorningCashHandoverAction, resubmitMorningDrawerAction, returnMorningCashForFixAction } from "@/lib/actions/fnb-shift-handover";
import { appendVerifiedShiftPhotoAction, listPosAliasDeskAction, listPosSlipCatalogAction, listShiftCheckersAction, loadCurrentShiftDeskAction, loadMorningShiftFiguresAction, queueUnmappedMenuAction, returnShiftForEditAction, submitPosShiftAction, verifyShiftByPinAction, verifyShiftBySessionAction, withdrawShiftToDraftAction } from "@/lib/actions/fnb-pos-shift";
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

const emptyShots = { pos: [] as FnbPhotoShot[], menu: [] as FnbPhotoShot[], lineman: [] as FnbPhotoShot[], grab: [] as FnbPhotoShot[], seven: [] as FnbPhotoShot[] };

export function PosShiftDesk(props: { branch: string; workDate: string; brand: string; shiftType: "MORNING" | "AFTERNOON"; staffName: string; actorSource?: "desktop" | "liff"; cashFloat?: number }) {
  const [catalog, setCatalog] = useState<Catalog>({ categories: [], rows: [] });
  const [morning, setMorning] = useState<Awaited<ReturnType<typeof loadMorningShiftFiguresAction>>["data"] | null>(null);
  const [desk, setDesk] = useState<Awaited<ReturnType<typeof loadCurrentShiftDeskAction>>["data"]>(null);
  const [checkers, setCheckers] = useState<{ id: string; name: string }[]>([]);
  const [scope, setScope] = useState<"SHIFT_ONLY" | "FULL_DAY">("SHIFT_ONLY");
  const [makerId, setMakerId] = useState("");
  const [query, setQuery] = useState("");
  const [qty, setQty] = useState<Record<string, Qty>>({});
  const [photos, setPhotos] = useState(emptyShots);
  const [extraSlot, setExtraSlot] = useState("pos");
  const [extraShot, setExtraShot] = useState<FnbPhotoShot[]>([]);
  const [extraReason, setExtraReason] = useState("");
  const [extraOpen, setExtraOpen] = useState(false);
  const [money, setMoney] = useState({ orders: "", gross: "", free: "", instant: "", online: "", gap: "", net: "", cash: "", qr: "", lineman: "", grab: "", webapp: "", reason: "", footer: "" });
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
  const [proposalOpen, setProposalOpen] = useState(false);
  const [proposalPreset, setProposalPreset] = useState<{ mode: "ADD_SIZE" | "NEW_MENU" | "EDIT_BOM"; sourceMenuId?: string; name?: string } | null>(null);
  const [handoverCount, setHandoverCount] = useState("");
  const [handoverEmployeeId, setHandoverEmployeeId] = useState("");
  const [handoverPin, setHandoverPin] = useState("");
  const [handoverPinOpen, setHandoverPinOpen] = useState(false);
  const live = useLiveBranch();
  const crossLocked = useCrossShiftLocked();
  const float = props.cashFloat || 1200;
  const brandCode: FnbBrandCode = props.brand === "CHATORN" ? "CHATORN" : "LUCKY_CUP";
  const morningClose = live.snapshot?.closings.find((row) => row.shiftType === "MORNING");
  const returned = props.shiftType === "MORNING" && morningClose?.handoverStatus === "RETURNED_FOR_FIX";
  useEffect(() => blockWindowFileDrop(), []);
  useEffect(() => {
    void listPosSlipCatalogAction(props.brand).then((loaded) => setCatalog(loaded.data));
    void loadCurrentShiftDeskAction(props.branch, props.workDate, props.shiftType).then((loaded) => {
      setDesk(loaded.data);
      if (loaded.data?.photos) setPhotos(loaded.data.photos);
    });
    if (props.shiftType === "AFTERNOON") void loadMorningShiftFiguresAction(props.branch, props.workDate).then((loaded) => setMorning(loaded.data));
  }, [props.brand, props.branch, props.workDate, props.shiftType]);
  useEffect(() => {
    void listShiftCheckersAction(props.branch, makerId).then((loaded) => setCheckers(loaded.data));
  }, [props.branch, makerId]);
  const fullDay = props.shiftType === "AFTERNOON" && scope === "FULL_DAY" && morning?.verified === true;
  const number = (value: string) => Number(value) || 0;
  const netOf = (value: string, morningValue: number) => Math.max(0, number(value) - (fullDay ? morningValue : 0));
  const cashNet = netOf(money.cash, morning?.cash || 0);
  const tenders = cashNet + netOf(money.qr, morning?.qr || 0) + netOf(money.lineman, morning?.lineman || 0) + netOf(money.grab, morning?.grab || 0) + netOf(money.webapp, morning?.webapp || 0);
  const netSales = netOf(money.net, morning?.net || 0);
  const netBlank = money.net.trim() === "";
  const balanced = !netBlank && Math.abs(tenders - netSales) < 0.5;
  const keyed = useMemo(() => catalog.rows.reduce((sum, row) => {
    const prior = fullDay ? morning?.lines.find((line) => line.key === row.key) : undefined;
    return sum + Math.max(0, number(qty[row.key]?.r || "") - (prior?.qtyR || 0)) + Math.max(0, number(qty[row.key]?.l || "") - (prior?.qtyL || 0));
  }, 0), [catalog.rows, fullDay, morning, qty]);
  const actualDrawer = Number(drawer) || 0;
  const snapshotBaseline = morningClose && morningClose.handoverCounted > 0 ? morningClose.handoverCounted : (morningClose?.actualDrawer || morningClose?.drawerTotal || 0);
  const drawerBaseline = props.shiftType === "AFTERNOON"
    ? (morning && morning.drawerBaseline > 0 ? morning.drawerBaseline : (snapshotBaseline > 0 ? snapshotBaseline : float))
    : float;
  const morningFloat = morning && morning.openingFloat > 0 ? morning.openingFloat : float;
  const morningCash = morning?.cash || 0;
  const expectedDrawer = drawerBaseline + cashNet;
  const slipCash = number(money.cash);
  const expectedNet = Math.round((number(money.gross) - number(money.free) - number(money.instant) - number(money.online) - number(money.gap)) * 100) / 100;
  const netGap = Math.round((number(money.net) - expectedNet) * 100) / 100;
  const hasSatang = (value: string) => {
    const amount = Number(value);
    return value.trim() !== "" && Number.isFinite(amount) && Math.abs(amount - Math.round(amount)) > 0.001;
  };
  const channelSatang = !netBlank && tenders + 0.5 < netSales && (hasSatang(money.lineman) || hasSatang(money.grab));
  const mixedSlip = props.shiftType === "AFTERNOON" && scope === "SHIFT_ONLY" && number(money.gross) > 0 && number(money.net) > number(money.gross);
  const morningAwaiting = props.shiftType === "AFTERNOON" && morning?.verified === true && morning.status !== "VERIFIED_BY_CO_WORKER" && morning.status !== "PENDING_MANAGER_SOLO";
  const baht = (value: number) => `${value.toLocaleString()} ฿`;
  const cashDiff = drawer.trim() === "" ? 0 : actualDrawer - expectedDrawer;
  const depositCash = Math.max(0, actualDrawer - float);
  async function submit(mode: "PENDING_CO_WORKER" | "PENDING_MANAGER_SOLO") {
    if (!balanced) { toast.error("รวม 4 ช่องทางรับเงินต้องเท่ากับยอดขายสุทธิ"); return; }
    if (!makerId) { toast.error("เลือกชื่อผู้คีย์ก่อนส่ง"); return; }
    if (!noWaste) { toast.error("ยืนยันรายการทำเมนูผิดหรือติ๊กว่าไม่มีของเสียหายก่อนส่ง"); return; }
    if (drawer.trim() === "") { toast.error("กรุณากรอกช่องยอดเงินสดรวมทั้งหมดที่นับได้จริงในเก๊ะ (ท้ายส่วนที่ 1) ก่อนกดบันทึก"); return; }
    if (Math.abs(cashDiff) >= 0.5 && money.reason.trim().length < 3) { toast.error("ยอดเงินสดในเก๊ะต่างจากยอดขายสดตามสลิป กรุณาระบุสาเหตุส่วนต่างเงินสดอย่างน้อย 3 ตัวอักษร"); return; }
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
      onlineDiscount: number(money.online),
      deliveryGap: number(money.gap),
      netSales: number(money.net),
      cashPos: number(money.cash),
      qr: number(money.qr),
      lineman: number(money.lineman),
      grab: number(money.grab),
      webapp: number(money.webapp),
      cashCounted: Math.round((actualDrawer - drawerBaseline) * 100) / 100,
      cashReason: money.reason,
      clientShiftSlot: live.shiftSlot,
      supervisorOverride: live.assistArmed,
      footerQty: number(money.footer),
      lines: catalog.rows.map((row) => ({ key: row.key, label: row.label, menuIdR: row.menuIdR, menuIdL: row.menuIdL, itemId: row.itemId, qtyR: number(qty[row.key]?.r || ""), qtyL: number(qty[row.key]?.l || ""), categoryCode: row.categoryCode, categoryName: catalog.categories.find((category) => category.code === row.categoryCode)?.name || "" })),
      photos: { pos: photos.pos.map((shot) => shot.url), menu: photos.menu.map((shot) => shot.url), lineman: photos.lineman.map((shot) => shot.url), grab: photos.grab.map((shot) => shot.url), seven: photos.seven.map((shot) => shot.url) },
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
  const photoEditable = !crossLocked && (!desk || desk.status === "DRAFT" || desk.status === "RETURNED_FOR_EDIT" || desk.status === "REJECTED_NEEDS_FIX" || desk.status === "");
  const photoPending = desk?.status === "PENDING_CO_WORKER" || desk?.status === "PENDING_MANAGER_SOLO";
  const photoVerified = desk?.status === "VERIFIED_BY_CO_WORKER";
  const senderName = morningClose?.makerName || morningClose?.staffName || "กะเช้า";
  const receiverName = morningClose?.handoverAcceptedByName || "";
  return (
    <fieldset disabled={crossLocked} className={crossLocked ? "min-w-0 space-y-3 border-0 p-0 [&_button:not([data-nav])]:hidden" : "min-w-0 space-y-3 border-0 p-0"}>
      {desk?.status === "VERIFIED_BY_CO_WORKER" ? <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">บันทึกโดย: {desk.makerName} • ตรวจอนุมัติโดย: {desk.checkerName} ({desk.checkerMethod === "SAME_DEVICE_PIN" ? "PIN" : "เครื่องตัวเอง"})</p> : null}
      {pending ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">⏳ รอคุณตรวจทานยืนยันยอดร่วมกับ {desk?.makerName}</p> : null}
      <MenuProposalBanner brand={props.brand} branch={props.branch} onChanged={() => { void listPosSlipCatalogAction(props.brand).then((loaded) => setCatalog(loaded.data)); }} />
      <button type="button" data-nav="1" className="rounded-md border px-3 py-2 text-sm" onClick={() => { setProposalPreset(null); setProposalOpen(true); }}>➕ ขอเพิ่มไซส์ / เมนูใหม่ / ปรับสูตร</button>
      {proposalOpen ? <StoreMenuProposalModal brand={props.brand} branch={props.branch} preset={proposalPreset} onClose={() => setProposalOpen(false)} onSaved={() => { void listPosSlipCatalogAction(props.brand).then((loaded) => setCatalog(loaded.data)); }} /> : null}
      {props.shiftType === "AFTERNOON" ? (
        <article className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">
          <p className="font-semibold">🤝 ตรวจสอบและกดรับยอดเงินสดในเก๊ะจากกะเช้า</p>
          <p>สถานะ {morningClose?.handoverStatus || "ยังไม่ส่ง"} · นับเองโดยไม่ดูยอดที่กะเช้าคีย์ไว้</p>
          {morningClose?.handoverStatus === "ACCEPTED_BY_AFTERNOON" && receiverName ? <p className="rounded-md bg-sky-50 px-2 py-1">👁️ บันทึกโซ่ความรับผิดชอบชัดเจน: ส่งยอดเช้าโดย {senderName} ➡️ ตรวจนับรับเก๊ะกะบ่ายโดย {receiverName} (ทีมกะบ่ายรับทราบร่วมกัน)</p> : null}
          <Money label="ยอดเงินสดรวมทั้งหมดในเก๊ะที่นับรับจริง (รวมเงินทอน 1,200 ฿)" value={handoverCount} onChange={setHandoverCount} />
          <button type="button" className="w-full rounded-md bg-emerald-700 px-3 py-2 text-sm text-white" onClick={() => { void acknowledgeMorningCashHandoverAction({ branchCode: props.branch, workDate: props.workDate, countedDrawerCash: number(handoverCount), photoUrl: "", note: "", brandLock: brandCode, actorSource: props.actorSource || "desktop" }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "รับยอดไม่สำเร็จ") : (toast.success("รับมอบเงินสดกะเช้าแล้ว"), void live.refresh())); }}>✅ ยืนยันตรวจนับและรับมอบเงินสดกะเช้า ด้วยบัญชีเครื่องนี้</button>
          <button type="button" className="w-full rounded-md border px-3 py-2 text-sm" onClick={() => setHandoverPinOpen(true)}>🔐 เลือกชื่อเพื่อนร่วมกะบ่าย แล้วกดรหัส PIN 6 หลักยืนยันรับเงินเก๊ะ</button>
          {handoverPinOpen ? (
            <div className="space-y-2">
              <select className="h-10 w-full rounded-md border px-2" value={handoverEmployeeId} onChange={(event) => setHandoverEmployeeId(event.target.value)}>
                <option value="">เลือกคู่กะบ่าย</option>
                {checkers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
              </select>
              <input className="h-10 w-full rounded-md border px-2 text-base" inputMode="numeric" maxLength={6} placeholder="PIN 6 หลัก" value={handoverPin} onChange={(event) => setHandoverPin(event.target.value.replace(/\D/g, "").slice(0, 6))} />
              <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" onClick={() => { void acknowledgeMorningCashHandoverAction({ branchCode: props.branch, workDate: props.workDate, countedDrawerCash: number(handoverCount), photoUrl: "", note: "", brandLock: brandCode, actorSource: props.actorSource || "desktop", receiverEmployeeId: handoverEmployeeId, pin: handoverPin }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "รับยอดไม่สำเร็จ") : (toast.success("คู่กะบ่ายรับยอดเก๊ะแล้ว"), void live.refresh())); }}>ยืนยัน PIN ผู้รับเก๊ะ</button>
            </div>
          ) : null}
          <button type="button" className="w-full rounded-md border px-3 py-2 text-sm" onClick={() => { const reason = window.prompt("สาเหตุที่ตีกลับให้กะเช้าแก้", "") || ""; void returnMorningCashForFixAction({ branchCode: props.branch, workDate: props.workDate, reason, brandLock: props.brand }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "ตีกลับไม่สำเร็จ") : (toast.success("ตีกลับให้กะเช้าแล้ว"), void live.refresh())); }}>↩️ ตีกลับให้กะเช้าแก้ไขยอดที่คีย์ผิด</button>
        </article>
      ) : null}
      {props.shiftType === "AFTERNOON" ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={`rounded-full px-3 py-1 text-sm ${scope === "SHIFT_ONLY" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setScope("SHIFT_ONLY")}>🌤️ สลิปเฉพาะช่วงกะบ่าย</button>
          <button type="button" className={`rounded-full px-3 py-1 text-sm ${scope === "FULL_DAY" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setScope("FULL_DAY")}>📊 สลิปยอดรวมทั้งวัน (00:00–23:59)</button>
        </div>
      ) : null}
      {morningAwaiting ? <p className="rounded-md bg-orange-100 px-2 py-1 text-sm font-semibold text-orange-950">กะเช้ายอดเงินสดคีย์แล้วแต่ยังไม่อนุมัติ — กรุณากดอนุมัติกะเช้าก่อนส่งกะบ่าย</p> : null}
      {scope === "FULL_DAY" ? <p className="text-sm text-sky-900">{morning?.verified ? `ยอดทั้งวัน − กะเช้า = ยอดสุทธิกะบ่าย (หักยอดสุทธิกะเช้า ${morning.net.toLocaleString()} บาท ขายสดเช้า ${baht(morningCash)})` : "กะเช้ายังไม่ถูกตรวจอนุมัติ จึงยังไม่หักออก"}</p> : null}
      {mixedSlip ? <p className="rounded-md bg-orange-100 px-2 py-1 text-sm font-semibold text-orange-950">⚠️ ตัวเลขดูเหมือนปนกันระหว่าง &apos;สลิปเฉพาะกะบ่าย&apos; กับ &apos;สลิปรวมทั้งวัน&apos; — กรุณาใช้ตัวเลขจากใบสลิปช่วงเวลาเดียวกันทุกช่อง และเลือกปุ่มโหมดสลิปด้านบนให้ตรงกับใบสลิปที่ถืออยู่</p> : null}
      <MakerSelect branch={props.branch} shift={props.shiftType === "MORNING" ? "SHIFT_1" : "SHIFT_2"} value={makerId} onChange={setMakerId} />
      <div className="grid gap-2">
        {photoSlots.filter(([slot]) => props.shiftType === "AFTERNOON" || slot !== "seven").map(([slot, label]) => (
          <PhotoAttachmentSlot key={slot} label={label} branchCode={props.branch} multiple editable={photoEditable} shots={photos[slot]} onChange={(shots) => setPhotos((current) => ({ ...current, [slot]: shots }))} />
        ))}
        {(desk?.supplemental ?? []).map((item) => (
          <p key={`${item.url}-${item.addedAt}`} className="text-xs text-slate-600">แนบเพิ่มหลังอนุมัติ ({item.slot}) เหตุผล: {item.reason}</p>
        ))}
        {photoPending ? <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={() => { void withdrawShiftToDraftAction({ branchCode: props.branch, workDate: props.workDate, shiftType: props.shiftType }).then(async (saved) => { if (saved.error || !saved.data.ok) toast.error(saved.error || "ดึงกลับไม่สำเร็จ"); else { toast.success("ดึงกลับมาแก้ไขแล้ว"); setDesk((await loadCurrentShiftDeskAction(props.branch, props.workDate, props.shiftType)).data); } }); }}>↩️ ดึงกลับมาแก้ไขรูปสลิป / ตัวเลข (ก่อนคู่กะอนุมัติ)</button> : null}
        {photoVerified ? (
          <div className="space-y-2">
            <button type="button" className="text-sm underline" onClick={() => setExtraOpen((current) => !current)}>➕ แนบรูปสลิปที่ตกหล่นเพิ่มเติม (พร้อมระบุเหตุผล)</button>
            {extraOpen ? (
              <div className="space-y-2 rounded-lg border p-3">
                <select className="h-10 w-full rounded-md border px-2" value={extraSlot} onChange={(event) => setExtraSlot(event.target.value)}>
                  {photoSlots.filter(([slot]) => props.shiftType === "AFTERNOON" || slot !== "seven").map(([slot, label]) => <option key={slot} value={slot}>{label}</option>)}
                </select>
                <PhotoAttachmentSlot label="รูปที่ตกหล่น" branchCode={props.branch} editable shots={extraShot} onChange={setExtraShot} />
                <input className="h-10 w-full rounded-md border px-2 text-base" placeholder="เหตุผลอย่างน้อย 4 ตัวอักษร" value={extraReason} onChange={(event) => setExtraReason(event.target.value)} />
                <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" onClick={() => { void appendVerifiedShiftPhotoAction({ branchCode: props.branch, workDate: props.workDate, shiftType: props.shiftType, slot: extraSlot, url: extraShot[0]?.url || "", reason: extraReason }).then(async (saved) => { if (saved.error || !saved.data.ok) toast.error(saved.error || "แนบเพิ่มไม่สำเร็จ"); else { toast.success("แนบรูปเพิ่มหลังอนุมัติแล้ว"); setExtraShot([]); setExtraReason(""); setDesk((await loadCurrentShiftDeskAction(props.branch, props.workDate, props.shiftType)).data); } }); }}>บันทึกรูปเพิ่ม</button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      <section className="space-y-2 rounded-xl border bg-white p-3">
        <h3 className="font-semibold">🧾 ส่วนที่ 1: ยอดเงินตามใบสลิปสรุปยอดขาย (หน่วย: บาท)</h3>
        <div className="grid gap-2 md:grid-cols-2">
          <Money label="จำนวนออเดอร์รวม (บิล)" value={money.orders} onChange={(value) => setMoney({ ...money, orders: value })} hint={fullDay ? `สุทธิ ${Math.max(0, number(money.orders) - (morning?.orderCount || 0))}` : ""} />
          <Money label="ยอดขายรวม (หักบิลยกเลิก / ก่อนส่วนลด)" value={money.gross} onChange={(value) => setMoney({ ...money, gross: value })} hint={fullDay ? `สุทธิ ${netOf(money.gross, morning?.gross || 0)}` : ""} />
          <Money label="ฟรีทั้งบิล" value={money.free} onChange={(value) => setMoney({ ...money, free: value })} />
          <Money label="ลดทันทีหน้าร้าน" value={money.instant} onChange={(value) => setMoney({ ...money, instant: value })} />
          <Money label="ส่วนลดออนไลน์ / โปรสมาชิก" value={money.online} onChange={(value) => setMoney({ ...money, online: value })} />
          <Money label="ส่วนต่างราคาเดลิเวอรี่" value={money.gap} onChange={(value) => setMoney({ ...money, gap: value })} />
          <Money label="ยอดขายสุทธิ (ยอดรวมที่รับจริงตามสลิป)" value={money.net} onChange={(value) => setMoney({ ...money, net: value })} hint={fullDay ? `สุทธิกะบ่าย ${netSales}` : ""} />
          {money.gross.trim() || money.net.trim() ? (
            <p className={`md:col-span-2 rounded-md px-2 py-1 text-sm ${Math.abs(netGap) < 0.5 ? "bg-emerald-50 text-emerald-900" : "bg-orange-100 font-semibold text-orange-950"}`}>
              {Math.abs(netGap) < 0.5
                ? `ตรวจสมการ: ยอดขายรวม ${baht(number(money.gross))} − ฟรีทั้งบิล ${baht(number(money.free))} − ลดทันทีหน้าร้าน ${baht(number(money.instant))} − ส่วนลดออนไลน์ ${baht(number(money.online))} − ส่วนต่างราคาเดลิเวอรี่ ${baht(number(money.gap))} = ${baht(expectedNet)} ตรงกับยอดขายสุทธิ`
                : `ตรวจสมการ: ยอดขายรวม − ฟรีทั้งบิล − ลดทันทีหน้าร้าน − ส่วนลดออนไลน์ − ส่วนต่างราคาเดลิเวอรี่ = ${baht(expectedNet)} แต่ยอดขายสุทธิที่กรอกคือ ${baht(number(money.net))} ส่วนต่าง ${baht(netGap)} กรุณาเช็กก่อนกดบันทึก`}
            </p>
          ) : null}
          <Money label="1. เงินสด POS (Cash)" value={money.cash} onChange={(value) => setMoney({ ...money, cash: value })} />
          <Money label="2. เงินโอน (THAI QR)" value={money.qr} onChange={(value) => setMoney({ ...money, qr: value })} />
          <Money label="3. LINEMAN (ยอดตามใบสลิป POS ก่อนหัก GP)" value={money.lineman} onChange={(value) => setMoney({ ...money, lineman: value })} />
          <Money label="4. GRABFOOD (ยอดตามใบสลิป POS ก่อนหัก GP — ห้ามใส่ยอดโอนสุทธิทศนิยมจากแอป)" value={money.grab} onChange={(value) => setMoney({ ...money, grab: value })} />
          <Money label="5. Web & App (App-LuckyCup / ออนไลน์)" value={money.webapp} onChange={(value) => setMoney({ ...money, webapp: value })} />
          <div>
            <Money label={props.shiftType === "AFTERNOON" ? `ยอดเงินสดรวมทั้งวันในเก๊ะที่นับได้จริงตอนปิดร้าน (รวมฐานกะเช้า ${drawerBaseline.toLocaleString()} ฿ + ขายสดบ่าย)` : "ยอดเงินสดรวมทั้งหมดที่นับได้จริงในเก๊ะ (รวมเงินทอน 1,200 ฿ แล้ว)"} value={drawer} onChange={(value) => { setDrawer(value); setConfirmHigh(false); }} />
            {props.shiftType === "AFTERNOON" ? <button type="button" className="mt-1 text-xs text-sky-800 underline" onClick={() => { setDrawer(String(expectedDrawer)); setConfirmHigh(false); }}>[ เติมตามยอดที่ควรมีในเก๊ะ {expectedDrawer.toLocaleString()} ฿ ]</button> : null}
          </div>
        </div>
      </section>
      {props.shiftType === "MORNING" ? (
        <article className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
          <p>เงินทอนตั้งต้น {float.toLocaleString()} ฿ + ขายสด POS (Cash) {cashNet.toLocaleString()} ฿ = ยอดเงินสดรวมที่ควรมีในเก๊ะ {expectedDrawer.toLocaleString()} ฿</p>
          {returned ? <p className="mt-1 rounded-md bg-orange-100 px-2 py-1">กะบ่ายตีกลับให้แก้ยอด: {morningClose?.handoverReturnReason || "ตรวจยอดในเก๊ะอีกครั้ง"}</p> : null}
          {confirmHigh ? <p className="mt-1 font-semibold">ยืนยันแล้วว่าไม่ได้บวกเงินทอนซ้ำ กดส่งอีกครั้ง</p> : null}
        </article>
      ) : (
        <article className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
          <p>เงินในเก๊ะส่งต่อจากกะเช้า {baht(drawerBaseline)} (เงินทอน {baht(morningFloat)} + ขายสดเช้า {baht(morningCash)})</p>
          {scope === "FULL_DAY" ? (
            <>
              <p>ขายสดทั้งวันตามสลิป {baht(slipCash)} − ขายสดกะเช้า {baht(morningCash)} = ขายสดเฉพาะกะบ่าย {baht(cashNet)}</p>
              <p>ดังนั้นเงินรวมในเก๊ะตอนปิดร้านควรมี: {drawerBaseline.toLocaleString()} + {cashNet.toLocaleString()} = {baht(expectedDrawer)} (หักเงินทอนติดเก๊ะไว้พรุ่งนี้ {baht(float)} = เงินสดขายรวมเช้า+บ่ายที่ต้องนำไปฝาก {baht(expectedDrawer - float)})</p>
            </>
          ) : (
            <p>ขายสดเฉพาะกะบ่ายตามสลิป {baht(cashNet)} ดังนั้นเงินรวมในเก๊ะตอนปิดร้านควรมี {drawerBaseline.toLocaleString()} + {cashNet.toLocaleString()} = {baht(expectedDrawer)}</p>
          )}
          <p>ยอดเงินสดรวมทั้งวันในเก๊ะที่นับได้ {baht(actualDrawer)} − เก็บเงินทอนติดเก๊ะไว้พรุ่งนี้ {baht(float)} = ยอดเงินสดขายรวม (เช้า + บ่าย) ที่ต้องนำไปฝาก {baht(depositCash)}</p>
          <label className="flex gap-2"><input type="radio" checked={deposit === "SEVEN_ELEVEN_EOD"} onChange={() => setDeposit("SEVEN_ELEVEN_EOD")} />ฝาก 7-Eleven หลังปิดร้าน ค่าธรรมเนียม 15 ฿</label>
          <label className="flex gap-2"><input type="radio" checked={deposit === "BANK_DIRECT"} onChange={() => setDeposit("BANK_DIRECT")} />ฝากธนาคาร</label>
          <label className="flex gap-2"><input type="radio" checked={deposit === "SAFE_OVERNIGHT"} onChange={() => setDeposit("SAFE_OVERNIGHT")} />เก็บตู้เซฟ</label>
        </article>
      )}
      {netBlank ? <p className="rounded-md bg-amber-100 px-2 py-1 text-sm text-amber-950">⚠️ กรุณากรอกช่อง &apos;ยอดขายสุทธิ (ยอดรวมที่รับจริง)&apos; ด้านบนให้ครบ (ขณะนี้รวม 5 ช่องทางได้ {tenders.toLocaleString()} บาท)</p> : <p className={`rounded-md px-2 py-1 text-sm ${balanced ? "bg-emerald-50 text-emerald-900" : "bg-red-50 font-semibold text-red-800"}`}>รวม 5 ช่องทางรับเงิน {tenders.toLocaleString()} {balanced ? "เท่ากับยอดขายสุทธิ" : `ไม่เท่ากับยอดขายสุทธิ ${netSales.toLocaleString()}`}</p>}
      {channelSatang ? <p className="rounded-md bg-red-50 px-2 py-1 text-sm font-semibold text-red-800">💡 ช่อง GrabFood/LineMan มีเศษทศนิยม (เช่น ยอดหลังหัก GP จากแอป) — กรุณากรอกยอดเต็มตามที่พิมพ์ในใบสลิปเครื่อง POS เพื่อให้รวม 5 ช่องทางตรงกับยอดขายสุทธิ</p> : null}
      {drawer.trim() !== "" && Math.abs(cashDiff) >= 0.5 ? <input className="h-10 w-full rounded-md border px-2 text-base" placeholder="สาเหตุส่วนต่างเงินสด" value={money.reason} onChange={(event) => setMoney({ ...money, reason: event.target.value })} /> : null}
      <section className="space-y-2">
        <h3 className="font-semibold">🍹 ส่วนที่ 2: รายการเมนูและสินค้าขายตามสลิป</h3>
        <Money label="จำนวนสินค้ารวมท้ายสลิป (แก้ว/ชิ้น)" value={money.footer} onChange={(value) => setMoney({ ...money, footer: value })} />
      <div className="flex flex-wrap items-center gap-2">
        <input className="h-10 min-w-0 flex-1 rounded-md border px-3 text-base" placeholder="🔍 ค้นหาด่วน (พิมพ์ชื่อเมนูหรือรหัสย่อ)" value={query} onChange={(event) => setQuery(event.target.value)} />
        <button type="button" className="rounded-md bg-[#DC2626] px-3 py-2 text-sm font-semibold text-white" onClick={() => { setProposalPreset({ mode: "NEW_MENU", name: query.trim() }); setProposalOpen(true); }}>➕ เพิ่มเมนู / ไซส์ที่ขาด</button>
      </div>
      <p className="rounded-md bg-sky-50 px-2 py-1 text-xs text-sky-900">หมายเหตุ: รายการชุดเมนูและชุดเดลิเวอรี เครื่อง POS แตกยอดไปรวมในหมวดน้ำและขนมตามจริงบนสลิปแล้ว</p>
      {query.trim() && !catalog.rows.some((row) => `${row.label} ${row.shortCode}`.toLowerCase().includes(query.toLowerCase())) ? (
        <button type="button" className="w-full rounded-xl bg-[#DC2626] px-3 py-3 text-left text-sm font-semibold text-white" onClick={() => { setProposalPreset({ mode: "NEW_MENU", name: query.trim() }); setProposalOpen(true); }}>➕ ไม่พบ "{query.trim()}" บนหน้าจอ? กดเพิ่มเมนูนี้และคีย์ยอดขายทันที</button>
      ) : null}
      {catalog.categories.map((category) => {
        const rows = catalog.rows.filter((row) => row.categoryCode === category.code && `${row.label} ${row.shortCode}`.toLowerCase().includes(query.toLowerCase()));
        const total = rows.reduce((sum, row) => sum + number(qty[row.key]?.r || "") + number(qty[row.key]?.l || ""), 0);
        return (
          <section key={category.code} className="rounded-xl border bg-white">
            <button type="button" data-nav="1" className="flex w-full items-center justify-between px-3 py-2 text-left text-sm font-semibold" onClick={() => setOpen((current) => ({ ...current, [category.code]: current[category.code] === false }))}>
              <span>{category.header}</span><span>ยอดรวม {total} ชิ้น</span>
            </button>
            {open[category.code] !== false ? rows.map((row) => (
              <div key={row.key} className="flex items-center justify-between gap-2 border-t px-3 py-2 text-sm odd:bg-white even:bg-slate-50">
                <span><strong>{row.shortCode}</strong> {row.label}{row.isBomPending ? <em className="ml-1 text-xs text-amber-800">⏳ รออนุมัติสูตรโดย {row.approverName || "ผู้จัดการสาขา"}</em> : null}{(row.isBomPending || row.retailPrice === 0) && row.bindMenuId ? <button type="button" className="ml-2 rounded-full bg-amber-500 px-2 py-1 text-xs font-semibold text-white" onClick={() => { setProposalPreset({ mode: "EDIT_BOM", sourceMenuId: row.bindMenuId || "" }); setProposalOpen(true); }}>📝 กดใส่สูตร & ราคาตามสลิป</button> : null}</span>
                <span className="flex gap-2">
                  {row.isSizedDrink ? (
                    <>
                      <label>{row.sizeLabel || "R"} <input className="h-10 w-16 rounded-md border px-1 text-base" type="text" inputMode="numeric" value={qty[row.key]?.r || ""} onChange={(event) => setQty((current) => ({ ...current, [row.key]: { r: event.target.value, l: current[row.key]?.l || "" } }))} /></label>
                      {row.menuIdL ? <label>L <input className="h-10 w-16 rounded-md border px-1 text-base" type="text" inputMode="numeric" value={qty[row.key]?.l || ""} onChange={(event) => setQty((current) => ({ ...current, [row.key]: { r: current[row.key]?.r || "", l: event.target.value } }))} /></label> : row.isSizedDrink ? <button type="button" className="rounded-full bg-slate-900 px-2 py-1 text-xs text-white" onClick={() => { setProposalPreset({ mode: "ADD_SIZE", sourceMenuId: row.menuIdR || "" }); setProposalOpen(true); }}>+ไซส์ L</button> : null}
                    </>
                  ) : <label>{row.unitLabel || "จำนวน"} <input className="h-10 w-16 rounded-md border px-1 text-base" type="text" inputMode="numeric" value={qty[row.key]?.r || ""} onChange={(event) => setQty((current) => ({ ...current, [row.key]: { r: event.target.value, l: current[row.key]?.l || "" } }))} /></label>}
                </span>
              </div>
            )) : null}
          </section>
        );
      })}
      <p className={`text-sm ${number(money.footer) > 0 && keyed === number(money.footer) ? "text-emerald-800" : "text-slate-700"}`}>คีย์แล้ว {keyed} / ท้ายสลิป {number(money.footer)} ชิ้น {number(money.footer) > 0 && keyed === number(money.footer) ? "✅ ครบตรงเป๊ะ" : ""}</p>
      </section>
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
    </fieldset>
  );
}

function Money(props: { label: string; value: string; hint?: string; onChange: (value: string) => void }) {
  return <label className="text-sm">{props.label}<input className="mt-1 h-10 w-full rounded-md border px-2 text-base" type="text" inputMode="decimal" value={props.value} onChange={(event) => props.onChange(event.target.value)} />{props.hint ? <span className="text-xs text-sky-800">{props.hint}</span> : null}</label>;
}

function MakerSelect(props: { branch: string; shift: "SHIFT_1" | "SHIFT_2"; value: string; onChange: (id: string) => void }) {
  const live = useLiveBranch();
  const [rows, setRows] = useState<{ id: string; name: string; userId: string }[]>([]);
  useEffect(() => { void listShiftCheckersAction(props.branch, "").then((loaded) => setRows(loaded.data)); }, [props.branch]);
  const crew = new Set((live.snapshot?.rosters ?? []).filter((roster) => roster.shiftSlot === props.shift).flatMap((roster) => roster.members.map((member) => member.userId)));
  const shown = crew.size > 0 ? rows.filter((row) => crew.has(row.userId)) : rows;
  useEffect(() => {
    if (props.value) return;
    const mine = shown.find((row) => row.userId === live.snapshot?.viewer.userId);
    if (mine) props.onChange(mine.id);
  }, [shown, props, live.snapshot?.viewer.userId]);
  return <label className="text-sm">👤 ผู้นำเข้าข้อมูลหมวดนี้<select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={props.value} onChange={(event) => props.onChange(event.target.value)}><option value="">เลือกชื่อผู้คีย์ในกะนี้</option>{shown.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>;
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
