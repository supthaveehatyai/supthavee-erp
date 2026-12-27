"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { uploadDocumentImage } from "@/lib/actions/document-actions";
import {
  getMobilePosBootstrapAction,
  getMobilePosModelMatrixAction,
  searchMobilePosModelsAction,
  submitMobileRetailPosDraftAction,
} from "@/lib/actions/mobile-retail-pos-actions";
import { parseTransferSlipOcr } from "@/lib/actions/sales-ocr-actions";
import {
  calculateDocumentSummary,
  parseBillDiscountAmount,
} from "@/lib/utils/document-summary";
import type {
  MobilePosBootstrap,
  MobilePosCartItem,
  MobilePosModelCard,
  MobilePosModelDetail,
  MobilePosSkuOption,
  MobilePosTodayBill,
} from "@/types/mobile-retail-pos";

function formatMoney(value: number): string {
  return value.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("th-TH", {
    timeZone: "Asia/Bangkok",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

async function fileToJpeg(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const maxSide = 1400;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("แปลงรูปสลิปไม่สำเร็จ");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (next) => (next ? resolve(next) : reject(new Error("แปลงรูปสลิปไม่สำเร็จ"))),
      "image/jpeg",
      0.86,
    );
  });
  return new File([blob], `mobile-pos-slip-${Date.now()}.jpg`, { type: "image/jpeg" });
}

