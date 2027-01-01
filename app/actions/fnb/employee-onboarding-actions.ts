"use server";

import { revalidatePath } from "next/cache";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { extractBankBookOcr, extractThaiIdCardOcr } from "@/lib/ai/fnb-employee-ocr";
import { allowedFnbBrandsOf, isFnbExecutive } from "@/lib/fnb/active-brand";
import { findFnbIdentityMatches, nextAvailableUsername } from "@/lib/fnb/employee-identity";
import { sanitizeStaffUsername, staffUsernameBase, stripEnglishHonorific, thaiNationalIdChecksumOk } from "@/lib/fnb/thai-national-id";
import { requireFnbPeopleAccess } from "@/lib/holding/workspace-access";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { pushFnbWfmText } from "@/lib/line/fnb-wfm-line";
import { toDataURL } from "qrcode";
import { loadFnbOaChannelMeta, onboardingDeepLink, pushOnboardingFlex, resolveOnboardingPublicOrigin } from "@/lib/line/fnb-onboarding-oa";
import { wfmChannelCode } from "@/types/fnb-wfm";
import type {
  FnbBankBookOcr,
  FnbIdCardOcr,
  FnbIdentityCheck,
  FnbOaChannelStatus,
  FnbOaKnownUser,
  FnbOnboardingLinkCard,
  FnbOnboardingMode,
  FnbOnboardingQueueItem,
  FnbVaultPreview,
} from "@/types/fnb-onboarding";
import { FNB_ONBOARDING_ENTITY_WATERMARK } from "@/types/fnb-onboarding";

