const BASE_SIZE_TOKENS = [
  "3s",
  "2s",
  "ss",
  "xs",
  "s",
  "m",
  "l",
  "xl",
  "ks",
  "km",
  "kl",
  "kxl",
  "js",
  "jm",
  "jl",
  "jxl",
  "f",
];

const NUMBERED_SIZE_TOKENS = [2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => [
  `${n}xl`,
  `${n}l`,
]);

const STANDARD_SIZE_TOKENS = new Set([
  ...BASE_SIZE_TOKENS,
  ...NUMBERED_SIZE_TOKENS,
]);

const SIZE_EQUIVALENT_PAIRS: [string, string][] = [
  ["2l", "2xl"],
  ["3l", "3xl"],
  ["4l", "4xl"],
  ["5l", "5xl"],
  ["6l", "6xl"],
  ["7l", "7xl"],
  ["ss", "xs"],
];

export type SmartSkuSearchItem = {
  sku?: string | null;
  name?: string | null;
  product_name?: string | null;
  color?: string | null;
  size?: string | null;
  vendor_sku?: string | null;
  brand_color_code?: string | null;
  brand_color_name?: string | null;
  model_code?: string | null;
  brand_model_code?: string | null;
  internal_search_keywords?: string | null;
  vendor_id?: string | null;
};

export type SmartSkuSearchContext = {
  vendorId?: string | null;
  ocrHintText?: string | null;
};

