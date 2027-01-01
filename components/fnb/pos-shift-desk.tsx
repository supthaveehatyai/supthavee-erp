"use client";

import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { toast } from "sonner";
import { blockWindowFileDrop } from "@/lib/fnb/client-webp";
import { isFnbGhostReadOnlyClient } from "@/lib/fnb/instant-client";
import { FnbPinInput } from "@/components/fnb/fnb-pin-input";
import { PhotoAttachmentSlot, PhotoLightbox, type FnbPhotoShot } from "@/components/fnb/photo-attachment-slot";
import { ShiftIncidentBlock } from "@/components/fnb/shift-incident-block";
import { useLiveBranch } from "@/components/fnb/shift-crew-bar";
import { useCrossShiftLocked } from "@/components/fnb/shift-write-lock";
import { MenuProposalBanner, StoreMenuProposalModal } from "@/components/fnb/store-menu-proposal-modal";
import { extractFnbPosSlipOcrAction, extractWongnaiPosExcelForShiftAction, quickCreateMenuFromSlipLineAction, rememberPosSlipAliasAction } from "@/lib/actions/fnb-pos-ocr";
import { acknowledgeMorningCashHandoverAction, resubmitMorningDrawerAction, returnMorningCashForFixAction } from "@/lib/actions/fnb-shift-handover";
import { appendVerifiedShiftPhotoAction, listPosAliasDeskAction, listPosSlipCatalogAction, listShiftCheckersAction, loadCurrentShiftDeskAction, loadMorningShiftFiguresAction, queueUnmappedMenuAction, returnShiftForEditAction, savePosShiftDraftAction, submitPosShiftAction, verifyShiftByPinAction, verifyShiftBySessionAction, withdrawShiftToDraftAction } from "@/lib/actions/fnb-pos-shift";
import type { FnbBrandCode, FnbPosCategorySubtotal, FnbPosMenuSlipLine } from "@/types/fnb";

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

function sumAllQty(lines: FnbPosMenuSlipLine[]) {
  return lines.reduce((sum, line) => sum + line.qtySold, 0);
}

function sumNonToppingQty(lines: FnbPosMenuSlipLine[]) {
  return lines.filter((line) => !line.isToppingAddon).reduce((sum, line) => sum + line.qtySold, 0);
}

function isSlipQtyMatched(lines: FnbPosMenuSlipLine[], footerQty: number, reportedToppingQty: number) {
  if (footerQty <= 0) return false;
  const all = sumAllQty(lines);
  const non = sumNonToppingQty(lines);
  return all === footerQty || non === footerQty || (reportedToppingQty > 0 && all === footerQty + reportedToppingQty);
}

function windowStartMinutes(raw: string): number | null {
  const hit = raw.match(/\b(\d{1,2}):(\d{2})/);
  if (!hit) return null;
  return Number(hit[1]) * 60 + Number(hit[2]);
}

function printHourOf(raw?: string): number | null {
  const hit = (raw || "").match(/\b(\d{1,2}):(\d{2})/);
  return hit ? Number(hit[1]) : null;
}