type Brand = "LUCKY_CUP" | "CHATORN";
type Ok = { ok: true; warning?: string };
type Err = { ok: false; error: string };

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function num(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function brandOf(value: string): Brand {
  return value === "CHATORN" ? "CHATORN" : "LUCKY_CUP";
}

function fail(error: unknown, fallback: string): Err {
  if (isRedirectError(error)) throw error;
  return { ok: false, error: error instanceof Error ? error.message : fallback };
}

function payloadOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

async function qrDataUrl(value: string): Promise<string | null> {
  try {
    return await toDataURL(value, { margin: 1, width: 280 });
  } catch {
    return null;
  }
}

async function lockedBrand(requested: string): Promise<{ brand: Brand; userId: string; name: string; superAdmin: boolean }> {
  const ctx = await requireFnbPeopleAccess();
  const allowed = allowedFnbBrandsOf(ctx);
  const wanted = brandOf(requested);
  const brand = allowed.includes(wanted) ? wanted : (allowed[0] || "LUCKY_CUP");
  return { brand, userId: ctx.userId, name: ctx.displayActorName, superAdmin: ctx.isSuperAdmin };
}

function refresh() {
  revalidatePath("/fnb/people");
}

export async function checkFnbIdentityAction(input: {
  brand: string;
  nationalId: string;
  fullNameTh: string;
  excludeEmployeeId?: string | null;
}): Promise<{ data: FnbIdentityCheck | null; error: string | null }> {
  try {
    const access = await lockedBrand(input.brand);
    const data = await findFnbIdentityMatches({
      brand: access.brand,
      nationalId: input.nationalId,
      fullNameTh: input.fullNameTh,
      excludeEmployeeId: input.excludeEmployeeId,
    });
    return { data: { ...data, checksum_ok: input.nationalId.replace(/\D/g, "").length === 13 ? thaiNationalIdChecksumOk(input.nationalId) : false }, error: null };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { data: null, error: error instanceof Error ? error.message : "ตรวจเลขบัตรไม่สำเร็จ" };
  }
}

export async function scanFnbIdCardAction(imageBase64: string): Promise<{ data: FnbIdCardOcr | null; error: string | null }> {
  try {
    await requireFnbPeopleAccess();
    if (imageBase64.length < 40 || imageBase64.length > 2_500_000) return { data: null, error: "รูปบัตรใหญ่เกินไปหลังบีบอัด" };
    return { data: await extractThaiIdCardOcr(imageBase64), error: null };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { data: null, error: error instanceof Error ? error.message : "สแกนบัตรไม่สำเร็จ" };
  }
}

export async function scanFnbBankBookAction(imageBase64: string, idFullName: string): Promise<{ data: FnbBankBookOcr | null; error: string | null }> {
  try {
    await requireFnbPeopleAccess();
    if (imageBase64.length < 40 || imageBase64.length > 2_500_000) return { data: null, error: "รูปสมุดบัญชีใหญ่เกินไปหลังบีบอัด" };
    return { data: await extractBankBookOcr(imageBase64, idFullName), error: null };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { data: null, error: error instanceof Error ? error.message : "สแกนสมุดบัญชีไม่สำเร็จ" };
  }
}

export async function scanPublicOnboardingImageAction(input: {
  token: string;
  kind: "idcard" | "bankbook";
  imageBase64: string;
  idFullName?: string;
}): Promise<{ data: FnbIdCardOcr | FnbBankBookOcr | null; error: string | null }> {
  try {
    const link = await schemaAdmin().schema("fnb").from("employee_onboarding_links").select("id, status, expires_at, ocr_scan_count, max_ocr_scans").eq("token", input.token).maybeSingle();
    const row = link.data as { id?: string; status?: string; expires_at?: string; ocr_scan_count?: number; max_ocr_scans?: number } | null;
    if (!row || row.status !== "ACTIVE" || (row.expires_at && row.expires_at < new Date().toISOString())) {
      return { data: null, error: "ลิงก์นี้ใช้ไม่ได้หรือหมดอายุแล้ว" };
    }
    const used = num(row.ocr_scan_count);
    const max = num(row.max_ocr_scans) || 6;
    if (used >= max) return { data: null, error: "ลิงก์นี้สแกนครบ 6 ครั้งแล้ว กรุณากรอกด้วยมือ" };
    await schemaAdmin().schema("fnb").from("employee_onboarding_links").update({ ocr_scan_count: used + 1 }).eq("id", text(row.id));
    if (input.kind === "bankbook") return { data: await extractBankBookOcr(input.imageBase64, input.idFullName || ""), error: null };
    return { data: await extractThaiIdCardOcr(input.imageBase64), error: null };
  } catch (error) {
    return { data: null, error: error instanceof Error ? error.message : "สแกนไม่สำเร็จ" };
  }
}

async function issueLink(input: {
  brand: Brand;
  mode: FnbOnboardingMode;
  userId: string;
  targetEmployeeId: string | null;
  branchCode: string;
  origin: string;
}): Promise<FnbOnboardingLinkCard | Err> {
  const meta = await loadFnbOaChannelMeta(input.brand);
  const baseOrigin = resolveOnboardingPublicOrigin(input.origin);
  const token = crypto.randomUUID();
  const claim = String(Math.floor(100000 + Math.random() * 900000));
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const inserted = await schemaAdmin().schema("fnb").from("employee_onboarding_links").insert({
    token,
    claim_code: claim,
    link_mode: input.mode,
    brand_code: input.brand,
    channel_code: wfmChannelCode(input.brand),
    default_branch_code: input.branchCode || null,
    target_employee_id: input.targetEmployeeId,
    status: "ACTIVE",
    ocr_scan_count: 0,
    max_ocr_scans: 6,
    line_send_count: 0,
    expires_at: expiresAt,
    created_by: input.userId,
  });
  if (inserted.error) return { ok: false, error: inserted.error.message || "สร้างลิงก์ไม่สำเร็จ" };
  const formUrl = `${baseOrigin}/onboard/fnb/${token}`;
  const deepLink = meta.basicId ? onboardingDeepLink(meta.basicId, claim) : "";
  return {
    id: token,
    token,
    claim_code: claim,
    link_mode: input.mode,
    brand_code: input.brand,
    status: "ACTIVE",
    expires_at: expiresAt,
    line_user_id: null,
    line_display_name: null,
    oa_basic_id: meta.basicId || null,
    deep_link: deepLink,
    qr_data_url: deepLink ? await qrDataUrl(deepLink) : null,
    form_url: formUrl,
    form_qr_data_url: await qrDataUrl(formUrl),
    oa_bot_ready: meta.hasToken && Boolean(meta.basicId),
    default_branch_code: input.branchCode || null,
  };
}

export async function sendOnboardingLinkViaLineOaAction(input: {
  brand: string;
  mode: FnbOnboardingMode;
  origin: string;
  targetEmployeeId?: string | null;
  branchCode?: string;
  lineUserId?: string | null;
  lineDisplayName?: string | null;
}): Promise<{ ok: true; link: FnbOnboardingLinkCard; warning?: string } | Err> {
  try {
    const access = await lockedBrand(input.brand);
    const baseOrigin = resolveOnboardingPublicOrigin(input.origin);
    if (!baseOrigin.startsWith("http")) return { ok: false, error: "ไม่พบที่อยู่เว็บสำหรับใส่ในลิงก์" };
    const issued = await issueLink({
      brand: access.brand,
      mode: input.mode,
      userId: access.userId,
      targetEmployeeId: input.targetEmployeeId || null,
      branchCode: input.branchCode || "",
      origin: input.origin,
    });
    if (!("token" in issued)) return issued;
    const link = issued;
    const formUrl = link.form_url || `${baseOrigin}/onboard/fnb/${link.token}`;
    let warning: string | undefined;
    const lineUserId = text(input.lineUserId);
    if (lineUserId) {
      const sent = await pushOnboardingFlex({ brand: access.brand, lineUserId, mode: input.mode, formUrl });
      await schemaAdmin().schema("fnb").from("employee_onboarding_links").update({
        recipient_line_user_id: lineUserId,
        recipient_line_display_name: text(input.lineDisplayName) || null,
        line_delivery_mode: sent.ok ? "DIRECT_OA_PUSH" : "NOT_SENT",
        line_sent_at: sent.ok ? new Date().toISOString() : null,
        line_send_count: sent.ok ? 1 : 0,
        line_last_error: sent.ok ? null : sent.error,
      }).eq("token", link.token);
      if (input.targetEmployeeId) {
        await schemaAdmin().schema("fnb").from("employees").update({
          line_user_id: lineUserId,
          line_display_name: text(input.lineDisplayName) || null,
          line_linked_at: new Date().toISOString(),
        }).eq("id", input.targetEmployeeId);
      }
      if (!sent.ok) warning = sent.error || "สร้างลิงก์แล้ว แต่ยิงเข้า LINE ไม่สำเร็จ";
    }
    refresh();
    return { ok: true, link: { ...link, line_user_id: lineUserId || null, line_display_name: text(input.lineDisplayName) || null }, warning };
  } catch (error) {
    return fail(error, "ส่งลิงก์ไม่สำเร็จ");
  }
}

export async function getFnbOaOnboardingStatusAction(brand: string): Promise<{ data: FnbOaChannelStatus | null; error: string | null }> {
  try {
    const access = await lockedBrand(brand);
    const meta = await loadFnbOaChannelMeta(access.brand);
    const origin = resolveOnboardingPublicOrigin();
    return {
      data: {
        channel_code: meta.channelCode,
        oa_basic_id: meta.basicId || null,
        has_access_token: meta.hasToken,
        has_secret: Boolean(meta.secret),
        webhook_url: `${origin}/api/line/holding/${meta.channelCode}/webhook`,
      },
      error: null,
    };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { data: null, error: error instanceof Error ? error.message : "อ่านสถานะ LINE OA ไม่สำเร็จ" };
  }
}

export async function listFnbOaKnownUsersAction(brand: string): Promise<{ data: FnbOaKnownUser[]; error: string | null }> {
  try {
    const access = await lockedBrand(brand);
    const channelCode = wfmChannelCode(access.brand);
    const [listed, liffBrand, liffChannel, staff] = await Promise.all([
      schemaAdmin().schema("fnb").from("oa_known_users").select("line_user_id, display_name, last_message_preview").eq("brand_code", access.brand).order("last_interacted_at", { ascending: false }).limit(40),
      schemaAdmin().schema("holding").from("liff_user_registrations").select("line_user_id, display_name, staff_nickname").eq("assigned_brand_code", access.brand).limit(80),
      schemaAdmin().schema("holding").from("liff_user_registrations").select("line_user_id, display_name, staff_nickname").eq("channel_code", channelCode).limit(80),
      schemaAdmin().schema("fnb").from("employees").select("line_user_id, full_name_th, nickname, line_display_name").eq("brand_code", access.brand).limit(200),
    ]);
    const merged = new Map<string, FnbOaKnownUser>();
    function put(id: string, name: string, preview: string, source: string) {
      if (!id || merged.has(id)) return;
      merged.set(id, { line_user_id: id, display_name: name || id, last_message_preview: preview, source_label: source });
    }
    for (const row of Array.isArray(listed.data) ? listed.data as Record<string, unknown>[] : []) {
      put(text(row.line_user_id), text(row.display_name), text(row.last_message_preview), "ทัก LINE OA");
    }
    const liffRows = [
      ...(Array.isArray(liffBrand.data) ? liffBrand.data as Record<string, unknown>[] : []),
      ...(Array.isArray(liffChannel.data) ? liffChannel.data as Record<string, unknown>[] : []),
    ];
    for (const row of liffRows) {
      put(text(row.line_user_id), text(row.staff_nickname) || text(row.display_name), "", "ลงทะเบียน LIFF");
    }
    for (const row of Array.isArray(staff.data) ? staff.data as Record<string, unknown>[] : []) {
      put(text(row.line_user_id), text(row.nickname) || text(row.line_display_name) || text(row.full_name_th), "", "พนักงานในระบบ");
    }
    return { data: [...merged.values()], error: listed.error?.message ?? null };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { data: [], error: error instanceof Error ? error.message : "อ่านรายชื่อ LINE ไม่สำเร็จ" };
  }
}

export async function listFnbOnboardingQueueAction(brand: string): Promise<{ data: FnbOnboardingQueueItem[]; error: string | null }> {
  try {
    const access = await lockedBrand(brand);
    const listed = await schemaAdmin().schema("fnb").from("employee_onboarding_links").select("id, token, link_mode, brand_code, claim_code, target_employee_id, default_branch_code, submitted_at, submitted_payload_json, status").eq("brand_code", access.brand).eq("status", "SUBMITTED").order("submitted_at", { ascending: false }).limit(30);
    const data = (Array.isArray(listed.data) ? listed.data as Record<string, unknown>[] : []).map((row) => ({
      id: text(row.id),
      token: text(row.token),
      link_mode: text(row.link_mode),
      brand_code: text(row.brand_code),
      claim_code: text(row.claim_code),
      target_employee_id: text(row.target_employee_id) || null,
      default_branch_code: text(row.default_branch_code) || null,
      submitted_at: text(row.submitted_at),
      payload: payloadOf(row.submitted_payload_json),
    }));
    return { data, error: listed.error?.message ?? null };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { data: [], error: error instanceof Error ? error.message : "อ่านคิวอนุมัติไม่สำเร็จ" };
  }
}

export async function getPublicOnboardingLinkAction(token: string): Promise<{
  data: { mode: string; brand: Brand; branch: string; branchNameTh: string; branches: { code: string; name: string }[]; expired: boolean; status: string } | null;
  error: string | null;
}> {
  const listed = await schemaAdmin().schema("fnb").from("employee_onboarding_links").select("link_mode, brand_code, default_branch_code, status, expires_at").eq("token", token).maybeSingle();
  const row = listed.data as { link_mode?: string; brand_code?: string; default_branch_code?: string; status?: string; expires_at?: string } | null;
  if (!row) return { data: null, error: "ไม่พบลิงก์" };
  const brand = brandOf(text(row.brand_code));
  const branch = text(row.default_branch_code);
  const listedBranches = await schemaAdmin().schema("fnb").from("branches").select("branch_code, branch_name_th").eq("brand_code", brand).eq("is_active", true).order("branch_code").limit(40);
  const branches = (Array.isArray(listedBranches.data) ? listedBranches.data as Record<string, unknown>[] : []).map((item) => ({
    code: text(item.branch_code),
    name: text(item.branch_name_th),
  })).filter((item) => item.code);
  const expired = Boolean(row.expires_at && row.expires_at < new Date().toISOString());
  return {
    data: {
      mode: text(row.link_mode) || "NEW_HIRE",
      brand,
      branch,
      branchNameTh: branches.find((item) => item.code === branch)?.name || "",
      branches,
      expired: expired || text(row.status) !== "ACTIVE",
      status: text(row.status),
    },
    error: null,
  };
}

export async function submitPublicOnboardingAction(input: {
  token: string;
  payload: Record<string, string | boolean>;
  pdpaAccepted: boolean;
}): Promise<Ok | Err> {
  try {
    if (!input.pdpaAccepted) return { ok: false, error: "กรุณายินยอมให้ใช้ข้อมูลตาม PDPA" };
    const listed = await schemaAdmin().schema("fnb").from("employee_onboarding_links").select("id, status, expires_at, brand_code").eq("token", input.token).maybeSingle();
    const row = listed.data as { id?: string; status?: string; expires_at?: string; brand_code?: string } | null;
    if (!row || row.status !== "ACTIVE" || (row.expires_at && row.expires_at < new Date().toISOString())) {
      return { ok: false, error: "ลิงก์นี้ใช้ไม่ได้หรือถูกส่งไปแล้ว" };
    }
    const saved = await schemaAdmin().schema("fnb").from("employee_onboarding_links").update({
      status: "SUBMITTED",
      submitted_at: new Date().toISOString(),
      submitted_payload_json: { ...input.payload, pdpa_consented_at: new Date().toISOString() },
    }).eq("id", text(row.id)).eq("status", "ACTIVE");
    if (saved.error) return { ok: false, error: saved.error.message || "ส่งข้อมูลไม่สำเร็จ" };
    const brand = brandOf(text(row.brand_code));
    const policy = await schemaAdmin().schema("fnb").from("wfm_brand_policies").select("line_notify_target_id").eq("brand_code", brand).maybeSingle();
    const target = text((policy.data as { line_notify_target_id?: string } | null)?.line_notify_target_id);
    if (target) {
      await pushFnbWfmText(brand, target, `มีข้อมูลพนักงานจากลิงก์รอตรวจอนุมัติ\nโหมด ${text(input.payload.link_mode) || "แบบฟอร์ม"}\nชื่อ ${text(input.payload.full_name_th) || "-"}\nเปิดคิวที่ /fnb/people`);
    }
    return { ok: true };
  } catch (error) {
    return fail(error, "ส่งข้อมูลไม่สำเร็จ");
  }
}

export async function approveFnbOnboardingAction(input: {
  brand: string;
  linkId: string;
  basePayRate: number;
  acceptUsernameSuffix: boolean;
}): Promise<Ok | { ok: false; error: string; needsUsernameConfirm?: boolean; suggestedUsername?: string }> {
  try {
    const access = await lockedBrand(input.brand);
    const listed = await schemaAdmin().schema("fnb").from("employee_onboarding_links").select("id, link_mode, brand_code, target_employee_id, default_branch_code, submitted_payload_json, status").eq("id", input.linkId).eq("brand_code", access.brand).maybeSingle();
    const link = listed.data as Record<string, unknown> | null;
    if (!link || text(link.status) !== "SUBMITTED") return { ok: false, error: "รายการนี้ไม่อยู่ในคิวอนุมัติ" };
    const payload = payloadOf(link.submitted_payload_json);
    const targetId = text(link.target_employee_id);
    const fullName = text(payload.full_name_th);
    const first = stripEnglishHonorific(text(payload.first_name_en));
    const last = stripEnglishHonorific(text(payload.last_name_en));
    let username = staffUsernameBase(first, last) || sanitizeStaffUsername(text(payload.username));
    if (!targetId && username) {
      const availability = await nextAvailableUsername(username, targetId || null);
      if (availability.taken && !input.acceptUsernameSuffix) {
        return { ok: false, error: "ชื่อผู้ใช้ซ้ำกับพนักงานคนอื่น", needsUsernameConfirm: true, suggestedUsername: availability.suggested };
      }
      if (availability.taken) username = availability.suggested;
    }
    const present = (key: string) => Object.prototype.hasOwnProperty.call(payload, key);
    const keep = (key: string) => (present(key) ? text(payload[key]) || undefined : undefined);
    const patch: Record<string, unknown> = {
      full_name_th: fullName || undefined,
      nickname: keep("nickname"),
      first_name_en: first || undefined,
      last_name_en: last || undefined,
      national_id: keep("national_id"),
      citizen_id: keep("national_id"),
      title_th: keep("title_th"),
      birth_date: keep("birth_date"),
      id_card_expiry_date: keep("id_card_expiry_date"),
      is_lifetime_id_card: present("is_lifetime_id_card") ? payload.is_lifetime_id_card === true || payload.is_lifetime_id_card === "true" : undefined,
      registered_address: keep("registered_address"),
      phone: keep("phone"),
      email: keep("email"),
      emergency_contact_name: keep("emergency_contact_name"),
      emergency_contact_phone: keep("emergency_contact_phone"),
      emergency_contact_relation: keep("emergency_contact_relation"),
      bank_code: keep("bank_code"),
      bank_name: keep("bank_name"),
      bank_account_no: keep("account_no"),
      bank_account_name: keep("bank_account_name"),
      bank_name_match_status: keep("bank_name_match_status"),
      is_bank_book_pending: present("is_bank_book_pending") ? payload.is_bank_book_pending === true || payload.is_bank_book_pending === "true" : undefined,
      id_card_vault_path: keep("id_card_vault_path"),
      bank_book_vault_path: keep("bank_book_vault_path"),
      pdpa_consented_at: text(payload.pdpa_consented_at) || new Date().toISOString(),
      base_pay_rate: input.basePayRate > 0 || !targetId ? input.basePayRate : undefined,
      employment_status: "ACTIVE",
      is_active: true,
      updated_at: new Date().toISOString(),
    };
    Object.keys(patch).forEach((key) => { if (patch[key] === undefined) delete patch[key]; });
    if (!targetId) {
      const identity = await findFnbIdentityMatches({ brand: access.brand, nationalId: text(payload.national_id), fullNameTh: fullName });
      if (identity.same_brand_active) return { ok: false, error: `เลขบัตรนี้เป็นพนักงานที่ยังทำงานอยู่: ${identity.same_brand_active.full_name}` };
      if (identity.same_brand_former) return { ok: false, error: "พบประวัติลาออกในแบรนด์นี้ ให้ใช้ปุ่มเปิดกลับเข้าทำงานใหม่" };
    }
    if (input.basePayRate <= 0 && targetId) delete patch.base_pay_rate;
    if (targetId) {
      const saved = await schemaAdmin().schema("fnb").from("employees").update(patch).eq("id", targetId);
      if (saved.error) return { ok: false, error: saved.error.message || "บันทึกพนักงานไม่สำเร็จ" };
    } else {
      const nickname = text(payload.nickname) || fullName.split(/\s+/)[0] || "";
      if (!fullName) return { ok: false, error: "ยังไม่มีชื่อ-นามสกุลภาษาไทย กรุณาให้พนักงานกรอกในแบบฟอร์มก่อนอนุมัติ" };
      if (!nickname) return { ok: false, error: "ยังไม่มีชื่อเล่น กรุณาให้พนักงานกรอกในแบบฟอร์มก่อนอนุมัติ" };
      if (!first || !last) return { ok: false, error: "ยังไม่มีชื่อจริงและนามสกุลภาษาอังกฤษ กรุณาให้พนักงานกรอกในแบบฟอร์มก่อนอนุมัติ" };
      const branchRows = await schemaAdmin().schema("fnb").from("branches").select("branch_code, legal_entity_id").eq("brand_code", access.brand).eq("is_active", true).order("branch_code").limit(40);
      const activeBranches = (Array.isArray(branchRows.data) ? branchRows.data as Record<string, unknown>[] : []).filter((row) => text(row.branch_code));
      let resolvedBranch = text(link.default_branch_code) || text(payload.primary_branch_code);
      if (!activeBranches.some((row) => text(row.branch_code) === resolvedBranch)) resolvedBranch = text(activeBranches[0]?.branch_code);
      if (!resolvedBranch) return { ok: false, error: "ยังไม่มีสาขาที่เปิดใช้งานของแบรนด์นี้" };
      const matched = activeBranches.find((row) => text(row.branch_code) === resolvedBranch) ?? activeBranches[0];
      let legalEntityId = text(matched?.legal_entity_id);
      if (!legalEntityId) {
        const entityCode = "JASMINE_PLUS";
        const entity = await schemaAdmin().schema("holding").from("legal_entities").select("id").eq("entity_code", entityCode).maybeSingle();
        legalEntityId = text((entity.data as { id?: string } | null)?.id);
      }
      if (!legalEntityId) return { ok: false, error: "ยังไม่พบนิติบุคคลของสาขา กำหนดสาขาต้นสังกัดก่อนอนุมัติ" };
      patch.full_name_th = fullName;
      patch.nickname = nickname;
      patch.first_name_en = first;
      patch.last_name_en = last;
      const employeeId = crypto.randomUUID();
      const saved = await schemaAdmin().schema("fnb").from("employees").insert({
        legal_entity_id: legalEntityId,
        ...patch,
        id: employeeId,
        username: username || staffUsernameBase(first, last),
        brand_code: access.brand,
        primary_branch_code: resolvedBranch,
        allowed_branch_codes: [resolvedBranch],
        emp_code: `${access.brand === "CHATORN" ? "CT" : "LC"}-STF-${Date.now().toString().slice(-6)}`,
        employment_type: text(payload.employment_type) || "FULL_TIME_MONTHLY",
        compensation_tier: "GENERAL_STAFF",
        hire_date: new Date().toISOString().slice(0, 10),
        hire_cycle_count: 1,
        has_system_login: false,
        system_role: "FNB_STORE_STAFF",
      });
      if (saved.error) return { ok: false, error: saved.error.message || "สร้างพนักงานไม่สำเร็จ" };
    }
    await schemaAdmin().schema("fnb").from("employee_onboarding_links").update({
      status: "APPROVED",
      reviewed_by: access.userId,
      reviewed_at: new Date().toISOString(),
    }).eq("id", input.linkId);
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "อนุมัติไม่สำเร็จ");
  }
}

