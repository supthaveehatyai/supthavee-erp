export const SO_AMENDMENT_REASON_CATEGORIES = [
  { value: "ADD_ITEMS_OR_SERVICE", label: "➕ ลูกค้าสั่งเพิ่มจำนวน / เพิ่มรายการสินค้าหรือบริการ" },
  { value: "CHANGE_SHIPPING_METHOD", label: "🚐 เปลี่ยนวิธีรับสินค้า / เพิ่มการจัดส่ง (เช่น รับที่ร้าน -> ส่งรถตู้/ขนส่ง)" },
  { value: "CHANGE_SIZE_OR_SPEC", label: "👕 ลูกค้าขอเปลี่ยนไซส์เสื้อ / สี / รุ่น (ก่อนผลิต)" },
  { value: "REDUCE_OR_CANCEL_PARTIAL", label: "➖ ลูกค้าขอลดจำนวน / ยกเลิกบางรายการ" },
  { value: "PRICE_OR_DISCOUNT_ADJUST", label: "🏷️ ปรับราคา / ส่วนลดตามข้อตกลง" },
  { value: "KEYING_CORRECTION", label: "✏️ แก้ไขข้อผิดพลาดจากการคีย์ข้อมูล" },
] as const;

export type SoAmendmentReasonCategory = (typeof SO_AMENDMENT_REASON_CATEGORIES)[number]["value"];

export type SoAmendmentLineSnapshot = {
  existing_item_id: string | null;
  product_id: string | null;
  sku: string;
  description: string;
  qty: number;
  uom_used: string;
  unit_price: number;
  unit_cost_price: number;
  discount_text: string;
  discount_amount: number;
  line_total: number;
  sort_order: number;
  is_service_item: boolean;
  is_shipping_line: boolean;
  is_locked_production?: boolean;
  production_job_no?: string | null;
  bundle_kit_id?: string | null;
  is_bundle_header?: boolean;
  bundle_components?: { product_id: string; sku: string; description: string; qty: number; unit_cost_price: number }[];
};

export type SoAmendmentDiffRow = {
  kind: "ADDED" | "REMOVED" | "QTY_UP" | "QTY_DOWN" | "PRICE_OR_SPEC_CHANGED" | "HEADER_CHANGED";
  label: string;
  beforeText: string;
  afterText: string;
  amountDelta: number;
};

export type SoAmendmentRecordDto = {
  id: string;
  amendmentNo: string;
  documentId: string;
  docNo: string;
  customerName: string;
  revisionNo: number;
  status: "PENDING" | "AUTO_APPLIED" | "APPROVED" | "REJECTED" | "CANCELLED";
  riskLevel: "LOW" | "HIGH";
  riskReasons: string[];
  reasonCategory: string;
  reasonCategoryLabel: string;
  reasonDetail: string;
  evidenceImageUrl: string | null;
  beforeGrandTotal: number;
  proposedGrandTotal: number;
  depositDeducted: number;
  diffRows: SoAmendmentDiffRow[];
  requestedByName: string;
  createdAt: string;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
};

