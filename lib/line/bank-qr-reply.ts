import { replyLineMessages } from "@/lib/line/line-oa";
import { convertMapUploadToLineSafeImage } from "@/lib/holding/map-image-jpeg";
import { isSchemaUnavailable, schemaAdmin } from "@/lib/holding/schema-db";
import { resolveCanonicalProductionBaseUrl } from "@/lib/line/line-target";
import type { WorkspaceKey } from "@/types/holding";

type BankQrRow = {
  id: string;
  bank_name: string;
  bank_code?: string | null;
  account_name: string;
  account_no: string;
  promptpay_note: string | null;
  qr_label: string | null;
  qr_image_url: string | null;
  account_channel: string | null;
  is_primary_company: boolean;
  branch_code?: string | null;
  business_unit_code?: string | null;
  legal_entity_id?: string | null;
  effectiveBranchCode?: string | null;
  effectiveBusinessUnitCode?: string | null;
  branchNameTh?: string | null;
  brandWords?: string[];
  branchLineAliases?: string[];
  entityNameTh?: string | null;
};

export type BankQrReplyResult = {
  status: "REPLIED_OK" | "REPLIED_FALLBACK" | "SKIPPED" | "FAILED";
  error: string | null;
};

type BranchHint = {
  code: string;
  words: string[];
  bu: "BU_LUCKY_CUP" | "BU_CHATORN";
  brandWords: string[];
};

const BRANCH_HINTS: BranchHint[] = [
  {
    code: "LC-HDY",
    words: ["lc-hdy", "lchdy", "หาดใหญ่", "เพชรเกษม", "hdy", "00001"],
    bu: "BU_LUCKY_CUP",
    brandWords: ["luckycup", "lucky", "ลัคกี้คัพ", "ลัคกี้"],
  },
  {
    code: "LC-PSU",
    words: ["lc-psu", "lcpsu", "psu", "มอ", "ม.อ.", "ทุ่งรี", "โรงช้าง", "คอหงส์", "00002"],
    bu: "BU_LUCKY_CUP",
    brandWords: ["luckycup", "lucky", "ลัคกี้คัพ", "ลัคกี้"],
  },
  {
    code: "CT-KLN",
    words: ["ct-kln", "ctkln", "คลองแงะ", "สะเดา", "kln", "00003"],
    bu: "BU_CHATORN",
    brandWords: ["chatorn", "ชาทร", "ชาทรตะโหมด"],
  },
  {
    code: "CT-BNP",
    words: ["ct-bnp", "ctbnp", "บ้านพรุ", "bnp", "00004"],
    bu: "BU_CHATORN",
    brandWords: ["chatorn", "ชาทร", "ชาทรตะโหมด"],
  },
  {
    code: "CT-NMM",
    words: ["ct-nmm", "ctnmm", "นาหม่อม", "nmm", "00005"],
    bu: "BU_CHATORN",
    brandWords: ["chatorn", "ชาทร", "ชาทรตะโหมด"],
  },
];

function textMessage(text: string): Record<string, unknown> {
  return { type: "text", text: text.slice(0, 4900) };
}

function safeHttps(raw: string | null): string | null {
  const value = String(raw ?? "").trim();
  if (!value.toLowerCase().startsWith("https://") || value.length > 2000) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

function normalizeQrQuery(value: string): string {
  return value.toLowerCase().replace(/[\s\-_.]+/g, "");
}

function queryTokens(query: string): string[] {
  return query
    .split(/[\s\-_./,]+/)
    .map((token) => normalizeQrQuery(token))
    .filter(Boolean);
}

function urlPath(url: string): string {
  return url.split("?")[0]?.toLowerCase() ?? "";
}

function isWebpUrl(url: string): boolean {
  return urlPath(url).endsWith(".webp");
}

function isLineSafeImageUrl(url: string): boolean {
  return /\.(jpe?g|png)$/.test(urlPath(url));
}

function detectLineSafeImageMagic(buf: Buffer): { ext: "jpg" | "png"; contentType: "image/jpeg" | "image/png" } | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", contentType: "image/jpeg" };
  }
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { ext: "png", contentType: "image/png" };
  }
  return null;
}

