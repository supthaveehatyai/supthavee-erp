"use server";

import { revalidatePath } from "next/cache";
import { requireSuperAdmin } from "@/lib/holding/workspace-access";
import { convertMapUploadToLineSafeImage } from "@/lib/holding/map-image-jpeg";
import { isSchemaUnavailable, schemaAdmin, schemaErrorMessage, SCHEMA_SETUP_MESSAGE } from "@/lib/holding/schema-db";
import { normalizeStorefrontHours } from "@/lib/holding/storefront-hours";
import { parseCoordinatesFromMapInput } from "@/lib/system/pure/branch-geofence";
import type {
  FnbBranchRow,
  HoldingActionResult,
  HoldingBankAccountRow,
  HoldingBankQrSettingsInput,
  HoldingBranchProfileRow,
  LegalEntityRow,
  LiffRegistrationRow,
  LineChannelRow,
  WorkspaceKey,
} from "@/types/holding";

const WORKSPACES = new Set<WorkspaceKey>(["supthavee", "fnb", "agri", "prop", "holding"]);
const LEGAL_ENTITY_COLUMNS_BASE =
  "id, entity_code, entity_type, entity_name_th, entity_name_en, tax_id, vat_branch_code, vat_status, pp30_filing_mode, vat_effective_date, registered_capital, incorporation_date, head_office_address, phone, email, logo_url, google_maps_url, map_image_url, map_image_storage_path, landmark_note, line_aliases, signatory_condition, governance_notes, primary_workspace, is_active, sort_order, created_at, updated_at";
const STOREFRONT_COLUMNS =
  "is_hours_published, storefront_hours_json, last_order_before_close_min, holiday_override_start, holiday_override_end, holiday_override_mode, holiday_override_open, holiday_override_close, holiday_override_note, lineman_url, grabfood_url";
const LEGAL_ENTITY_COLUMNS = `${LEGAL_ENTITY_COLUMNS_BASE}, ${STOREFRONT_COLUMNS}`;
const BRANCH_PROFILE_COLUMNS_BASE =
  "branch_code, brand_code, branch_name_th, legal_entity_id, business_unit_code, vat_branch_code, tax_billing_mode, tax_invoice_address_override, branch_status, is_active, address, phone, landmark_note, google_maps_url, map_image_url, map_image_storage_path, line_aliases, opening_time, closing_time, sort_order";
const BRANCH_PROFILE_COLUMNS = `${BRANCH_PROFILE_COLUMNS_BASE}, ${STOREFRONT_COLUMNS}, target_open_date, shift_1_start, shift_1_end, shift_2_start, shift_2_end, roster_free_checkin_enabled, gps_checkin_enabled, gps_latitude, gps_longitude, gps_radius_meters, require_checkin_photo`;
const HOLDING_BANK_COLUMNS =
  "id, legal_entity_id, business_unit_code, workspace_key, branch_code, bank_code, bank_name, account_no, account_name, branch_name, qr_image_url, qr_storage_path, qr_label, is_qr_customer_visible, promptpay_id, payment_instruction, effective_from, effective_to, is_default_receiving, is_active, sort_order, created_at, updated_at";

function rethrowNavigation(error: unknown): void {
  const digest = error && typeof error === "object" && "digest" in error
    ? String((error as { digest?: unknown }).digest ?? "")
    : "";
  if (digest.includes("NEXT_REDIRECT") || digest.includes("NEXT_HTTP_ERROR_FALLBACK")) throw error;
}

function empty<T>(data: T, error: string | null = null, schemaReady = true): HoldingActionResult<T> {
  return { data, error, schemaReady };
}

function asRows(data: unknown): Record<string, unknown>[] {
  return Array.isArray(data)
    ? data.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
    : [];
}

function workspaceOf(value: unknown): WorkspaceKey {
  const key = String(value ?? "holding");
  return WORKSPACES.has(key as WorkspaceKey) ? (key as WorkspaceKey) : "holding";
}

function asciiToken(value: string, fallback: string): string {
  const cleaned = value.toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return cleaned.slice(0, 40) || fallback;
}

function textOrNull(value: unknown): string | null {
  if (value == null) return null;
  const text = String(value).trim();
  return text || null;
}