export function PosShiftDesk(props: { branch: string; workDate: string; brand: string; shiftType: "MORNING" | "AFTERNOON"; staffName: string; actorSource?: "desktop" | "liff"; cashFloat?: number }) {
  const [catalog, setCatalog] = useState<Catalog>({ categories: [], rows: [] });
  const [morning, setMorning] = useState<Awaited<ReturnType<typeof loadMorningShiftFiguresAction>>["data"] | null>(null);
  const [desk, setDesk] = useState<Awaited<ReturnType<typeof loadCurrentShiftDeskAction>>["data"]>(null);
  const [checkers, setCheckers] = useState<{ id: string; name: string }[]>([]);
  const [scope, setScope] = useState<"SHIFT_ONLY" | "FULL_DAY">(props.shiftType === "AFTERNOON" ? "FULL_DAY" : "SHIFT_ONLY");
  const [menuScope, setMenuScope] = useState<"SHIFT_ONLY" | "FULL_DAY">(props.shiftType === "AFTERNOON" ? "FULL_DAY" : "SHIFT_ONLY");
  const [makerId, setMakerId] = useState("");
  const [query, setQuery] = useState("");
  const [qty, setQty] = useState<Record<string, Qty>>({});
  const [photos, setPhotos] = useState(emptyShots);
  const [fullDayPos, setFullDayPos] = useState<FnbPhotoShot[]>([]);
  const [fullDayMenu, setFullDayMenu] = useState<FnbPhotoShot[]>([]);
  const [ocrLines, setOcrLines] = useState<FnbPosMenuSlipLine[]>([]);
  const [subtotals, setSubtotals] = useState<FnbPosCategorySubtotal[]>([]);
  const [reviewMode, setReviewMode] = useState<"slip" | "catalog">("catalog");
  const [slipWarn, setSlipWarn] = useState(false);
  const [toppingQty, setToppingQty] = useState(0);
  const [checksumOverride, setChecksumOverride] = useState(false);
  const [checksumOverrideReason, setChecksumOverrideReason] = useState("");
  const [scanning, setScanning] = useState<"" | "money" | "menu">("");
  const [scanSeconds, setScanSeconds] = useState(0);
  const [slipDateWarn, setSlipDateWarn] = useState("");
  const scanCancelRef = useRef(0);
  const [extraSlot, setExtraSlot] = useState("pos");
  const [extraShot, setExtraShot] = useState<FnbPhotoShot[]>([]);
  const [extraReason, setExtraReason] = useState("");
  const [extraOpen, setExtraOpen] = useState(false);
  const [forceShowHandover, setForceShowHandover] = useState(false);
  const [importingExcel, setImportingExcel] = useState(false);
  const [money, setMoney] = useState({ orders: "", gross: "", free: "", instant: "", online: "", gap: "", net: "", cash: "", qr: "", lineman: "", grab: "", webapp: "", reason: "", footer: "" });
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [checkerId, setCheckerId] = useState("");
  const [pin, setPin] = useState("");
  const [makerPin, setMakerPin] = useState("");
  const [pinOpen, setPinOpen] = useState(false);
  const [aliasText, setAliasText] = useState("");
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState("");
  const [confirmHigh, setConfirmHigh] = useState(false);
  const [noWaste, setNoWaste] = useState(false);
  const [deposit, setDeposit] = useState<"SEVEN_ELEVEN_EOD" | "BANK_DIRECT" | "SAFE_OVERNIGHT">("SEVEN_ELEVEN_EOD");
  const [proposalOpen, setProposalOpen] = useState(false);
  const [proposalPreset, setProposalPreset] = useState<{ mode: "ADD_SIZE" | "NEW_MENU" | "EDIT_BOM" | "REMOVE_NONEXISTENT" | "DEACTIVATE_DISCONTINUED"; sourceMenuId?: string; itemId?: string; name?: string } | null>(null);
  const [handoverCount, setHandoverCount] = useState("");
  const [handoverEmployeeId, setHandoverEmployeeId] = useState("");
  const [handoverPin, setHandoverPin] = useState("");
  const [handoverPinOpen, setHandoverPinOpen] = useState(false);
  const todayIso = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
  const isLateBackfill = props.workDate < todayIso;
  const [lateCategory, setLateCategory] = useState("FORGOT_BEFORE_LEAVING");
  const [lateReason, setLateReason] = useState("");
  const cashReasonRef = useRef<HTMLInputElement>(null);
  const draftBoot = useRef(false);
  const [hydrated, setHydrated] = useState(false);
  const balanceBannerRef = useRef<HTMLDivElement>(null);
  const moneySectionRef = useRef<HTMLElement | null>(null);
  const menuSectionRef = useRef<HTMLElement | null>(null);
  const manualImportLockRef = useRef(false);
  const [wongnaiImportBanner, setWongnaiImportBanner] = useState<{ slipDate: string; orderCount: number; grossSales: number; netSales: number; lineCount: number; drinkQty: number; addonQty: number; hasTenders: boolean } | null>(null);
  const [morningReady, setMorningReady] = useState(props.shiftType !== "AFTERNOON");
  const live = useLiveBranch();
  const crossLocked = useCrossShiftLocked();
  const float = props.cashFloat || 1200;
  const brandCode: FnbBrandCode = props.brand === "CHATORN" ? "CHATORN" : "LUCKY_CUP";
  const morningClose = live.snapshot?.closings.find((row) => row.shiftType === "MORNING");
  const returned = props.shiftType === "MORNING" && morningClose?.handoverStatus === "RETURNED_FOR_FIX";
  function takeDesk(data: Awaited<ReturnType<typeof loadCurrentShiftDeskAction>>["data"]) {
    setDesk(data);
    if (data?.lateReasonCategory) setLateCategory(data.lateReasonCategory);
    if (data?.lateReasonText) setLateReason(data.lateReasonText);
    if (data?.photos) setPhotos(data.photos);
    if (data?.fullDayPhotos) {
      setFullDayPos(data.fullDayPhotos.pos);
      setFullDayMenu(data.fullDayPhotos.menu);
    }
    const draft = data?.draft;
    if (!draft) return;
    setScope(draft.periodScope);
    setMenuScope(draft.menuPeriodScope || (props.shiftType === "AFTERNOON" ? "FULL_DAY" : "SHIFT_ONLY"));
    setMoney({ orders: draft.orders, gross: draft.gross, free: draft.free, instant: draft.instant, online: draft.online, gap: draft.gap, net: draft.net, cash: draft.cash, qr: draft.qr, lineman: draft.lineman, grab: draft.grab, webapp: draft.webapp, reason: draft.reason, footer: draft.footer });
    setDrawer(draft.actualDrawer);
    setDeposit(draft.depositChannel === "BANK_DIRECT" ? "BANK_DIRECT" : draft.depositChannel === "SEVEN_ELEVEN_EOD" ? "SEVEN_ELEVEN_EOD" : "SAFE_OVERNIGHT");
    const nextQty: Record<string, Qty> = {};
    for (const line of draft.lines) nextQty[line.key] = { r: line.qtyR ? String(line.qtyR) : "", l: line.qtyL ? String(line.qtyL) : "" };
    setQty(nextQty);
    if (draft.ocrLines.length > 0) {
      setOcrLines(draft.ocrLines);
      setReviewMode("slip");
    }
    const overrideReason = draft.menuChecksumOverrideReason || "";
    setChecksumOverrideReason(overrideReason);
    setChecksumOverride(overrideReason.trim().length >= 4);
  }
  useEffect(() => blockWindowFileDrop(), []);
  useEffect(() => {
    draftBoot.current = false;
    manualImportLockRef.current = false;
    setWongnaiImportBanner(null);
    setHydrated(false);
    void listPosSlipCatalogAction(props.brand).then((loaded) => setCatalog(loaded.data));
    void loadCurrentShiftDeskAction(props.branch, props.workDate, props.shiftType).then((loaded) => {
      if (manualImportLockRef.current) {
        setDesk(loaded.data);
        setHydrated(true);
        return;
      }
      takeDesk(loaded.data);
      if (!loaded.data?.draft) {
        setScope(props.shiftType === "AFTERNOON" ? "FULL_DAY" : "SHIFT_ONLY");
        setMenuScope(props.shiftType === "AFTERNOON" ? "FULL_DAY" : "SHIFT_ONLY");
        setChecksumOverride(false);
        setChecksumOverrideReason("");
      }
      setHydrated(true);
    });
    if (props.shiftType === "AFTERNOON") {
      setMorningReady(false);
      void loadMorningShiftFiguresAction(props.branch, props.workDate).then((loaded) => setMorning(loaded.data)).finally(() => setMorningReady(true));
    } else {
      setMorning(null);
      setMorningReady(true);
    }
  }, [props.brand, props.branch, props.workDate, props.shiftType]);
  useEffect(() => {
    void listShiftCheckersAction(props.branch, makerId).then((loaded) => setCheckers(loaded.data));
  }, [props.branch, makerId]);
  const fullDay = props.shiftType === "AFTERNOON" && scope === "FULL_DAY" && Boolean(morning?.hasMorning);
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
  const morningCashCarry = Math.max(0, Math.round((drawerBaseline - float) * 100) / 100);
  const expectedDrawer = drawerBaseline + cashNet;
  const expectedNetFromGross = Math.round((number(money.gross) - number(money.free) - number(money.instant) - number(money.online) - number(money.gap)) * 100) / 100;
  const slipMismatch = money.gross.trim() !== "" && money.net.trim() !== "" && Math.abs(number(money.net) - expectedNetFromGross) > 1;
  const hasSatang = (value: string) => {
    const amount = Number(value);
    return value.trim() !== "" && Number.isFinite(amount) && Math.abs(amount - Math.round(amount)) > 0.001;
  };
  const channelSatang = !netBlank && Math.abs(tenders - netSales) >= 0.5 && (hasSatang(money.lineman) || hasSatang(money.grab));
  const menuSlipAmount = ocrLines.filter((line) => !line.isToppingAddon).reduce((sum, line) => sum + line.salesAmount, 0);
  const afternoonGrossForMenu = scope === "FULL_DAY" ? Math.max(0, number(money.gross) - (morning?.gross || 0)) : number(money.gross);
  const fullDayMenuGap = Math.abs(menuSlipAmount - ((morning?.gross || 0) + afternoonGrossForMenu));
  const shiftMenuGap = Math.abs(menuSlipAmount - afternoonGrossForMenu);
  const menuLooksFullDay = Boolean(morning?.hasMorning) && (morning?.gross || 0) > 100 && afternoonGrossForMenu > 100 && menuSlipAmount > 100 && fullDayMenuGap < shiftMenuGap * 0.6;
  const menuLooksShiftOnly = Boolean(morning?.hasMorning) && (morning?.gross || 0) > 100 && afternoonGrossForMenu > 100 && menuSlipAmount > 100 && shiftMenuGap < fullDayMenuGap * 0.6;
  const menuScopeMismatch = props.shiftType === "AFTERNOON" && ((menuScope === "SHIFT_ONLY" && menuLooksFullDay) || (menuScope === "FULL_DAY" && menuLooksShiftOnly));
  const baht = (value: number) => `${value.toLocaleString()} ฿`;
  const cashDiff = drawer.trim() === "" ? 0 : actualDrawer - expectedDrawer;
  const depositCash = Math.max(0, actualDrawer - float);
  const qrNet = netOf(money.qr, morning?.qr || 0);
  const linemanNet = netOf(money.lineman, morning?.lineman || 0);
  const grabNet = netOf(money.grab, morning?.grab || 0);
  const webappNet = netOf(money.webapp, morning?.webapp || 0);
  const expectedIfFullDay = drawerBaseline + Math.max(0, number(money.cash) - (morning?.cash || 0));
  const expectedIfShiftOnly = drawerBaseline + number(money.cash);
  const slipModeReady = props.shiftType === "AFTERNOON" && Boolean(morning?.hasMorning) && (morning?.cash || 0) > 0 && drawer.trim() !== "" && money.cash.trim() !== "";
  const looksLikeFullDaySlip = slipModeReady && scope === "SHIFT_ONLY" && Math.abs(actualDrawer - expectedIfFullDay) < 0.5 && Math.abs(cashDiff) >= 0.5;
  const looksLikeShiftOnlySlip = slipModeReady && scope === "FULL_DAY" && Math.abs(actualDrawer - expectedIfShiftOnly) < 0.5 && Math.abs(cashDiff) >= 0.5;
  const channelHint = (raw: string, morningAmount: number, net: number) => fullDay ? `สลิปทั้งวัน ${number(raw).toLocaleString()} − กะเช้า ${morningAmount.toLocaleString()} = สุทธิกะบ่าย ${net.toLocaleString()} ฿` : "";
  const cashVariancePanel = drawer.trim() === "" ? (
    <p>⚪ กรุณากรอกยอดเงินสดรวมในเก๊ะที่นับได้จริงด้านบน</p>
  ) : Math.abs(cashDiff) < 0.5 ? (
    <p className="rounded-md bg-emerald-100 px-2 py-1 font-semibold text-emerald-900">✅ เงินสดในเก๊ะครบตรงเป๊ะ (ส่วนต่าง 0.00 ฿)</p>
  ) : (
    <div className="space-y-1 rounded-md border-2 border-red-500 bg-red-50 p-2">
      <p className="font-bold text-red-700">⚠️ เงินสดในเก๊ะ{cashDiff < 0 ? `ขาดไป ${baht(Math.abs(cashDiff))}` : `เกินมา +${baht(cashDiff)}`} (นับจริง ${baht(actualDrawer)} เทียบกับที่ควรมี ${baht(expectedDrawer)})</p>
      <label className="block text-sm font-semibold text-red-800">ระบุสาเหตุส่วนต่างเงินสด (อย่างน้อย 3 ตัวอักษร) *
        <input ref={cashReasonRef} className="mt-1 h-11 w-full rounded-md border-2 border-red-400 bg-white px-3 text-base text-slate-900" placeholder="ระบุสาเหตุ เช่น ทอนเงินผิด / เหรียญตกหล่น..." value={money.reason} onChange={(event) => setMoney({ ...money, reason: event.target.value })} />
      </label>
    </div>
  );
  const slipModeDetector = looksLikeFullDaySlip ? (
    <div className="space-y-2 rounded-md border-2 border-sky-400 bg-sky-50 p-2 text-sky-950">
      <p className="font-semibold">💡 ระบบตรวจพบว่าตัวเลขเงินสดที่คีย์ ({baht(number(money.cash))}) เป็นยอดจาก &apos;ใบสลิปรวมทั้งวัน&apos; (ทำให้นำเงินสดกะเช้า {baht(morning?.cash || 0)} มาบวกซ้ำเป็น {baht(expectedIfShiftOnly)})</p>
      <button type="button" className="w-full rounded-md bg-sky-700 px-3 py-3 text-base font-semibold text-white" onClick={() => setScope("FULL_DAY")}>🔄 แตะสลับเป็น &apos;สลิปยอดรวมทั้งวัน&apos; — ยอดในเก๊ะจะตรง {baht(expectedIfFullDay)} พอดีทันที</button>
    </div>
  ) : looksLikeShiftOnlySlip ? (
    <div className="space-y-2 rounded-md border-2 border-sky-400 bg-sky-50 p-2 text-sky-950">
      <p className="font-semibold">💡 ระบบตรวจพบว่าตัวเลขเงินสดที่คีย์ ({baht(number(money.cash))}) เป็นยอดจาก &apos;สลิปเฉพาะช่วงกะบ่าย&apos;</p>
      <button type="button" className="w-full rounded-md bg-sky-700 px-3 py-3 text-base font-semibold text-white" onClick={() => setScope("SHIFT_ONLY")}>🔄 แตะสลับเป็น &apos;สลิปเฉพาะช่วงกะบ่าย&apos; — ยอดในเก๊ะจะตรง {baht(expectedIfShiftOnly)} พอดีทันที</button>
    </div>
  ) : null;
  useEffect(() => {
    if (!scanning) return;
    setScanSeconds(0);
    const timer = window.setInterval(() => setScanSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [scanning]);
  function cancelScan() {
    scanCancelRef.current = 0;
    setScanning("");
  }
  function raceOcr<T>(work: Promise<T>, token: number): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("อ่านสลิปใช้เวลานานเกิน 45 วินาที — กรุณาลองกดสแกนอีกครั้ง หรือแคปหน้าจอสลิปเป็นรูปภาพแนบแทนไฟล์ PDF ขนาดใหญ่")), 45_000);
      const watch = window.setInterval(() => {
        if (scanCancelRef.current !== token) {
          window.clearInterval(watch);
          window.clearTimeout(timer);
          reject(new Error("ยกเลิกการสแกนแล้ว"));
        }
      }, 250);
      work.then(
        (value) => {
          window.clearTimeout(timer);
          window.clearInterval(watch);
          if (scanCancelRef.current !== token) reject(new Error("ยกเลิกการสแกนแล้ว"));
          else resolve(value);
        },
        (error) => {
          window.clearTimeout(timer);
          window.clearInterval(watch);
          reject(error);
        },
      );
    });
  }
  function noteSlipDate(slipDate?: string) {
    if (slipDate && slipDate !== props.workDate) setSlipDateWarn(`⚠️ วันที่พิมพ์บนใบสลิป (${slipDate}) ไม่ตรงกับวันที่ทำงานที่เลือกอยู่ (${props.workDate}) กรุณาตรวจสอบว่าไม่ได้แนบสลิปผิดวัน`);
    else setSlipDateWarn("");
  }
  async function importWongnaiExcel(files: File[]) {
    if (isFnbGhostReadOnlyClient()) { toast.info("👻 โหมดมนุษย์ล่องหน — ปิดการสแกน/เขียนทับข้อมูลจริง"); return; }
    const body = new FormData();
    body.set("branch_code", props.branch);
    for (const file of files.slice(0, 4)) body.append("files", file);
    setImportingExcel(true);
    try {
      const res = await extractWongnaiPosExcelForShiftAction(body);
      if (res.error || !res.data) { toast.error(res.error || "อ่านไฟล์ Wongnai POS ไม่สำเร็จ"); return; }
      if (res.data.detectedBranch && res.data.detectedBranch !== props.branch) {
        toast.error(`ไฟล์นี้เป็นของสาขา ${res.data.detectedBranch} (หน้าจอเลือก ${props.branch} อยู่)`);
        return;
      }
      manualImportLockRef.current = true;
      draftBoot.current = true;
      noteSlipDate(res.data.slipDate);
      if (res.data.hasFinancial && res.data.financial) {
        const row = res.data.financial;
        const net = row.netSalesReported && row.netSalesReported > 0 ? row.netSalesReported : row.grossSales;
        setMoney((cur) => ({
          ...cur,
          orders: String(row.orderCount || ""),
          gross: String(row.grossSales || ""),
          instant: String(Math.abs(row.storeManualDiscount || 0) || ""),
          online: String(Math.abs(row.promoCouponDiscount || 0) || ""),
          net: String(net || ""),
          footer: String(res.data.productQtyReported || cur.footer || ""),
          ...(res.data.hasTenders ? { cash: String(row.cashAmount || ""), qr: String(row.thaiQrAmount || ""), lineman: String(row.linemanAmount || ""), grab: String(row.grabfoodAmount || ""), webapp: String(row.webAppAmount || "") } : {}),
        }));
        if (props.shiftType === "AFTERNOON") setScope("FULL_DAY");
      }
      if (res.data.lines.length > 0) {
        setOcrLines(res.data.lines);
        setToppingQty(res.data.toppingQtyReported);
        setMoney((cur) => ({ ...cur, footer: String(res.data.productQtyReported || res.data.lines.reduce((s, l) => s + l.qtySold, 0)) }));
        setReviewMode("slip");
        if (props.shiftType === "AFTERNOON") setMenuScope("FULL_DAY");
      }
      setWongnaiImportBanner({
        slipDate: res.data.slipDate,
        orderCount: res.data.financial?.orderCount || 0,
        grossSales: res.data.financial?.grossSales || res.data.totalAmountReported,
        netSales: res.data.financial?.netSalesReported || res.data.totalAmountReported,
        lineCount: res.data.lines.length,
        drinkQty: res.data.productQtyReported,
        addonQty: res.data.toppingQtyReported,
        hasTenders: res.data.hasTenders,
      });
      toast.success(`นำเข้าแล้ว ${res.data.financial?.orderCount || 0} บิล · ${res.data.lines.length} รายการเมนู`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "อ่านไฟล์ Wongnai POS ไม่สำเร็จ");
    } finally {
      setImportingExcel(false);
    }
  }
  async function scanMoney() {
    if (isFnbGhostReadOnlyClient()) { toast.info("👻 โหมดมนุษย์ล่องหน — ปิดการสแกน/เขียนทับข้อมูลจริง"); return; }
    if (photos.pos.length === 0) { toast.error("แนบรูปสลิปสรุปยอดเงินประจำกะนี้ก่อน"); return; }
    const token = scanCancelRef.current + 1;
    scanCancelRef.current = token;
    setScanning("money");
    try {
      const extracted = await raceOcr(extractFnbPosSlipOcrAction({ imageUrls: photos.pos.map((shot) => shot.url), slipKind: "FINANCIAL_SUMMARY", branchCode: props.branch }), token);
      const row = extracted.data.financial;
      if (extracted.error || !row) { toast.error(extracted.error || "อ่านยอดเงินไม่สำเร็จ"); return; }
      noteSlipDate(extracted.data.slipDate);
      const printHour = printHourOf(row.printTime);
      setSlipWarn(props.shiftType === "MORNING" && printHour != null && printHour >= 17);
      if (props.shiftType === "AFTERNOON") setScope(row.isFullDayCumulative ? "FULL_DAY" : "SHIFT_ONLY");
      const freeAmt = Math.abs(row.freeBillDiscount || 0);
      const instantAmt = Math.abs(row.storeManualDiscount || 0);
      const onlineAmt = Math.abs(row.promoCouponDiscount || 0);
      const gapAmt = Math.abs(row.deliveryPriceDiffDiscount || 0);
      const discTotal = Math.abs(row.discountTotal || 0);
      const net = row.netSalesReported && row.netSalesReported > 0 ? row.netSalesReported : Math.round((row.grossSales - discTotal) * 100) / 100;
      setMoney((current) => ({ ...current, orders: String(row.orderCount || ""), gross: String(row.grossSales || ""), free: String(freeAmt || ""), instant: String(instantAmt || ""), online: String(onlineAmt || ""), gap: String(gapAmt || ""), net: String(net || ""), cash: String(row.cashAmount || ""), qr: String(row.thaiQrAmount || ""), lineman: String(row.linemanAmount || ""), grab: String(row.grabfoodAmount || ""), webapp: String(row.webAppAmount || "") }));
      toast.success("อ่านยอดเงินประจำกะจากรูปสลิปแล้ว");
    } catch (error) {
      if (scanCancelRef.current !== token) return;
      toast.error(error instanceof Error ? error.message : "อ่านยอดเงินไม่สำเร็จ");
    } finally {
      if (scanCancelRef.current === token) setScanning("");
    }
  }
  async function scanMenus() {
    if (isFnbGhostReadOnlyClient()) { toast.info("👻 โหมดมนุษย์ล่องหน — ปิดการสแกน/เขียนทับข้อมูลจริง"); return; }
    if (photos.menu.length === 0) { toast.error("แนบรูปสลิปรายการขายเมนูก่อน"); return; }
    const token = scanCancelRef.current + 1;
    scanCancelRef.current = token;
    setScanning("menu");
    try {
      const extracted = await raceOcr(extractFnbPosSlipOcrAction({ imageUrls: photos.menu.map((shot) => shot.url), slipKind: "MENU_SALES", branchCode: props.branch }), token);
      if (extracted.error) { toast.error(extracted.error); return; }
      noteSlipDate(extracted.data.slipDate);
      if (props.shiftType === "MORNING" && extracted.data.isFullDaySlip) setSlipWarn(true);
      setOcrLines(extracted.data.lines);
      setSubtotals(extracted.data.categorySubtotals);
      setToppingQty(extracted.data.toppingQtyReported);
      if (extracted.data.productQtyReported > 0) setMoney((current) => ({ ...current, footer: String(extracted.data.productQtyReported) }));
      setReviewMode("slip");
      const menuStart = windowStartMinutes(extracted.data.windowDateText || "");
      if (props.shiftType === "AFTERNOON" && menuStart != null && menuStart >= 9 * 60 + 30 && extracted.data.isFullDaySlip === false) {
        setMenuScope("SHIFT_ONLY");
        toast.success("อ่านรายการขายเมนูประจำกะแล้ว");
      } else if (props.shiftType === "AFTERNOON" && morning?.hasMorning) {
        const slipAmt = extracted.data.totalAmountReported || extracted.data.lines.reduce((sum, line) => sum + line.salesAmount, 0);
        const aftGross = scope === "FULL_DAY" ? Math.max(0, number(money.gross) - (morning.gross || 0)) : number(money.gross);
        const fullGap = Math.abs(slipAmt - (morning.gross + aftGross));
        const shiftGap = Math.abs(slipAmt - aftGross);
        if (extracted.data.isFullDaySlip || (morning.gross > 100 && aftGross > 100 && slipAmt > 100 && fullGap < shiftGap * 0.6)) {
          setMenuScope("FULL_DAY");
          toast.success("🔄 ตรวจพบสลิปรายเมนูรวมทั้งวัน — ระบบหักลบจำนวนแก้วกะเช้าให้อัตโนมัติ");
        } else if (morning.gross > 100 && aftGross > 100 && slipAmt > 100 && shiftGap < fullGap * 0.6) {
          setMenuScope("SHIFT_ONLY");
          toast.success("อ่านรายการขายเมนูประจำกะแล้ว");
        } else toast.success("อ่านรายการขายเมนูประจำกะแล้ว");
      } else toast.success("อ่านรายการขายเมนูประจำกะแล้ว");
    } catch (error) {
      if (scanCancelRef.current !== token) return;
      toast.error(error instanceof Error ? error.message : "อ่านรายการเมนูไม่สำเร็จ");
    } finally {
      if (scanCancelRef.current === token) setScanning("");
    }
  }
  async function submit(mode: "PENDING_CO_WORKER" | "PENDING_MANAGER_SOLO", pinPath: "MAKER" | "PAIR" = "MAKER") {
    if (!balanced) { toast.error("รวม 5 ช่องทางรับเงินต้องเท่ากับยอดขายสุทธิ"); balanceBannerRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }); return; }
    if (!makerId) { toast.error("เลือกชื่อผู้คีย์ก่อนส่ง"); return; }
    if (!noWaste) { toast.error("ยืนยันรายการทำเมนูผิดหรือติ๊กว่าไม่มีของเสียหายก่อนส่ง"); return; }
    if (drawer.trim() === "") { toast.error("กรุณากรอกช่องยอดเงินสดรวมทั้งหมดที่นับได้จริงในเก๊ะ (ท้ายส่วนที่ 1) ก่อนกดบันทึก"); return; }
    if (Math.abs(cashDiff) >= 0.5 && money.reason.trim().length < 3) {
      toast.error("ยอดเงินสดในเก๊ะต่างจากยอดขายสดตามสลิป กรุณาระบุสาเหตุส่วนต่างเงินสดอย่างน้อย 3 ตัวอักษร");
      cashReasonRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      cashReasonRef.current?.focus();
      return;
    }
    if (props.shiftType === "MORNING" && actualDrawer > expectedDrawer + 900 && !confirmHigh) {
      toast.error("ยอดเงินในเก๊ะสูงกว่ายอดที่ควรมีเกิน 900 บาท กรุณากดยืนยันว่าไม่ได้บวกเงินทอนซ้ำ");
      setConfirmHigh(true);
      return;
    }
    if (reviewMode === "slip") {
      const unmapped = ocrLines.find((line) => line.matchTier === "UNMAPPED");
      if (unmapped) {
        toast.error("ยังมีบรรทัดสีแดงที่ยังไม่ได้เลือกเมนูอ้างอิง");
        document.querySelector("[data-slip-unmapped='1']")?.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
      if (!isSlipQtyMatched(ocrLines, number(money.footer), toppingQty)) {
        if (!checksumOverride || checksumOverrideReason.trim().length < 4) {
          toast.error("จำนวนสินค้ารวมในตารางยังไม่ตรงกับท้ายสลิป กรุณาตรวจแก้รายการ/เลขท้ายสลิป หรือติ๊กยืนยันพร้อมระบุสาเหตุในกรอบสีเหลืองท้ายตารางก่อนกดส่ง");
          return;
        }
      }
    }
    if (pinPath === "PAIR") {
      if (!checkerId) { toast.error("เลือกชื่อคู่กะผู้ตรวจทานก่อนยืนยัน"); return; }
      if (!/^\d{6}$/.test(pin)) { toast.error("กรอกรหัส PIN 6 หลักของคู่กะผู้ตรวจทาน"); return; }
    } else if (!live.assistArmed && !/^\d{6}$/.test(makerPin)) {
      toast.error("กรุณากรอกรหัส PIN 6 หลักของผู้คีย์เพื่อยืนยันความถูกต้องของรายการขายตามสลิป");
      return;
    }
    if (isLateBackfill && !live.assistArmed && lateReason.trim().length < 6) {
      toast.error("กรุณาระบุคำชี้แจงสาเหตุที่ส่งข้อมูลปิดกะย้อนหลังอย่างน้อย 6 ตัวอักษร");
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
      menuPeriodScope: props.shiftType === "AFTERNOON" ? menuScope : "SHIFT_ONLY",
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
      menuChecksumOverrideReason: !isSlipQtyMatched(ocrLines, number(money.footer), toppingQty) && checksumOverride ? checksumOverrideReason.trim() : undefined,
      lines: catalog.rows.flatMap((row) => {
        const qtyR = number(qty[row.key]?.r || "");
        const qtyL = number(qty[row.key]?.l || "");
        return qtyR > 0 || qtyL > 0 ? [{ key: row.key, label: row.label, menuIdR: row.menuIdR, menuIdL: row.menuIdL, itemId: row.itemId, qtyR, qtyL, categoryCode: row.categoryCode, categoryName: catalog.categories.find((category) => category.code === row.categoryCode)?.name || "" }] : [];
      }),
      photos: { pos: photos.pos.map((shot) => shot.url), menu: photos.menu.map((shot) => shot.url), lineman: photos.lineman.map((shot) => shot.url), grab: photos.grab.map((shot) => shot.url), seven: photos.seven.map((shot) => shot.url) },
      fullDayPosPhotos: fullDayPos.map((shot) => shot.url),
      fullDayMenuPhotos: fullDayMenu.map((shot) => shot.url),
      ocrLines: reviewMode === "slip" ? ocrLines : [],
      mode,
      makerEmployeeId: makerId,
      brandCode: props.brand,
      openingFloat: float,
      actualDrawer,
      depositChannel: deposit,
      makerPin: pinPath === "MAKER" ? makerPin : undefined,
      coWorkerCheckerEmployeeId: pinPath === "PAIR" ? checkerId : undefined,
      coWorkerPin: pinPath === "PAIR" ? pin : undefined,
      lateReasonCategory: isLateBackfill ? lateCategory : undefined,
      lateReasonText: isLateBackfill ? lateReason.trim() : undefined,
    });
    setBusy(false);
    setMakerPin("");
    setPin("");
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกไม่สำเร็จ"); return; }
    toast.success(pinPath === "PAIR" ? "ยืนยันด้วย PIN คู่กะและตัดสต็อกทันทีแล้ว" : mode === "PENDING_MANAGER_SOLO" ? "ส่งให้หัวหน้าสาขาตรวจแล้ว" : "ส่งให้คู่กะตรวจทานแล้ว");
    const loaded = await loadCurrentShiftDeskAction(props.branch, props.workDate, props.shiftType);
    setDesk(loaded.data);
  }
  const pending = desk?.status === "PENDING_CO_WORKER";
  const readBack = desk?.status === "PENDING_CO_WORKER" || desk?.status === "PENDING_MANAGER_SOLO" || desk?.status === "VERIFIED_BY_CO_WORKER";
  const photoEditable = !crossLocked && (!desk || desk.status === "DRAFT" || desk.status === "RETURNED_FOR_EDIT" || desk.status === "REJECTED_NEEDS_FIX" || desk.status === "");
  function draftPayload() {
    return {
      branchCode: props.branch,
      workDate: props.workDate,
      shiftType: props.shiftType,
      staffName: props.staffName,
      makerEmployeeId: makerId || undefined,
      periodScope: scope,
      menuPeriodScope: props.shiftType === "AFTERNOON" ? menuScope : "SHIFT_ONLY",
      orders: money.orders,
      gross: money.gross,
      free: money.free,
      instant: money.instant,
      online: money.online,
      gap: money.gap,
      net: money.net,
      cash: money.cash,
      qr: money.qr,
      lineman: money.lineman,
      grab: money.grab,
      webapp: money.webapp,
      reason: money.reason,
      footer: money.footer,
      menuChecksumOverrideReason: checksumOverride ? checksumOverrideReason.trim() : "",
      actualDrawer: drawer,
      depositChannel: deposit,
      lines: catalog.rows.flatMap((row) => {
        const qtyR = number(qty[row.key]?.r || "");
        const qtyL = number(qty[row.key]?.l || "");
        return qtyR > 0 || qtyL > 0 ? [{ key: row.key, qtyR, qtyL }] : [];
      }),
      ocrLines,
      photos: { pos: photos.pos.map((shot) => shot.url), menu: photos.menu.map((shot) => shot.url), lineman: photos.lineman.map((shot) => shot.url), grab: photos.grab.map((shot) => shot.url), seven: photos.seven.map((shot) => shot.url) },
      fullDayPosPhotos: fullDayPos.map((shot) => shot.url),
      fullDayMenuPhotos: fullDayMenu.map((shot) => shot.url),
    };
  }
  const photoStamp = JSON.stringify({
    pos: photos.pos.map((shot) => shot.url),
    menu: photos.menu.map((shot) => shot.url),
    lineman: photos.lineman.map((shot) => shot.url),
    grab: photos.grab.map((shot) => shot.url),
    seven: photos.seven.map((shot) => shot.url),
    fullPos: fullDayPos.map((shot) => shot.url),
    fullMenu: fullDayMenu.map((shot) => shot.url),
    ocr: ocrLines.map((line) => `${line.rawMenuName}|${line.qtySold}|${line.menuId || ""}`),
  });
  const formStamp = JSON.stringify({ money, qty, drawer, deposit, scope, menuScope, makerId, checksumOverride, checksumOverrideReason });
  useEffect(() => {
    if (isFnbGhostReadOnlyClient()) return;
    if (!hydrated || !photoEditable) return;
    if (!draftBoot.current) { draftBoot.current = true; return; }
    void savePosShiftDraftAction(draftPayload());
  }, [photoStamp, hydrated, photoEditable]);
  useEffect(() => {
    if (isFnbGhostReadOnlyClient()) return;
    if (!hydrated || !photoEditable || !draftBoot.current) return;
    const timer = window.setTimeout(() => { void savePosShiftDraftAction(draftPayload()); }, 1500);
    return () => window.clearTimeout(timer);
  }, [formStamp, hydrated, photoEditable]);
  const photoPending = desk?.status === "PENDING_CO_WORKER" || desk?.status === "PENDING_MANAGER_SOLO";
  const photoVerified = desk?.status === "VERIFIED_BY_CO_WORKER";
  const senderName = morningClose?.makerName || morningClose?.staffName || "กะเช้า";
  const receiverName = morningClose?.handoverAcceptedByName || "";
  const s1Crew = (live.snapshot?.rosters.find((r) => r.shiftSlot === "SHIFT_1")?.members ?? []).map((m) => m.userId).filter(Boolean);
  const s2Crew = (live.snapshot?.rosters.find((r) => r.shiftSlot === "SHIFT_2")?.members ?? []).map((m) => m.userId).filter(Boolean);
  const isSoloFullDayMode = props.shiftType === "AFTERNOON" && !morning?.hasMorning && !morningClose && (s1Crew.length === 0 || (s2Crew.length > 0 && s1Crew.every((id) => s2Crew.includes(id))));
  return (
    <fieldset disabled={crossLocked} className={crossLocked ? "min-w-0 space-y-3 border-0 p-0 [&_button:not([data-nav])]:hidden" : "min-w-0 space-y-3 border-0 p-0"}>
      {!readBack && desk?.status === "VERIFIED_BY_CO_WORKER" ? <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">บันทึกโดย: {desk.makerName} • ตรวจอนุมัติโดย: {desk.checkerName} ({desk.checkerMethod === "SAME_DEVICE_PIN" ? "PIN" : "เครื่องตัวเอง"})</p> : null}
      {!readBack && pending ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">⏳ รอคุณตรวจทานยืนยันยอดร่วมกับ {desk?.makerName}</p> : null}
      <MenuProposalBanner brand={props.brand} branch={props.branch} onChanged={() => { void listPosSlipCatalogAction(props.brand).then((loaded) => setCatalog(loaded.data)); }} />
      <button type="button" data-nav="1" className="rounded-md border px-3 py-2 text-sm" onClick={() => { setProposalPreset(null); setProposalOpen(true); }}>➕ ขอเพิ่มไซส์ / เมนูใหม่ / ปรับสูตร</button>
      {proposalOpen ? <StoreMenuProposalModal brand={props.brand} branch={props.branch} preset={proposalPreset} onClose={() => setProposalOpen(false)} onSaved={() => { void listPosSlipCatalogAction(props.brand).then((loaded) => setCatalog(loaded.data)); }} /> : null}
      {props.shiftType === "AFTERNOON" ? (
        isSoloFullDayMode && !forceShowHandover ? (
          <article className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-950"><p>👤 <strong>โหมดอยู่ร้านต่อเนื่องเต็มวัน</strong> — ไม่มีกะเช้าแยกส่งมอบเก๊ะ คีย์ยอดขายรวมทั้งวันใบเดียวได้เลย (ฐานเงินทอนตั้งต้น {float.toLocaleString()} ฿)</p><button type="button" className="text-xs font-semibold underline" onClick={() => setForceShowHandover(true)}>มีกะเช้าแยกคน? เปิดรับมอบเก๊ะ</button></article>
        ) : (
        <article className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">
          <p className="font-semibold">🤝 ตรวจสอบและกดรับยอดเงินสดในเก๊ะจากกะเช้า</p>
          <p>สถานะ {morningClose?.handoverStatus || "ยังไม่ส่ง"} · นับเองโดยไม่ดูยอดที่กะเช้าคีย์ไว้</p>
          {morningClose?.handoverStatus === "ACCEPTED_BY_AFTERNOON" && receiverName ? <p className="rounded-md bg-sky-50 px-2 py-1">👁️ บันทึกโซ่ความรับผิดชอบชัดเจน: ส่งยอดเช้าโดย {senderName} ➡️ ตรวจนับรับเก๊ะกะบ่ายโดย {receiverName} (ทีมกะบ่ายรับทราบร่วมกัน)</p> : null}
          <Money label="ยอดเงินสดรวมทั้งหมดในเก๊ะที่นับรับจริง (รวมเงินทอน 1,200 ฿)" value={handoverCount} onChange={setHandoverCount} />
          <button type="button" className="w-full rounded-md bg-emerald-700 px-3 py-2 text-sm text-white" onClick={() => { void acknowledgeMorningCashHandoverAction({ branchCode: props.branch, workDate: props.workDate, countedDrawerCash: number(handoverCount), photoUrl: "", note: "", brandLock: brandCode, actorSource: props.actorSource || "desktop" }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "รับยอดไม่สำเร็จ") : (toast.success("รับมอบเงินสดกะเช้าแล้ว"), void live.refresh())); }}>✅ ยืนยันตรวจนับและรับมอบเงินสดกะเช้า ด้วยบัญชีเครื่องนี้</button>
          <button type="button" className="w-full rounded-md border px-3 py-2 text-sm" onClick={() => setHandoverPinOpen(true)}>🔐 เลือกชื่อเพื่อนร่วมกะบ่าย แล้วกดรหัส PIN 6 หลักยืนยันรับเงินเก๊ะ</button>
          {handoverPinOpen ? (
            <div className="space-y-2">
              <select className="h-10 w-full rounded-md border px-2" value={handoverEmployeeId} onChange={(event) => { setHandoverEmployeeId(event.target.value); setHandoverPin(""); }}>
                <option value="">เลือกคู่กะบ่าย</option>
                {checkers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
              </select>
              <FnbPinInput value={handoverPin} onChange={setHandoverPin} placeholder="รหัส PIN 6 หลัก" />
              <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" onClick={() => { void acknowledgeMorningCashHandoverAction({ branchCode: props.branch, workDate: props.workDate, countedDrawerCash: number(handoverCount), photoUrl: "", note: "", brandLock: brandCode, actorSource: props.actorSource || "desktop", receiverEmployeeId: handoverEmployeeId, pin: handoverPin }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "รับยอดไม่สำเร็จ") : (toast.success("คู่กะบ่ายรับยอดเก๊ะแล้ว"), setHandoverPinOpen(false), void live.refresh())).finally(() => setHandoverPin("")); }}>ยืนยัน PIN ผู้รับเก๊ะ</button>
            </div>
          ) : null}
          <button type="button" className="w-full rounded-md border px-3 py-2 text-sm" onClick={() => { const reason = window.prompt("สาเหตุที่ตีกลับให้กะเช้าแก้", "") || ""; void returnMorningCashForFixAction({ branchCode: props.branch, workDate: props.workDate, reason, brandLock: props.brand }).then((saved) => saved.error || !saved.data.ok ? toast.error(saved.error || "ตีกลับไม่สำเร็จ") : (toast.success("ตีกลับให้กะเช้าแล้ว"), void live.refresh())); }}>↩️ ตีกลับให้กะเช้าแก้ไขยอดที่คีย์ผิด</button>
        </article>
        )
      ) : null}
      {props.shiftType === "AFTERNOON" && morning?.hasMorning && morning.verified === false ? <p className="rounded-md bg-orange-100 px-2 py-1 text-sm font-semibold text-orange-950">กะเช้ามียอดแล้วแต่ยังไม่ถูกยืนยัน — กรุณากดยืนยันกะเช้าให้เรียบร้อยก่อนส่งกะบ่าย</p> : null}
      {readBack && desk ? <ShiftReadCard desk={desk} shiftType={props.shiftType} /> : null}
      {readBack ? null : <MakerSelect branch={props.branch} shift={props.shiftType === "MORNING" ? "SHIFT_1" : "SHIFT_2"} value={makerId} onChange={setMakerId} />}
      {readBack ? null : <div className="grid gap-2">
        <section className="space-y-2 rounded-xl border bg-white p-3">
          <h3 className="font-semibold">📸 รูปสลิปประจำกะนี้ (สำหรับกดปุ่ม AI OCR อ่านยอดประจำกะ{props.shiftType === "MORNING" ? "เช้า" : "บ่าย"})</h3>
          {props.brand === "CHATORN" ? (
            <div className="rounded-xl border border-[#6B0F1A]/25 bg-[#FDF2F4] p-3 text-sm" onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }} onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
              const files = [...(event.dataTransfer.files ?? [])].filter((file) => /\.(xlsx|xls|csv)$/i.test(file.name)).slice(0, 4);
              if (files.length === 0 || importingExcel || !photoEditable) return;
              void importWongnaiExcel(files);
            }}>
              <p className="font-semibold text-[#6B0F1A]">📥 นำเข้าไฟล์ Excel/CSV จากเว็บ Wongnai POS (owner.foodstory.co)</p>
              <p className="mt-1 text-xs text-[#6B0F1A]/80">เลือกไฟล์ &quot;รายงานสรุปยอดขายรายวัน&quot; และ/หรือ &quot;ยอดขายตามสินค้า&quot; พร้อมกันได้ — เติมตัวเลขและจับคู่เมนูแม่นยำ 100% ในคลิกเดียว</p>
              <input className="mt-2 block w-full text-base" type="file" accept=".xlsx,.xls,.csv" multiple disabled={importingExcel || !photoEditable} onChange={(event) => {
                if (isFnbGhostReadOnlyClient()) { toast.info("👻 โหมดมนุษย์ล่องหน — ปิดการสแกน/เขียนทับข้อมูลจริง"); event.target.value = ""; return; }
                const files = [...(event.target.files ?? [])].slice(0, 4);
                event.target.value = "";
                if (files.length > 0) void importWongnaiExcel(files);
              }} />
              {wongnaiImportBanner ? (
                <div className="mt-2 space-y-2 rounded-lg border border-emerald-400 bg-emerald-50 p-3 text-xs text-emerald-950">
                  <p className="font-semibold">✅ ดึงข้อมูลเข้าแบบฟอร์มด้านล่างสำเร็จแล้ว: {wongnaiImportBanner.orderCount > 0 ? `${wongnaiImportBanner.orderCount.toLocaleString()} บิล · ` : ""}ยอดขายสุทธิ {wongnaiImportBanner.netSales.toLocaleString("th-TH", { minimumFractionDigits: 2 })} ฿ · สินค้า {wongnaiImportBanner.lineCount} เมนู (เครื่องดื่ม {wongnaiImportBanner.drinkQty} แก้ว{wongnaiImportBanner.addonQty > 0 ? ` + ท็อปปิ้ง/ถุง ${wongnaiImportBanner.addonQty} ชิ้น` : ""})</p>
                  {!wongnaiImportBanner.hasTenders ? <p className="text-amber-900">💡 ไฟล์สรุปรายวันของ Wongnai ไม่ได้แยกวิธีชำระเงินมาให้ — กรุณากรอกแยกช่องทางรับเงิน (เงินสด / QR / เดลิเวอรี) และยอดเงินสดในเก๊ะในส่วนที่ 1 ด้านล่าง (หรืออัปโหลดไฟล์ &quot;ยอดขายตามการชำระเงิน&quot; เพิ่ม)</p> : null}
                  <div className="flex flex-wrap gap-2">
                    <button type="button" data-nav="1" className="rounded-lg bg-white px-2.5 py-1.5 font-semibold text-emerald-950 ring-1 ring-emerald-300" onClick={() => moneySectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>[ ⬇️ เลื่อนไปส่วนที่ 1: ยอดเงิน ({wongnaiImportBanner.netSales.toLocaleString()} ฿) ]</button>
                    <button type="button" data-nav="1" className="rounded-lg bg-white px-2.5 py-1.5 font-semibold text-emerald-950 ring-1 ring-emerald-300" onClick={() => menuSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>[ ⬇️ เลื่อนไปส่วนที่ 2: ตารางเมนูที่จับคู่แล้ว ({wongnaiImportBanner.lineCount} รายการ) ]</button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
          {props.shiftType === "AFTERNOON" ? (
            <div className="space-y-1 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-950">
              <p className="font-semibold">📌 กติกาแนบสลิปปิดกะบ่าย (มาตรฐานป้องกันยอดรอยต่อกะตกหล่น)</p>
              <p>• ช่องสแกน AI OCR ด้านล่าง: ให้ใช้ใบ &quot;รายงานยอดขายสินค้า (ยอดสะสมทั้งวัน 00:00–ปิดร้าน)&quot; ทั้งใบสรุปเงินและใบรายการเมนู — ระบบจะหักลบยอดกะเช้าออกให้อัตโนมัติ</p>
              <p>• กรณีสลิปทั้งวันยาวหรือรูปตะแคง: หากรูปนอนตะแคงให้กดปุ่ม &quot;↻ หมุน 90°&quot; บนรูปให้ตั้งตรงก่อนสแกน และสามารถแบ่งถ่ายเรียงจากบนลงล่าง 2–3 รูปต่อเนื่องกันได้ (ให้เห็นเลขข้อ 1., 2., 3... ชัดเจน)</p>
              <p>• ใบสลิปตามช่วงเวลา (เฉพาะกะบ่าย): แนบคู่ไว้ในกรอบสีม่วงด้านล่าง เพื่อเก็บหลักฐานครบทั้ง 2 แบบควบคู่กัน</p>
            </div>
          ) : null}
          <PhotoAttachmentSlot label="รูปสลิป POS สรุปยอดเงินประจำกะนี้" branchCode={props.branch} multiple editable={photoEditable} shots={photos.pos} onChange={(shots) => setPhotos((current) => ({ ...current, pos: shots }))} />
          <button type="button" className="w-full rounded-md bg-slate-900 px-3 py-3 text-sm font-semibold text-white disabled:opacity-60" disabled={scanning !== ""} onClick={() => void scanMoney()}>{scanning === "money" ? `กำลังอ่านยอดเงิน... (${scanSeconds} วิ)` : "✨ สแกนอ่านยอดเงินประจำกะจากรูปสลิป (AI OCR)"}</button>
          {scanning === "money" ? <button type="button" className="text-xs underline" onClick={cancelScan}>✕ ยกเลิกการสแกน</button> : null}
          {slipWarn ? <p className="rounded-md bg-orange-100 px-2 py-2 text-sm font-semibold text-orange-950">⚠️ รูปนี้เป็นสลิปรวมทั้งวัน! กรุณาใช้สลิปเฉพาะช่วงกะ{props.shiftType === "MORNING" ? "เช้า" : "บ่าย"}ในช่องนี้ และนำสลิปรวมทั้งวันไปแนบในกรอบหลักฐาน Audit ด้านล่าง</p> : null}
          {slipDateWarn ? <p className="rounded-md bg-yellow-100 px-2 py-2 text-sm font-semibold text-yellow-950">{slipDateWarn}</p> : null}
          <PhotoAttachmentSlot label="รูปสลิป POS รายงานยอดขายสินค้าตามเมนูประจำกะนี้ (ถ่ายเรียงหลายรูปได้ถ้าสลิปยาว)" branchCode={props.branch} multiple editable={photoEditable} shots={photos.menu} onChange={(shots) => setPhotos((current) => ({ ...current, menu: shots }))} />
          <button type="button" className="w-full rounded-md bg-[#991B1B] px-3 py-3 text-sm font-semibold text-white disabled:opacity-60" disabled={scanning !== ""} onClick={() => void scanMenus()}>{scanning === "menu" ? `กำลังอ่านรายการเมนู... (${scanSeconds} วิ)` : "✨ สแกนอ่านรายการขายเมนูประจำกะจากรูปสลิป (AI OCR)"}</button>
          {scanning === "menu" ? <button type="button" className="text-xs underline" onClick={cancelScan}>✕ ยกเลิกการสแกน</button> : null}
          <PhotoAttachmentSlot label="รูปสรุป LINE MAN" branchCode={props.branch} multiple editable={photoEditable} shots={photos.lineman} onChange={(shots) => setPhotos((current) => ({ ...current, lineman: shots }))} />
          <PhotoAttachmentSlot label="รูปสรุป GrabFood" branchCode={props.branch} multiple editable={photoEditable} shots={photos.grab} onChange={(shots) => setPhotos((current) => ({ ...current, grab: shots }))} />
          {props.shiftType === "AFTERNOON" ? <PhotoAttachmentSlot label="รูปสลิปฝากเงิน 7-Eleven" branchCode={props.branch} multiple editable={photoEditable} shots={photos.seven} onChange={(shots) => setPhotos((current) => ({ ...current, seven: shots }))} /> : null}
        </section>
        {props.shiftType === "AFTERNOON" ? (
          <section className="space-y-2 rounded-xl border-2 border-indigo-400 bg-indigo-50 p-3">
            <h3 className="font-semibold text-indigo-950">🔒 หลักฐานสลิปยอดขายรวมทั้งวัน (00:00–ปิดร้าน) สำหรับผู้บริหาร & ทีม Audit สุ่มตรวจสอบ</h3>
            <p className="text-sm text-indigo-900">แนบรูปสลิปยอดรวมทั้งวันเก็บไว้เป็นหลักฐานตรวจสอบ (ไม่ต้องกดสแกน OCR ซ้ำ)</p>
            <PhotoAttachmentSlot label={scope === "FULL_DAY" || menuScope === "FULL_DAY" ? "📎 แนบคู่รูปสลิปตามช่วงเวลา (เฉพาะกะบ่าย) เพื่อเทียบเคียงตรวจสอบ" : "📎 แนบคู่รูปสลิปยอดรวมทั้งวัน (00:00–ปิดร้าน)"} branchCode={props.branch} multiple editable={photoEditable} shots={fullDayPos} onChange={setFullDayPos} />
            <PhotoAttachmentSlot label={scope === "FULL_DAY" || menuScope === "FULL_DAY" ? "📎 แนบคู่รูปสลิปตามช่วงเวลา (เฉพาะกะบ่าย) เพื่อเทียบเคียงตรวจสอบ" : "📎 แนบคู่รูปสลิปยอดรวมทั้งวัน (00:00–ปิดร้าน)"} branchCode={props.branch} multiple editable={photoEditable} shots={fullDayMenu} onChange={setFullDayMenu} />
          </section>
        ) : null}
        {(desk?.supplemental ?? []).map((item) => (
          <p key={`${item.url}-${item.addedAt}`} className="text-xs text-slate-600">แนบเพิ่มหลังอนุมัติ ({item.slot}) เหตุผล: {item.reason}</p>
        ))}
        {photoPending ? <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={() => { const reason = window.prompt("เหตุผลที่ดึงกลับมาแก้ไข (อย่างน้อย 4 ตัวอักษร)", "") || ""; if (reason.trim().length < 4) { toast.error("ระบุเหตุผลอย่างน้อย 4 ตัวอักษร"); return; } void withdrawShiftToDraftAction({ branchCode: props.branch, workDate: props.workDate, shiftType: props.shiftType, reason: reason.trim() }).then(async (saved) => { if (saved.error || !saved.data.ok) toast.error(saved.error || "ดึงกลับไม่สำเร็จ"); else { toast.success("ดึงกลับมาแก้ไขแล้ว"); takeDesk((await loadCurrentShiftDeskAction(props.branch, props.workDate, props.shiftType)).data); } }); }}>↩️ ดึงกลับมาแก้ไขรูปสลิป / ตัวเลข (ก่อนคู่กะอนุมัติ)</button> : null}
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
      </div>}
      {readBack ? null : <>
      <section ref={moneySectionRef} className="space-y-2 rounded-xl border bg-white p-3">
        <h3 className="font-semibold">🧾 ส่วนที่ 1: ยอดเงินตามใบสลิปสรุปยอดขาย (หน่วย: บาท)</h3>
        {props.shiftType === "AFTERNOON" ? (
          <div className="space-y-2">
            <button type="button" className={`w-full rounded-full px-4 py-2 text-left text-base font-semibold ${scope === "FULL_DAY" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setScope("FULL_DAY")}>📊 สลิปยอดรวมทั้งวัน 00:00–ปิดร้าน (หักยอดกะเช้าอัตโนมัติ)</button>
            <button type="button" className={`w-full rounded-full px-4 py-2 text-left text-base font-semibold ${scope === "SHIFT_ONLY" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setScope("SHIFT_ONLY")}>🌤️ สลิปเฉพาะช่วงกะบ่าย (ตั้งเวลาเริ่มพิมพ์หลังกะเช้า)</button>
            {scope === "FULL_DAY" && morning?.hasMorning ? <p className="text-sm text-sky-900">ยอดทั้งวัน − กะเช้า = ยอดสุทธิกะบ่าย (หักยอดสุทธิกะเช้า {morning.net.toLocaleString()} บาท และขายสดเช้า {baht(morning.cash)} อัตโนมัติ)</p> : null}
          </div>
        ) : null}
        <div className="grid gap-2 md:grid-cols-2">
          <Money label="จำนวนออเดอร์รวม (บิล)" value={money.orders} onChange={(value) => setMoney({ ...money, orders: value })} hint={fullDay ? `สุทธิ ${Math.max(0, number(money.orders) - (morning?.orderCount || 0))}` : ""} />
          <Money label="ยอดขายรวม (หักบิลยกเลิก / ก่อนส่วนลด)" value={money.gross} onChange={(value) => setMoney({ ...money, gross: value })} hint={fullDay ? `สุทธิ ${netOf(money.gross, morning?.gross || 0)}` : ""} />
          <Money label="ฟรีทั้งบิล" value={money.free} onChange={(value) => setMoney({ ...money, free: value })} />
          <Money label="ลดทันทีหน้าร้าน" value={money.instant} onChange={(value) => setMoney({ ...money, instant: value })} />
          <Money label="ส่วนลดออนไลน์ / โปรสมาชิก" value={money.online} onChange={(value) => setMoney({ ...money, online: value })} />
          <Money label="ส่วนต่างราคาเดลิเวอรี่" value={money.gap} onChange={(value) => setMoney({ ...money, gap: value })} />
          <Money label="ยอดขายสุทธิ (ยอดรวมที่รับจริงตามสลิป)" value={money.net} onChange={(value) => setMoney({ ...money, net: value })} hint={fullDay ? `สุทธิกะบ่าย ${netSales}` : ""} />
          {slipMismatch ? (
            <div className="space-y-2 rounded-md bg-orange-100 px-2 py-2 text-sm font-semibold text-orange-950 md:col-span-2">
              <p>⚠️ ยอดขายรวมหักส่วนลดได้ {expectedNetFromGross.toLocaleString()} ฿ ไม่ตรงกับช่องยอดขายสุทธิ ({number(money.net).toLocaleString()} ฿) — กรุณาใช้ตัวเลขจากใบสลิปใบเดียวกันทุกช่อง (ห้ามนำสลิปบ่ายมาปนกับสลิปรวมทั้งวัน)</p>
              {props.shiftType === "AFTERNOON" && scope !== "FULL_DAY" ? <button type="button" className="rounded-full bg-slate-900 px-3 py-2 text-sm text-white" onClick={() => setScope("FULL_DAY")}>📊 สลิปยอดรวมทั้งวัน</button> : null}
            </div>
          ) : null}
          <Money label="1. เงินสด POS (Cash)" value={money.cash} onChange={(value) => setMoney({ ...money, cash: value })} hint={channelHint(money.cash, morning?.cash || 0, cashNet)} />
          <Money label="2. เงินโอน (THAI QR)" value={money.qr} onChange={(value) => setMoney({ ...money, qr: value })} hint={channelHint(money.qr, morning?.qr || 0, qrNet)} />
          <Money label="3. LINEMAN (ยอดเต็มตามใบสลิป POS ก่อนหัก GP)" value={money.lineman} onChange={(value) => setMoney({ ...money, lineman: value })} hint={channelHint(money.lineman, morning?.lineman || 0, linemanNet)} />
          <Money label="4. GRABFOOD (ยอดเต็มตามใบสลิป POS ก่อนหัก GP)" value={money.grab} onChange={(value) => setMoney({ ...money, grab: value })} hint={channelHint(money.grab, morning?.grab || 0, grabNet)} />
          <Money label={props.brand === "CHATORN" ? "5. Web & App / ช่องทางออนไลน์อื่น" : "5. Web & App (App-LuckyCup / ออนไลน์)"} value={money.webapp} onChange={(value) => setMoney({ ...money, webapp: value })} hint={channelHint(money.webapp, morning?.webapp || 0, webappNet)} />
          <div>
            <Money label={props.shiftType === "AFTERNOON" ? `ยอดเงินสดรวมทั้งวันในเก๊ะที่นับได้จริงตอนปิดร้าน (รวมฐานกะเช้า ${drawerBaseline.toLocaleString()} ฿ + ขายสดบ่าย)` : "ยอดเงินสดรวมทั้งหมดที่นับได้จริงในเก๊ะ (รวมเงินทอน 1,200 ฿ แล้ว)"} value={drawer} onChange={(value) => { setDrawer(value); setConfirmHigh(false); }} />
            {props.shiftType === "AFTERNOON" && morningReady && money.cash.trim() !== "" ? <button type="button" className="mt-1 text-xs text-sky-800 underline" onClick={() => { setDrawer(String(expectedDrawer)); setConfirmHigh(false); }}>[ เติมตามยอดที่ควรมีในเก๊ะ {expectedDrawer.toLocaleString()} ฿ ]</button> : null}
          </div>
        </div>
      </section>
      {props.shiftType === "MORNING" ? (
        <article className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
          <p>เงินทอนตั้งต้น {float.toLocaleString()} ฿ + ขายสด POS (Cash) {cashNet.toLocaleString()} ฿ = ยอดเงินสดรวมที่ควรมีในเก๊ะ {expectedDrawer.toLocaleString()} ฿</p>
          {cashVariancePanel}
          {returned ? <p className="mt-1 rounded-md bg-orange-100 px-2 py-1">กะบ่ายตีกลับให้แก้ยอด: {morningClose?.handoverReturnReason || "ตรวจยอดในเก๊ะอีกครั้ง"}</p> : null}
          {confirmHigh ? <p className="mt-1 font-semibold">ยืนยันแล้วว่าไม่ได้บวกเงินทอนซ้ำ กดส่งอีกครั้ง</p> : null}
        </article>
      ) : (
        <article className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
          <p>1) เงินในเก๊ะรับต่อจากกะเช้า: {baht(drawerBaseline)} (เงินทอนตั้งต้น {baht(float)} + เงินขายสดกะเช้าค้างในเก๊ะ {baht(morningCashCarry)})</p>
          {scope === "FULL_DAY" ? <p>2) ขายสดเฉพาะกะบ่าย: {baht(cashNet)} (จากสลิปเงินสดรวมทั้งวัน {baht(number(money.cash))} − หักขายสดกะเช้า {baht(morning?.cash || 0)})</p> : <p>2) ขายสดเฉพาะกะบ่าย (ตามสลิปช่วงบ่าย): {baht(cashNet)}</p>}
          <p>3) ยอดเงินสดรวมทั้งวันที่ควรมีในเก๊ะตอนปิดร้าน (1 + 2): {baht(expectedDrawer)}</p>
          {slipModeDetector}
          {cashVariancePanel}
          <p>4) หักเก็บเงินทอนติดเก๊ะไว้พรุ่งนี้ {baht(float)} ➡️ ยอดเงินสดขายรวม (เช้า + บ่าย) ที่ต้องนำไปฝาก 7-Eleven รวบยอดเดียว = {baht(depositCash)}</p>
          <label className="flex gap-2"><input type="radio" checked={deposit === "SEVEN_ELEVEN_EOD"} onChange={() => setDeposit("SEVEN_ELEVEN_EOD")} />ฝาก 7-Eleven หลังปิดร้าน ค่าธรรมเนียม 15 ฿</label>
          <label className="flex gap-2"><input type="radio" checked={deposit === "BANK_DIRECT"} onChange={() => setDeposit("BANK_DIRECT")} />ฝากธนาคาร</label>
          <label className="flex gap-2"><input type="radio" checked={deposit === "SAFE_OVERNIGHT"} onChange={() => setDeposit("SAFE_OVERNIGHT")} />เก็บตู้เซฟ</label>
        </article>
      )}
      <div ref={balanceBannerRef}>
        {netBlank ? <p className="rounded-md bg-amber-100 px-2 py-1 text-sm text-amber-950">⚠️ กรุณากรอกช่อง &apos;ยอดขายสุทธิ (ยอดรวมที่รับจริง)&apos; ด้านบนให้ครบ (ขณะนี้รวม 5 ช่องทางได้ {tenders.toLocaleString()} บาท)</p> : <p className={`rounded-md px-2 py-1 text-sm ${balanced ? "bg-emerald-50 text-emerald-900" : "bg-red-50 font-semibold text-red-800"}`}>รวม 5 ช่องทางรับเงิน {tenders.toLocaleString()} {balanced ? "เท่ากับยอดขายสุทธิ" : `ไม่เท่ากับยอดขายสุทธิ ${netSales.toLocaleString()}`}</p>}
      </div>
      {channelSatang ? <p className="rounded-md bg-red-50 px-2 py-1 text-sm font-semibold text-red-800">💡 ตรวจพบเศษสตางค์ในช่อง GrabFood/LineMan — กรุณากรอกยอดขายเต็มตามใบสลิปเครื่อง POS (ก่อนหัก GP) ห้ามนำยอดโอนสุทธิจากแอปเดลิเวอรีมากรอกในช่องนี้</p> : null}
      <section ref={menuSectionRef} className="space-y-2">
        <h3 className="font-semibold">🍹 ส่วนที่ 2: รายการเมนูและสินค้าขายตามสลิป</h3>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={`rounded-full px-3 py-2 text-sm font-semibold ${reviewMode === "slip" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setReviewMode("slip")}>🧾 โหมดตรวจตามใบสลิป OCR</button>
          <button type="button" className={`rounded-full px-3 py-2 text-sm font-semibold ${reviewMode === "catalog" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setReviewMode("catalog")}>📑 โหมดเลือกจากหมวดหมู่ทั้งหมด</button>
        </div>
        {props.shiftType === "AFTERNOON" && morning?.hasMorning ? (
          <>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={`rounded-full px-3 py-2 text-sm font-semibold ${menuScope === "FULL_DAY" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setMenuScope("FULL_DAY")}>📊 สลิปเมนูรวมทั้งวัน (หักจำนวนแก้วกะเช้า {morning.morningMenuTotalQty || 0} ชิ้นอัตโนมัติ)</button>
              <button type="button" className={`rounded-full px-3 py-2 text-sm font-semibold ${menuScope === "SHIFT_ONLY" ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setMenuScope("SHIFT_ONLY")}>🌤️ สลิปเมนูเฉพาะช่วงกะบ่าย (ไม่หักกะเช้า)</button>
            </div>
            {menuScopeMismatch ? (
              <button type="button" className="w-full rounded-md bg-amber-100 px-3 py-2 text-left text-sm font-semibold text-amber-950" onClick={() => setMenuScope(menuScope === "FULL_DAY" ? "SHIFT_ONLY" : "FULL_DAY")}>
                {menuScope === "FULL_DAY" ? "ยอดบนสลิปเมนูใกล้เคียงยอดเฉพาะกะบ่าย — กดเพื่อสลับเป็นสลิปเฉพาะช่วงกะบ่าย" : "ยอดบนสลิปเมนูใกล้เคียงยอดรวมทั้งวัน — กดเพื่อสลับเป็นสลิปรวมทั้งวันและหักแก้วกะเช้า"}
              </button>
            ) : null}
          </>
        ) : null}
        <Money label="จำนวนสินค้ารวม (แก้ว/ชิ้น)" value={money.footer} onChange={(value) => setMoney({ ...money, footer: value })} />
        <p className="text-sm text-slate-700">จำนวนท็อปปิ้งรวมท้ายสลิป {toppingQty || ocrLines.filter((line) => line.isToppingAddon).reduce((sum, line) => sum + line.qtySold, 0)} ชิ้น</p>
        {reviewMode === "slip" ? <SlipReview brand={props.brand} branch={props.branch} lines={ocrLines} subtotals={subtotals} catalog={catalog} footerQty={number(money.footer)} toppingQty={toppingQty} checksumOverride={checksumOverride} checksumOverrideReason={checksumOverrideReason} onFooterQtyChange={(val) => setMoney((cur) => ({ ...cur, footer: val }))} onChecksumOverrideChange={setChecksumOverride} onChecksumOverrideReasonChange={setChecksumOverrideReason} onSwitchToCatalog={() => setReviewMode("catalog")} morningMenus={props.shiftType === "AFTERNOON" && menuScope === "FULL_DAY" ? (morning?.morningMenus ?? []) : []} onChange={setOcrLines} /> : null}
        {reviewMode === "catalog" ? <>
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
                <span><strong>{row.shortCode}</strong> {row.label}{row.isBomPending ? <em className="ml-1 text-xs text-amber-800">⏳ รออนุมัติสูตรโดย {row.approverName || "ผู้จัดการสาขา"}</em> : null}{(row.isBomPending || row.retailPrice === 0) && row.bindMenuId ? <button type="button" className="ml-2 rounded-full bg-amber-500 px-2 py-1 text-xs font-semibold text-white" onClick={() => { setProposalPreset({ mode: "EDIT_BOM", sourceMenuId: row.bindMenuId || "" }); setProposalOpen(true); }}>📝 กดใส่สูตร & ราคาตามสลิป</button> : null}<button type="button" className="ml-2 rounded-full bg-red-100 px-2 py-1 text-xs font-semibold text-red-800" onClick={() => { setProposalPreset({ mode: "REMOVE_NONEXISTENT", sourceMenuId: row.bindMenuId || row.menuIdR || row.menuIdL || "", itemId: row.itemId || "", name: row.label }); setProposalOpen(true); }}>🚫 แจ้งยกเลิก</button></span>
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
      </> : null}
      </section>
      <div className="grid gap-2 md:grid-cols-[1fr_auto]">
        <input className="h-10 rounded-md border px-2 text-sm" placeholder="ชื่อบนสลิปที่ยังจับคู่ไม่ได้" value={aliasText} onChange={(event) => setAliasText(event.target.value)} />
        <button type="button" className="rounded-md border px-3 text-sm" onClick={() => { if (!aliasText.trim()) return; void queueUnmappedMenuAction({ brand: props.brand, branchCode: props.branch, workDate: props.workDate, label: aliasText, categoryCode: catalog.categories[0]?.code || "OTHER", qty: 0 }).then((saved) => saved.error ? toast.error(saved.error) : toast.success("ส่งเข้าคิวให้ผู้บริหารผูกสูตรแล้ว")); }}>+ แจ้งเมนูใหม่บนสลิป</button>
      </div>
      <ShiftIncidentBlock branch={props.branch} workDate={props.workDate} brand={brandCode} actorSource={props.actorSource === "liff" ? "liff" : "desktop"} staffName={props.staffName} shiftType={props.shiftType} confirmed={noWaste} onConfirmed={setNoWaste} />
      {!readBack && isLateBackfill ? (
        <div className="rounded-xl border-2 border-orange-400 bg-orange-50 p-3 text-sm text-orange-950 space-y-2">
          <p className="font-bold">⏰ บันทึกปิดยอดกะย้อนหลังของวันที่ {props.workDate} (ระบบจะส่งแจ้งเตือนให้พี่มะเส็งกดรับทราบ)</p>
          <label className="block text-xs font-semibold">หมวดสาเหตุที่ส่งข้อมูลล่าช้า *
            <select className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={lateCategory} onChange={(event) => setLateCategory(event.target.value)}>
              <option value="FORGOT_BEFORE_LEAVING">ลืมกดส่งข้อมูลในระบบก่อนออกจากร้าน</option>
              <option value="CLOSING_RUSH_OR_OVERTIME">ติดเคลียร์ร้านดึก / ลูกค้าแน่นช่วงปิดร้าน</option>
              <option value="POS_OR_NETWORK_ISSUE">อินเทอร์เน็ตหรือใบสลิป POS ขัดข้องตอนปิดร้าน</option>
              <option value="HANDOVER_WAIT">รอตรวจสอบบิลหรือยอดเงินสดร่วมกับคู่กะ</option>
              <option value="OTHER">สาเหตุอื่นๆ</option>
            </select>
          </label>
          <label className="block text-xs font-semibold">ชี้แจงรายละเอียดเหตุผลต่อผู้บริหาร (อย่างน้อย 6 ตัวอักษร) *
            <input className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={lateReason} onChange={(event) => setLateReason(event.target.value)} />
          </label>
        </div>
      ) : null}
      <div className="space-y-3 rounded-xl border border-slate-300 bg-slate-50 p-3">
        <p className="text-sm font-semibold">🔐 ยืนยันความถูกต้องรายการขายและยอดเงินตามสลิป (รหัส PIN 6 หลัก)</p>
        <div className="space-y-2 rounded-lg border border-emerald-200 bg-white p-3">
          <p className="text-sm font-semibold text-emerald-900">1) ตรวจทานร่วมกับคู่กะ (อนุมัติและตัดสต็อกทันที)</p>
          <select className="h-10 w-full rounded-md border px-2" value={checkerId} onChange={(event) => { setCheckerId(event.target.value); setPin(""); }}>
            <option value="">เลือกชื่อคู่กะผู้ตรวจทาน</option>
            {checkers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
          <FnbPinInput value={pin} onChange={setPin} placeholder="รหัส PIN 6 หลักของคู่กะ" />
          <button type="button" className="w-full rounded-md bg-emerald-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60" disabled={busy} onClick={() => void submit("PENDING_CO_WORKER", "PAIR")}>{busy ? "กำลังบันทึก..." : "✅ ยืนยันด้วย PIN คู่กะ & บันทึกตัดสต็อกทันที"}</button>
        </div>
        <div className="space-y-2 rounded-lg border bg-white p-3">
          <p className="text-sm font-semibold">2) ยืนยันด้วย PIN ผู้คีย์เอง (กรณีเข้ากะคนเดียว หรือส่งรอคู่กะกดอนุมัติเครื่องตัวเอง)</p>
          <FnbPinInput value={makerPin} onChange={setMakerPin} placeholder="รหัส PIN 6 หลักของผู้คีย์" />
          <button type="button" className="w-full rounded-md bg-[#DC2626] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busy} onClick={() => void submit("PENDING_CO_WORKER")}>{busy ? "กำลังบันทึก..." : returned ? "📨 ส่งยอดที่แก้ไขแล้วให้กะบ่ายยืนยันรับอีกครั้ง" : "📨 บันทึกข้อมูล & ส่งให้คู่กะตรวจทาน"}</button>
          <button type="button" className="w-full rounded-md border px-3 py-2 text-sm" disabled={busy} onClick={() => void submit("PENDING_MANAGER_SOLO")}>ยืนยันส่งกะกรณีปฏิบัติงานคนเดียว (ส่งให้หัวหน้าสาขา/ฝ่ายบัญชีตรวจรูปอนุมัติ)</button>
        </div>
      </div>
      </>}
      {readBack && photoPending ? <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={() => { const reason = window.prompt("เหตุผลที่ดึงกลับมาแก้ไข (อย่างน้อย 4 ตัวอักษร)", "") || ""; if (reason.trim().length < 4) { toast.error("ระบุเหตุผลอย่างน้อย 4 ตัวอักษร"); return; } void withdrawShiftToDraftAction({ branchCode: props.branch, workDate: props.workDate, shiftType: props.shiftType, reason: reason.trim() }).then(async (saved) => { if (saved.error || !saved.data.ok) toast.error(saved.error || "ดึงกลับไม่สำเร็จ"); else { toast.success("ดึงกลับมาแก้ไขแล้ว"); takeDesk((await loadCurrentShiftDeskAction(props.branch, props.workDate, props.shiftType)).data); } }); }}>↩️ ดึงกลับมาแก้ไขรูปสลิป / ตัวเลข (ก่อนคู่กะอนุมัติ)</button> : null}
      {readBack && photoVerified ? (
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
      {photoPending ? (
        <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3">
          <button type="button" className="w-full rounded-md bg-emerald-700 px-3 py-2 text-sm text-white" onClick={() => { void verifyShiftBySessionAction({ branchCode: props.branch, workDate: props.workDate, shiftType: props.shiftType }).then(async (saved) => { if (saved.error || !saved.data.ok) toast.error(saved.error || "ยืนยันไม่สำเร็จ"); else { toast.success("ตรวจทานอนุมัติแล้ว"); setDesk((await loadCurrentShiftDeskAction(props.branch, props.workDate, props.shiftType)).data); } }); }}>✅ ตรวจทานตรงตามสลิป — ยืนยันอนุมัติ</button>
          <button type="button" className="w-full rounded-md border px-3 py-2 text-sm" onClick={() => { void returnShiftForEditAction({ branchCode: props.branch, workDate: props.workDate, shiftType: props.shiftType, note: "ส่งกลับให้แก้" }).then((saved) => saved.error ? toast.error(saved.error) : toast.success("ส่งกลับให้แก้แล้ว")); }}>✏️ แก้ไข / ส่งกลับให้แก้</button>
          <button type="button" className="text-sm underline" onClick={() => setPinOpen(true)}>🔐 ให้คู่กะตรวจทานและกดรหัส PIN 6 หลักยืนยันบนเครื่องนี้</button>
          {pinOpen ? (
            <div className="space-y-2">
              <select className="h-10 w-full rounded-md border px-2" value={checkerId} onChange={(event) => { setCheckerId(event.target.value); setPin(""); }}>
                <option value="">เลือกคู่กะผู้ตรวจทาน</option>
                {checkers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
              </select>
              <FnbPinInput value={pin} onChange={setPin} placeholder="รหัส PIN 6 หลัก" />
              <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" onClick={() => { void verifyShiftByPinAction({ branchCode: props.branch, workDate: props.workDate, shiftType: props.shiftType, checkerEmployeeId: checkerId, pin }).then(async (saved) => { if (saved.error || !saved.data.ok) toast.error(saved.error || "PIN ไม่ผ่าน"); else { toast.success("ยืนยันด้วย PIN แล้ว"); setPinOpen(false); setDesk((await loadCurrentShiftDeskAction(props.branch, props.workDate, props.shiftType)).data); } }).finally(() => setPin("")); }}>ยืนยัน PIN</button>
            </div>
          ) : null}
        </div>
      ) : null}
    </fieldset>
  );
}

function ShiftReadCard(props: { desk: NonNullable<Awaited<ReturnType<typeof loadCurrentShiftDeskAction>>["data"]>; shiftType: "MORNING" | "AFTERNOON" }) {
  const [zoom, setZoom] = useState("");
  const summary = props.desk.submittedSummary;
  const money = (value: number) => `${value.toLocaleString()} ฿`;
  const shots = [
    ...props.desk.photos.pos.map((shot) => ({ ...shot, label: "สลิป POS" })),
    ...props.desk.photos.menu.map((shot) => ({ ...shot, label: "สลิปเมนู" })),
    ...props.desk.photos.lineman.map((shot) => ({ ...shot, label: "LINE MAN" })),
    ...props.desk.photos.grab.map((shot) => ({ ...shot, label: "GrabFood" })),
    ...props.desk.photos.seven.map((shot) => ({ ...shot, label: "สลิป 7-Eleven" })),
    ...props.desk.fullDayPhotos.pos.map((shot) => ({ ...shot, label: "สลิปยอดเงินรวมทั้งวัน" })),
    ...props.desk.fullDayPhotos.menu.map((shot) => ({ ...shot, label: "สลิปรายเมนูรวมทั้งวัน" })),
  ];
  const groups = new Map<string, { rawMenuName: string; cupSize: string; qtySold: number }[]>();
  for (const row of summary?.menus ?? []) groups.set(row.posCategoryName, [...(groups.get(row.posCategoryName) ?? []), row]);
  const verified = props.desk.status === "VERIFIED_BY_CO_WORKER";
  const variance = summary ? summary.actualDrawer - summary.expectedDrawer : 0;
  function channel(label: string, net: number, raw: number | undefined) {
    const fullDay = summary?.periodScope === "FULL_DAY" && props.shiftType === "AFTERNOON" && raw != null;
    return (
      <div className="flex items-start justify-between gap-2 border-b border-emerald-100 py-1">
        <span>{label}</span>
        <span className="text-right">
          <strong>{money(net)}</strong>
          {fullDay ? <span className="block text-xs text-sky-800">สลิปทั้งวัน {money(raw)} − กะเช้า {money(Math.max(0, raw - net))}</span> : null}
        </span>
      </div>
    );
  }
  return (
    <article className="space-y-3 rounded-xl border border-emerald-200 bg-white p-3 text-sm">
      <h3 className="text-base font-bold">🧾 ใบสรุปข้อมูลปิดกะที่บันทึกเข้าระบบแล้ว (สำหรับตรวจสอบความถูกต้องร่วมกัน)</h3>
      {props.desk.isLateBackfill ? <p className={`rounded-md px-2 py-2 text-sm font-semibold ${props.desk.lateExecAckStatus === "EXEC_ACKNOWLEDGED" ? "bg-emerald-100 text-emerald-950" : "bg-orange-100 text-orange-950"}`}>{props.desk.lateExecAckStatus === "EXEC_ACKNOWLEDGED" ? "🟢 ส่งข้อมูลย้อนหลัง · พี่มะเส็งรับทราบแล้ว" : `🟠 ส่งข้อมูลย้อนหลัง (ล่าช้า ${props.desk.lateBackfillHours} ชม.) · รอพี่มะเส็งกดรับทราบ`}</p> : null}
      <p className={`rounded-md px-2 py-2 font-semibold ${verified ? "bg-emerald-100 text-emerald-950" : "bg-amber-100 text-amber-950"}`}>{verified ? "✅ คู่กะตรวจอนุมัติเรียบร้อยแล้ว" : "⏳ รอคู่กะตรวจทานยืนยันยอด"}</p>
      <p>ผู้บันทึก {props.desk.makerName}{summary?.makerSubmittedAt ? ` · ${new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" }).format(new Date(summary.makerSubmittedAt))} น.` : ""}{verified ? ` · ผู้ตรวจ ${props.desk.checkerName}` : ""}</p>
      {summary ? (
        <>
          <div>
            <p className="font-semibold">ยอดขายและ 5 ช่องทางรับเงิน{summary.periodScope === "FULL_DAY" ? " · สลิปรวมทั้งวัน" : ""}</p>
            <p>ออเดอร์ {summary.orderCount.toLocaleString()} · ขายรวม {money(summary.grossSales)} · ส่วนลด {money(summary.discountTotal)} · สุทธิ {money(summary.netSales)}</p>
            {channel("1. เงินสด POS", summary.cashPos, summary.raw?.cashPos)}
            {channel("2. เงินโอน QR", summary.qr, summary.raw?.qr)}
            {channel("3. LINEMAN", summary.lineman, summary.raw?.lineman)}
            {channel("4. GRABFOOD", summary.grab, summary.raw?.grab)}
            {channel("5. Web & App", summary.webapp, summary.raw?.webapp)}
          </div>
          <div className="space-y-1 rounded-lg bg-amber-50 p-3">
            <p className="font-semibold">เงินสดจริงในเก๊ะ</p>
            <p>ฐานในเก๊ะ {money(summary.drawerBaseline)} · ควรมี {money(summary.expectedDrawer)} · นับจริง {money(summary.actualDrawer)}</p>
            <p>{Math.abs(variance) < 0.5 ? "ส่วนต่าง 0.00 ฿" : `ส่วนต่าง ${money(variance)}`}{summary.cashVarianceReason ? ` · สาเหตุ ${summary.cashVarianceReason}` : ""}</p>
            {props.shiftType === "AFTERNOON" ? <p>ยอดเงินสดรวบฝาก 7-Eleven {money(summary.eodDeposit)} · ค่าธรรมเนียม {money(summary.sevenFee)}</p> : null}
          </div>
        </>
      ) : <p>ยอดขายสุทธิ {money(props.desk.net)}</p>}
      <div className="flex flex-wrap gap-2">
        {shots.map((shot) => (
          <button key={`${shot.label}-${shot.url}`} type="button" data-nav="1" className="text-left" onClick={() => setZoom(shot.previewUrl || shot.url)}>
            <img src={shot.previewUrl || shot.url} alt={shot.label} loading="lazy" decoding="async" className="h-20 w-20 rounded-lg object-cover" />
            <span className="block text-[10px]">{shot.label}</span>
          </button>
        ))}
      </div>
      <div className="rounded-lg border p-2">
        <p className="font-semibold">🍹 รายการเมนูและสินค้าที่บันทึกขายในกะนี้ (รวม {props.desk.keyed} ชิ้น / ท้ายสลิป {props.desk.footer} ชิ้น)</p>
        {[...groups.entries()].map(([name, rows]) => (
          <div key={name} className="mt-2">
            <p className="font-medium">{name}</p>
            {rows.map((row) => <p key={`${name}-${row.rawMenuName}-${row.cupSize}`}>{row.rawMenuName} {row.cupSize} · {row.qtySold}</p>)}
          </div>
        ))}
      </div>
      {zoom ? <PhotoLightbox src={zoom} label="รูปสลิป" onClose={() => setZoom("")} /> : null}
    </article>
  );
}

function previewMenuNets(lines: FnbPosMenuSlipLine[], morningMenus: { menuId: string | null; itemId: string | null; linkedItemId: string | null; rawMenuName: string; cupSize: string; qtySold: number }[]) {
  const pool = morningMenus.map((row) => ({ ...row, left: row.qtySold }));
  const nameKey = (value: string) => value.toLowerCase().replace(/\s+/g, "");
  const idOf = (value: string | null | undefined) => (value || "").trim();
  return lines.map((line) => {
    let indexes: number[] = [];
    if (idOf(line.menuId)) indexes = pool.flatMap((item, index) => idOf(item.menuId) === idOf(line.menuId) && item.left > 0 ? [index] : []);
    else if (idOf(line.itemId) || idOf(line.linkedItemId)) {
      const wanted = [idOf(line.itemId), idOf(line.linkedItemId)].filter(Boolean);
      indexes = pool.flatMap((item, index) => item.left > 0 && wanted.some((id) => [idOf(item.itemId), idOf(item.linkedItemId)].filter(Boolean).includes(id)) ? [index] : []);
    } else {
      const name = nameKey(line.rawMenuName);
      const size = (line.cupSize || "").trim().toUpperCase();
      indexes = pool.flatMap((item, index) => item.left > 0 && nameKey(item.rawMenuName) === name && (item.cupSize || "").trim().toUpperCase() === size ? [index] : []);
    }
    let need = line.qtySold;
    let taken = 0;
    for (const index of indexes) {
      if (need <= 0) break;
      const bite = Math.min(need, pool[index].left);
      pool[index].left -= bite;
      taken += bite;
      need -= bite;
    }
    return { full: line.qtySold, taken, net: Math.max(0, line.qtySold - taken) };
  });
}

function SlipReview(props: { brand: string; branch: string; lines: FnbPosMenuSlipLine[]; subtotals: FnbPosCategorySubtotal[]; catalog: Catalog; footerQty: number; toppingQty?: number; checksumOverride?: boolean; checksumOverrideReason?: string; onFooterQtyChange?: (val: string) => void; onChecksumOverrideChange?: (value: boolean) => void; onChecksumOverrideReasonChange?: (value: string) => void; onSwitchToCatalog?: () => void; morningMenus?: { menuId: string | null; itemId: string | null; linkedItemId: string | null; rawMenuName: string; cupSize: string; qtySold: number; salesAmount: number }[]; onChange: Dispatch<SetStateAction<FnbPosMenuSlipLine[]>> }) {
  const [addKey, setAddKey] = useState("");
  const [addSize, setAddSize] = useState("R");
  const [addQty, setAddQty] = useState("1");
  const [addAmount, setAddAmount] = useState("");
  const groups = new Map<string, FnbPosMenuSlipLine[]>();
  for (const line of [...props.lines].sort((left, right) => (left.lineNo || 0) - (right.lineNo || 0))) {
    const name = line.posCategoryName || "ไม่ระบุหมวด";
    groups.set(name, [...(groups.get(name) || []), line]);
  }
  function patch(lineNo: number | undefined, name: string, next: Partial<FnbPosMenuSlipLine>) {
    props.onChange((current) => current.map((line) => line.lineNo === lineNo && line.rawMenuName === name ? { ...line, ...next } : line));
  }
  function choose(line: FnbPosMenuSlipLine, rawValue: string) {
    const [rowKey, pickedSize] = rawValue.split("|");
    const row = props.catalog.rows.find((item) => item.key === rowKey);
    if (!row || !pickedSize) return;
    const menuId = pickedSize === "L" ? (row.menuIdL || row.menuIdR || row.bindMenuId || null) : (row.menuIdR || row.menuIdL || row.bindMenuId || null);
    const next = { menuId, itemId: row.itemId, linkedItemId: row.itemId, matchedCode: row.shortCode, matchedName: row.label, matchedSize: pickedSize, matchedCategoryCode: row.categoryCode, matchTier: "ALIAS" as const, isNewMenu: false };
    props.onChange((current) => current.map((item) => {
      const sameLine = item.lineNo === line.lineNo && item.rawMenuName === line.rawMenuName && item.cupSize === line.cupSize;
      const sameOpen = item.rawMenuName === line.rawMenuName && item.cupSize === line.cupSize && (item.matchTier === "UNMAPPED" || item.matchTier === "FUZZY");
      return sameLine || sameOpen ? { ...item, ...next } : item;
    }));
    void rememberPosSlipAliasAction({ brand: props.brand, branchCode: props.branch, slipRawText: line.rawMenuName, cupSize: pickedSize, posCatCode: row.categoryCode, menuId: menuId || undefined, itemId: row.itemId || undefined, unitPrice: line.qtySold > 0 ? line.salesAmount / line.qtySold : undefined }).then((saved) => {
      if (saved.error || !saved.data.ok) toast.error(saved.error || "จำชื่อสลิปไม่สำเร็จ");
      else toast.success("จำชื่อสลิปแล้ว");
    });
  }
  async function create(line: FnbPosMenuSlipLine) {
    const created = await quickCreateMenuFromSlipLineAction({ brand: props.brand, branchCode: props.branch, rawMenuName: line.rawMenuName, cupSize: line.cupSize, posCategoryName: line.posCategoryName, qtySold: line.qtySold, salesAmount: line.salesAmount });
    if (created.error || !created.data.menuId) { toast.error(created.error || "สร้างเมนูไม่สำเร็จ"); return; }
    patch(line.lineNo, line.rawMenuName, { menuId: created.data.menuId, matchedCode: created.data.menuCode, matchedName: created.data.menuName, matchTier: "EXACT", isNewMenu: true });
    toast.success("สร้างเมนูใหม่และจำชื่อสลิปแล้ว");
  }
  const menuChoices = useMemo(() => props.catalog.categories.map((category) => ({
    ...category,
    options: props.catalog.rows.filter((row) => row.categoryCode === category.code).sort((left, right) => left.label.localeCompare(right.label, "th")),
  })), [props.catalog]);
  if (props.lines.length === 0) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-slate-600">ยังไม่มีรายการจากสลิป กดปุ่มสแกนรายการขายเมนูด้านบน หรือเพิ่มเมนูที่ตกหล่นด้านล่าง</p>
        <div className="space-y-2 rounded-xl border bg-white p-3">
          <p className="text-sm font-semibold">➕ เพิ่มรายการเมนูที่ตกหล่นจากสลิป</p>
          <select className="h-10 w-full rounded-md border px-2" value={addKey ? `${addKey}|${addSize}` : ""} onChange={(event) => {
            const [rowKey, size] = event.target.value.split("|");
            setAddKey(rowKey || "");
            setAddSize(size || "R");
          }}>
            <option value="">เลือกเมนูและไซส์</option>
            {menuChoices.map((category) => (
              <optgroup key={category.code} label={category.header || category.name}>
                {category.options.map((row) => (
                  row.menuIdR && row.menuIdL ? (
                    [
                      <option key={`${row.key}|R`} value={`${row.key}|R`}>{row.shortCode} · {row.label} (ไซส์ R)</option>,
                      <option key={`${row.key}|L`} value={`${row.key}|L`}>{row.shortCode} · {row.label} (ไซส์ L)</option>,
                    ]
                  ) : <option key={`${row.key}|${row.isSizedDrink ? (row.sizeLabel || "R") : "SINGLE"}`} value={`${row.key}|${row.isSizedDrink ? (row.sizeLabel || "R") : "SINGLE"}`}>{row.shortCode} · {row.label} ({row.isSizedDrink ? (row.sizeLabel || "R") : "ชิ้น"})</option>
                ))}
              </optgroup>
            ))}
          </select>
          <div className="flex flex-wrap gap-2">
            <label className="text-xs">จำนวนชิ้น <input className="mt-1 h-10 w-20 rounded-md border px-2 text-base" type="number" min={0} value={addQty} onChange={(event) => setAddQty(event.target.value)} /></label>
            <label className="text-xs">ยอดเงิน (฿) <input className="mt-1 h-10 w-24 rounded-md border px-2 text-base" type="number" min={0} step="0.01" value={addAmount} onChange={(event) => setAddAmount(event.target.value)} /></label>
            <button type="button" className="self-end rounded-md bg-slate-900 px-3 py-2 text-sm font-semibold text-white" onClick={() => {
              const row = props.catalog.rows.find((item) => item.key === addKey);
              const qtySold = Math.max(0, Number(addQty) || 0);
              if (!row || qtySold <= 0) { toast.error("เลือกเมนูและกรอกจำนวนชิ้นก่อนเพิ่มลงตาราง"); return; }
              const menuId = addSize === "L" ? (row.menuIdL || row.menuIdR || row.bindMenuId || null) : (row.menuIdR || row.menuIdL || row.bindMenuId || null);
              props.onChange((current) => [...current, {
                lineNo: 1,
                rawMenuName: row.label,
                cupSize: addSize,
                qtySold,
                salesAmount: Math.max(0, Number(addAmount) || Math.round(row.retailPrice * qtySold * 100) / 100),
                posCategoryName: props.catalog.categories.find((category) => category.code === row.categoryCode)?.name || "ไม่ระบุหมวด",
                menuId,
                itemId: row.itemId,
                linkedItemId: row.itemId,
                matchedCode: row.shortCode,
                matchedName: row.label,
                matchedSize: addSize,
                matchedCategoryCode: row.categoryCode,
                matchTier: "ALIAS",
                isNewMenu: false,
              }]);
              setAddKey("");
              setAddQty("1");
              setAddAmount("");
            }}>เพิ่มลงตาราง</button>
          </div>
        </div>
      </div>
    );
  }
  const matchedCount = props.lines.filter((line) => line.matchTier === "EXACT" || line.matchTier === "ALIAS").length;
  const allQty = sumAllQty(props.lines);
  const nonToppingQty = sumNonToppingQty(props.lines);
  const qtyMatched = isSlipQtyMatched(props.lines, props.footerQty, props.toppingQty || 0);
  const shownQty = allQty === props.footerQty ? allQty : (nonToppingQty === props.footerQty ? nonToppingQty : allQty);
  const toppingNote = allQty !== nonToppingQty ? ` (เครื่องดื่ม/ขนม ${nonToppingQty} + ท็อปปิ้ง ${allQty - nonToppingQty})` : "";
  const morningMenus = props.morningMenus ?? [];
  const nets = morningMenus.length > 0 ? previewMenuNets(props.lines, morningMenus) : [];
  const fullPieces = nets.reduce((sum, row) => sum + row.full, 0);
  const morningPieces = nets.reduce((sum, row) => sum + row.taken, 0);
  const netPieces = nets.reduce((sum, row) => sum + row.net, 0);
  return (
    <div className="space-y-3">
      {[...groups.entries()].map(([name, rows]) => {
        const scanned = rows.reduce((sum, line) => sum + line.qtySold, 0);
        const reported = props.subtotals.find((row) => row.categoryName === name)?.reportedQty;
        return (
          <section key={name} className="rounded-xl border bg-white">
            <p className={`px-3 py-2 text-sm font-semibold ${reported != null && scanned !== reported ? "bg-red-100 text-red-900" : "bg-slate-50"}`}>ยอดรวมหมวด {name}: สแกนได้ {scanned}{reported != null ? ` / สลิปพิมพ์ ${reported} ชิ้น` : " ชิ้น"}</p>
            {rows.map((line) => {
              const sure = line.matchTier === "EXACT" || line.matchTier === "ALIAS";
              const net = nets[props.lines.indexOf(line)];
              const ordered = [...menuChoices].sort((left, right) => {
                const hit = (category: { name: string; header: string }) => name && (`${category.name} ${category.header}`.includes(name) || name.includes(category.name));
                return Number(hit(right)) - Number(hit(left));
              });
              return (
                <div key={`${line.lineNo}-${line.rawMenuName}-${line.cupSize}`} data-slip-unmapped={line.matchTier === "UNMAPPED" ? "1" : undefined} className={`space-y-1 border-t px-3 py-2 text-sm ${sure ? "bg-emerald-50" : line.matchTier === "FUZZY" ? "bg-amber-50" : "bg-red-50"}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="min-w-0 flex-1">{line.lineNo}. {line.rawMenuName} · {line.cupSize || "ชิ้น"}{net ? <span className="mt-0.5 block text-xs font-semibold text-slate-700">สลิปทั้งวัน {net.full} − กะเช้า {net.taken} = สุทธิกะบ่าย {net.net}</span> : null}</p>
                    <button type="button" className="h-10 w-10 rounded-md border text-lg" onClick={() => {
                      const nextQty = Math.max(0, line.qtySold - 1);
                      const unit = line.qtySold > 0 ? line.salesAmount / line.qtySold : line.salesAmount;
                      patch(line.lineNo, line.rawMenuName, { qtySold: nextQty, salesAmount: Math.round(unit * nextQty * 100) / 100 });
                    }}>-</button>
                    <input className="h-10 w-16 rounded-md border px-1 text-base" type="number" min={0} value={line.qtySold} onChange={(event) => {
                      const nextQty = Math.max(0, Number(event.target.value) || 0);
                      const unit = line.qtySold > 0 ? line.salesAmount / line.qtySold : line.salesAmount;
                      patch(line.lineNo, line.rawMenuName, { qtySold: nextQty, salesAmount: Math.round(unit * nextQty * 100) / 100 });
                    }} />
                    <button type="button" className="h-10 w-10 rounded-md border text-lg" onClick={() => {
                      const nextQty = line.qtySold + 1;
                      const unit = line.qtySold > 0 ? line.salesAmount / line.qtySold : line.salesAmount;
                      patch(line.lineNo, line.rawMenuName, { qtySold: nextQty, salesAmount: Math.round(unit * nextQty * 100) / 100 });
                    }}>+</button>
                    <label className="text-xs">฿ <input className="h-10 w-20 rounded-md border px-1 text-base" type="number" min={0} step="0.01" value={line.salesAmount} onChange={(event) => patch(line.lineNo, line.rawMenuName, { salesAmount: Math.max(0, Number(event.target.value) || 0) })} /></label>
                    <button type="button" className="h-10 rounded-md border px-2" onClick={() => props.onChange((current) => current.filter((item) => !(item.lineNo === line.lineNo && item.rawMenuName === line.rawMenuName && item.cupSize === line.cupSize && item.salesAmount === line.salesAmount)))}>[×]</button>
                  </div>
                  {sure ? (
                    <p>🟢 {line.matchedCode} · {line.matchedName} ({line.matchedSize || line.cupSize || "—"}) <button type="button" className="ml-2 underline" onClick={() => patch(line.lineNo, line.rawMenuName, { matchTier: "UNMAPPED" })}>[เปลี่ยน]</button></p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <select className="h-10 min-w-0 flex-1 rounded-md border bg-white px-2" value="" onChange={(event) => { if (event.target.value) choose(line, event.target.value); }}>
                        <option value="">{line.matchTier === "FUZZY" ? `🟡 ใกล้เคียง: ${line.matchedName || "เลือกเมนู"}` : "🔴 เลือกเมนูอ้างอิง"}</option>
                        {ordered.map((category) => (
                          <optgroup key={category.code} label={category.header || category.name}>
                            {category.options.map((row) => (
                              row.menuIdR && row.menuIdL ? (
                                [
                                  <option key={`${row.key}|R`} value={`${row.key}|R`}>{row.shortCode} · {row.label} (ไซส์ R)</option>,
                                  <option key={`${row.key}|L`} value={`${row.key}|L`}>{row.shortCode} · {row.label} (ไซส์ L)</option>,
                                ]
                              ) : <option key={`${row.key}|${row.isSizedDrink ? (row.sizeLabel || "R") : "SINGLE"}`} value={`${row.key}|${row.isSizedDrink ? (row.sizeLabel || "R") : "SINGLE"}`}>{row.shortCode} · {row.label} ({row.isSizedDrink ? (row.sizeLabel || "R") : "ชิ้น"})</option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                      <button type="button" className="rounded-md bg-[#DC2626] px-3 py-2 text-xs font-semibold text-white" onClick={() => void create(line)}>[ ➕ เมนูใหม่ ]</button>
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        );
      })}
      <div className="space-y-2 rounded-xl border bg-white p-3">
        <p className="text-sm font-semibold">➕ เพิ่มรายการเมนูที่ตกหล่นจากสลิป</p>
        <select className="h-10 w-full rounded-md border px-2" value={addKey ? `${addKey}|${addSize}` : ""} onChange={(event) => {
          const [rowKey, size] = event.target.value.split("|");
          const row = props.catalog.rows.find((item) => item.key === rowKey);
          setAddKey(rowKey || "");
          setAddSize(size || "R");
          const qty = Math.max(0, Number(addQty) || 0);
          if (row) setAddAmount(String(Math.round(row.retailPrice * qty * 100) / 100));
        }}>
          <option value="">เลือกเมนูและไซส์</option>
          {menuChoices.map((category) => (
            <optgroup key={category.code} label={category.header || category.name}>
              {category.options.map((row) => (
                row.menuIdR && row.menuIdL ? (
                  [
                    <option key={`${row.key}|R`} value={`${row.key}|R`}>{row.shortCode} · {row.label} (ไซส์ R)</option>,
                    <option key={`${row.key}|L`} value={`${row.key}|L`}>{row.shortCode} · {row.label} (ไซส์ L)</option>,
                  ]
                ) : <option key={`${row.key}|${row.isSizedDrink ? (row.sizeLabel || "R") : "SINGLE"}`} value={`${row.key}|${row.isSizedDrink ? (row.sizeLabel || "R") : "SINGLE"}`}>{row.shortCode} · {row.label} ({row.isSizedDrink ? (row.sizeLabel || "R") : "ชิ้น"})</option>
              ))}
            </optgroup>
          ))}
        </select>
        <div className="flex flex-wrap gap-2">
          <label className="text-xs">จำนวนชิ้น <input className="mt-1 h-10 w-20 rounded-md border px-2 text-base" type="number" min={0} value={addQty} onChange={(event) => {
            const qty = event.target.value;
            setAddQty(qty);
            const row = props.catalog.rows.find((item) => item.key === addKey);
            if (row) setAddAmount(String(Math.round(row.retailPrice * Math.max(0, Number(qty) || 0) * 100) / 100));
          }} /></label>
          <label className="text-xs">ยอดเงิน (฿) <input className="mt-1 h-10 w-24 rounded-md border px-2 text-base" type="number" min={0} step="0.01" value={addAmount} onChange={(event) => setAddAmount(event.target.value)} /></label>
          <button type="button" className="self-end rounded-md bg-slate-900 px-3 py-2 text-sm font-semibold text-white" onClick={() => {
            const row = props.catalog.rows.find((item) => item.key === addKey);
            const qtySold = Math.max(0, Number(addQty) || 0);
            if (!row || qtySold <= 0) { toast.error("เลือกเมนูและกรอกจำนวนชิ้นก่อนเพิ่มลงตาราง"); return; }
            const menuId = addSize === "L" ? (row.menuIdL || row.menuIdR || row.bindMenuId || null) : (row.menuIdR || row.menuIdL || row.bindMenuId || null);
            const lineNo = props.lines.reduce((max, line) => Math.max(max, line.lineNo || 0), 0) + 1;
            props.onChange((current) => [...current, {
              lineNo,
              rawMenuName: row.label,
              cupSize: addSize,
              qtySold,
              salesAmount: Math.max(0, Number(addAmount) || 0),
              posCategoryName: props.catalog.categories.find((category) => category.code === row.categoryCode)?.name || "ไม่ระบุหมวด",
              menuId,
              itemId: row.itemId,
              linkedItemId: row.itemId,
              matchedCode: row.shortCode,
              matchedName: row.label,
              matchedSize: addSize,
              matchedCategoryCode: row.categoryCode,
              matchTier: "ALIAS",
              isNewMenu: false,
            }]);
            setAddKey("");
            setAddQty("1");
            setAddAmount("");
          }}>เพิ่มลงตาราง</button>
        </div>
      </div>
      <p className={`rounded-lg px-3 py-2 text-sm font-semibold ${qtyMatched ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-900"}`}>{shownQty} / {props.footerQty} ชิ้น{qtyMatched ? " ✅ ตรงท้ายสลิปเป๊ะ" : " ⚠️ ยังไม่ตรงท้ายสลิป"}{toppingNote} · รวมสินค้าที่จับคู่แล้ว {matchedCount}/{props.lines.length} รายการ{nets.length > 0 ? ` · สลิปทั้งวัน ${fullPieces} ชิ้น − หักกะเช้า ${morningPieces} ชิ้น = ตัดสต็อกสุทธิกะบ่าย ${netPieces} ชิ้น` : ""}</p>
      {props.lines.length > 0 && !qtyMatched ? (
        <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <label className="block">ตรวจแก้เลขจำนวนสินค้ารวมท้ายสลิป (กรณี AI อ่านเลขท้ายกระดาษผิด): <input className="mt-1 h-10 w-24 rounded-md border px-2 text-base" type="text" inputMode="numeric" value={props.footerQty > 0 ? String(props.footerQty) : ""} onChange={(event) => props.onFooterQtyChange?.(event.target.value)} /> ชิ้น</label>
          <button type="button" className="rounded-md border border-amber-400 bg-white px-3 py-2 text-sm font-semibold" onClick={() => props.onSwitchToCatalog?.()}>[ สลับไปคีย์จากหมวดหมู่เอง ]</button>
          <label className="flex items-start gap-2">
            <input className="mt-1" type="checkbox" checked={props.checksumOverride === true} onChange={(event) => props.onChecksumOverrideChange?.(event.target.checked)} />
            <span>☑️ ตรวจทานรายการในตารางตรงตามกระดาษสลิปจริงครบทุกข้อแล้ว (ขอยืนยันส่งยอดพร้อมระบุสาเหตุให้ผู้บริหารตรวจสอบ)</span>
          </label>
          {props.checksumOverride ? <label className="block">สาเหตุที่จำนวนรวมต่างจากท้ายสลิป (อย่างน้อย 4 ตัวอักษร) *<input className="mt-1 h-10 w-full rounded-md border px-2 text-base" placeholder="สลิปพับท้ายบิลจาง ตรวจรายเมนูครบแล้ว" value={props.checksumOverrideReason || ""} onChange={(event) => props.onChecksumOverrideReasonChange?.(event.target.value)} /></label> : null}
        </div>
      ) : null}
    </div>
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