async function persistLineSafeQrImage(
  row: BankQrRow,
  sourceTable: "mst_bank_accounts" | "holding_bank_accounts",
  bytes: Buffer,
  ext: "jpg" | "png",
  contentType: "image/jpeg" | "image/png",
): Promise<string | null> {
  const path = `holding/line-safe/${row.id}.${ext}`;
  const admin = schemaAdmin();
  const uploaded = await admin.storage.from("payment_qr_codes").upload(path, bytes, {
    contentType,
    upsert: true,
  });
  if (uploaded.error) return null;
  const publicUrl = admin.storage.from("payment_qr_codes").getPublicUrl(path).data.publicUrl;
  if (sourceTable === "mst_bank_accounts") {
    await admin.from("mst_bank_accounts").update({ qr_image_url: publicUrl }).eq("id", row.id);
  } else {
    await admin.schema("holding").from("bank_accounts").update({ qr_image_url: publicUrl }).eq("id", row.id);
  }
  row.qr_image_url = publicUrl;
  return publicUrl;
}

function mapRows(data: unknown): BankQrRow[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const row = value as Record<string, unknown>;
    if (row.is_qr_customer_visible === false) return [];
    const accountNo = String(row.account_no ?? "").trim();
    const bankName = String(row.bank_name ?? "").trim();
    const accountChannel = row.account_channel == null ? null : String(row.account_channel);
    if (!accountNo || !bankName) return [];
    if (/wallet/i.test(accountNo) || accountChannel === "PLATFORM_WALLET") return [];
    const note = row.promptpay_note ?? row.payment_instruction;
    return [{
      id: String(row.id ?? ""),
      bank_name: bankName,
      bank_code: row.bank_code == null ? null : String(row.bank_code),
      account_name: String(row.account_name ?? "").trim() || "-",
      account_no: accountNo,
      promptpay_note: note == null ? null : String(note).trim() || null,
      qr_label: row.qr_label == null ? null : String(row.qr_label).trim() || null,
      qr_image_url: row.qr_image_url == null ? null : String(row.qr_image_url),
      account_channel: accountChannel,
      is_primary_company: row.is_primary_company === true || row.is_default_receiving === true,
      branch_code: row.branch_code == null ? null : String(row.branch_code),
      business_unit_code: row.business_unit_code == null ? null : String(row.business_unit_code),
      legal_entity_id: row.legal_entity_id == null ? null : String(row.legal_entity_id),
    }];
  });
}

function bankHeading(name: string): string {
  return name.startsWith("ธนาคาร") ? name : `ธนาคาร${name}`;
}

function splitAccountNo(accountNo: string): { number: string; note: string | null } {
  const match = accountNo.trim().match(/^(.*?)\s*\((.+)\)\s*$/);
  if (!match) return { number: accountNo.trim(), note: null };
  return { number: match[1].trim() || accountNo.trim(), note: match[2].trim() || null };
}

function accountLines(row: BankQrRow): string {
  const split = splitAccountNo(row.account_no);
  const branchTitle =
    row.branchNameTh ||
    row.effectiveBranchCode ||
    row.branch_code ||
    split.note ||
    "";
  return [
    branchTitle ? `สาขา ${branchTitle}` : "",
    bankHeading(row.bank_name),
    `ชื่อบัญชี: ${row.account_name}`,
    `เลขที่บัญชี: ${split.number}`,
    row.promptpay_note ?? "",
  ].filter(Boolean).join("\n");
}

function hintHaystack(value: string): string {
  return `${value} ${normalizeQrQuery(value)}`.toLowerCase();
}

function inferBranchFromText(value: string): BranchHint | null {
  const hay = hintHaystack(value);
  if (!hay.trim()) return null;
  for (const hint of BRANCH_HINTS) {
    if (hint.words.some((word) => hay.includes(word.toLowerCase()) || hay.includes(normalizeQrQuery(word)))) {
      return hint;
    }
  }
  return null;
}

function hintedBranch(query: string): string | null {
  return inferBranchFromText(query)?.code ?? null;
}

function asStringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  return [];
}

