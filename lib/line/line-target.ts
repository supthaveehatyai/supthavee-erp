export const LINE_OA_ACCOUNT_UID = "Uee615b6b163db49d6ba28eda90f9cea0";
export const H3_LINE_GROUP_ID = "C0c28a7742fec9b94586a43903be60b1a";
export const H3_LINE_GROUP_NAME = "พี่ต๋อง H3-ทรัพย์ทวี(8)";

export function isH3Contact(name: string | null | undefined): boolean {
  return /เอชทรี|h3/i.test(name ?? "");
}

export function extractLineTargetId(value: string | null | undefined): string | null {
  const raw = value?.trim() ?? "";
  if (!raw) return null;
  const fromChat = raw.match(/\/chat\/([A-Za-z0-9]+)/i);
  if (fromChat?.[1]) return fromChat[1];
  if (/^[CUcu][A-Za-z0-9]{10,}$/.test(raw)) return raw;
  return null;
}

export function lineBizChatUrl(oaAccountUid: string, targetId: string): string {
  return `https://chat.line.biz/${oaAccountUid}/chat/${targetId}`;
}

/** Frozen Vercel preview hosts such as `supthavee-2qzy5pxrt-supthavee-erp.vercel.app`. */
const VERCEL_DEPLOYMENT_HASH_URL =
  /^https?:\/\/[a-z0-9-]+-[a-z0-9]{8,12}-[a-z0-9-]+\.vercel\.app(?:[/?#]|$)/i;

export function isVercelDeploymentHashUrl(url: string): boolean {
  return VERCEL_DEPLOYMENT_HASH_URL.test(String(url ?? "").trim());
}

function httpsOrigin(value: string | null | undefined): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const withProtocol = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withProtocol);
    if (url.protocol !== "https:") return null;
    const host = url.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Permanent production base URL.
 * 1) Explicit admin HTTPS URL that is not a Vercel deployment-hash host.
 * 2) `VERCEL_PROJECT_PRODUCTION_URL` (stable alias, updates on every push to main).
 * 3) `NEXT_PUBLIC_APP_URL` only when it is not a deployment-hash host.
 */
export function resolveCanonicalProductionBaseUrl(explicitUrl?: string | null): string | null {
  const explicit = httpsOrigin(explicitUrl);
  if (explicit && !isVercelDeploymentHashUrl(explicit)) return explicit;
  const production = httpsOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  if (production && !isVercelDeploymentHashUrl(production)) return production;
  const app = httpsOrigin(process.env.NEXT_PUBLIC_APP_URL);
  if (app && !isVercelDeploymentHashUrl(app)) return app;
  return null;
}

export function resolveCanonicalLineWebhookEndpoint(explicitUrl?: string | null): string | null {
  const base = resolveCanonicalProductionBaseUrl(explicitUrl);
  if (!base || isVercelDeploymentHashUrl(base)) return null;
  return `${base}/api/line/webhook`;
}

/** Recommended webhook from the permanent Vercel production domain only. */
export function recommendedProductionWebhookUrl(): string | null {
  const production = httpsOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  if (!production || isVercelDeploymentHashUrl(production)) return null;
  return `${production}/api/line/webhook`;
}

/** ข้อความแจ้งโอน 4 บรรทัด สำหรับ LINE OA และปุ่มคัดลอก */
export function vendorTransferNotice(
  vendorName: string,
  paymentDateOnly: string,
  formattedTotalAmount: string,
): string {
  return [
    `เรียน ${vendorName}`,
    "บริษัท ทรัพย์ทวี หาดใหญ่ จำกัด ขอแจ้งโอนชำระค่าสินค้าครับ",
    `วันที่โอน: ${paymentDateOnly}`,
    `ยอดโอนชำระสุทธิ: ${formattedTotalAmount} บาท`,
  ].join("\n");
}

export type LineKnownGroupOption = {
  group_id: string;
  group_name: string | null;
  picture_url: string | null;
  linkedContactId: string | null;
  linkedContactName?: string | null;
  isInternalGroup?: boolean;
  workspaceBadge?: string | null;
  replyReady: boolean;
  replyExpiresAt: string | null;
};

export type LineGroupContactMatch = "LINKED" | "NAME_MATCH";

const LINE_GROUP_NAME_COLLATOR = new Intl.Collator("th", { numeric: true, sensitivity: "base" });

const INTERNAL_OR_FNB_GROUP_PATTERN =
  /(lucky\s*cup|lc[_-](?:hdy|psu)|ชาทร|chatorn|ct[_-](?:kln|bnp|nmm)|ปฏิบัติการหน้าร้าน|grand\s*opening|ศูนย์อนุมัติ|ภายในร้าน)/i;

const CONTACT_STOP_WORDS = [
  "ห้างหุ้นส่วนจำกัด",
  "อิมปอร์ตเอ็กซ์ปอร์ต",
  "สำนักงานใหญ่",
  "การ์เม้นท์",
  "ทรัพย์ทวี",
  "เทรดดิ้ง",
  "บริษัท",
  "จำกัด",
  "สปอร์ต",
  "กรุ๊ป",
  "หจก.",
  "หจก",
  "บจก.",
  "บจก",
];