export async function rehireFnbEmployeeAction(input: {
  brand: string;
  employeeId: string;
  hireDate: string;
}): Promise<Ok | Err> {
  try {
    const access = await lockedBrand(input.brand);
    const listed = await schemaAdmin().schema("fnb").from("employees").select("id, brand_code, employment_status, rehire_eligibility, hire_cycle_count, primary_branch_code, employment_type, hire_date, username").eq("id", input.employeeId).maybeSingle();
    const row = listed.data as Record<string, unknown> | null;
    if (!row || text(row.brand_code) !== access.brand) return { ok: false, error: "ไม่พบพนักงานในแบรนด์นี้" };
    if (text(row.employment_status) === "ACTIVE") return { ok: false, error: "พนักงานคนนี้ยังทำงานอยู่" };
    if (text(row.rehire_eligibility) === "BLACKLISTED" && !access.superAdmin) {
      return { ok: false, error: "รายชื่อนี้ติด Blacklist เฉพาะ Super Admin ปลดล็อกได้" };
    }
    const cycle = num(row.hire_cycle_count) + 1;
    const saved = await schemaAdmin().schema("fnb").from("employees").update({
      employment_status: "ACTIVE",
      is_active: true,
      hire_date: input.hireDate,
      hire_cycle_count: cycle,
      resigned_date: null,
      resigned_at: null,
      rehire_eligibility: "ELIGIBLE",
      updated_at: new Date().toISOString(),
    }).eq("id", input.employeeId);
    if (saved.error) return { ok: false, error: saved.error.message || "เปิดกลับเข้าทำงานไม่สำเร็จ" };
    await schemaAdmin().schema("fnb").from("employee_employment_spells").insert({
      employee_id: input.employeeId,
      brand_code: access.brand,
      spell_no: cycle,
      primary_branch_code: text(row.primary_branch_code),
      employment_type: text(row.employment_type),
      start_date: input.hireDate,
      recorded_by: access.userId,
    });
    refresh();
    return { ok: true };
  } catch (error) {
    return fail(error, "เปิดกลับเข้าทำงานไม่สำเร็จ");
  }
}