async function enrichHoldingRows(rows: BankQrRow[]): Promise<BankQrRow[]> {
  let branches: Record<string, unknown>[] = [];
  let entities: Record<string, unknown>[] = [];
  try {
    const listed = await schemaAdmin()
      .schema("fnb")
      .from("branches")
      .select("branch_code, branch_name_th, brand_code, line_aliases")
      .limit(50);
    if (!listed.error && Array.isArray(listed.data)) {
      branches = listed.data.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object");
    }
  } catch {
    branches = [];
  }
  try {
    const listed = await schemaAdmin()
      .schema("holding")
      .from("legal_entities")
      .select("id, entity_name_th, line_aliases")
      .limit(50);
    if (!listed.error && Array.isArray(listed.data)) {
      entities = listed.data.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object");
    }
  } catch {
    entities = [];
  }

  const branchByCode = new Map(branches.map((row) => [String(row.branch_code ?? ""), row]));
  const entityById = new Map(entities.map((row) => [String(row.id ?? ""), row]));

  return rows.map((row) => {
    const inferred = inferBranchFromText(
      [row.qr_label, row.account_no, row.promptpay_note, row.branch_code].filter(Boolean).join(" "),
    );
    const effectiveBranchCode = row.branch_code || inferred?.code || null;
    const hint = BRANCH_HINTS.find((item) => item.code === effectiveBranchCode) ?? inferred;
    const effectiveBusinessUnitCode = row.business_unit_code || hint?.bu || null;
    const branch = effectiveBranchCode ? branchByCode.get(effectiveBranchCode) : undefined;
    const entity = row.legal_entity_id ? entityById.get(row.legal_entity_id) : undefined;
    return {
      ...row,
      effectiveBranchCode,
      effectiveBusinessUnitCode,
      branchNameTh: branch ? String(branch.branch_name_th ?? "") || null : null,
      brandWords: hint?.brandWords ?? [],
      branchLineAliases: asStringList(branch?.line_aliases),
      entityNameTh: entity ? String(entity.entity_name_th ?? "") || null : null,
    };
  });
}

function searchHaystack(row: BankQrRow): string {
  const hint = BRANCH_HINTS.find((item) => item.code === (row.effectiveBranchCode || row.branch_code));
  return normalizeQrQuery(
    [
      row.qr_label,
      row.bank_name,
      row.bank_code,
      row.account_name,
      row.account_no,
      row.promptpay_note,
      row.effectiveBranchCode,
      row.effectiveBusinessUnitCode,
      row.branch_code,
      row.business_unit_code,
      row.branchNameTh,
      ...(row.brandWords ?? []),
      ...(hint?.words ?? []),
      ...(hint?.brandWords ?? []),
      ...(row.branchLineAliases ?? []),
      row.entityNameTh,
    ]
      .filter(Boolean)
      .join(" "),
  );
}

function matchesMultiToken(row: BankQrRow, query: string): boolean {
  const tokens = queryTokens(query);
  if (tokens.length === 0) return true;
  const haystack = searchHaystack(row);
  return tokens.every((token) => haystack.includes(token));
}

function accountDigits(accountNo: string): string {
  return splitAccountNo(accountNo).number.replace(/[\s\-_.]+/g, "");
}

function officialCompanyAccount(rows: BankQrRow[]): BankQrRow[] {
  const official = rows.find((row) => accountDigits(row.account_no) === "9020746510");
  if (official) return [official];
  const withQr = rows.find((row) => safeHttps(row.qr_image_url));
  return withQr ? [withQr] : rows.slice(0, 1);
}

function isDefaultSupthaveeQuery(query: string): boolean {
  const normalized = normalizeQrQuery(query);
  return !query.trim() || ["บริษัท", "ทรัพย์ทวี", "supthavee", "ทั้งหมด", "all"].includes(normalized);
}