function numberOrNull(value: unknown): number | null {
  if (value == null || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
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

function qrUrlPath(url: string): string {
  return url.split("?")[0]?.toLowerCase() ?? "";
}

function inferFnbBranchFromAccountText(value: string): { branch: string; unit: "BU_LUCKY_CUP" | "BU_CHATORN" } | null {
  const hay = value.toUpperCase();
  if (/\bLC-HDY\b/.test(hay) || hay.includes("LC-HDY")) return { branch: "LC-HDY", unit: "BU_LUCKY_CUP" };
  if (/\bLC-PSU\b/.test(hay) || hay.includes("LC-PSU")) return { branch: "LC-PSU", unit: "BU_LUCKY_CUP" };
  if (/\bCT-KLN\b/.test(hay) || hay.includes("CT-KLN")) return { branch: "CT-KLN", unit: "BU_CHATORN" };
  if (/\bCT-BNP\b/.test(hay) || hay.includes("CT-BNP")) return { branch: "CT-BNP", unit: "BU_CHATORN" };
  if (/\bCT-NMM\b/.test(hay) || hay.includes("CT-NMM")) return { branch: "CT-NMM", unit: "BU_CHATORN" };
  return null;
}

async function cloneBuiltinLineCommands(channelCode: string, workspace: WorkspaceKey): Promise<void> {
  const existing = await schemaAdmin()
    .schema("holding")
    .from("line_oa_commands")
    .select("id, command_key, handler_type")
    .eq("channel_code", channelCode)
    .limit(50);
  const rows = asRows(existing.data);
  if (rows.some((row) => String(row.handler_type ?? "") === "SYSTEM_BUILTIN" || String(row.command_key ?? "") === "qr")) {
    return;
  }
  const lower = channelCode.toLowerCase();
  const template =
    workspace === "fnb"
      ? /chatorn|ct[-_]|ctbnp|ctkln|ctnmm/.test(lower)
        ? "FNB_CHATORN"
        : "FNB_LUCKY_CUP"
      : workspace === "supthavee"
        ? "SUPTHAVEE_MAIN"
        : workspace === "prop"
          ? "PROP_RENTAL"
          : workspace === "agri"
            ? "AGRI_RUBBER"
            : "SUPTHAVEE_MAIN";
  const commandColumns =
    "workspace_key, command_key, aliases, display_syntax, badge_label, badge_tone, audience_scope, handler_type, system_handler_code, description_th, example_chips, reply_mode, reply_text, reply_image_url, reply_link_url, reply_link_label, sort_order, is_active";
  let listed = await schemaAdmin()
    .schema("holding")
    .from("line_oa_commands")
    .select(commandColumns)
    .eq("channel_code", template)
    .eq("handler_type", "SYSTEM_BUILTIN")
    .limit(50);
  if (asRows(listed.data).length === 0 && template !== "FNB_LUCKY_CUP" && workspace === "fnb") {
    listed = await schemaAdmin()
      .schema("holding")
      .from("line_oa_commands")
      .select(commandColumns)
      .eq("channel_code", "FNB_LUCKY_CUP")
      .eq("handler_type", "SYSTEM_BUILTIN")
      .limit(50);
  }
  const copies = asRows(listed.data).map((row) => ({
    ...row,
    channel_code: channelCode,
    workspace_key: workspace,
  }));
  if (copies.length === 0) return;
  await schemaAdmin().schema("holding").from("line_oa_commands").insert(copies);
}

function aliasesOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  const text = String(value ?? "").trim();
  return text ? text.split(",").map((item) => item.trim()).filter(Boolean) : [];
}

function padVatBranch(value: unknown, fallback = "00000"): string {
  const digits = String(value ?? "").replace(/\D/g, "");
  return (digits || fallback).padStart(5, "0").slice(-5);
}

function columnMissing(error: { code?: string; message?: string } | null): boolean {
  const code = String(error?.code ?? "");
  const message = String(error?.message ?? "");
  return code === "42703" || code === "PGRST204" || /column|schema cache/i.test(message);
}

function dateOrNull(value: unknown): string | null {
  const text = textOrNull(value);
  return text ? text.slice(0, 10) : null;
}

function holidayModeOf(value: unknown): "CLOSED" | "CUSTOM_HOURS" | null {
  const mode = String(value ?? "");
  return mode === "CLOSED" || mode === "CUSTOM_HOURS" ? mode : null;
}

function httpsField(value: unknown, label: string): { url: string | null; error: string | null } {
  const text = textOrNull(value);
  if (!text) return { url: null, error: null };
  return text.toLowerCase().startsWith("https://") ? { url: text, error: null } : { url: null, error: `${label}ต้องขึ้นต้นด้วย https://` };
}

function storefrontFields(row: Record<string, unknown>) {
  const hours = row.storefront_hours_json;
  return {
    is_hours_published: row.is_hours_published === true,
    storefront_hours_json: hours && typeof hours === "object" && !Array.isArray(hours) ? hours as Record<string, unknown> : {},
    last_order_before_close_min: numberOrNull(row.last_order_before_close_min),
    holiday_override_start: dateOrNull(row.holiday_override_start),
    holiday_override_end: dateOrNull(row.holiday_override_end),
    holiday_override_mode: holidayModeOf(row.holiday_override_mode),
    holiday_override_open: textOrNull(row.holiday_override_open)?.slice(0, 5) ?? null,
    holiday_override_close: textOrNull(row.holiday_override_close)?.slice(0, 5) ?? null,
    holiday_override_note: textOrNull(row.holiday_override_note),
    lineman_url: textOrNull(row.lineman_url),
    grabfood_url: textOrNull(row.grabfood_url),
  };
}

function storefrontPayload(formData: FormData): { payload: Record<string, unknown>; error: string | null } {
  const lineman = httpsField(formData.get("lineman_url"), "ลิงก์ LINE MAN ");
  const grab = httpsField(formData.get("grabfood_url"), "ลิงก์ GrabFood ");
  if (lineman.error || grab.error) return { payload: {}, error: lineman.error || grab.error };
  const raw = String(formData.get("storefront_hours_json") ?? "");
  let parsed: unknown = null;
  if (raw.trim()) {
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
  }
  const hours = normalizeStorefrontHours(parsed);
  const lastOrder = numberOrNull(formData.get("last_order_before_close_min"));
  return {
    error: null,
    payload: {
      is_hours_published: String(formData.get("is_hours_published") ?? "") === "true",
      storefront_hours_json: hours,
      last_order_before_close_min: lastOrder != null && lastOrder > 0 ? Math.round(lastOrder) : null,
      holiday_override_start: dateOrNull(formData.get("holiday_override_start")),
      holiday_override_end: dateOrNull(formData.get("holiday_override_end")),
      holiday_override_mode: holidayModeOf(formData.get("holiday_override_mode")),
      holiday_override_open: textOrNull(formData.get("holiday_override_open")),
      holiday_override_close: textOrNull(formData.get("holiday_override_close")),
      holiday_override_note: textOrNull(formData.get("holiday_override_note")),
      lineman_url: lineman.url,
      grabfood_url: grab.url,
    },
  };
}

function thaiTaxIdValid(value: string): boolean {
  if (!/^\d{13}$/.test(value)) return false;
  let sum = 0;
  for (let index = 0; index < 12; index += 1) sum += Number(value[index]) * (13 - index);
  return (11 - (sum % 11)) % 10 === Number(value[12]);
}

function entityFromRow(row: Record<string, unknown>): LegalEntityRow {
  return {
    id: String(row.id),
    entity_code: String(row.entity_code ?? ""),
    entity_type: textOrNull(row.entity_type),
    entity_name_th: String(row.entity_name_th ?? ""),
    entity_name_en: textOrNull(row.entity_name_en),
    tax_id: textOrNull(row.tax_id),
    vat_branch_code: textOrNull(row.vat_branch_code),
    vat_status: textOrNull(row.vat_status),
    pp30_filing_mode: textOrNull(row.pp30_filing_mode),
    vat_effective_date: textOrNull(row.vat_effective_date),
    registered_capital: numberOrNull(row.registered_capital),
    incorporation_date: textOrNull(row.incorporation_date),
    head_office_address: textOrNull(row.head_office_address),
    phone: textOrNull(row.phone),
    email: textOrNull(row.email),
    logo_url: textOrNull(row.logo_url),
    google_maps_url: textOrNull(row.google_maps_url),
    map_image_url: textOrNull(row.map_image_url),
    map_image_storage_path: textOrNull(row.map_image_storage_path),
    landmark_note: textOrNull(row.landmark_note),
    line_aliases: aliasesOf(row.line_aliases),
    ...storefrontFields(row),
    signatory_condition: textOrNull(row.signatory_condition),
    governance_notes: textOrNull(row.governance_notes),
    primary_workspace: row.primary_workspace == null ? null : workspaceOf(row.primary_workspace),
    is_active: row.is_active !== false,
    sort_order: Number(row.sort_order ?? 0) || 0,
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

export async function listLegalEntitiesAction(): Promise<HoldingActionResult<LegalEntityRow[]>> {
  try {
    await requireSuperAdmin();
    const full = await schemaAdmin().schema("holding").from("legal_entities").select(LEGAL_ENTITY_COLUMNS).order("sort_order", { ascending: true }).order("entity_code", { ascending: true }).limit(100);
    const listed = full.error && columnMissing(full.error)
      ? await schemaAdmin().schema("holding").from("legal_entities").select(LEGAL_ENTITY_COLUMNS_BASE).order("sort_order", { ascending: true }).order("entity_code", { ascending: true }).limit(100)
      : full;
    if (listed.error) return empty([], schemaErrorMessage(listed.error, "อ่านทะเบียนนิติบุคคลไม่สำเร็จ"), !isSchemaUnavailable(listed.error));
    const notice = full.error && !listed.error ? "ฐานข้อมูลยังไม่มีคอลัมน์เวลาทำการของนิติบุคคล — แสดงข้อมูลพื้นฐาน" : null;
    return empty(asRows(listed.data).map(entityFromRow), notice);
  } catch (error) {
    rethrowNavigation(error);
    return empty([], error instanceof Error ? error.message : "อ่านทะเบียนนิติบุคคลไม่สำเร็จ", false);
  }
}

export async function saveLegalEntityAction(
  formData: FormData,
): Promise<HoldingActionResult<{ ok: boolean }>> {
  try {
    await requireSuperAdmin();
    const id = String(formData.get("id") ?? "").trim();
    const taxId = textOrNull(formData.get("tax_id"));
    const maps = httpsField(formData.get("google_maps_url"), "ลิงก์ Google Maps ");
    const storefront = storefrontPayload(formData);
    if (taxId && !thaiTaxIdValid(taxId)) return empty({ ok: false }, "เลขประจำตัวผู้เสียภาษีต้องครบ 13 หลักและผ่านการตรวจ Modulo-11");
    if (maps.error) return empty({ ok: false }, maps.error);
    if (storefront.error) return empty({ ok: false }, storefront.error);
    const payload = {
      entity_code: asciiToken(String(formData.get("entity_code") ?? ""), ""),
      entity_type: textOrNull(formData.get("entity_type")) || "COMPANY",
      entity_name_th: String(formData.get("entity_name_th") ?? "").trim(),
      entity_name_en: textOrNull(formData.get("entity_name_en")),
      tax_id: taxId,
      vat_branch_code: padVatBranch(formData.get("vat_branch_code")),
      vat_status: textOrNull(formData.get("vat_status")),
      head_office_address: textOrNull(formData.get("head_office_address")),
      phone: textOrNull(formData.get("phone")),
      email: textOrNull(formData.get("email")),
      landmark_note: textOrNull(formData.get("landmark_note")),
      google_maps_url: maps.url,
      line_aliases: aliasesOf(formData.get("line_aliases")),
      primary_workspace: workspaceOf(formData.get("primary_workspace")),
      signatory_condition: textOrNull(formData.get("signatory_condition")),
      is_active: String(formData.get("is_active") ?? "true") !== "false",
      ...storefront.payload,
    };
    if (!payload.entity_code || !payload.entity_name_th) {
      return empty({ ok: false }, "กรุณาระบุรหัส ASCII และชื่อนิติบุคคล");
    }
    const table = schemaAdmin().schema("holding").from("legal_entities");
    const saved = id
      ? await table.update(payload).eq("id", id)
      : await table.insert(payload);
    if (saved.error) {
      return empty({ ok: false }, schemaErrorMessage(saved.error, "บันทึกนิติบุคคลไม่สำเร็จ"), !isSchemaUnavailable(saved.error));
    }
    revalidatePath("/holding/entities");
    return empty({ ok: true });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ ok: false }, error instanceof Error ? error.message : "บันทึกนิติบุคคลไม่สำเร็จ", false);
  }
}

function branchProfileFromRow(row: Record<string, unknown>): HoldingBranchProfileRow {
  const mode = String(row.tax_billing_mode ?? "BRANCH_OWN") === "HEAD_OFFICE" ? "HEAD_OFFICE" : "BRANCH_OWN";
  const status = String(row.branch_status ?? "");
  return {
    branch_code: String(row.branch_code ?? ""),
    brand_code: String(row.brand_code ?? ""),
    branch_name_th: String(row.branch_name_th ?? ""),
    legal_entity_id: String(row.legal_entity_id ?? ""),
    business_unit_code: String(row.business_unit_code ?? ""),
    vat_branch_code: padVatBranch(row.vat_branch_code, "00000"),
    tax_billing_mode: mode,
    tax_invoice_address_override: textOrNull(row.tax_invoice_address_override),
    branch_status: status,
    is_active: row.is_active === false || status === "INACTIVE" ? false : true,
    address: textOrNull(row.address),
    phone: textOrNull(row.phone),
    landmark_note: textOrNull(row.landmark_note),
    google_maps_url: textOrNull(row.google_maps_url),
    map_image_url: textOrNull(row.map_image_url),
    map_image_storage_path: textOrNull(row.map_image_storage_path),
    line_aliases: aliasesOf(row.line_aliases),
    opening_time: textOrNull(row.opening_time),
    closing_time: textOrNull(row.closing_time),
    sort_order: Number(row.sort_order ?? 0) || 0,
    ...storefrontFields(row),
    target_open_date: dateOrNull(row.target_open_date),
    roster_free_checkin_enabled: row.roster_free_checkin_enabled === true,
    gps_checkin_enabled: row.gps_checkin_enabled === true,
    gps_latitude: row.gps_latitude == null || row.gps_latitude === "" ? null : Number(row.gps_latitude),
    gps_longitude: row.gps_longitude == null || row.gps_longitude === "" ? null : Number(row.gps_longitude),
    gps_radius_meters: Math.max(20, Math.min(5000, Math.round(Number(row.gps_radius_meters) || 100))),
    require_checkin_photo: row.require_checkin_photo === true,
    shift_1_start: textOrNull(row.shift_1_start),
    shift_1_end: textOrNull(row.shift_1_end),
    shift_2_start: textOrNull(row.shift_2_start),
    shift_2_end: textOrNull(row.shift_2_end),
  };
}

function clockOrNull(value: unknown): string | null {
  const text = textOrNull(value);
  if (!text) return null;
  const match = text.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  return `${match[1].padStart(2, "0")}:${match[2]}:00`;
}

function coordOrNull(value: unknown): number | null {
  const text = textOrNull(value);
  if (!text) return null;
  const num = Number(text);
  return Number.isFinite(num) ? num : null;
}

export async function listHoldingBranchesProfileAction(): Promise<HoldingActionResult<HoldingBranchProfileRow[]>> {
  try {
    await requireSuperAdmin();
    const full = await schemaAdmin().schema("fnb").from("branches").select(BRANCH_PROFILE_COLUMNS).order("sort_order", { ascending: true }).order("branch_code", { ascending: true }).limit(50);
    const listed = full.error && columnMissing(full.error)
      ? await schemaAdmin().schema("fnb").from("branches").select(BRANCH_PROFILE_COLUMNS_BASE).order("sort_order", { ascending: true }).order("branch_code", { ascending: true }).limit(50)
      : full;
    if (listed.error) return empty([], schemaErrorMessage(listed.error, "อ่านข้อมูลสาขาไม่สำเร็จ"), !isSchemaUnavailable(listed.error));
    const notice = full.error && !listed.error ? "ฐานข้อมูลยังไม่มีคอลัมน์เวลาทำการของสาขา — แสดงข้อมูลพื้นฐาน" : null;
    return empty(asRows(listed.data).map(branchProfileFromRow), notice);
  } catch (error) {
    rethrowNavigation(error);
    return empty([], error instanceof Error ? error.message : "อ่านข้อมูลสาขาไม่สำเร็จ", false);
  }
}

export async function saveHoldingBranchProfileAction(formData: FormData): Promise<HoldingActionResult<{ ok: boolean }>> {
  try {
    await requireSuperAdmin();
    const branchCode = String(formData.get("branch_code") ?? "").trim();
    const maps = httpsField(formData.get("google_maps_url"), "ลิงก์ Google Maps ");
    const storefront = storefrontPayload(formData);
    if (!branchCode) return empty({ ok: false }, "ไม่พบรหัสสาขา");
    if (maps.error) return empty({ ok: false }, maps.error);
    if (storefront.error) return empty({ ok: false }, storefront.error);
    const mode = String(formData.get("tax_billing_mode") ?? "BRANCH_OWN") === "HEAD_OFFICE" ? "HEAD_OFFICE" : "BRANCH_OWN";
    const status = ["ACTIVE", "PRE_OPENING", "PIPELINE", "INACTIVE"].includes(String(formData.get("branch_status") ?? "")) ? String(formData.get("branch_status")) : "ACTIVE";
    const hours = normalizeStorefrontHours(storefront.payload.storefront_hours_json);
    const monday = hours.days["1"];
    let gpsLat = coordOrNull(formData.get("gps_latitude"));
    let gpsLng = coordOrNull(formData.get("gps_longitude"));
    if ((gpsLat == null || gpsLng == null) && maps.url) {
      const parsed = parseCoordinatesFromMapInput(maps.url);
      if (parsed) {
        gpsLat = parsed.lat;
        gpsLng = parsed.lng;
      }
    }
    const shift1Start = clockOrNull(formData.get("shift_1_start"));
    const shift1End = clockOrNull(formData.get("shift_1_end"));
    const shift2Start = clockOrNull(formData.get("shift_2_start"));
    const shift2End = clockOrNull(formData.get("shift_2_end"));
    const saved = await schemaAdmin().schema("fnb").from("branches").update({
      branch_name_th: String(formData.get("branch_name_th") ?? "").trim(),
      legal_entity_id: textOrNull(formData.get("legal_entity_id")),
      vat_branch_code: padVatBranch(formData.get("vat_branch_code")),
      tax_billing_mode: mode,
      tax_invoice_address_override: textOrNull(formData.get("tax_invoice_address_override")),
      branch_status: status,
      address: textOrNull(formData.get("address")),
      phone: textOrNull(formData.get("phone")),
      landmark_note: textOrNull(formData.get("landmark_note")),
      google_maps_url: maps.url,
      line_aliases: aliasesOf(formData.get("line_aliases")),
      target_open_date: dateOrNull(formData.get("target_open_date")),
      ...storefront.payload,
      ...(storefront.payload.is_hours_published === true ? { opening_time: `${monday.open}:00`, closing_time: `${monday.close}:00` } : {}),
      roster_free_checkin_enabled: formData.get("roster_free_checkin_enabled") === "on" || formData.get("roster_free_checkin_enabled") === "true",
      gps_checkin_enabled: formData.get("gps_checkin_enabled") === "on" || formData.get("gps_checkin_enabled") === "true",
      require_checkin_photo: formData.get("require_checkin_photo") === "on" || formData.get("require_checkin_photo") === "true",
      gps_latitude: gpsLat,
      gps_longitude: gpsLng,
      gps_radius_meters: Math.max(20, Math.min(5000, Math.round(Number(formData.get("gps_radius_meters")) || 100))),
      ...(shift1Start ? { shift_1_start: shift1Start } : {}),
      ...(shift1End ? { shift_1_end: shift1End } : {}),
      ...(shift2Start ? { shift_2_start: shift2Start } : {}),
      ...(shift2End ? { shift_2_end: shift2End } : {}),
      updated_at: new Date().toISOString(),
    }).eq("branch_code", branchCode);
    if (saved.error) return empty({ ok: false }, schemaErrorMessage(saved.error, "บันทึกสาขาไม่สำเร็จ"), !isSchemaUnavailable(saved.error));
    revalidatePath("/holding/entities");
    return empty({ ok: true });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ ok: false }, error instanceof Error ? error.message : "บันทึกสาขาไม่สำเร็จ", false);
  }
}

