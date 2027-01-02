import type { BundleKit, BundleSizeUpcharge } from "@/types/bundle-kit";
import type { SalesBundleComponentLine, SalesLineItem } from "@/types/document";
import type { ModelMatrixSkuRow } from "@/types/product-sale";

export type BundleSlotPick = {
  slot_name: string;
  model_price_delta: number;
  size_upcharge_rules: BundleSizeUpcharge[];
  sku: ModelMatrixSkuRow;
  qty: number;
};

function roundMoney(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
}

export function upchargeForSize(
  rules: BundleSizeUpcharge[],
  sizeCode: string,
  sizeLabel: string,
): number {
  const wanted = [sizeCode, sizeLabel]
    .map((value) => value.trim().toUpperCase())
    .filter(Boolean);
  for (const rule of rules) {
    const key = rule.size_code.trim().toUpperCase();
    if (!key) continue;
    if (wanted.includes(key)) return roundMoney(rule.amount);
  }
  return 0;
}

function expandSlot(picks: BundleSlotPick[]): Array<BundleSlotPick & { unitCost: number }> {
  const units: Array<BundleSlotPick & { unitCost: number }> = [];
  for (const pick of picks) {
    const qty = Math.round(Number(pick.qty));
    if (!(qty > 0)) continue;
    const surcharge = upchargeForSize(
      pick.size_upcharge_rules,
      pick.sku.size_code,
      pick.sku.size_label,
    );
    for (let index = 0; index < qty; index += 1) {
      units.push({ ...pick, unitCost: surcharge });
    }
  }
  return units;
}

/**
 * จับคู่ลำดับชิ้นในแต่ละช่อง แล้วรวมชุดที่ราคาต่อหน่วยเท่ากันเป็นแถวหัวชุด
 * แถวลูกเก็บ SKU จริงไว้ตัดสต็อก ราคาขายอยู่ที่แถวแม่เท่านั้น
 */
export function buildBundleBillLines(
  kit: BundleKit,
  slotPicks: BundleSlotPick[][],
): SalesLineItem[] {
  const expanded = slotPicks.map((picks) => expandSlot(picks));
  const kitQty = expanded[0]?.length ?? 0;
  if (kitQty <= 0) return [];
  if (expanded.some((units) => units.length !== kitQty)) return [];

  const groups = new Map<
    string,
    {
      unitPrice: number;
      pairs: Array<Array<BundleSlotPick & { unitCost: number }>>;
    }
  >();

  for (let index = 0; index < kitQty; index += 1) {
    const pair = expanded.map((units) => units[index]);
    const unitPrice = roundMoney(
      kit.base_price +
        pair.reduce(
          (sum, unit) => sum + unit.model_price_delta + unit.unitCost,
          0,
        ),
    );
    const key = unitPrice.toFixed(2);
    const group = groups.get(key) ?? { unitPrice, pairs: [] };
    group.pairs.push(pair);
    groups.set(key, group);
  }

  const label = kit.short_name.trim() || kit.kit_name.trim() || kit.kit_code;
  const lines: SalesLineItem[] = [];

  for (const group of groups.values()) {
    const componentQty = new Map<string, SalesBundleComponentLine>();
    let costTotal = 0;
    for (const pair of group.pairs) {
      for (const unit of pair) {
        costTotal += Number(unit.sku.cost_price ?? 0);
        const existing = componentQty.get(unit.sku.product_id);
        if (existing) {
          existing.qty += 1;
          continue;
        }
        const name = unit.sku.name?.trim() || unit.sku.sku;
        componentQty.set(unit.sku.product_id, {
          product_id: unit.sku.product_id,
          sku: unit.sku.sku,
          description: `↳ ${unit.slot_name} ${unit.sku.sku} ${name}`.trim(),
          qty: 1,
          unit_cost_price: roundMoney(Number(unit.sku.cost_price ?? 0)),
        });
      }
    }
    const qty = group.pairs.length;
    const unitCost = qty > 0 ? roundMoney(costTotal / qty) : 0;
    lines.push({
      key: `bundle-${kit.id}-${group.unitPrice.toFixed(2)}-${Math.random().toString(36).slice(2, 8)}`,
      product_id: null,
      sku: kit.kit_code,
      description: label,
      qty,
      uom_used: "ชุด",
      unit_price: group.unitPrice,
      cost_price: unitCost,
      discount_text: "",
      discount_amount: 0,
      line_total: roundMoney(qty * group.unitPrice),
      image_url: null,
      is_service_item: false,
      is_service: false,
      bundle_kit_id: kit.id,
      is_bundle_header: true,
      bundle_components: [...componentQty.values()],
    });
  }

  return lines;
}