function money(value: number): string {
  return value.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function lineLabel(row: SoAmendmentLineSnapshot): string {
  return `${row.sku} ${row.description}`.trim();
}

function pushUnique(list: string[], value: string) {
  if (!list.includes(value)) list.push(value);
}

export function evaluateSoAmendmentPolicyB(input: {
  beforeItems: SoAmendmentLineSnapshot[];
  afterItems: SoAmendmentLineSnapshot[];
  beforeHeaderShippingFee: number;
  beforeShippingMethod: string;
  afterShippingMethod: string;
  beforeDiscountAmount: number;
  afterDiscountAmount: number;
  beforeVatType: string;
  afterVatType: string;
  beforeGrandTotal: number;
  afterGrandTotal: number;
  depositDeducted: number;
  paidAmount: number;
  catalogPricesByProductId?: Record<string, number>;
}): {
  blockedError: string | null;
  riskLevel: "LOW" | "HIGH";
  riskReasons: string[];
  diffRows: SoAmendmentDiffRow[];
  hasAnyChange: boolean;
} {
  const floor = Math.round((Math.max(0, input.depositDeducted) + Math.max(0, input.paidAmount)) * 100) / 100;
  if (floor > 0 && input.afterGrandTotal + 0.005 < floor) {
    return {
      blockedError: `ยอดรวมใบสั่งขายใหม่ (฿${input.afterGrandTotal.toLocaleString("th-TH", { minimumFractionDigits: 2 })}) ต้องไม่ต่ำกว่ายอดเงินมัดจำ/รับชำระที่ผูกไว้แล้ว (฿${floor.toLocaleString("th-TH", { minimumFractionDigits: 2 })})`,
      riskLevel: "HIGH",
      riskReasons: [],
      diffRows: [],
      hasAnyChange: false,
    };
  }

  const afterById = new Map(
    input.afterItems
      .filter((row) => row.existing_item_id)
      .map((row) => [String(row.existing_item_id), row]),
  );

  for (const before of input.beforeItems) {
    if (before.is_locked_production !== true || !before.existing_item_id) continue;
    const after = afterById.get(before.existing_item_id);
    if (!after) {
      return {
        blockedError: `ไม่สามารถลบรายการ "${before.sku} ${before.description}" ได้ เนื่องจากส่งเข้าบอร์ดงานผลิต/ใบเบิกช่างไปแล้ว`,
        riskLevel: "HIGH",
        riskReasons: [],
        diffRows: [],
        hasAnyChange: false,
      };
    }
    if ((after.product_id || null) !== (before.product_id || null)) {
      return {
        blockedError: `ไม่สามารถเปลี่ยนรหัสสินค้า/ไซส์ของ "${before.sku}" ที่ส่งเข้างานผลิตแล้วได้`,
        riskLevel: "HIGH",
        riskReasons: [],
        diffRows: [],
        hasAnyChange: false,
      };
    }
    if (after.qty + 0.0001 < before.qty) {
      return {
        blockedError: `ไม่สามารถลดจำนวนของ "${before.sku}" ต่ำกว่า ${before.qty} ${before.uom_used} ได้ เนื่องจากส่งเข้างานผลิตแล้ว`,
        riskLevel: "HIGH",
        riskReasons: [],
        diffRows: [],
        hasAnyChange: false,
      };
    }
  }

  const riskReasons: string[] = [];
  const diffRows: SoAmendmentDiffRow[] = [];
  const beforeGoods = input.beforeItems.filter((row) => !row.is_shipping_line);
  const afterGoods = input.afterItems.filter((row) => !row.is_shipping_line);
  const beforeById = new Map(
    beforeGoods.filter((row) => row.existing_item_id).map((row) => [String(row.existing_item_id), row]),
  );

  for (const before of beforeGoods) {
    if (!before.existing_item_id) continue;
    const after = afterGoods.find((row) => row.existing_item_id === before.existing_item_id);
    if (!after) {
      pushUnique(riskReasons, "ลบรายการสินค้า/บริการเดิม");
      diffRows.push({
        kind: "REMOVED",
        label: lineLabel(before),
        beforeText: `${before.qty} ${before.uom_used} × ฿${money(before.unit_price)}`,
        afterText: "ลบออก",
        amountDelta: -before.line_total,
      });
      continue;
    }
    if ((after.product_id || null) !== (before.product_id || null)) {
      pushUnique(riskReasons, "เปลี่ยนรหัสสินค้า/ไซส์เสื้อ");
      diffRows.push({
        kind: "PRICE_OR_SPEC_CHANGED",
        label: lineLabel(before),
        beforeText: `${before.sku} · ${before.qty} ${before.uom_used}`,
        afterText: `${after.sku} · ${after.qty} ${after.uom_used}`,
        amountDelta: after.line_total - before.line_total,
      });
    }
    if (after.qty + 0.0001 < before.qty) {
      pushUnique(riskReasons, `ลดจำนวนสินค้า (${before.sku}: ${before.qty} → ${after.qty})`);
      diffRows.push({
        kind: "QTY_DOWN",
        label: lineLabel(before),
        beforeText: `${before.qty} ${before.uom_used}`,
        afterText: `${after.qty} ${after.uom_used}`,
        amountDelta: after.line_total - before.line_total,
      });
    } else if (after.qty - 0.0001 > before.qty) {
      diffRows.push({
        kind: "QTY_UP",
        label: lineLabel(before),
        beforeText: `${before.qty} ${before.uom_used}`,
        afterText: `${after.qty} ${after.uom_used}`,
        amountDelta: after.line_total - before.line_total,
      });
    }
    if (after.unit_price + 0.005 < before.unit_price) {
      pushUnique(riskReasons, `ลดราคาต่อหน่วย (${before.sku})`);
      diffRows.push({
        kind: "PRICE_OR_SPEC_CHANGED",
        label: lineLabel(before),
        beforeText: `฿${money(before.unit_price)}`,
        afterText: `฿${money(after.unit_price)}`,
        amountDelta: after.line_total - before.line_total,
      });
    }
    if (after.discount_amount - 0.005 > before.discount_amount) {
      pushUnique(riskReasons, `เพิ่มส่วนลดรายบรรทัด (${before.sku})`);
      diffRows.push({
        kind: "PRICE_OR_SPEC_CHANGED",
        label: lineLabel(before),
        beforeText: `ส่วนลด ฿${money(before.discount_amount)}`,
        afterText: `ส่วนลด ฿${money(after.discount_amount)}`,
        amountDelta: after.line_total - before.line_total,
      });
    }
  }

  for (const after of afterGoods) {
    const isNew = !after.existing_item_id || !beforeById.has(after.existing_item_id);
    if (!isNew) continue;
    diffRows.push({
      kind: "ADDED",
      label: lineLabel(after),
      beforeText: "—",
      afterText: `${after.qty} ${after.uom_used} × ฿${money(after.unit_price)}`,
      amountDelta: after.line_total,
    });
    const catPrice = after.product_id ? Number(input.catalogPricesByProductId?.[after.product_id] ?? 0) : 0;
    if (catPrice > 0 && after.unit_price + 0.005 < catPrice) {
      pushUnique(riskReasons, `ราคาขายต่ำกว่าราคามาตรฐาน (${after.sku}: ฿${after.unit_price} < ฿${catPrice})`);
    }
    if (after.discount_amount > 0.005) {
      pushUnique(riskReasons, `เพิ่มรายการใหม่พร้อมส่วนลด (${after.sku})`);
    }
    if (!after.product_id && after.unit_price <= 0) {
      pushUnique(riskReasons, "เพิ่มรายการบริการราคา 0 บาท (แถมฟรี)");
    }
  }

  const beforeShipFee =
    Math.max(0, Number(input.beforeHeaderShippingFee) || 0) +
    input.beforeItems.filter((row) => row.is_shipping_line).reduce((sum, row) => sum + Number(row.line_total || 0), 0);
  const afterShipFee = input.afterItems
    .filter((row) => row.is_shipping_line)
    .reduce((sum, row) => sum + Number(row.line_total || 0), 0);
  const shippingChanged =
    Math.abs(afterShipFee - beforeShipFee) > 0.005 ||
    (input.afterShippingMethod || "") !== (input.beforeShippingMethod || "");
  if (shippingChanged) {
    diffRows.push({
      kind: "HEADER_CHANGED",
      label: "ค่าจัดส่ง / วิธีรับสินค้า",
      beforeText: `${input.beforeShippingMethod || "NONE"} · ฿${money(beforeShipFee)}`,
      afterText: `${input.afterShippingMethod || "NONE"} · ฿${money(afterShipFee)}`,
      amountDelta: afterShipFee - beforeShipFee,
    });
  }
  if (afterShipFee + 0.005 < beforeShipFee) {
    pushUnique(riskReasons, `ลด/ยกเว้นค่าจัดส่ง (฿${beforeShipFee} → ฿${afterShipFee})`);
  }
  const afterMethod = (input.afterShippingMethod || "").toUpperCase();
  if (
    input.afterShippingMethod &&
    !["", "NONE", "PICKUP", "SELF_PICKUP"].includes(afterMethod) &&
    afterShipFee <= 0 &&
    beforeShipFee <= 0 &&
    input.afterShippingMethod !== input.beforeShippingMethod
  ) {
    pushUnique(riskReasons, "เปลี่ยนเป็นจัดส่งขนส่งโดยไม่คิดค่าจัดส่ง (ส่งฟรี)");
  }

  if (input.afterDiscountAmount - 0.005 > input.beforeDiscountAmount) {
    pushUnique(riskReasons, "เพิ่มส่วนลดท้ายบิล");
    diffRows.push({
      kind: "HEADER_CHANGED",
      label: "ส่วนลดท้ายบิล",
      beforeText: `฿${money(input.beforeDiscountAmount)}`,
      afterText: `฿${money(input.afterDiscountAmount)}`,
      amountDelta: input.beforeDiscountAmount - input.afterDiscountAmount,
    });
  }
  if (input.afterVatType !== input.beforeVatType) {
    pushUnique(riskReasons, `เปลี่ยนประเภทภาษี (${input.beforeVatType} → ${input.afterVatType})`);
    diffRows.push({
      kind: "HEADER_CHANGED",
      label: "ประเภทภาษี",
      beforeText: input.beforeVatType,
      afterText: input.afterVatType,
      amountDelta: input.afterGrandTotal - input.beforeGrandTotal,
    });
  }
  if (input.afterGrandTotal + 0.005 < input.beforeGrandTotal && riskReasons.length === 0) {
    pushUnique(riskReasons, "ยอดรวมสุทธิลดลงจากบิลเดิม");
  }

  return {
    blockedError: null,
    riskLevel: riskReasons.length > 0 ? "HIGH" : "LOW",
    riskReasons,
    diffRows,
    hasAnyChange: diffRows.length > 0,
  };
}