export async function uploadHoldingMapImageAction(formData: FormData): Promise<HoldingActionResult<{ url: string | null }>> {
  try {
    await requireSuperAdmin();
    const targetKind = String(formData.get("target_kind") ?? "") === "BRANCH" ? "BRANCH" : "ENTITY";
    const code = asciiToken(String(formData.get("code") ?? ""), targetKind === "BRANCH" ? "branch" : "entity");
    const file = formData.get("file");
    if (!(file instanceof File) || file.size <= 0 || !file.type.startsWith("image/")) return empty({ url: null }, "กรุณาเลือกไฟล์รูปแผนที่");
    if (file.size > 5 * 1024 * 1024) return empty({ url: null }, "รูปแผนที่ต้องไม่เกิน 5 MB");
    const image = await convertMapUploadToLineSafeImage(Buffer.from(await file.arrayBuffer()), file.type);
    const path = `maps/${code}-${Date.now()}.${image.ext}`;
    const admin = schemaAdmin();
    const tableName = targetKind === "BRANCH" ? "branches" : "legal_entities";
    const schemaName = targetKind === "BRANCH" ? "fnb" : "holding";
    const key = targetKind === "BRANCH" ? "branch_code" : "entity_code";
    const lookupCode = String(formData.get("code") ?? "").trim();
    const current = await admin.schema(schemaName).from(tableName).select("map_image_storage_path").eq(key, lookupCode).limit(1);
    const previous = textOrNull(asRows(current.data)[0]?.map_image_storage_path);
    const uploaded = await admin.storage.from("company_assets").upload(path, image.bytes, { contentType: image.contentType, upsert: true });
    if (uploaded.error) return empty({ url: null }, uploaded.error.message ?? "อัปโหลดรูปแผนที่ไม่สำเร็จ");
    const publicUrl = admin.storage.from("company_assets").getPublicUrl(path).data.publicUrl;
    const updated = await admin.schema(schemaName).from(tableName).update({ map_image_url: publicUrl, map_image_storage_path: path }).eq(key, lookupCode);
    if (updated.error) return empty({ url: null }, schemaErrorMessage(updated.error, "บันทึกรูปแผนที่ไม่สำเร็จ"), !isSchemaUnavailable(updated.error));
    if (previous && previous !== path) await admin.storage.from("company_assets").remove([previous]);
    revalidatePath("/holding/entities");
    return empty({ url: publicUrl });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ url: null }, error instanceof Error ? error.message : "อัปโหลดรูปแผนที่ไม่สำเร็จ", false);
  }
}