export function salesBundleDraftFields(row: {
  product_id?: string | null;
  is_service_item?: boolean;
  is_bundle_header?: boolean;
  bundle_kit_id?: string | null;
  bundle_components?: SalesBundleComponentLine[];
}) {
  const bundle = row.is_bundle_header === true;
  return {
    product_id: row.product_id?.trim() ? row.product_id : null,
    is_service_item: bundle ? false : !row.product_id || row.is_service_item === true,
    bundle_kit_id: bundle ? row.bundle_kit_id ?? null : null,
    is_bundle_header: bundle,
    bundle_components: bundle ? row.bundle_components ?? [] : undefined,
  };
}

export type BundleLineGroupMode = "PER_PAIR" | "BY_PRICE";

export type ExplicitBundlePairSlotChoice = {
  slot_name: string;
  model_code: string;
  model_price_delta: number;
  size_upcharge_rules: BundleSizeUpcharge[];
  sku: ModelMatrixSkuRow;
};

export type ExplicitBundlePairInput = {
  choices: ExplicitBundlePairSlotChoice[];
  qty: number;
  overrideUnitPrice?: number | null;
  customNote?: string | null;
};

function skuStandaloneRetail(sku: ModelMatrixSkuRow): number {
  const extra = sku as ModelMatrixSkuRow & { retail_price?: number | null };
  if (extra.retail_price != null && Number.isFinite(Number(extra.retail_price))) {
    return Number(extra.retail_price);
  }
  return Number(sku.unit_price ?? 0);
}

export function computeExplicitPairPricing(
  kitBasePrice: number,
  choices: ExplicitBundlePairSlotChoice[],
): {
  autoBundlePrice: number;
  standaloneSumPrice: number;
  combinedUnitCost: number;
  customerSavingsPerSet: number;
} {
  const autoBundlePrice = roundMoney(
    Number(kitBasePrice || 0) +
      choices.reduce(
        (sum, choice) =>
          sum +
          Number(choice.model_price_delta || 0) +
          upchargeForSize(choice.size_upcharge_rules, choice.sku.size_code, choice.sku.size_label),
        0,
      ),
  );
  const standaloneSumPrice = roundMoney(
    choices.reduce((sum, choice) => sum + skuStandaloneRetail(choice.sku), 0),
  );
  const combinedUnitCost = roundMoney(
    choices.reduce((sum, choice) => sum + Number(choice.sku.cost_price ?? 0), 0),
  );
  return {
    autoBundlePrice,
    standaloneSumPrice,
    combinedUnitCost,
    customerSavingsPerSet: roundMoney(Math.max(0, standaloneSumPrice - autoBundlePrice)),
  };
}

function effectivePairUnitPrice(autoBundlePrice: number, overrideUnitPrice?: number | null): number {
  if (overrideUnitPrice == null) return autoBundlePrice;
  const override = Number(overrideUnitPrice);
  if (!Number.isFinite(override) || override < 0) return autoBundlePrice;
  return roundMoney(override);
}

function kitBaseLabel(kit: BundleKit): string {
  return kit.short_name.trim() || kit.kit_name.trim() || kit.kit_code;
}

function pairSizeLabel(choice: ExplicitBundlePairSlotChoice): string {
  return `${choice.slot_name} ${choice.sku.size_label || choice.sku.size_code}`.trim();
}

function addComponent(
  bag: Map<string, SalesBundleComponentLine>,
  choice: ExplicitBundlePairSlotChoice,
  qty: number,
) {
  const existing = bag.get(choice.sku.product_id);
  if (existing) {
    existing.qty += qty;
    return;
  }
  const name = choice.sku.name?.trim() || choice.sku.sku;
  bag.set(choice.sku.product_id, {
    product_id: choice.sku.product_id,
    sku: choice.sku.sku,
    description: `↳ ${choice.slot_name} ${choice.sku.sku} ${name}`.trim(),
    qty,
    unit_cost_price: roundMoney(Number(choice.sku.cost_price ?? 0)),
  });
}