export async function openEmployeeVaultPreviewAction(employeeId: string, kind: "idcard" | "bankbook"): Promise<{ data: FnbVaultPreview | null; error: string | null }> {
  try {
    const ctx = await requireFnbPeopleAccess();
    const listed = await schemaAdmin().schema("fnb").from("employees").select("brand_code, full_name_th, id_card_vault_path, bank_book_vault_path, id_card_storage_path, bank_book_storage_path").eq("id", employeeId).maybeSingle();
    const row = listed.data as Record<string, unknown> | null;
    if (!row) return { data: null, error: "ไม่พบพนักงาน" };
    const brand = brandOf(text(row.brand_code));
    if (!isFnbExecutive(ctx, brand) && !allowedFnbBrandsOf(ctx).includes(brand)) return { data: null, error: "ไม่มีสิทธิ์ข้ามแบรนด์" };
    const vault = kind === "idcard" ? text(row.id_card_vault_path) : text(row.bank_book_vault_path);
    const legacy = kind === "idcard" ? text(row.id_card_storage_path) : text(row.bank_book_storage_path);
    const bucket = vault ? "corporate_vault" : "hr_private_docs";
    const path = vault || legacy;
    if (!path) return { data: null, error: "ยังไม่มีไฟล์นี้" };
    const signed = await schemaAdmin().storage.from(bucket).createSignedUrl(path, 3600);
    if (!signed.data?.signedUrl) return { data: null, error: signed.error?.message || "เปิดไฟล์ไม่สำเร็จ" };
    const openedAt = new Intl.DateTimeFormat("th-TH", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Bangkok" }).format(new Date());
    return {
      data: {
        url: signed.data.signedUrl,
        watermark: FNB_ONBOARDING_ENTITY_WATERMARK[brand],
        viewer_name: ctx.displayActorName,
        opened_at: openedAt,
      },
      error: null,
    };
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return { data: null, error: error instanceof Error ? error.message : "เปิดไฟล์ไม่สำเร็จ" };
  }
}

export async function previewStaffUsernameAction(firstNameEn: string, lastNameEn: string, excludeEmployeeId: string | null, customUsername?: string | null, excludeUserId?: string | null): Promise<{ username: string; collision: boolean; suggested: string }> {
  await requireFnbPeopleAccess();
  const custom = sanitizeStaffUsername(customUsername ?? "");
  const username = custom || staffUsernameBase(firstNameEn, lastNameEn);
  if (!username) return { username: "", collision: false, suggested: "" };
  const availability = await nextAvailableUsername(username, excludeEmployeeId, excludeUserId || null);
  return { username, collision: availability.taken, suggested: availability.suggested };
}