export async function removeHoldingMapImageAction(input: { targetKind: "ENTITY" | "BRANCH"; code: string }): Promise<HoldingActionResult<{ ok: boolean }>> {
  try {
    await requireSuperAdmin();
    const code = input.code.trim();
    if (!code) return empty({ ok: false }, "ไม่พบรหัส");
    const admin = schemaAdmin();
    const tableName = input.targetKind === "BRANCH" ? "branches" : "legal_entities";
    const schemaName = input.targetKind === "BRANCH" ? "fnb" : "holding";
    const key = input.targetKind === "BRANCH" ? "branch_code" : "entity_code";
    const current = await admin.schema(schemaName).from(tableName).select("map_image_storage_path").eq(key, code).limit(1);
    const previous = textOrNull(asRows(current.data)[0]?.map_image_storage_path);
    const updated = await admin.schema(schemaName).from(tableName).update({ map_image_url: null, map_image_storage_path: null }).eq(key, code);
    if (updated.error) return empty({ ok: false }, schemaErrorMessage(updated.error, "ลบรูปแผนที่ไม่สำเร็จ"), !isSchemaUnavailable(updated.error));
    if (previous) await admin.storage.from("company_assets").remove([previous]);
    revalidatePath("/holding/entities");
    return empty({ ok: true });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ ok: false }, error instanceof Error ? error.message : "ลบรูปแผนที่ไม่สำเร็จ", false);
  }
}