function makeBundleHeaderLine(input: {
  kit: BundleKit;
  description: string;
  qty: number;
  unitPrice: number;
  costPrice: number;
  components: SalesBundleComponentLine[];
}): SalesLineItem {
  return {
    key: `bundle-${input.kit.id}-${input.unitPrice.toFixed(2)}-${Math.random().toString(36).slice(2, 8)}`,
    product_id: null,
    sku: input.kit.kit_code,
    description: input.description,
    qty: input.qty,
    uom_used: "ชุด",
    unit_price: input.unitPrice,
    cost_price: input.costPrice,
    discount_text: "",
    discount_amount: 0,
    line_total: roundMoney(input.qty * input.unitPrice),
    image_url: null,
    is_service_item: false,
    is_service: false,
    bundle_kit_id: input.kit.id,
    is_bundle_header: true,
    bundle_components: input.components,
  };
}

export function buildExplicitBundleBillLines(
  kit: BundleKit,
  pairs: ExplicitBundlePairInput[],
  groupMode: BundleLineGroupMode = "PER_PAIR",
): SalesLineItem[] {
  const valid = pairs
    .map((pair) => ({
      ...pair,
      qty: Math.round(Number(pair.qty)),
      customNote: pair.customNote?.trim() || "",
    }))
    .filter((pair) => pair.qty > 0 && pair.choices.length === kit.slots.length);

  if (valid.length === 0) return [];

  const baseLabel = kitBaseLabel(kit);

  if (groupMode === "BY_PRICE") {
    const groups = new Map<
      string,
      {
        unitPrice: number;
        qty: number;
        costTotal: number;
        components: Map<string, SalesBundleComponentLine>;
      }
    >();
    for (const pair of valid) {
      const pricing = computeExplicitPairPricing(kit.base_price, pair.choices);
      const unitPrice = effectivePairUnitPrice(pricing.autoBundlePrice, pair.overrideUnitPrice);
      const key = unitPrice.toFixed(2);
      const group = groups.get(key) ?? {
        unitPrice,
        qty: 0,
        costTotal: 0,
        components: new Map<string, SalesBundleComponentLine>(),
      };
      group.qty += pair.qty;
      group.costTotal += pricing.combinedUnitCost * pair.qty;
      for (const choice of pair.choices) addComponent(group.components, choice, pair.qty);
      groups.set(key, group);
    }
    return [...groups.values()].map((group) =>
      makeBundleHeaderLine({
        kit,
        description: baseLabel,
        qty: group.qty,
        unitPrice: group.unitPrice,
        costPrice: group.qty > 0 ? roundMoney(group.costTotal / group.qty) : 0,
        components: [...group.components.values()],
      }),
    );
  }

  const groups = new Map<
    string,
    {
      description: string;
      unitPrice: number;
      qty: number;
      costPrice: number;
      components: Map<string, SalesBundleComponentLine>;
    }
  >();
  for (const pair of valid) {
    const pricing = computeExplicitPairPricing(kit.base_price, pair.choices);
    const unitPrice = effectivePairUnitPrice(pricing.autoBundlePrice, pair.overrideUnitPrice);
    const noteSuffix = pair.customNote ? ` ${pair.customNote}` : "";
    const description = `${baseLabel} (${pair.choices.map(pairSizeLabel).join(" + ")})${noteSuffix}`;
    const skuKey = pair.choices.map((choice) => choice.sku.product_id).join("|");
    const key = `${skuKey}|${unitPrice.toFixed(2)}|${pair.customNote}`;
    const group = groups.get(key) ?? {
      description,
      unitPrice,
      qty: 0,
      costPrice: pricing.combinedUnitCost,
      components: new Map<string, SalesBundleComponentLine>(),
    };
    group.qty += pair.qty;
    for (const choice of pair.choices) addComponent(group.components, choice, pair.qty);
    groups.set(key, group);
  }

  return [...groups.values()].map((group) =>
    makeBundleHeaderLine({
      kit,
      description: group.description,
      qty: group.qty,
      unitPrice: group.unitPrice,
      costPrice: group.costPrice,
      components: [...group.components.values()],
    }),
  );
}