function selectAccounts(rows: BankQrRow[], query: string): { selected: BankQrRow[]; notice: string | null } {
  const visible = rows.filter((row) => !/wallet/i.test(row.account_no) && row.account_channel !== "PLATFORM_WALLET");
  const trimmed = query.trim();
  const normalized = normalizeQrQuery(trimmed);
  if (!trimmed || normalized === "บริษัท" || normalized === "ทรัพย์ทวี" || normalized === "supthavee") {
    return { selected: officialCompanyAccount(visible), notice: null };
  }
  if (normalized === "ทั้งหมด" || normalized === "all") {
    return { selected: visible.slice(0, 4), notice: null };
  }
  const hinted = hintedBranch(trimmed);
  const matched = visible.filter((row) => {
    if (hinted && (row.effectiveBranchCode || row.branch_code) === hinted) return true;
    return matchesMultiToken(row, trimmed);
  });
  if (matched.length === 0) {
    return {
      selected: [],
      notice: `ไม่พบบัญชี QR ที่ตรงกับ "${trimmed}"\nคำสั่งที่ใช้ได้: #qr บริษัท, #qr UOB, #qr LC-HDY, #qr CT-BNP`,
    };
  }
  return { selected: matched.slice(0, 4), notice: null };
}

async function ensureLineSafeQrImageUrl(
  row: BankQrRow,
  sourceTable: "mst_bank_accounts" | "holding_bank_accounts",
): Promise<string | null> {
  const current = safeHttps(row.qr_image_url);
  if (!current) return null;
  if (isLineSafeImageUrl(current) && !isWebpUrl(current)) return current;
  if (!isWebpUrl(current)) return current;

  try {
    const response = await fetch(current, { cache: "no-store" });
    if (response.ok) {
      const converted = await convertMapUploadToLineSafeImage(
        Buffer.from(await response.arrayBuffer()),
        response.headers.get("content-type") || "image/webp",
      );
      const saved = await persistLineSafeQrImage(row, sourceTable, converted.bytes, converted.ext, converted.contentType);
      if (saved) return saved;
    }
  } catch {
    // Vercel Serverless may fail to load sharp; continue to the image optimizer.
  }

  try {
    const prodBase = resolveCanonicalProductionBaseUrl();
    if (prodBase) {
      const optimized = await fetch(
        `${prodBase}/_next/image?url=${encodeURIComponent(current)}&w=1080&q=90`,
        { cache: "no-store", headers: { Accept: "image/jpeg,image/png;q=0.9" } },
      );
      if (optimized.ok) {
        const buf = Buffer.from(await optimized.arrayBuffer());
        const magic = detectLineSafeImageMagic(buf);
        if (magic) {
          const saved = await persistLineSafeQrImage(row, sourceTable, buf, magic.ext, magic.contentType);
          if (saved) return saved;
        }
      }
    }
  } catch {
    // Keep the original HTTPS QR URL so LINE still receives an image payload.
  }

  return current;
}

async function customerMessages(
  rows: BankQrRow[],
  query: string,
  sourceTable: "mst_bank_accounts" | "holding_bank_accounts",
): Promise<Record<string, unknown>[]> {
  if (rows.length === 0) return [textMessage("ยังไม่มีบัญชี QR ที่เปิดให้ลูกค้าเห็น")];
  const picked = selectAccounts(rows, query);
  if (picked.notice) return [textMessage(picked.notice)];
  if (picked.selected.length === 0) return [textMessage("ยังไม่มีบัญชี QR ที่เปิดให้ลูกค้าเห็น")];
  const images: Record<string, unknown>[] = [];
  for (const row of picked.selected) {
    const url = await ensureLineSafeQrImageUrl(row, sourceTable);
    if (url) images.push({ type: "image", originalContentUrl: url, previewImageUrl: url });
  }
  return [...images, textMessage(picked.selected.map(accountLines).join("\n\n"))].slice(0, 5);
}

async function sendOnce(
  token: string,
  replyToken: string,
  messages: Record<string, unknown>[],
): Promise<BankQrReplyResult> {
  const sent = await replyLineMessages(token, replyToken, messages.slice(0, 5));
  if (sent.ok) return { status: "REPLIED_OK", error: null };
  const textOnly = messages.filter((message) => message.type === "text");
  const hasImage = messages.some((message) => message.type === "image");
  if (hasImage && textOnly.length > 0) {
    const fallback = await replyLineMessages(token, replyToken, textOnly.slice(0, 5));
    if (fallback.ok) return { status: "REPLIED_FALLBACK", error: sent.error };
  }
  return { status: "FAILED", error: sent.error };
}