export async function listHoldingBankAccountsAction(
  workspaceKey?: string,
): Promise<HoldingActionResult<HoldingBankAccountRow[]>> {
  try {
    await requireSuperAdmin();
    let query = schemaAdmin()
      .schema("holding")
      .from("bank_accounts")
      .select(HOLDING_BANK_COLUMNS)
      .order("sort_order", { ascending: true })
      .limit(200);
    if (workspaceKey && WORKSPACES.has(workspaceKey as WorkspaceKey)) {
      query = query.eq("workspace_key", workspaceKey);
    }
    const listed = await query;
    if (listed.error) {
      return empty([], schemaErrorMessage(listed.error, "อ่านสมุดบัญชีไม่สำเร็จ"), !isSchemaUnavailable(listed.error));
    }
    return empty(asRows(listed.data).map((row) => ({
      id: String(row.id),
      legal_entity_id: textOrNull(row.legal_entity_id),
      business_unit_code: textOrNull(row.business_unit_code),
      workspace_key: workspaceOf(row.workspace_key),
      branch_code: textOrNull(row.branch_code),
      bank_code: textOrNull(row.bank_code),
      bank_name: String(row.bank_name ?? ""),
      account_no: String(row.account_no ?? ""),
      account_name: String(row.account_name ?? ""),
      branch_name: textOrNull(row.branch_name),
      qr_image_url: textOrNull(row.qr_image_url),
      qr_storage_path: textOrNull(row.qr_storage_path),
      qr_label: textOrNull(row.qr_label),
      is_qr_customer_visible: row.is_qr_customer_visible === true,
      promptpay_id: textOrNull(row.promptpay_id),
      payment_instruction: textOrNull(row.payment_instruction),
      effective_from: textOrNull(row.effective_from),
      effective_to: textOrNull(row.effective_to),
      is_default_receiving: row.is_default_receiving === true,
      is_active: row.is_active !== false,
      sort_order: Number(row.sort_order ?? 10) || 10,
      created_at: String(row.created_at ?? ""),
      updated_at: String(row.updated_at ?? ""),
    })));
  } catch (error) {
    rethrowNavigation(error);
    return empty([], error instanceof Error ? error.message : "อ่านสมุดบัญชีไม่สำเร็จ", false);
  }
}

export async function saveHoldingBankAccountAction(
  formData: FormData,
): Promise<HoldingActionResult<{ ok: boolean }>> {
  try {
    await requireSuperAdmin();
    const id = String(formData.get("id") ?? "").trim();
    const payload: Record<string, unknown> = {
      legal_entity_id: textOrNull(formData.get("legal_entity_id")),
      business_unit_code: textOrNull(formData.get("business_unit_code")),
      workspace_key: workspaceOf(formData.get("workspace_key")),
      branch_code: textOrNull(formData.get("branch_code")),
      bank_code: textOrNull(formData.get("bank_code")),
      bank_name: String(formData.get("bank_name") ?? "").trim(),
      account_no: String(formData.get("account_no") ?? "").trim(),
      account_name: String(formData.get("account_name") ?? "").trim(),
      branch_name: textOrNull(formData.get("branch_name")),
      promptpay_id: textOrNull(formData.get("promptpay_id")),
      payment_instruction: textOrNull(formData.get("payment_instruction")),
      is_active: String(formData.get("is_active") ?? "true") !== "false",
      is_default_receiving: String(formData.get("is_default_receiving") ?? "") === "true",
      sort_order: Number(formData.get("sort_order") ?? 10) || 10,
    };
    if (String(formData.get("include_qr_settings") ?? "") === "true") {
      payload.qr_label = textOrNull(formData.get("qr_label"));
      payload.is_qr_customer_visible = String(formData.get("is_qr_customer_visible") ?? "") === "true";
    }
    if (!payload.bank_name || !payload.account_no || !payload.account_name) {
      return empty({ ok: false }, "กรุณาระบุธนาคาร เลขบัญชี และชื่อบัญชี");
    }
    if (payload.workspace_key === "fnb" && !payload.branch_code) {
      const inferred = inferFnbBranchFromAccountText(
        [formData.get("qr_label"), payload.account_no, payload.payment_instruction].map((value) => String(value ?? "")).join(" "),
      );
      if (inferred) {
        payload.branch_code = inferred.branch;
        payload.business_unit_code = inferred.unit;
      }
    }
    if (payload.workspace_key === "fnb" && String(payload.branch_code ?? "").startsWith("LC-")) payload.business_unit_code = "BU_LUCKY_CUP";
    if (payload.workspace_key === "fnb" && String(payload.branch_code ?? "").startsWith("CT-")) payload.business_unit_code = "BU_CHATORN";
    const table = schemaAdmin().schema("holding").from("bank_accounts");
    const saved = id ? await table.update(payload).eq("id", id) : await table.insert(payload);
    if (saved.error) {
      return empty({ ok: false }, schemaErrorMessage(saved.error, "บันทึกบัญชีไม่สำเร็จ"), !isSchemaUnavailable(saved.error));
    }
    if (payload.workspace_key === "fnb" && payload.branch_code && payload.is_default_receiving) {
      let accountId = id;
      if (!accountId) {
        const found = await table.select("id").eq("workspace_key", "fnb").eq("account_no", String(payload.account_no ?? "")).limit(1);
        const row = Array.isArray(found.data) ? found.data[0] as { id?: string } : null;
        accountId = String(row?.id ?? "");
      }
      if (accountId) {
        await schemaAdmin().schema("fnb").from("branches").update({ default_bank_account_id: accountId }).eq("branch_code", String(payload.branch_code ?? ""));
      }
    }
    revalidatePath("/holding/bank-accounts");
    return empty({ ok: true });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ ok: false }, error instanceof Error ? error.message : "บันทึกบัญชีไม่สำเร็จ", false);
  }
}