export function MobileRetailPosWorkspace({
  initial,
}: {
  initial: MobilePosBootstrap;
}) {
  const [tab, setTab] = useState<"sell" | "today">("sell");
  const [staffName] = useState(initial.staffName);
  const [qrAccount] = useState(initial.qrAccount);
  const [models, setModels] = useState<MobilePosModelCard[]>(initial.models);
  const [todayBills, setTodayBills] = useState<MobilePosTodayBill[]>(initial.todayBills);
  const [keyword, setKeyword] = useState("");
  const [searching, setSearching] = useState(false);
  const [matrix, setMatrix] = useState<MobilePosModelDetail | null>(null);
  const [pickedColor, setPickedColor] = useState<string | null>(null);
  const [pickedSku, setPickedSku] = useState<MobilePosSkuOption | null>(null);
  const [pickQty, setPickQty] = useState(1);
  const [cart, setCart] = useState<MobilePosCartItem[]>([]);
  const [discountOpen, setDiscountOpen] = useState(false);
  const [discountMode, setDiscountMode] = useState<"NONE" | "DISCOUNT_VALUE" | "TARGET_NET_TOTAL">("NONE");
  const [discountInput, setDiscountInput] = useState("");
  const [targetNet, setTargetNet] = useState("");
  const [step, setStep] = useState<"cart" | "pay" | "done">("cart");
  const [paymentMode, setPaymentMode] = useState<"QR_TRANSFER" | "CASH">("QR_TRANSFER");
  const [qrFull, setQrFull] = useState(false);
  const [slipUrl, setSlipUrl] = useState("");
  const [slipAmount, setSlipAmount] = useState<number | null>(null);
  const [referenceNo, setReferenceNo] = useState("");
  const [transferTime, setTransferTime] = useState<string | null>(null);
  const [senderBank, setSenderBank] = useState<string | null>(null);
  const [senderAccount, setSenderAccount] = useState<string | null>(null);
  const [senderName, setSenderName] = useState<string | null>(null);
  const [noSlipConfirmed, setNoSlipConfirmed] = useState(false);
  const [cashReceived, setCashReceived] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [doneInfo, setDoneInfo] = useState<{ draftNo: string; grandTotal: number; capturedAtIso: string } | null>(null);

  const tagSubtotal = useMemo(
    () => round2(cart.reduce((sum, item) => sum + item.unitPrice * item.qty, 0)),
    [cart],
  );

  const discountText = useMemo(() => {
    if (discountMode === "TARGET_NET_TOTAL") {
      const target = Number(targetNet);
      if (Number.isFinite(target) && target > 0 && target < tagSubtotal) {
        return String(round2(tagSubtotal - target));
      }
      return null;
    }
    if (discountMode === "DISCOUNT_VALUE" && discountInput.trim()) return discountInput.trim();
    return null;
  }, [discountMode, discountInput, targetNet, tagSubtotal]);

  const summary = useMemo(
    () =>
      calculateDocumentSummary({
        lineTotals: cart.map((item) => round2(item.unitPrice * item.qty)),
        discountText,
        vatType: "INCLUSIVE",
        vatRate: 7,
      }),
    [cart, discountText],
  );

  const colors = useMemo(() => {
    if (!matrix) return [];
    const seen = new Map<string, string>();
    for (const sku of matrix.skus) {
      if (!seen.has(sku.colorCode)) seen.set(sku.colorCode, sku.colorName);
    }
    return [...seen.entries()].map(([code, name]) => ({ code, name }));
  }, [matrix]);

  const sizesForColor = useMemo(() => {
    if (!matrix || !pickedColor) return [];
    return matrix.skus
      .filter((sku) => sku.colorCode === pickedColor)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }, [matrix, pickedColor]);

  async function refreshToday() {
    const result = await getMobilePosBootstrapAction();
    if (result.data) setTodayBills(result.data.todayBills);
  }

  async function runSearch(nextKeyword = keyword) {
    setSearching(true);
    const result = await searchMobilePosModelsAction(nextKeyword);
    setSearching(false);
    if (result.error) {
      toast.error(result.error);
      return;
    }
    setModels(result.data);
  }

  async function openModel(model: MobilePosModelCard) {
    const result = await getMobilePosModelMatrixAction(model.id);
    if (result.error || !result.data) {
      toast.error(result.error ?? "โหลดสีและไซส์ไม่สำเร็จ");
      return;
    }
    setMatrix(result.data);
    setPickedColor(result.data.skus[0]?.colorCode ?? null);
    setPickedSku(null);
    setPickQty(1);
  }

  function addPickedToCart() {
    if (!matrix || !pickedSku) return;
    if (pickedSku.availableStock <= 0) {
      toast.error("ไซส์นี้ไม่มียอดพร้อมขาย");
      return;
    }
    const qty = Math.min(pickQty, Math.max(1, Math.floor(pickedSku.availableStock)));
    setCart((current) => {
      const existing = current.find((item) => item.productId === pickedSku.productId);
      if (existing) {
        const nextQty = Math.min(existing.qty + qty, Math.max(1, Math.floor(pickedSku.availableStock)));
        return current.map((item) =>
          item.productId === pickedSku.productId ? { ...item, qty: nextQty } : item,
        );
      }
      return [
        ...current,
        {
          productId: pickedSku.productId,
          sku: pickedSku.sku,
          modelName: matrix.modelName,
          colorName: pickedSku.colorName,
          sizeLabel: pickedSku.sizeLabel,
          unitPrice: pickedSku.retailPrice,
          qty,
          baseUom: pickedSku.baseUom,
          imageUrl: matrix.imageUrl,
          availableStock: pickedSku.availableStock,
        },
      ];
    });
    setMatrix(null);
    toast.success("ใส่ตะกร้าแล้ว");
  }

  function changeCartQty(productId: string, delta: number) {
    setCart((current) =>
      current
        .map((item) => {
          if (item.productId !== productId) return item;
          const nextQty = item.qty + delta;
          if (nextQty <= 0) return { ...item, qty: 0 };
          const cap = Math.max(1, Math.floor(item.availableStock));
          return { ...item, qty: Math.min(nextQty, cap) };
        })
        .filter((item) => item.qty > 0),
    );
  }

  async function handleSlipFile(file: File | null) {
    if (!file) return;
    try {
      const jpeg = await fileToJpeg(file);
      const formData = new FormData();
      formData.set("file", jpeg);
      const uploaded = await uploadDocumentImage(formData);
      if (uploaded.error || !uploaded.data?.url) {
        toast.error(uploaded.error ?? "อัปโหลดสลิปไม่สำเร็จ");
        return;
      }
      setSlipUrl(uploaded.data.url);
      const parsed = await parseTransferSlipOcr(formData);
      if (parsed.error || !parsed.data) {
        toast.message("แนบสลิปแล้ว แต่อ่านยอดจากสลิปไม่สำเร็จ");
        return;
      }
      setSlipAmount(parsed.data.amount);
      setReferenceNo(parsed.data.reference_no ?? "");
      setTransferTime(parsed.data.transfer_time ?? null);
      setSenderBank(parsed.data.sender_bank ?? null);
      setSenderAccount(parsed.data.sender_account ?? null);
      setSenderName(parsed.data.sender_name ?? null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "อ่านสลิปไม่สำเร็จ");
    }
  }

  async function submitDraft() {
    if (cart.length === 0) {
      toast.error("ยังไม่มีสินค้าในตะกร้า");
      return;
    }
    setSubmitting(true);
    const result = await submitMobileRetailPosDraftAction({
      items: cart.map((item) => ({ productId: item.productId, qty: item.qty })),
      discountMode,
      discountInput,
      targetNetTotal: Number(targetNet) || null,
      paymentMode,
      bankAccountId: qrAccount?.id ?? null,
      slipUrl: slipUrl || null,
      referenceNo: referenceNo || null,
      transferTimeHhmm: transferTime,
      slipAmount,
      senderBank,
      senderAccountMasked: senderAccount,
      senderName,
      noSlipConfirmed,
      customerNote: null,
    });
    setSubmitting(false);
    if (result.error || !result.data) {
      toast.error(result.error ?? "ส่งร่างบิลไม่สำเร็จ");
      return;
    }
    setDoneInfo(result.data);
    setStep("done");
    void refreshToday();
  }

  function resetForNextCustomer() {
    setCart([]);
    setDiscountMode("NONE");
    setDiscountInput("");
    setTargetNet("");
    setDiscountOpen(false);
    setStep("cart");
    setPaymentMode("QR_TRANSFER");
    setSlipUrl("");
    setSlipAmount(null);
    setReferenceNo("");
    setTransferTime(null);
    setSenderBank(null);
    setSenderAccount(null);
    setSenderName(null);
    setNoSlipConfirmed(false);
    setCashReceived("");
    setDoneInfo(null);
    setTab("sell");
  }

  const slipMatches =
    slipAmount != null && Math.abs(slipAmount - summary.grand_total) < 0.009;
  const cashReceivedAmount = Number(cashReceived);
  const changeAmount =
    Number.isFinite(cashReceivedAmount) && cashReceivedAmount >= summary.grand_total
      ? round2(cashReceivedAmount - summary.grand_total)
      : null;

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-lg flex-col bg-slate-50 pb-28">
      <header className="sticky top-0 z-20 bg-blue-800 px-4 py-3 text-white shadow">
        <p className="text-lg font-black">👕 ขายปลีกหน้าร้าน (ทรัพย์ทวี)</p>
        <p className="text-sm text-blue-100">พนักงาน: {staffName}</p>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            className={`h-12 rounded-xl text-sm font-bold ${tab === "sell" ? "bg-white text-blue-800" : "bg-blue-700 text-white"}`}
            onClick={() => setTab("sell")}
          >
            🛒 คิดเงิน / ขายหน้าร้าน
          </button>
          <button
            type="button"
            className={`h-12 rounded-xl text-sm font-bold ${tab === "today" ? "bg-white text-blue-800" : "bg-blue-700 text-white"}`}
            onClick={() => setTab("today")}
          >
            📋 ส่งแล้ววันนี้ ({todayBills.length})
          </button>
        </div>
      </header>

      {tab === "today" ? (
        <div className="space-y-3 p-4">
          {todayBills.length === 0 ? (
            <p className="rounded-xl bg-white p-4 text-center text-slate-500">ยังไม่มีบิลที่ส่งวันนี้</p>
          ) : (
            todayBills.map((bill) => (
              <div key={bill.id} className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-bold text-slate-900">{bill.draftNo}</p>
                    <p className="text-xs text-slate-500">
                      {formatClock(bill.createdAt)} น. · {bill.paymentChannel === "CASH" ? "เงินสด" : "โอน QR"} · {bill.status}
                    </p>
                  </div>
                  <p className="text-lg font-black text-blue-800">฿{formatMoney(bill.grandTotal)}</p>
                </div>
                <p className="mt-2 text-sm text-slate-600">{bill.itemsSummary}</p>
              </div>
            ))
          )}
        </div>
      ) : step === "done" && doneInfo ? (
        <div className="m-4 rounded-3xl bg-emerald-600 p-6 text-white">
          <p className="text-2xl font-black">ส่งร่างบิลแล้ว</p>
          <p className="mt-2 text-lg">เลขร่าง {doneInfo.draftNo}</p>
          <p className="text-lg">เวลา {formatClock(doneInfo.capturedAtIso)} น.</p>
          <p className="mt-3 text-4xl font-black">฿{formatMoney(doneInfo.grandTotal)}</p>
          <button
            type="button"
            className="mt-6 h-14 w-full rounded-2xl bg-white text-lg font-black text-emerald-700"
            onClick={resetForNextCustomer}
          >
            ➕ ขายลูกค้ารายถัดไป
          </button>
        </div>
      ) : step === "pay" ? (
        <div className="space-y-4 p-4">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              className={`h-14 rounded-2xl text-sm font-black ${paymentMode === "QR_TRANSFER" ? "bg-blue-700 text-white" : "bg-white text-slate-700 border"}`}
              onClick={() => setPaymentMode("QR_TRANSFER")}
            >
              📱 สแกน QR โอนเข้าบริษัท
            </button>
            <button
              type="button"
              className={`h-14 rounded-2xl text-sm font-black ${paymentMode === "CASH" ? "bg-blue-700 text-white" : "bg-white text-slate-700 border"}`}
              onClick={() => setPaymentMode("CASH")}
            >
              💵 รับเงินสด
            </button>
          </div>

          {paymentMode === "QR_TRANSFER" ? (
            <div className="space-y-3 rounded-3xl border-2 border-blue-600 bg-white p-4">
              <p className="text-center text-sm font-semibold text-slate-500">ยอดที่ต้องสแกน</p>
              <p className="text-center text-4xl font-black text-blue-800">฿{formatMoney(summary.grand_total)}</p>
              {qrAccount?.qrImageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={qrAccount.qrImageUrl}
                  alt="QR รับเงินบริษัท"
                  className="mx-auto h-56 w-56 rounded-xl object-contain"
                />
              ) : (
                <p className="text-center text-sm text-amber-700">ยังไม่มีรูป QR ในบัญชีหลัก</p>
              )}
              <p className="text-center text-sm font-semibold text-slate-700">
                {qrAccount?.accountName || "บจก.ทรัพย์ทวี หาดใหญ่"}
              </p>
              <p className="text-center text-xs text-slate-500">
                {qrAccount?.bankName} {qrAccount?.accountNo}
              </p>
              <button
                type="button"
                className="h-12 w-full rounded-xl border border-blue-200 bg-blue-50 font-bold text-blue-800"
                onClick={() => setQrFull(true)}
              >
                🔍 ขยาย QR เต็มจอให้ลูกค้าสแกน
              </button>
              <label className="flex h-14 cursor-pointer items-center justify-center rounded-2xl bg-emerald-600 text-base font-black text-white">
                📷 ถ่ายรูปสลิปจากจอลูกค้า / แนบรูปสลิป
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(event) => void handleSlipFile(event.target.files?.[0] ?? null)}
                />
              </label>
              <label className="flex h-12 cursor-pointer items-center justify-center rounded-xl border border-slate-200 bg-slate-50 font-semibold text-slate-700">
                เลือกจากอัลบั้ม
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(event) => void handleSlipFile(event.target.files?.[0] ?? null)}
                />
              </label>
              {slipUrl ? (
                <a href={slipUrl} target="_blank" rel="noreferrer" className="block text-center text-sm text-blue-700 underline">
                  ดูรูปสลิปที่แนบแล้ว
                </a>
              ) : null}
              {slipAmount != null ? (
                slipMatches ? (
                  <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm font-bold text-emerald-800">
                    ✅ ยอดสลิปตรงกับยอดบิล (฿{formatMoney(summary.grand_total)})
                  </p>
                ) : (
                  <p className="rounded-xl bg-orange-100 px-3 py-2 text-sm font-bold text-orange-900">
                    ⚠️ ยอดบนสลิป (฿{formatMoney(slipAmount)}) ไม่ตรงกับยอดบิล (฿{formatMoney(summary.grand_total)}) กรุณาตรวจสอบก่อนกดส่ง!
                  </p>
                )
              ) : null}
              <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                <input
                  type="checkbox"
                  className="mt-1 size-5"
                  checked={noSlipConfirmed}
                  onChange={(event) => setNoSlipConfirmed(event.target.checked)}
                />
                <span>🔔 ลูกค้าสแกนจ่ายแล้ว (ไม่ทันถ่ายรูปสลิป) — แตะยืนยันก่อนส่งร่างบิล</span>
              </label>
              <button
                type="button"
                disabled={submitting}
                className="h-14 w-full rounded-2xl bg-blue-800 text-base font-black text-white disabled:opacity-60"
                onClick={() => void submitDraft()}
              >
                🚀 ส่งร่างบิลให้ผู้บริหารตรวจออกเลข ABB
              </button>
            </div>
          ) : (
            <div className="space-y-3 rounded-3xl border border-slate-200 bg-white p-4">
              <p className="text-center text-4xl font-black text-blue-800">฿{formatMoney(summary.grand_total)}</p>
              <div className="grid grid-cols-4 gap-2">
                {[
                  { label: "พอดี", value: summary.grand_total },
                  { label: "100", value: 100 },
                  { label: "500", value: 500 },
                  { label: "1,000", value: 1000 },
                ].map((option) => (
                  <button
                    key={option.label}
                    type="button"
                    className="h-12 rounded-xl bg-slate-100 font-bold"
                    onClick={() => setCashReceived(String(option.value))}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <input
                value={cashReceived}
                onChange={(event) => setCashReceived(event.target.value)}
                inputMode="decimal"
                placeholder="พิมพ์ยอดที่รับมา"
                className="h-12 w-full rounded-xl border px-3 text-lg"
              />
              {changeAmount != null ? (
                <p className="text-center text-3xl font-black text-emerald-700">เงินทอน ฿{formatMoney(changeAmount)}</p>
              ) : null}
              <button
                type="button"
                disabled={submitting}
                className="h-14 w-full rounded-2xl bg-blue-800 text-base font-black text-white disabled:opacity-60"
                onClick={() => void submitDraft()}
              >
                💵 บันทึกร่างขายเงินสด
              </button>
            </div>
          )}
          <button
            type="button"
            className="h-12 w-full rounded-xl border bg-white font-semibold"
            onClick={() => setStep("cart")}
          >
            กลับไปตะกร้า
          </button>
        </div>
      ) : (
        <div className="space-y-4 p-4">
          <div className="flex gap-2">
            <input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="ค้นรหัสรุ่น เช่น Y1, 6401 หรือชื่อเสื้อ"
              className="h-12 flex-1 rounded-xl border px-3 text-base"
            />
            <button
              type="button"
              className="h-12 rounded-xl bg-blue-700 px-4 font-bold text-white"
              onClick={() => void runSearch()}
            >
              {searching ? "..." : "ค้นหา"}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {models.map((model) => (
              <button
                key={model.id}
                type="button"
                className="overflow-hidden rounded-2xl border border-slate-200 bg-white text-left shadow-sm"
                onClick={() => void openModel(model)}
              >
                {model.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={model.imageUrl} alt={model.modelName} className="h-28 w-full object-cover" />
                ) : (
                  <div className="grid h-28 place-items-center bg-blue-50 text-3xl">👕</div>
                )}
                <div className="p-2">
                  <p className="text-xs font-bold text-blue-700">{model.modelCode}</p>
                  <p className="line-clamp-2 text-sm font-semibold text-slate-800">{model.modelName}</p>
                </div>
              </button>
            ))}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-3">
            <p className="mb-2 text-base font-black text-slate-900">ตะกร้าสินค้า</p>
            {cart.length === 0 ? (
              <p className="text-sm text-slate-500">ยังไม่มีสินค้า</p>
            ) : (
              cart.map((item) => (
                <div key={item.productId} className="mb-2 flex items-center justify-between gap-2 border-b py-2 last:border-0">
                  <div>
                    <p className="font-semibold text-slate-800">
                      {item.modelName} · {item.colorName} · {item.sizeLabel}
                    </p>
                    <p className="text-sm text-blue-700">฿{formatMoney(item.unitPrice)}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button type="button" className="h-12 w-12 rounded-xl bg-slate-100 text-xl font-black" onClick={() => changeCartQty(item.productId, -1)}>
                      −
                    </button>
                    <span className="w-8 text-center text-lg font-black">{item.qty}</span>
                    <button type="button" className="h-12 w-12 rounded-xl bg-slate-100 text-xl font-black" onClick={() => changeCartQty(item.productId, 1)}>
                      +
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-3">
            <button
              type="button"
              className="flex h-12 w-full items-center justify-between font-bold text-slate-800"
              onClick={() => setDiscountOpen((open) => !open)}
            >
              <span>🏷️ ลดราคาพิเศษท้ายบิล (กรณีซื้อหลายชิ้น — ไม่บังคับ)</span>
              <span>{discountOpen ? "หุบ" : "กาง"}</span>
            </button>
            {discountOpen ? (
              <div className="mt-2 space-y-3">
                <p className="text-sm font-semibold">วิธีที่ 1 ลดเป็นบาท / %</p>
                <div className="flex flex-wrap gap-2">
                  {["10", "20", "30", "50", "100", "5%", "10%"].map((value) => (
                    <button
                      key={value}
                      type="button"
                      className="h-12 rounded-xl bg-blue-50 px-3 font-bold text-blue-800"
                      onClick={() => {
                        setDiscountMode("DISCOUNT_VALUE");
                        setDiscountInput(value);
                      }}
                    >
                      {value.endsWith("%") ? `ลด ${value}` : `−${value} ฿`}
                    </button>
                  ))}
                </div>
                <input
                  value={discountInput}
                  onChange={(event) => {
                    setDiscountMode("DISCOUNT_VALUE");
                    setDiscountInput(event.target.value);
                  }}
                  placeholder="พิมพ์ส่วนลด เช่น 20 หรือ 10%"
                  className="h-12 w-full rounded-xl border px-3"
                />
                <p className="text-sm font-semibold">วิธีที่ 2 พิมพ์ยอดสุทธิที่ตกลงขาย</p>
                <input
                  value={targetNet}
                  onChange={(event) => {
                    setDiscountMode("TARGET_NET_TOTAL");
                    setTargetNet(event.target.value);
                  }}
                  inputMode="decimal"
                  placeholder={`ราคาป้ายรวม ${formatMoney(tagSubtotal)}`}
                  className="h-12 w-full rounded-xl border px-3"
                />
                {discountText ? (
                  <p className="text-sm font-bold text-emerald-700">
                    ส่วนลดท้ายบิล −{formatMoney(parseBillDiscountAmount(tagSubtotal, discountText))} บาท
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      )}

      {tab === "sell" && step === "cart" ? (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-white p-3">
          <div className="mx-auto flex max-w-lg items-center justify-between gap-3">
            <div>
              <p className="text-xs text-slate-500">ยอดชำระสุทธิ</p>
              <p className="text-3xl font-black text-blue-800">฿{formatMoney(summary.grand_total)}</p>
            </div>
            <button
              type="button"
              disabled={cart.length === 0}
              className="h-14 rounded-2xl bg-blue-800 px-4 text-sm font-black text-white disabled:opacity-50"
              onClick={() => setStep("pay")}
            >
              ถัดไป: รับชำระเงิน →
            </button>
          </div>
        </div>
      ) : null}

      {matrix ? (
        <div className="fixed inset-0 z-30 bg-black/40 p-3">
          <div className="mx-auto flex h-full max-w-lg flex-col rounded-3xl bg-white p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs font-bold text-blue-700">{matrix.modelCode}</p>
                <p className="text-lg font-black">{matrix.modelName}</p>
              </div>
              <button type="button" className="h-12 rounded-xl px-3 font-bold" onClick={() => setMatrix(null)}>
                ปิด
              </button>
            </div>
            <p className="mt-3 text-sm font-semibold">เลือกสี</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {colors.map((color) => (
                <button
                  key={color.code}
                  type="button"
                  className={`h-12 rounded-xl px-3 font-bold ${pickedColor === color.code ? "bg-blue-700 text-white" : "bg-slate-100"}`}
                  onClick={() => {
                    setPickedColor(color.code);
                    setPickedSku(null);
                  }}
                >
                  {color.name}
                </button>
              ))}
            </div>
            <p className="mt-3 text-sm font-semibold">เลือกไซส์</p>
            <div className="mt-2 grid grid-cols-3 gap-2 overflow-y-auto">
              {sizesForColor.map((sku) => (
                <button
                  key={sku.productId}
                  type="button"
                  className={`min-h-12 rounded-xl px-2 py-2 text-sm font-bold ${pickedSku?.productId === sku.productId ? "bg-blue-700 text-white" : "bg-slate-100"}`}
                  onClick={() => {
                    setPickedSku(sku);
                    setPickQty(1);
                  }}
                >
                  <span className="block">{sku.sizeLabel}</span>
                  <span className="block text-xs">฿{formatMoney(sku.retailPrice)}</span>
                  <span className="block text-[11px]">
                    พร้อมขาย {sku.availableStock}
                    {sku.pendingMobileDraftQty > 0 ? ` (รอยืนยัน ${sku.pendingMobileDraftQty} ตัว)` : ""}
                  </span>
                </button>
              ))}
            </div>
            {pickedSku ? (
              <div className="mt-auto space-y-3 pt-3">
                <p className="text-center text-2xl font-black text-blue-800">฿{formatMoney(pickedSku.retailPrice)}</p>
                <div className="flex items-center justify-center gap-3">
                  <button type="button" className="h-12 w-12 rounded-xl bg-slate-100 text-xl font-black" onClick={() => setPickQty((qty) => Math.max(1, qty - 1))}>
                    −
                  </button>
                  <span className="text-2xl font-black">{pickQty}</span>
                  <button
                    type="button"
                    className="h-12 w-12 rounded-xl bg-slate-100 text-xl font-black"
                    onClick={() =>
                      setPickQty((qty) => Math.min(qty + 1, Math.max(1, Math.floor(pickedSku.availableStock))))
                    }
                  >
                    +
                  </button>
                </div>
                <button
                  type="button"
                  className="h-14 w-full rounded-2xl bg-blue-800 text-lg font-black text-white"
                  onClick={addPickedToCart}
                >
                  ใส่ตะกร้า
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {qrFull && qrAccount?.qrImageUrl ? (
        <button
          type="button"
          className="fixed inset-0 z-40 grid place-items-center bg-white p-4"
          onClick={() => setQrFull(false)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={qrAccount.qrImageUrl} alt="QR เต็มจอ" className="max-h-[80vh] w-full object-contain" />
          <p className="mt-4 text-3xl font-black text-blue-800">฿{formatMoney(summary.grand_total)}</p>
          <p className="mt-2 text-sm text-slate-500">แตะเพื่อปิด</p>
        </button>
      ) : null}
    </div>
  );
}