async function loadSupthaveeAccounts(): Promise<BankQrRow[]> {
  const listed = await schemaAdmin()
    .from("mst_bank_accounts")
    .select("id, bank_name, account_name, account_no, account_channel, promptpay_note, qr_label, qr_image_url, is_primary_company, is_qr_customer_visible, sort_order")
    .eq("is_active", true)
    .eq("is_qr_customer_visible", true)
    .order("is_primary_company", { ascending: false })
    .order("sort_order", { ascending: true })
    .limit(50);
  if (listed.error) return [];
  return mapRows(listed.data);
}

async function loadHoldingAccounts(workspaceKey?: WorkspaceKey): Promise<BankQrRow[]> {
  let query = schemaAdmin()
    .schema("holding")
    .from("bank_accounts")
    .select("id, legal_entity_id, bank_name, bank_code, account_name, account_no, payment_instruction, qr_label, qr_image_url, is_default_receiving, is_qr_customer_visible, sort_order, branch_code, business_unit_code, workspace_key")
    .eq("is_active", true)
    .eq("is_qr_customer_visible", true)
    .order("is_default_receiving", { ascending: false })
    .order("sort_order", { ascending: true })
    .limit(50);
  if (workspaceKey) query = query.eq("workspace_key", workspaceKey);
  const listed = await query;
  if (listed.error) return [];
  return enrichHoldingRows(mapRows(listed.data).filter((row) => !row.account_no.includes("รอระบุ")));
}

function channelBrandScope(channelCode: string | null | undefined): {
  brand: "BU_LUCKY_CUP" | "BU_CHATORN" | null;
  branch: string | null;
} {
  const raw = String(channelCode ?? "").trim().toLowerCase();
  if (!raw) return { brand: null, branch: null };
  const tokens = raw.split(/[^a-z0-9]+/).filter(Boolean);
  const hasCt = raw.includes("chatorn") || tokens.includes("ct") || raw.includes("ct-") || raw.includes("ct_");
  const hasLc = raw.includes("lucky") || tokens.includes("lc") || raw.includes("lc-") || raw.includes("lc_");
  let branch: string | null = null;
  if (tokens.includes("hdy") || raw.includes("hdy")) branch = "LC-HDY";
  else if (tokens.includes("psu") || raw.includes("psu")) branch = "LC-PSU";
  else if (tokens.includes("kln") || raw.includes("kln")) branch = "CT-KLN";
  else if (tokens.includes("bnp") || raw.includes("bnp")) branch = "CT-BNP";
  else if (tokens.includes("nmm") || raw.includes("nmm")) branch = "CT-NMM";
  if (hasCt) return { brand: "BU_CHATORN", branch: branch?.startsWith("CT-") ? branch : null };
  if (hasLc) return { brand: "BU_LUCKY_CUP", branch: branch?.startsWith("LC-") ? branch : null };
  return { brand: null, branch };
}

function rowInBrand(row: BankQrRow, brand: "BU_LUCKY_CUP" | "BU_CHATORN" | null): boolean {
  if (!brand) return true;
  const unit = row.effectiveBusinessUnitCode || row.business_unit_code || "";
  const branch = row.effectiveBranchCode || row.branch_code || "";
  if (brand === "BU_CHATORN") return unit === "BU_CHATORN" || branch.startsWith("CT-");
  return unit === "BU_LUCKY_CUP" || branch.startsWith("LC-");
}

export async function replySupthaveeBankQr(
  token: string,
  replyToken: string,
  query = "",
): Promise<BankQrReplyResult> {
  const supthaveeRows = await loadSupthaveeAccounts();
  if (isDefaultSupthaveeQuery(query)) {
    return sendOnce(token, replyToken, await customerMessages(supthaveeRows, query, "mst_bank_accounts"));
  }
  const local = selectAccounts(supthaveeRows, query);
  if (local.selected.length > 0) {
    return sendOnce(token, replyToken, await customerMessages(supthaveeRows, query, "mst_bank_accounts"));
  }
  const holdingRows = await loadHoldingAccounts();
  const holdingPick = selectAccounts(holdingRows, query);
  if (holdingPick.selected.length > 0) {
    return sendOnce(token, replyToken, await customerMessages(holdingRows, query, "holding_bank_accounts"));
  }
  return sendOnce(token, replyToken, [
    textMessage(`ไม่พบบัญชี QR ที่ตรงกับ "${query.trim()}"\nคำสั่งที่ใช้ได้: #qr บริษัท, #qr UOB, #qr LC-HDY, #qr CT-BNP`),
  ]);
}