export async function uploadHoldingBankQrAction(
  formData: FormData,
): Promise<HoldingActionResult<{ url: string | null }>> {
  try {
    await requireSuperAdmin();
    const bankId = String(formData.get("bank_account_id") ?? "").trim();
    const workspace = asciiToken(String(formData.get("workspace_key") ?? "holding"), "holding");
    const qrLabel = String(formData.get("qr_label") ?? "").trim();
    const note = String(formData.get("payment_instruction") ?? "").trim();
    const customerVisible = String(formData.get("is_qr_customer_visible") ?? "") === "true";
    const file = formData.get("file");
    if (!bankId) return empty({ url: null }, "ไม่พบรหัสบัญชี");
    if (!(file instanceof File) || file.size <= 0 || !file.type.startsWith("image/")) {
      return empty({ url: null }, "กรุณาเลือกไฟล์รูป QR");
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    const magic = detectLineSafeImageMagic(bytes);
    const image = magic
      ? { bytes, ext: magic.ext, contentType: magic.contentType }
      : await convertMapUploadToLineSafeImage(bytes, file.type);
    const path = `holding/${workspace}/${crypto.randomUUID()}.${image.ext}`;
    const admin = schemaAdmin();
    const uploaded = await admin.storage.from("payment_qr_codes").upload(path, image.bytes, {
      contentType: image.contentType,
      upsert: false,
    });
    if (uploaded.error) return empty({ url: null }, uploaded.error.message ?? "อัปโหลด QR ไม่สำเร็จ");
    const publicUrl = admin.storage.from("payment_qr_codes").getPublicUrl(path).data.publicUrl;
    const skipMeta = String(formData.get("skip_meta_overwrite") ?? "") === "true";
    const payload: Record<string, unknown> = {
      qr_storage_path: path,
      qr_image_url: publicUrl,
    };
    if (!skipMeta) {
      if (formData.has("qr_label")) payload.qr_label = qrLabel || null;
      if (formData.has("payment_instruction")) payload.payment_instruction = note || null;
      if (formData.has("is_qr_customer_visible")) payload.is_qr_customer_visible = Boolean(customerVisible);
    }
    const updated = await admin
      .schema("holding")
      .from("bank_accounts")
      .update(payload)
      .eq("id", bankId);
    if (updated.error) {
      return empty({ url: null }, schemaErrorMessage(updated.error, "บันทึก QR ไม่สำเร็จ"), !isSchemaUnavailable(updated.error));
    }
    revalidatePath("/holding/bank-accounts");
    return empty({ url: publicUrl });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ url: null }, error instanceof Error ? error.message : "อัปโหลด QR ไม่สำเร็จ", false);
  }
}

export async function listLegacyWebpBankQrsAction(): Promise<HoldingActionResult<{
  id: string;
  targetTable: "holding_bank_accounts" | "mst_bank_accounts";
  workspaceKey: string;
  label: string;
  qrImageUrl: string;
}[]>> {
  try {
    await requireSuperAdmin();
    const admin = schemaAdmin();
    const holdingListed = await admin
      .schema("holding")
      .from("bank_accounts")
      .select("id, workspace_key, qr_label, account_no, bank_name, qr_image_url")
      .limit(200);
    const mstListed = await admin
      .from("mst_bank_accounts")
      .select("id, qr_label, account_no, bank_name, qr_image_url")
      .limit(50);
    if (holdingListed.error && mstListed.error) {
      return empty([], schemaErrorMessage(holdingListed.error, "อ่านรูป QR เดิมไม่สำเร็จ"), !isSchemaUnavailable(holdingListed.error));
    }
    const holdingRows = asRows(holdingListed.data).flatMap((row) => {
      const qrImageUrl = String(row.qr_image_url ?? "").trim();
      if (!qrImageUrl || !qrUrlPath(qrImageUrl).endsWith(".webp")) return [];
      return [{
        id: String(row.id ?? ""),
        targetTable: "holding_bank_accounts" as const,
        workspaceKey: String(row.workspace_key ?? "holding"),
        label: String(row.qr_label || row.account_no || row.bank_name || row.id),
        qrImageUrl,
      }];
    });
    const mstRows = asRows(mstListed.data).flatMap((row) => {
      const qrImageUrl = String(row.qr_image_url ?? "").trim();
      if (!qrImageUrl || !qrUrlPath(qrImageUrl).endsWith(".webp")) return [];
      return [{
        id: String(row.id ?? ""),
        targetTable: "mst_bank_accounts" as const,
        workspaceKey: "supthavee",
        label: String(row.qr_label || row.account_no || row.bank_name || row.id),
        qrImageUrl,
      }];
    });
    return empty([...holdingRows, ...mstRows].filter((row) => row.id));
  } catch (error) {
    rethrowNavigation(error);
    return empty([], error instanceof Error ? error.message : "อ่านรูป QR เดิมไม่สำเร็จ", false);
  }
}

export async function saveConvertedJpegBankQrAction(
  formData: FormData,
): Promise<HoldingActionResult<{ url: string | null }>> {
  try {
    await requireSuperAdmin();
    const targetTable = String(formData.get("target_table") ?? "").trim();
    const bankId = String(formData.get("bank_account_id") ?? "").trim();
    const file = formData.get("file");
    if (targetTable !== "holding_bank_accounts" && targetTable !== "mst_bank_accounts") {
      return empty({ url: null }, "ไม่พบตารางบัญชีต้นทาง");
    }
    if (!bankId) return empty({ url: null }, "ไม่พบรหัสบัญชี");
    if (!(file instanceof File) || file.size <= 0) return empty({ url: null }, "กรุณาเลือกไฟล์รูป QR");
    const bytes = Buffer.from(await file.arrayBuffer());
    const magic = detectLineSafeImageMagic(bytes);
    if (!magic) return empty({ url: null }, "ไฟล์ที่แปลงแล้วยังไม่ใช่ JPEG หรือ PNG");
    const path = `holding/line-safe/${bankId}-${Date.now()}.${magic.ext}`;
    const admin = schemaAdmin();
    const uploaded = await admin.storage.from("payment_qr_codes").upload(path, bytes, {
      contentType: magic.contentType,
      upsert: true,
    });
    if (uploaded.error) return empty({ url: null }, uploaded.error.message ?? "อัปโหลด QR ไม่สำเร็จ");
    const publicUrl = admin.storage.from("payment_qr_codes").getPublicUrl(path).data.publicUrl;
    const updated = targetTable === "mst_bank_accounts"
      ? await admin.from("mst_bank_accounts").update({ qr_image_url: publicUrl, qr_storage_path: path }).eq("id", bankId)
      : await admin.schema("holding").from("bank_accounts").update({ qr_image_url: publicUrl, qr_storage_path: path }).eq("id", bankId);
    if (updated.error) {
      return empty({ url: null }, schemaErrorMessage(updated.error, "บันทึก QR ไม่สำเร็จ"), !isSchemaUnavailable(updated.error));
    }
    revalidatePath("/holding/bank-accounts");
    return empty({ url: publicUrl });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ url: null }, error instanceof Error ? error.message : "บันทึก QR ไม่สำเร็จ", false);
  }
}

