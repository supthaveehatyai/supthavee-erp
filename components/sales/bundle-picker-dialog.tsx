"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { getModelMatrixForSale } from "@/lib/actions/product.actions";
import { getBundleKitById } from "@/lib/actions/product-actions";
import {
  buildBundleBillLines,
  buildExplicitBundleBillLines,
  computeExplicitPairPricing,
  type BundleLineGroupMode,
  type BundleSlotPick,
  type ExplicitBundlePairInput,
  type ExplicitBundlePairSlotChoice,
} from "@/lib/sales/bundle-lines";
import type { BundleKit, BundleSlot } from "@/types/bundle-kit";
import type { SalesLineItem } from "@/types/document";
import type { ModelMatrixForSale, ModelMatrixSkuRow } from "@/types/product-sale";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

type BundlePickerDialogProps = {
  kitId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (lines: SalesLineItem[]) => void;
};

type PickerMode = "PAIR_ROWS" | "MATRIX";

type PairSlotPick = {
  modelId: string;
  productId: string;
};

type PairRow = {
  key: string;
  slots: Record<string, PairSlotPick>;
  qty: string;
  overridePrice: string;
  note: string;
};

function formatMoney(value: number): string {
  return value.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function groupByColor(skus: ModelMatrixSkuRow[]) {
  const groups = new Map<string, ModelMatrixSkuRow[]>();
  for (const sku of skus) {
    const key = sku.color_name?.trim() || sku.color_code?.trim() || "ไม่ระบุสี";
    const list = groups.get(key) ?? [];
    list.push(sku);
    groups.set(key, list);
  }
  return [...groups.entries()];
}

function newRowKey(): string {
  return `pair-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeSizeKey(sku: ModelMatrixSkuRow): string {
  return (sku.size_code || sku.size_label || "").trim().toUpperCase();
}

function skuOptionLabel(sku: ModelMatrixSkuRow): string {
  const color = sku.color_name?.trim() || sku.color_code?.trim() || "ไม่ระบุสี";
  const size = sku.size_label || sku.size_code;
  return `${color} · ${size} · ราคาเดี่ยว ${formatMoney(sku.unit_price)}฿ · คงเหลือ ${sku.available_stock}`;
}

function firstSkuFor(matrix: ModelMatrixForSale | undefined, color?: string): ModelMatrixSkuRow | null {
  if (!matrix) return null;
  const pool = color
    ? matrix.skus.filter((sku) => (sku.color_name?.trim() || sku.color_code?.trim() || "ไม่ระบุสี") === color)
    : matrix.skus;
  return pool[0] ?? matrix.skus[0] ?? null;
}

function emptyPairRow(kit: BundleKit, matrices: Record<string, ModelMatrixForSale>, batchModelId: Record<string, string>, batchColor: Record<string, string>): PairRow {
  const slots: Record<string, PairSlotPick> = {};
  for (const slot of kit.slots) {
    const modelId = batchModelId[slot.id] || slot.models[0]?.model_id || "";
    const sku = firstSkuFor(matrices[modelId], batchColor[slot.id]);
    slots[slot.id] = { modelId, productId: sku?.product_id ?? "" };
  }
  return { key: newRowKey(), slots, qty: "", overridePrice: "", note: "" };
}

function resolveChoices(
  kit: BundleKit,
  row: PairRow,
  matrices: Record<string, ModelMatrixForSale>,
): ExplicitBundlePairSlotChoice[] | null {
  const choices: ExplicitBundlePairSlotChoice[] = [];
  for (const slot of kit.slots) {
    const pick = row.slots[slot.id];
    const model = slot.models.find((item) => item.model_id === pick?.modelId) ?? slot.models[0];
    const matrix = model ? matrices[model.model_id] : undefined;
    const sku = matrix?.skus.find((item) => item.product_id === pick?.productId);
    if (!model || !sku) return null;
    choices.push({
      slot_name: slot.slot_name,
      model_code: model.model_code,
      model_price_delta: model.model_price_delta,
      size_upcharge_rules: slot.size_upcharge_rules,
      sku,
    });
  }
  return choices;
}

function rowEffectivePrice(autoBundlePrice: number, overridePrice: string): number {
  if (!overridePrice.trim()) return autoBundlePrice;
  const value = Number(overridePrice);
  if (!Number.isFinite(value) || value < 0) return autoBundlePrice;
  return Math.round(value * 100) / 100;
}

export function BundlePickerDialog({
  kitId,
  open,
  onOpenChange,
  onConfirm,
}: BundlePickerDialogProps) {
  const [kit, setKit] = useState<BundleKit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [matrices, setMatrices] = useState<Record<string, ModelMatrixForSale>>({});
  const [activeModelId, setActiveModelId] = useState<Record<string, string>>({});
  const [qtyByProductId, setQtyByProductId] = useState<Record<string, string>>({});
  const [pickerMode, setPickerMode] = useState<PickerMode>("PAIR_ROWS");
  const [groupMode, setGroupMode] = useState<BundleLineGroupMode>("PER_PAIR");
  const [batchModelId, setBatchModelId] = useState<Record<string, string>>({});
  const [batchColor, setBatchColor] = useState<Record<string, string>>({});
  const [pairRows, setPairRows] = useState<PairRow[]>([]);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (!open || !kitId) return;
    setKit(null);
    setError(null);
    setMatrices({});
    setQtyByProductId({});
    setPickerMode("PAIR_ROWS");
    setGroupMode("PER_PAIR");
    setPairRows([]);
    startTransition(async () => {
      const loaded = await getBundleKitById(kitId);
      if (loaded.error || !loaded.data) {
        setError(loaded.error ?? "ไม่พบชุดเซ็ต");
        return;
      }
      setKit(loaded.data);
      const initialModel: Record<string, string> = {};
      for (const slot of loaded.data.slots) {
        initialModel[slot.id] = slot.models[0]?.model_id ?? "";
      }
      setActiveModelId(initialModel);
      setBatchModelId(initialModel);
      const modelIds = [
        ...new Set(loaded.data.slots.flatMap((slot) => slot.models.map((model) => model.model_id))),
      ];
      const nextMatrices: Record<string, ModelMatrixForSale> = {};
      await Promise.all(
        modelIds.map(async (modelId) => {
          const matrix = await getModelMatrixForSale(modelId);
          if (matrix.success && matrix.data) nextMatrices[modelId] = matrix.data;
        }),
      );
      setMatrices(nextMatrices);
      const nextColor: Record<string, string> = {};
      for (const slot of loaded.data.slots) {
        const modelId = initialModel[slot.id];
        const colors = groupByColor(nextMatrices[modelId]?.skus ?? []);
        nextColor[slot.id] = colors[0]?.[0] ?? "";
      }
      setBatchColor(nextColor);
      setPairRows([emptyPairRow(loaded.data, nextMatrices, initialModel, nextColor)]);
    });
  }, [open, kitId]);

  const slotTotals = useMemo(() => {
    if (!kit) return [] as number[];
    return kit.slots.map((slot) =>
      slot.models.reduce((sum, model) => {
        const matrix = matrices[model.model_id];
        if (!matrix) return sum;
        return (
          sum +
          matrix.skus.reduce((skuSum, sku) => {
            const qty = Number(qtyByProductId[sku.product_id] ?? 0);
            return skuSum + (Number.isFinite(qty) && qty > 0 ? qty : 0);
          }, 0)
        );
      }, 0),
    );
  }, [kit, matrices, qtyByProductId]);

  const balanced =
    slotTotals.length >= 2 &&
    slotTotals.every((qty) => qty > 0 && qty === slotTotals[0]);

  const pairSummary = useMemo(() => {
    if (!kit) return { totalSets: 0, totalAmount: 0, totalSavings: 0, pairs: [] as ExplicitBundlePairInput[] };
    const pairs: ExplicitBundlePairInput[] = [];
    let totalSets = 0;
    let totalAmount = 0;
    let totalSavings = 0;
    for (const row of pairRows) {
      const qty = Math.round(Number(row.qty));
      if (!(qty > 0)) continue;
      const choices = resolveChoices(kit, row, matrices);
      if (!choices) continue;
      const pricing = computeExplicitPairPricing(kit.base_price, choices);
      const effectivePrice = rowEffectivePrice(pricing.autoBundlePrice, row.overridePrice);
      const override = row.overridePrice.trim() ? effectivePrice : null;
      pairs.push({
        choices,
        qty,
        overrideUnitPrice: override,
        customNote: row.note.trim() || null,
      });
      totalSets += qty;
      totalAmount += qty * effectivePrice;
      totalSavings += qty * Math.max(0, pricing.standaloneSumPrice - effectivePrice);
    }
    return {
      totalSets,
      totalAmount: Math.round(totalAmount * 100) / 100,
      totalSavings: Math.round(totalSavings * 100) / 100,
      pairs,
    };
  }, [kit, pairRows, matrices]);

  function confirmMatrix() {
    if (!kit || !balanced) return;
    const picks: BundleSlotPick[][] = kit.slots.map((slot) => {
      const rows: BundleSlotPick[] = [];
      for (const model of slot.models) {
        const matrix = matrices[model.model_id];
        if (!matrix) continue;
        for (const sku of matrix.skus) {
          const qty = Number(qtyByProductId[sku.product_id] ?? 0);
          if (!(qty > 0)) continue;
          rows.push({
            slot_name: slot.slot_name,
            model_price_delta: model.model_price_delta,
            size_upcharge_rules: slot.size_upcharge_rules,
            sku,
            qty,
          });
        }
      }
      return rows;
    });
    const lines = buildBundleBillLines(kit, picks);
    if (lines.length === 0) {
      setError("จำนวนในแต่ละช่องยังจับคู่เป็นชุดไม่ได้");
      return;
    }
    onConfirm(lines);
    onOpenChange(false);
  }

  function confirmPairs() {
    if (!kit) return;
    const lines = buildExplicitBundleBillLines(kit, pairSummary.pairs, groupMode);
    if (lines.length === 0) {
      setError("กรุณาใส่จำนวนอย่างน้อย 1 แถวที่จับคู่ครบทุกช่อง");
      return;
    }
    onConfirm(lines);
    onOpenChange(false);
  }

  function generateSameSizeRows() {
    if (!kit) return;
    const slotSkuMaps = kit.slots.map((slot) => {
      const modelId = batchModelId[slot.id] || slot.models[0]?.model_id || "";
      const color = batchColor[slot.id];
      const matrix = matrices[modelId];
      const skus = (matrix?.skus ?? []).filter((sku) => {
        const skuColor = sku.color_name?.trim() || sku.color_code?.trim() || "ไม่ระบุสี";
        return !color || skuColor === color;
      });
      const bySize = new Map<string, ModelMatrixSkuRow>();
      for (const sku of skus) {
        const keys = [sku.size_code, sku.size_label].map((value) => value.trim().toUpperCase()).filter(Boolean);
        for (const key of keys) {
          if (!bySize.has(key)) bySize.set(key, sku);
        }
      }
      return { slot, modelId, bySize, skus };
    });
    const first = slotSkuMaps[0];
    if (!first) return;
    const ordered = [...first.skus].sort((left, right) => left.sort_order - right.sort_order || left.size_label.localeCompare(right.size_label, "th"));
    const seen = new Set<string>();
    const nextRows: PairRow[] = [];
    for (const sku of ordered) {
      const sizeKey = normalizeSizeKey(sku);
      if (!sizeKey || seen.has(sizeKey)) continue;
      const matched = slotSkuMaps.map((entry) => {
        const keys = [sku.size_code, sku.size_label, sizeKey].map((value) => value.trim().toUpperCase()).filter(Boolean);
        for (const key of keys) {
          const hit = entry.bySize.get(key);
          if (hit) return hit;
        }
        return null;
      });
      if (matched.some((item) => !item)) continue;
      seen.add(sizeKey);
      const slots: Record<string, PairSlotPick> = {};
      kit.slots.forEach((slot, index) => {
        slots[slot.id] = {
          modelId: slotSkuMaps[index].modelId,
          productId: matched[index]?.product_id ?? "",
        };
      });
      nextRows.push({ key: newRowKey(), slots, qty: "", overridePrice: "", note: "" });
    }
    if (nextRows.length === 0) {
      setError("ยังจับไซส์ตรงกันข้ามช่องไม่ได้ กรุณาเลือกสีและรุ่นให้ครบ");
      return;
    }
    setError(null);
    setPairRows(nextRows);
  }

  function updatePairRow(key: string, patch: Partial<PairRow>) {
    setPairRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function updatePairSlot(rowKey: string, slot: BundleSlot, patch: Partial<PairSlotPick>) {
    setPairRows((current) =>
      current.map((row) => {
        if (row.key !== rowKey) return row;
        const previous = row.slots[slot.id] ?? { modelId: slot.models[0]?.model_id ?? "", productId: "" };
        const nextPick = { ...previous, ...patch };
        if (patch.modelId && patch.modelId !== previous.modelId) {
          const sku = firstSkuFor(matrices[patch.modelId], batchColor[slot.id]);
          nextPick.productId = sku?.product_id ?? "";
        }
        return { ...row, slots: { ...row.slots, [slot.id]: nextPick }, overridePrice: "" };
      }),
    );
  }

  const kitQty = balanced ? slotTotals[0] : 0;
  const pairReady = pairSummary.totalSets > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] w-[min(1180px,calc(100vw-1.5rem))] max-w-none flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 border-b border-slate-100 px-6 py-4">
          <DialogTitle>
            จับคู่ชุดเซ็ต: {kit ? `${kit.kit_code} (${kit.kit_name})` : "กำลังโหลดชุดเซ็ต"}
          </DialogTitle>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          {error ? (
            <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          ) : null}
          {pending && !kit ? (
            <p className="flex items-center gap-2 text-sm text-slate-500">
              <Loader2 className="size-4 animate-spin" />
              กำลังโหลดช่องเสื้อและกางเกง...
            </p>
          ) : null}
          {kit ? (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setPickerMode("PAIR_ROWS")}
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${pickerMode === "PAIR_ROWS" ? "bg-blue-700 text-white" : "bg-slate-100 text-slate-700"}`}
                >
                  ⚡ จับคู่ชุดตามแถว (รองรับข้ามไซส์ & เทียบส่วนลดซื้อชุด)
                </button>
                <button
                  type="button"
                  onClick={() => setPickerMode("MATRIX")}
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${pickerMode === "MATRIX" ? "bg-blue-700 text-white" : "bg-slate-100 text-slate-700"}`}
                >
                  🧮 กรอกจำนวนแยกฝั่งเสื้อ / กางเกง (โหมดดั้งเดิม)
                </button>
              </div>
              {pickerMode === "PAIR_ROWS" ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setGroupMode("PER_PAIR")}
                      className={`rounded-full px-3 py-1 text-xs font-semibold ${groupMode === "PER_PAIR" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"}`}
                    >
                      📋 แยกบรรทัดตามคู่ไซส์ (เหมาะกับใบเสนอราคา/บิลโรงเรียน)
                    </button>
                    <button
                      type="button"
                      onClick={() => setGroupMode("BY_PRICE")}
                      className={`rounded-full px-3 py-1 text-xs font-semibold ${groupMode === "BY_PRICE" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"}`}
                    >
                      📦 รวมเป็นบรรทัดเดียวตามราคาชุด
                    </button>
                  </div>
                  <section className="rounded-xl border border-slate-200 p-3">
                    <p className="text-sm font-semibold text-slate-900">เลือกสีหลัก แล้วสร้างตารางไซส์ตรงกัน</p>
                    <div className="mt-3 grid gap-3 lg:grid-cols-2">
                      {kit.slots.map((slot) => {
                        const modelId = batchModelId[slot.id] ?? slot.models[0]?.model_id ?? "";
                        const matrix = matrices[modelId];
                        const colors = groupByColor(matrix?.skus ?? []);
                        return (
                          <div key={slot.id} className="rounded-lg bg-slate-50 p-3">
                            <p className="text-xs font-semibold text-slate-700">{slot.slot_name}</p>
                            <div className="mt-2 flex flex-wrap gap-2">
                              {slot.models.map((model) => (
                                <button
                                  key={model.model_id}
                                  type="button"
                                  onClick={() => {
                                    const nextColors = groupByColor(matrices[model.model_id]?.skus ?? []);
                                    setBatchModelId((current) => ({ ...current, [slot.id]: model.model_id }));
                                    setBatchColor((current) => ({ ...current, [slot.id]: nextColors[0]?.[0] ?? "" }));
                                  }}
                                  className={`rounded-full px-3 py-1 text-xs font-semibold ${model.model_id === modelId ? "bg-blue-700 text-white" : "bg-white text-slate-700"}`}
                                >
                                  {model.model_code || model.model_name}
                                </button>
                              ))}
                            </div>
                            <select
                              className="mt-2 h-9 w-full rounded-md border border-slate-200 bg-white px-2 text-sm"
                              value={batchColor[slot.id] ?? ""}
                              onChange={(event) => setBatchColor((current) => ({ ...current, [slot.id]: event.target.value }))}
                            >
                              {colors.map(([color]) => (
                                <option key={color} value={color}>{color}</option>
                              ))}
                            </select>
                          </div>
                        );
                      })}
                    </div>
                    <Button type="button" className="mt-3" onClick={generateSameSizeRows}>
                      ⚡ สร้างตารางไซส์ตรงกันอัตโนมัติ (S, M, L, XL, 2XL, 3XL...)
                    </Button>
                  </section>
                  <div className="space-y-3">
                    {pairRows.map((row, rowIndex) => {
                      const choices = resolveChoices(kit, row, matrices);
                      const pricing = choices ? computeExplicitPairPricing(kit.base_price, choices) : null;
                      const effectivePrice = pricing ? rowEffectivePrice(pricing.autoBundlePrice, row.overridePrice) : 0;
                      const overridden = Boolean(row.overridePrice.trim()) && pricing != null && effectivePrice !== pricing.autoBundlePrice;
                      return (
                        <article key={row.key} className="space-y-3 rounded-xl border border-slate-200 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-sm font-semibold text-slate-900">แถวที่ {rowIndex + 1}</p>
                            <button type="button" className="text-xs text-red-600" onClick={() => setPairRows((current) => current.filter((item) => item.key !== row.key))}>
                              ลบแถว
                            </button>
                          </div>
                          <div className="grid gap-3 lg:grid-cols-2">
                            {kit.slots.map((slot) => {
                              const pick = row.slots[slot.id] ?? { modelId: slot.models[0]?.model_id ?? "", productId: "" };
                              const matrix = matrices[pick.modelId];
                              return (
                                <div key={slot.id} className="space-y-2">
                                  <p className="text-xs font-semibold text-slate-600">{slot.slot_name}</p>
                                  {slot.models.length > 1 ? (
                                    <select
                                      className="h-9 w-full rounded-md border border-slate-200 px-2 text-sm"
                                      value={pick.modelId}
                                      onChange={(event) => updatePairSlot(row.key, slot, { modelId: event.target.value })}
                                    >
                                      {slot.models.map((model) => (
                                        <option key={model.model_id} value={model.model_id}>
                                          {model.model_code || model.model_name}
                                        </option>
                                      ))}
                                    </select>
                                  ) : null}
                                  <select
                                    className="h-9 w-full rounded-md border border-slate-200 px-2 text-sm"
                                    value={pick.productId}
                                    onChange={(event) => updatePairSlot(row.key, slot, { productId: event.target.value })}
                                  >
                                    <option value="">เลือก SKU</option>
                                    {(matrix?.skus ?? []).map((sku) => (
                                      <option key={sku.product_id} value={sku.product_id}>
                                        {skuOptionLabel(sku)}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              );
                            })}
                          </div>
                          <div className="grid gap-3 sm:grid-cols-3">
                            <label className="text-xs font-medium text-slate-600">
                              จำนวน (ชุด)
                              <Input
                                type="number"
                                min={0}
                                step={1}
                                className="mt-1"
                                value={row.qty}
                                onChange={(event) => updatePairRow(row.key, { qty: event.target.value })}
                              />
                            </label>
                            <label className="text-xs font-medium text-slate-600">
                              ราคาชุด/หน่วย (บาท)
                              <span className="mt-1 flex gap-2">
                                <Input
                                  type="number"
                                  min={0}
                                  step="0.01"
                                  value={row.overridePrice.trim() ? row.overridePrice : pricing ? String(pricing.autoBundlePrice) : ""}
                                  onChange={(event) => updatePairRow(row.key, { overridePrice: event.target.value })}
                                />
                                {overridden ? (
                                  <Button type="button" variant="outline" onClick={() => updatePairRow(row.key, { overridePrice: "" })}>
                                    คืนราคาอัตโนมัติ
                                  </Button>
                                ) : null}
                              </span>
                            </label>
                            <label className="text-xs font-medium text-slate-600">
                              หมายเหตุท้ายรายการ
                              <Input
                                className="mt-1"
                                value={row.note}
                                placeholder='เช่น อก 56" เอว 44"'
                                onChange={(event) => updatePairRow(row.key, { note: event.target.value })}
                              />
                            </label>
                          </div>
                          {pricing ? (
                            <div className="space-y-1 text-xs">
                              {pricing.standaloneSumPrice > effectivePrice ? (
                                <p className="font-semibold text-emerald-700">
                                  ซื้อแยก {formatMoney(pricing.standaloneSumPrice)}฿ -&gt; ประหยัด {formatMoney(pricing.standaloneSumPrice - effectivePrice)}฿/ชุด
                                </p>
                              ) : null}
                              {pricing.combinedUnitCost > 0 && effectivePrice < pricing.combinedUnitCost ? (
                                <p className="rounded-md bg-amber-50 px-2 py-1 font-semibold text-amber-900">
                                  ⚠️ ราคาชุดต่ำกว่าต้นทุนรวม ({formatMoney(pricing.combinedUnitCost)}฿)
                                </p>
                              ) : null}
                            </div>
                          ) : (
                            <p className="text-xs text-slate-400">เลือก SKU ให้ครบทุกช่องเพื่อคำนวณราคาชุด</p>
                          )}
                        </article>
                      );
                    })}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => kit && setPairRows((current) => [...current, emptyPairRow(kit, matrices, batchModelId, batchColor)])}
                  >
                    + เพิ่มแถวจับคู่ข้ามไซส์ / ไซส์พิเศษ
                  </Button>
                </div>
              ) : (
                <div className="grid gap-4 lg:grid-cols-2">
                  {kit.slots.map((slot) => {
                    const modelId = activeModelId[slot.id] ?? slot.models[0]?.model_id ?? "";
                    const matrix = matrices[modelId];
                    return (
                      <section key={slot.id} className="rounded-xl border border-slate-200 p-3">
                        <h3 className="text-sm font-semibold text-slate-900">{slot.slot_name}</h3>
                        <div className="mt-2 flex flex-wrap gap-2">
                          {slot.models.map((model) => (
                            <button
                              key={model.model_id}
                              type="button"
                              onClick={() =>
                                setActiveModelId((current) => ({
                                  ...current,
                                  [slot.id]: model.model_id,
                                }))
                              }
                              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                                model.model_id === modelId
                                  ? "bg-blue-700 text-white"
                                  : "bg-slate-100 text-slate-700"
                              }`}
                            >
                              {model.model_code || model.model_name}
                              {model.model_price_delta
                                ? ` +${formatMoney(model.model_price_delta)}`
                                : ""}
                            </button>
                          ))}
                        </div>
                        {slot.size_upcharge_rules.length > 0 ? (
                          <p className="mt-2 text-[11px] text-amber-800">
                            ไซส์ใหญ่บวกเพิ่ม:{" "}
                            {slot.size_upcharge_rules
                              .map((rule) => `${rule.size_code} +${formatMoney(rule.amount)}`)
                              .join(", ")}
                          </p>
                        ) : null}
                        {!matrix ? (
                          <p className="mt-3 text-xs text-slate-400">กำลังโหลดสีและไซส์...</p>
                        ) : (
                          <div className="mt-3 space-y-3">
                            {groupByColor(matrix.skus).map(([color, skus]) => (
                              <div key={color}>
                                <p className="text-xs font-semibold text-slate-600">{color}</p>
                                <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-4">
                                  {skus.map((sku) => (
                                    <label key={sku.product_id} className="text-[11px] text-slate-500">
                                      <span className="mb-1 block">{sku.size_label || sku.size_code}</span>
                                      <Input
                                        type="number"
                                        min={0}
                                        step={1}
                                        value={qtyByProductId[sku.product_id] ?? ""}
                                        onChange={(event) =>
                                          setQtyByProductId((current) => ({
                                            ...current,
                                            [sku.product_id]: event.target.value,
                                          }))
                                        }
                                        className="h-8"
                                        aria-label={`${slot.slot_name} ${color} ${sku.size_label}`}
                                      />
                                    </label>
                                  ))}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </section>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}
        </div>
        <DialogFooter className="shrink-0 flex-col items-stretch gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4 sm:flex-col">
          {pickerMode === "PAIR_ROWS" ? (
            <p className="text-sm font-medium text-slate-800">
              รวม {pairSummary.totalSets} ชุด (ตัดสต็อกจริง {pairSummary.totalSets * (kit?.slots.length ?? 0)} ชิ้น) · ยอดรวม {formatMoney(pairSummary.totalAmount)} บาท
              {pairSummary.totalSavings > 0 ? ` · ประหยัดเทียบซื้อแยก ${formatMoney(pairSummary.totalSavings)} บาท` : ""}
            </p>
          ) : (
            <p className="text-sm font-medium text-slate-800">
              {(kit?.slots ?? []).map((slot, index) => (
                <span key={slot.id}>
                  {index > 0 ? " | " : ""}
                  {slot.slot_name}รวม: {slotTotals[index] ?? 0} ตัว
                </span>
              ))}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              ยกเลิก
            </Button>
            {pickerMode === "PAIR_ROWS" ? (
              <Button type="button" disabled={!pairReady || pending} onClick={confirmPairs}>
                + เพิ่มชุดเซ็ตลงเอกสาร ({pairSummary.totalSets} ชุด)
              </Button>
            ) : (
              <Button type="button" disabled={!balanced || pending} onClick={confirmMatrix}>
                + เพิ่มชุดกีฬาลงบิล ({kitQty} ชุด)
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