export async function replyHoldingBankQr(params: {
  token: string;
  replyToken: string;
  workspaceKey: WorkspaceKey;
  query?: string;
  bankAccountId?: string | null;
  channelCode?: string | null;
  businessUnitCode?: string | null;
  preferredBranchCode?: string | null;
}): Promise<BankQrReplyResult> {
  const listed = await schemaAdmin()
    .schema("holding")
    .from("bank_accounts")
    .select("id, legal_entity_id, bank_name, bank_code, account_name, account_no, payment_instruction, qr_label, qr_image_url, is_default_receiving, is_qr_customer_visible, sort_order, branch_code, business_unit_code")
    .eq("is_active", true)
    .eq("is_qr_customer_visible", true)
    .eq("workspace_key", params.workspaceKey)
    .order("is_default_receiving", { ascending: false })
    .order("sort_order", { ascending: true })
    .limit(50);
  if (listed.error) {
    const message = isSchemaUnavailable(listed.error)
      ? "ยังตั้งค่าการแสดง QR ให้ลูกค้าไม่พร้อม"
      : "อ่านสมุดบัญชีไม่สำเร็จ";
    return sendOnce(params.token, params.replyToken, [textMessage(message)]);
  }

  let rows = await enrichHoldingRows(mapRows(listed.data).filter((row) => !row.account_no.includes("รอระบุ")));
  let bankAccountId = params.bankAccountId ?? null;
  if (!bankAccountId && params.channelCode) {
    try {
      const channel = await schemaAdmin()
        .schema("holding")
        .from("line_channels")
        .select("default_bank_account_id")
        .eq("channel_code", params.channelCode)
        .maybeSingle();
      const channelRow = channel.data && typeof channel.data === "object"
        ? channel.data as { default_bank_account_id?: string | null }
        : null;
      bankAccountId = channelRow?.default_bank_account_id ? String(channelRow.default_bank_account_id) : null;
    } catch {
      bankAccountId = params.bankAccountId ?? null;
    }
  }
  const scope = channelBrandScope(params.channelCode);
  const boundCandidate = bankAccountId ? rows.find((row) => row.id === bankAccountId) : undefined;
  const brand =
    (params.businessUnitCode === "BU_CHATORN" || params.businessUnitCode === "BU_LUCKY_CUP"
      ? params.businessUnitCode
      : null) ||
    scope.brand ||
    (boundCandidate?.effectiveBusinessUnitCode === "BU_CHATORN" || boundCandidate?.effectiveBusinessUnitCode === "BU_LUCKY_CUP"
      ? boundCandidate.effectiveBusinessUnitCode
      : null);
  rows = rows.filter((row) => rowInBrand(row, brand));
  const bound = boundCandidate && rows.some((row) => row.id === boundCandidate.id) ? boundCandidate : undefined;
  rows = rows.map((row) => ({ ...row, is_primary_company: row.is_primary_company || row.id === bankAccountId }));

  const query = params.query ?? "";
  const inferredChannelBranch = scope.branch || bound?.effectiveBranchCode || null;
  if (!query.trim()) {
    if (bound) {
      return sendOnce(params.token, params.replyToken, await customerMessages([bound], "ทั้งหมด", "holding_bank_accounts"));
    }
    const preferredBranch = params.preferredBranchCode || inferredChannelBranch;
    if (preferredBranch) {
      const preferred = rows.filter((row) => (row.effectiveBranchCode || row.branch_code) === preferredBranch);
      if (preferred.length > 0) {
        return sendOnce(params.token, params.replyToken, await customerMessages(preferred, "ทั้งหมด", "holding_bank_accounts"));
      }
    }
    return sendOnce(params.token, params.replyToken, await customerMessages(rows.slice(0, 4), "ทั้งหมด", "holding_bank_accounts"));
  }

  return sendOnce(params.token, params.replyToken, await customerMessages(rows, query, "holding_bank_accounts"));
}