export async function updateHoldingBankQrSettingsAction(
  input: HoldingBankQrSettingsInput,
): Promise<HoldingActionResult<{ ok: boolean }>> {
  try {
    await requireSuperAdmin();
    const id = input.id.trim();
    if (!id) return empty({ ok: false }, "ไม่พบรหัสบัญชี");
    const updated = await schemaAdmin()
      .schema("holding")
      .from("bank_accounts")
      .update({
        qr_label: input.qr_label?.trim() || null,
        payment_instruction: input.payment_instruction?.trim() || null,
        is_qr_customer_visible: Boolean(input.is_qr_customer_visible),
      })
      .eq("id", id);
    if (updated.error) {
      return empty({ ok: false }, schemaErrorMessage(updated.error, "บันทึกตั้งค่า QR ไม่สำเร็จ"), !isSchemaUnavailable(updated.error));
    }
    revalidatePath("/holding/bank-accounts");
    return empty({ ok: true });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ ok: false }, error instanceof Error ? error.message : "บันทึกตั้งค่า QR ไม่สำเร็จ", false);
  }
}

export async function listLineChannelsAction(): Promise<HoldingActionResult<LineChannelRow[]>> {
  try {
    await requireSuperAdmin();
    const listed = await schemaAdmin()
      .schema("holding")
      .from("line_channels")
      .select("channel_code, workspace_key, oa_basic_id, channel_secret, channel_access_token, liff_id, default_bank_account_id, is_active")
      .order("channel_code", { ascending: true })
      .limit(50);
    if (listed.error) {
      return empty([], schemaErrorMessage(listed.error, "อ่านช่อง LINE ไม่สำเร็จ"), !isSchemaUnavailable(listed.error));
    }
    return empty(asRows(listed.data).map((row) => ({
      channel_code: String(row.channel_code ?? ""),
      workspace_key: workspaceOf(row.workspace_key),
      oa_basic_id: row.oa_basic_id == null ? null : String(row.oa_basic_id),
      channel_secret: row.channel_secret == null ? null : String(row.channel_secret),
      channel_access_token: row.channel_access_token == null ? null : String(row.channel_access_token),
      liff_id: row.liff_id == null ? null : String(row.liff_id),
      default_bank_account_id: row.default_bank_account_id == null ? null : String(row.default_bank_account_id),
      is_active: row.is_active !== false,
    })));
  } catch (error) {
    rethrowNavigation(error);
    return empty([], error instanceof Error ? error.message : "อ่านช่อง LINE ไม่สำเร็จ", false);
  }
}

export async function saveLineChannelAction(
  formData: FormData,
): Promise<HoldingActionResult<{ ok: boolean }>> {
  try {
    await requireSuperAdmin();
    const channelCode = asciiToken(String(formData.get("channel_code") ?? ""), "");
    if (!channelCode) return empty({ ok: false }, "รหัสช่องต้องเป็นภาษาอังกฤษหรือตัวเลข");
    const oaBasicId = String(formData.get("oa_basic_id") ?? "").trim() || null;
    const payload = {
      channel_code: channelCode,
      workspace_key: workspaceOf(formData.get("workspace_key")),
      channel_name: String(formData.get("channel_name") ?? "").trim() || oaBasicId || channelCode,
      oa_basic_id: oaBasicId,
      channel_secret: String(formData.get("channel_secret") ?? "").trim() || null,
      channel_access_token: String(formData.get("channel_access_token") ?? "").trim() || null,
      liff_id: String(formData.get("liff_id") ?? "").trim() || null,
      default_bank_account_id: String(formData.get("default_bank_account_id") ?? "").trim() || null,
      is_active: String(formData.get("is_active") ?? "true") !== "false",
    };
    const saved = await schemaAdmin().schema("holding").from("line_channels").insert(payload);
    if (saved.error && /duplicate|23505/i.test(saved.error.message ?? "")) {
      const updated = await schemaAdmin()
        .schema("holding")
        .from("line_channels")
        .update(payload)
        .eq("channel_code", channelCode);
      if (updated.error) {
        return empty({ ok: false }, schemaErrorMessage(updated.error, "บันทึกช่อง LINE ไม่สำเร็จ"), !isSchemaUnavailable(updated.error));
      }
    } else if (saved.error) {
      return empty({ ok: false }, schemaErrorMessage(saved.error, "บันทึกช่อง LINE ไม่สำเร็จ"), !isSchemaUnavailable(saved.error));
    }
    await cloneBuiltinLineCommands(channelCode, payload.workspace_key);
    revalidatePath("/holding/line-access");
    return empty({ ok: true });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ ok: false }, error instanceof Error ? error.message : "บันทึกช่อง LINE ไม่สำเร็จ", false);
  }
}

export async function listLiffRegistrationsAction(): Promise<HoldingActionResult<LiffRegistrationRow[]>> {
  try {
    await requireSuperAdmin();
    const listed = await schemaAdmin()
      .schema("holding")
      .from("liff_user_registrations")
      .select("id, line_user_id, display_name, channel_code, approval_status, assigned_workspace, assigned_brand_code, branch_code, staff_nickname, is_active, created_at")
      .order("created_at", { ascending: false })
      .limit(200);
    if (listed.error) {
      return empty([], schemaErrorMessage(listed.error, "อ่านคำขอ LIFF ไม่สำเร็จ"), !isSchemaUnavailable(listed.error));
    }
    return empty(asRows(listed.data).map((row) => ({
      id: String(row.id),
      line_user_id: String(row.line_user_id ?? ""),
      display_name: row.display_name == null ? null : String(row.display_name),
      channel_code: String(row.channel_code ?? ""),
      workspace_key: row.assigned_workspace == null ? null : workspaceOf(row.assigned_workspace),
      status: String(row.approval_status ?? "PENDING"),
      assigned_brand_code: row.assigned_brand_code == null ? null : String(row.assigned_brand_code),
      branch_code: row.branch_code == null ? null : String(row.branch_code),
      staff_nickname: row.staff_nickname == null ? null : String(row.staff_nickname),
      is_active: row.is_active !== false,
      created_at: String(row.created_at ?? ""),
    })));
  } catch (error) {
    rethrowNavigation(error);
    return empty([], error instanceof Error ? error.message : "อ่านคำขอ LIFF ไม่สำเร็จ", false);
  }
}