export function stripEnglishParenFromThaiText(value: string | null | undefined): string {
  const raw = String(value ?? "").trim();
  if (!raw || !/[\u0E00-\u0E7F]/.test(raw)) return raw;
  return raw
    .replace(/\s*\([A-Za-z][A-Za-z0-9\s./&-]*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function normalizeSizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, "");
}

function sizesEquivalent(left: string, right: string): boolean {
  const a = normalizeSizeToken(left);
  const b = normalizeSizeToken(right);
  if (!a || !b) return false;
  if (a === b) return true;
  return SIZE_EQUIVALENT_PAIRS.some(
    ([first, second]) =>
      (a === first && b === second) || (a === second && b === first),
  );
}

function tokenizeSearch(rawQuery: string): string[] {
  return rawQuery
    .toLowerCase()
    .replace(/\bsize\b/gi, " ")
    .replace(/ไซส์|ไซด์/g, " ")
    .replace(/สี(?=[\u0E00-\u0E7F])/g, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function haystackOf(item: SmartSkuSearchItem): string {
  const brandCode = String(item.brand_color_code ?? "").trim();
  return [
    item.sku,
    item.name,
    item.product_name,
    stripEnglishParenFromThaiText(item.color),
    item.size,
    item.vendor_sku,
    brandCode,
    brandCode ? `#${brandCode}` : "",
    stripEnglishParenFromThaiText(item.brand_color_name),
    item.model_code,
    item.brand_model_code,
    item.internal_search_keywords,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/**
 * Multi-token search across SKU, name, color, size, vendor SKU, and brand aliases.
 * Size words are stripped so "212-30 แดงส้ม L" matches model, color, and size L
 * without also matching XL / 2L / 5L.
 */
export function matchesSmartSkuSearch(
  item: SmartSkuSearchItem,
  rawQuery: string,
): boolean {
  if (!rawQuery.trim()) return true;

  const tokens = tokenizeSearch(rawQuery);
  const haystack = haystackOf(item);
  const strictSize = tokens.length >= 2 && Boolean(item.size?.trim());

  return tokens.every((token) => {
    if (STANDARD_SIZE_TOKENS.has(token) && strictSize) {
      return sizesEquivalent(item.size ?? "", token);
    }
    if (STANDARD_SIZE_TOKENS.has(token) && item.size?.trim()) {
      return (
        sizesEquivalent(item.size ?? "", token) || haystack.includes(token)
      );
    }
    return haystack.includes(token);
  });
}

function compactAlphaNum(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function modelMatchesOcr(item: SmartSkuSearchItem, hint: string): boolean {
  const compactHint = compactAlphaNum(hint);
  const codes = [item.model_code, item.brand_model_code]
    .map((value) => compactAlphaNum(String(value ?? "")))
    .filter((value) => value.length >= 3);
  if (codes.some((code) => compactHint.includes(code))) return true;

  const digitSource = `${item.model_code ?? ""} ${item.brand_model_code ?? ""}`;
  const groups = digitSource.match(/\d{2,}/g) ?? [];
  if (groups.length < 2) return false;
  const hintDigits = hint.replace(/\D/g, "");
  return groups.every((group) => hintDigits.includes(group));
}

function colorMatchesOcr(item: SmartSkuSearchItem, hint: string): boolean {
  const words = hint
    .toLowerCase()
    .split(/[^a-z0-9\u0E00-\u0E7F#]+/)
    .filter(Boolean);
  const code = String(item.brand_color_code ?? "").trim().toLowerCase();
  if (code && (words.includes(code) || words.includes(`#${code}`))) return true;
  const names = [
    stripEnglishParenFromThaiText(item.brand_color_name),
    stripEnglishParenFromThaiText(item.color),
  ].filter((name) => name.length >= 2);
  const lower = hint.toLowerCase();
  return names.some((name) => lower.includes(name.toLowerCase()));
}

function extractOcrSize(hint: string): string {
  const text = hint.toLowerCase();
  const labeled = text.match(/(?:ไซส์|ไซด์|size)\s*([a-z0-9]{1,4})/i);
  if (labeled && STANDARD_SIZE_TOKENS.has(labeled[1].toLowerCase())) {
    return labeled[1].toLowerCase();
  }
  const slashParts = [...text.matchAll(/\/([a-z0-9]{1,4})\b/gi)].map((match) =>
    match[1].toLowerCase(),
  );
  const slashSize = [...slashParts]
    .reverse()
    .find((part) => STANDARD_SIZE_TOKENS.has(part));
  if (slashSize) return slashSize;
  const tokens = text.split(/[^a-z0-9]+/).filter(Boolean);
  const last = tokens[tokens.length - 1] ?? "";
  return STANDARD_SIZE_TOKENS.has(last) ? last : "";
}

export function filterAndRankSmartSkuItems<T extends SmartSkuSearchItem>(
  items: T[],
  rawQuery: string,
  context?: SmartSkuSearchContext,
): { item: T; isOcrSuggested: boolean; score: number }[] {
  const tokens = tokenizeSearch(rawQuery);
  const compactQuery = compactAlphaNum(rawQuery);
  const vendorId = String(context?.vendorId ?? "").trim();
  const ocrHint = String(context?.ocrHintText ?? "").trim();
  const ocrSize = ocrHint ? extractOcrSize(ocrHint) : "";

  const ranked = items
    .filter((item) => matchesSmartSkuSearch(item, rawQuery))
    .map((item) => {
      let score = 0;
      if (vendorId && item.vendor_id && item.vendor_id === vendorId) score += 15;

      const modelHit = ocrHint ? modelMatchesOcr(item, ocrHint) : false;
      const colorHit = modelHit && colorMatchesOcr(item, ocrHint);
      const sizeHit = Boolean(
        ocrSize && item.size && sizesEquivalent(item.size, ocrSize),
      );
      if (modelHit) score += 60;
      if (colorHit) score += 70;
      if (sizeHit) score += 65;

      const brandCode = String(item.brand_color_code ?? "").trim().toLowerCase();
      if (brandCode && tokens.includes(brandCode)) score += 20;
      if (item.size && tokens.some((token) => sizesEquivalent(item.size ?? "", token))) {
        score += 15;
      }
      if (compactQuery && compactAlphaNum(item.sku ?? "").startsWith(compactQuery)) {
        score += 25;
      }

      return {
        item,
        isOcrSuggested: modelHit && colorHit && sizeHit,
        score,
      };
    });

  return ranked.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    return String(left.item.sku ?? "").localeCompare(String(right.item.sku ?? ""));
  });
}