const CONTACT_ALIAS_PAIRS: Array<[string, string]> = [
  ["เอสทีม", "esteem"],
  ["คาเดนซ่า", "cadenza"],
  ["โอไอซี", "oic"],
  ["แกรนด์", "grand"],
  ["อิมาน", "imane"],
  ["วอริกซ์", "warrix"],
  ["เอชทรี", "h3"],
  ["อัพออน", "upon"],
  ["ซันแม็ก", "sunmax"],
  ["นิวนิตซู", "newnitsu"],
];

export function compareLineGroupNamesAlpha(left: LineKnownGroupOption, right: LineKnownGroupOption): number {
  const leftName = (left.group_name || left.group_id || "").trim();
  const rightName = (right.group_name || right.group_id || "").trim();
  return LINE_GROUP_NAME_COLLATOR.compare(leftName, rightName);
}

export function isInternalOrFnbLineGroup(group: LineKnownGroupOption): boolean {
  if (group.isInternalGroup === true) return true;
  const haystack = `${group.group_name ?? ""} ${group.workspaceBadge ?? ""}`;
  return INTERNAL_OR_FNB_GROUP_PATTERN.test(haystack);
}

function compactLineSearchText(value: string | null | undefined): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[.\-_\s]/g, "");
}

function stripBranchParentheses(value: string): string {
  return value.replace(/\([^)]*\)/g, " ").replace(/（[^）]*）/g, " ");
}

function expandAliasTokens(tokens: string[]): string[] {
  const expanded = new Set(tokens.map((token) => compactLineSearchText(token)).filter(Boolean));
  for (const token of [...expanded]) {
    for (const [thai, english] of CONTACT_ALIAS_PAIRS) {
      const thaiKey = compactLineSearchText(thai);
      const englishKey = compactLineSearchText(english);
      if (token.includes(thaiKey) || token.includes(englishKey)) {
        expanded.add(thaiKey);
        expanded.add(englishKey);
      }
    }
  }
  return [...expanded];
}

function contactSearchKeywords(
  contactName?: string | null,
  contactNickname?: string | null,
): string[] {
  const raw = stripBranchParentheses(`${contactName ?? ""} ${contactNickname ?? ""}`);
  let cleaned = raw;
  for (const stop of CONTACT_STOP_WORDS) {
    cleaned = cleaned.replace(new RegExp(stop.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), " ");
  }
  cleaned = cleaned.replace(/\b\d+\b/g, " ");
  const tokens = cleaned
    .split(/[\s,./\\|+\-]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2 && !/^\d+$/.test(token));
  const compactedWhole = compactLineSearchText(cleaned);
  if (compactedWhole.length >= 2) tokens.push(compactedWhole);
  return expandAliasTokens(tokens).filter((token) => token.length >= 2);
}

function groupSearchHaystack(group: LineKnownGroupOption): string {
  const name = String(group.group_name ?? "").replace(/ทรัพย์ทวี/gi, " ");
  return compactLineSearchText(`${name} ${group.group_id} ${group.linkedContactName ?? ""}`);
}

export function doesLineGroupMatchContact(
  group: LineKnownGroupOption,
  contactId?: string | null,
  contactName?: string | null,
  contactNickname?: string | null,
): LineGroupContactMatch | null {
  const id = contactId?.trim() ?? "";
  if (id && group.linkedContactId === id) return "LINKED";
  if (isInternalOrFnbLineGroup(group)) return null;
  const keywords = contactSearchKeywords(contactName, contactNickname);
  if (keywords.length === 0) return null;
  const haystack = compactLineSearchText(String(group.group_name ?? "").replace(/ทรัพย์ทวี/gi, " "));
  if (!haystack) return null;
  return keywords.some((keyword) => haystack.includes(keyword)) ? "NAME_MATCH" : null;
}

export function matchesLineGroupSearch(group: LineKnownGroupOption, rawQuery: string): boolean {
  const tokens = String(rawQuery ?? "")
    .trim()
    .split(/\s+/)
    .map((token) => compactLineSearchText(token))
    .filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = expandAliasTokens([groupSearchHaystack(group)]).join(" ");
  return tokens.every((token) => {
    const aliases = expandAliasTokens([token]);
    return aliases.some((alias) => haystack.includes(alias));
  });
}

export function partitionAndSortLineGroups(
  groups: LineKnownGroupOption[],
  input: {
    contactId?: string | null;
    contactName?: string | null;
    contactNickname?: string | null;
    query?: string | null;
  },
): {
  recommended: LineKnownGroupOption[];
  standard: LineKnownGroupOption[];
  internal: LineKnownGroupOption[];
} {
  const filtered = groups.filter((group) => matchesLineGroupSearch(group, input.query ?? ""));
  const recommended: LineKnownGroupOption[] = [];
  const standard: LineKnownGroupOption[] = [];
  const internal: LineKnownGroupOption[] = [];
  const linked: LineKnownGroupOption[] = [];
  const named: LineKnownGroupOption[] = [];

  for (const group of filtered) {
    if (isInternalOrFnbLineGroup(group)) {
      internal.push(group);
      continue;
    }
    const match = doesLineGroupMatchContact(
      group,
      input.contactId,
      input.contactName,
      input.contactNickname,
    );
    if (match === "LINKED") linked.push(group);
    else if (match === "NAME_MATCH") named.push(group);
    else standard.push(group);
  }

  linked.sort(compareLineGroupNamesAlpha);
  named.sort(compareLineGroupNamesAlpha);
  recommended.push(...linked, ...named);
  standard.sort(compareLineGroupNamesAlpha);
  internal.sort(compareLineGroupNamesAlpha);
  return { recommended, standard, internal };
}