export async function approveLiffRegistrationAction(
  formData: FormData,
): Promise<HoldingActionResult<{ ok: boolean }>> {
  try {
    await requireSuperAdmin();
    const id = String(formData.get("id") ?? "").trim();
    const status = String(formData.get("status") ?? "APPROVED").trim();
    if (!id) return empty({ ok: false }, "ไม่พบคำขอ");
    const workspace = String(formData.get("workspace_key") ?? "");
    const brand = String(formData.get("assigned_brand_code") ?? "");
    const active = String(formData.get("is_active") ?? "true") !== "false";
    const session = await requireSuperAdmin();
    const updated = await schemaAdmin()
      .schema("holding")
      .from("liff_user_registrations")
      .update({
        approval_status: status === "REJECTED" ? "REVOKED" : status,
        assigned_workspace: ["fnb", "agri", "prop", "holding"].includes(workspace) ? workspace : null,
        assigned_brand_code: brand === "LUCKY_CUP" || brand === "CHATORN" ? brand : null,
        branch_code: String(formData.get("branch_code") ?? "").trim() || null,
        staff_nickname: String(formData.get("staff_nickname") ?? "").trim() || null,
        is_active: active,
        deactivated_at: active ? null : new Date().toISOString(),
        deactivated_by: active ? null : session.userId,
        deactivation_reason: active ? null : "ระงับสิทธิ์พนักงานลาออก",
        updated_at: new Date().toISOString(),
      })
      .eq("id", id);
    if (updated.error) {
      return empty({ ok: false }, schemaErrorMessage(updated.error, "อนุมัติสิทธิ์ไม่สำเร็จ"), !isSchemaUnavailable(updated.error));
    }
    revalidatePath("/holding/line-access");
    return empty({ ok: true });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ ok: false }, error instanceof Error ? error.message : "อนุมัติสิทธิ์ไม่สำเร็จ", false);
  }
}

export async function submitLiffRegistrationAction(
  formData: FormData,
): Promise<HoldingActionResult<{ ok: boolean }>> {
  try {
    const lineUserId = asciiToken(String(formData.get("line_user_id") ?? ""), "");
    const channelCode = asciiToken(String(formData.get("channel_code") ?? ""), "");
    if (!lineUserId || !channelCode) {
      return empty({ ok: false }, "กรุณาระบุ LINE user และรหัสช่องเป็นภาษาอังกฤษ");
    }
    const workspace = String(formData.get("workspace_key") ?? "").trim();
    const inserted = await schemaAdmin().schema("holding").from("liff_user_registrations").insert({
      line_user_id: lineUserId,
      display_name: String(formData.get("display_name") ?? "").trim() || null,
      channel_code: channelCode,
      assigned_workspace: ["fnb", "agri", "prop", "holding"].includes(workspace) ? workspace : null,
      approval_status: "PENDING",
    });
    if (inserted.error) {
      return empty(
        { ok: false },
        isSchemaUnavailable(inserted.error) ? SCHEMA_SETUP_MESSAGE : inserted.error.message ?? "ส่งคำขอไม่สำเร็จ",
        !isSchemaUnavailable(inserted.error),
      );
    }
    return empty({ ok: true });
  } catch (error) {
    rethrowNavigation(error);
    return empty({ ok: false }, error instanceof Error ? error.message : "ส่งคำขอไม่สำเร็จ", false);
  }
}

export async function listFnbBranchesAction(): Promise<HoldingActionResult<FnbBranchRow[]>> {
  try {
    await requireSuperAdmin();
    const listed = await schemaAdmin()
      .schema("fnb")
      .from("branches")
      .select("branch_code, branch_name_th, brand_code, branch_status, target_open_date, sort_order")
      .neq("branch_status", "INACTIVE")
      .order("sort_order", { ascending: true })
      .limit(50);
    if (listed.error) {
      return empty([], schemaErrorMessage(listed.error, "อ่านสาขาเครื่องดื่มไม่สำเร็จ"), !isSchemaUnavailable(listed.error));
    }
    return empty(asRows(listed.data).map((row) => {
      const brandCode = String(row.brand_code ?? "");
      const status = String(row.branch_status ?? "");
      return {
        id: String(row.branch_code ?? ""),
        branch_code: String(row.branch_code ?? ""),
        branch_name: String(row.branch_name_th ?? ""),
        brand_code: brandCode,
        brand_name: brandCode === "LUCKY_CUP" ? "Lucky Cup" : brandCode === "CHATORN" ? "ชาทรตะโหมด" : brandCode,
        is_active: status !== "INACTIVE",
        countdown_until: row.target_open_date == null ? null : String(row.target_open_date),
      };
    }));
  } catch (error) {
    rethrowNavigation(error);
    return empty([], error instanceof Error ? error.message : "อ่านสาขาเครื่องดื่มไม่สำเร็จ", false);
  }
}

export async function resolveGoogleMapsShortUrlCoordinatesAction(rawUrl: string): Promise<HoldingActionResult<{ lat: number | null; lng: number | null; expandedUrl: string | null }>> {
  const blank = { lat: null as number | null, lng: null as number | null, expandedUrl: null as string | null };
  try {
    await requireSuperAdmin();
    const raw = String(rawUrl ?? "").trim();
    const direct = parseCoordinatesFromMapInput(raw);
    if (direct) return empty({ lat: direct.lat, lng: direct.lng, expandedUrl: raw });
    if (!raw.startsWith("https://")) return empty(blank, "ลิงก์แผนที่ต้องขึ้นต้นด้วย https://");
    const response = await fetch(raw, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(6000) });
    const expandedUrl = response.url || raw;
    const fromUrl = parseCoordinatesFromMapInput(expandedUrl);
    if (fromUrl) return empty({ lat: fromUrl.lat, lng: fromUrl.lng, expandedUrl });
    const html = await response.text();
    const mapsHref = html.match(/https:\/\/www\.google\.com\/maps[^"'\\\s]*/i)?.[0] || "";
    const fromHtml = parseCoordinatesFromMapInput(mapsHref) || parseCoordinatesFromMapInput(html);
    if (fromHtml) return empty({ lat: fromHtml.lat, lng: fromHtml.lng, expandedUrl });
    return empty({ lat: null, lng: null, expandedUrl }, "ไม่พบพิกัดในลิงก์ Google Maps นี้");
  } catch (error) {
    rethrowNavigation(error);
    return empty(blank, error instanceof Error ? error.message : "ดึงพิกัดจากลิงก์แผนที่ไม่สำเร็จ", false);
  }
}
