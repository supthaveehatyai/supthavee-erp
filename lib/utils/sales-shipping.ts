/** ค่าจัดส่งบนบิลขายใหม่เป็นรายการบริการในตาราง และเข้าฐาน VAT ตามโหมดภาษีของเอกสาร */

export const SALES_SHIPPING_LINE_DESCRIPTION = "ค่าจัดส่งสินค้า";
export const SALES_SHIPPING_LINE_UOM = "ครั้ง";

export function isSalesShippingServiceDescription(
  description: string | null | undefined,
): boolean {
  return /^ค่า(จัดส่ง|ขนส่ง)/i.test(String(description ?? "").trim());
}

export const SALES_SHIPPING_METHODS = [
  {
    value: "VAN",
    label: "🚐 ส่งรถตู้",
    shortLabel: "ส่งรถตู้",
  },
  {
    value: "FLASH",
    label: "⚡ Flash Express",
    shortLabel: "Flash Express",
  },
  {
    value: "KERRY",
    label: "📦 Kerry Express",
    shortLabel: "Kerry Express",
  },
  {
    value: "THAILAND_POST",
    label: "📮 ไปรษณีย์ไทย",
    shortLabel: "ไปรษณีย์ไทย",
  },
  {
    value: "OTHER",
    label: "🚚 ขนส่งอื่นๆ",
    shortLabel: "ขนส่งอื่นๆ",
  },
] as const;

export type SalesShippingMethod = (typeof SALES_SHIPPING_METHODS)[number]["value"];

export type SalesShippingFields = {
  shipping_fee: number;
  shipping_method: SalesShippingMethod | null;
  /** EXEMPT when a fee is charged. Shipping never enters the goods VAT base. */
  shipping_vat_mode: "EXEMPT" | "NONE";
  shipping_tracking_no: string | null;
};

export function isSalesShippingMethod(value: string): value is SalesShippingMethod {
  return SALES_SHIPPING_METHODS.some((row) => row.value === value);
}

export function salesShippingMethodLabel(method: string | null | undefined): string {
  const found = SALES_SHIPPING_METHODS.find((row) => row.value === method);
  return found?.shortLabel ?? "ไม่ระบุขนส่ง";
}

export function normalizeSalesShipping(input: {
  shipping_fee?: number | null;
  shipping_method?: string | null;
  shipping_tracking_no?: string | null;
}): SalesShippingFields {
  const feeRaw = Number(input.shipping_fee ?? 0);
  const shipping_fee =
    Number.isFinite(feeRaw) && feeRaw > 0 ? Math.round(feeRaw * 100) / 100 : 0;
  const methodRaw = String(input.shipping_method ?? "").trim().toUpperCase();
  const shipping_method = isSalesShippingMethod(methodRaw) ? methodRaw : null;
  const tracking = String(input.shipping_tracking_no ?? "").trim();
  return {
    shipping_fee,
    shipping_method: shipping_fee > 0 || shipping_method ? shipping_method : null,
    shipping_vat_mode: shipping_fee > 0 ? "EXEMPT" : "NONE",
    shipping_tracking_no: tracking || null,
  };
}
