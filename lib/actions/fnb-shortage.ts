"use server";

import { findAffectedMenusByShortage } from "@/lib/fnb/affected-menus";
import { resolveFnbActor } from "@/lib/fnb/actor";
import { asRows, caught, fail, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { shortageReasonLabel } from "@/lib/fnb/shortage-labels";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule } from "@/lib/holding/workspace-access";
import { pushFnbGroupText } from "@/lib/line/fnb-shortage-line";
import type { FnbActionResult } from "@/types/fnb";

function clock(): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
}

function menuText(names: string[]): string {
  return names.map((name) => `• ${name}`).join("\n");
}

async function onHandQty(branchCode: string, itemIds: string[]): Promise<number> {
  if (itemIds.length === 0) return 0;
  const listed = await schemaAdmin().schema("fnb").from("stock_ledger").select("item_id,qty_delta").eq("branch_code", branchCode).limit(4000);
  const wanted = new Set(itemIds);
  return asRows(listed.data).reduce((sum, row) => wanted.has(text(row.item_id)) ? sum + num(row.qty_delta) : sum, 0);
}

function normalizeShortageSection(section: string, hasItemId: boolean): string {
  const raw = section.trim().toUpperCase();
  if (raw === "SEC_3" || raw === "CAT3_BAR_SAUCE") return "CAT3_BAR_SAUCE";
  if (raw === "MIDDAY" || raw === "MIDDAY_PREP") return "MIDDAY_PREP";
  if (raw === "SEC_1") return hasItemId ? "CAT1_FRESH_FRUIT" : "CAT1_PREP_BASE";
  if (raw) return raw;
  return hasItemId ? "CAT3_BAR_SAUCE" : "CAT1_PREP_BASE";
}

async function otherBranchHint(brandCode: string, branchCode: string, workDate: string, targetCode: string, itemIds: string[]): Promise<string> {
  const db = schemaAdmin().schema("fnb");
  const branches = await db.from("branches").select("branch_code").eq("brand_code", brandCode).limit(20);
  const others = asRows(branches.data).map((row) => text(row.branch_code)).filter((code) => code && code !== branchCode);
  if (others.length === 0) return "";
  const [brews, lots, stocked] = await Promise.all([
    db.from("bar_wip_batches").select("branch_code,prep_base_code,item_id,batch_status,voided_at").eq("work_date", workDate).limit(500),
    db.from("bar_active_sauce_lots").select("branch_code,item_id,lot_status").eq("lot_status", "ACTIVE").limit(200),
    Promise.all(others.map(async (branch) => ((await onHandQty(branch, itemIds)) > 0 ? branch : ""))),
  ]);
  const wanted = new Set(itemIds);
  const ready = new Set<string>();
  for (const branch of stocked) if (branch) ready.add(branch);
  for (const row of asRows(brews.data)) {
    const branch = text(row.branch_code);
    if (!others.includes(branch) || text(row.voided_at) || ["VOID", "VOIDED"].includes(text(row.batch_status).toUpperCase())) continue;
    if ((targetCode && text(row.prep_base_code).toUpperCase() === targetCode) || (wanted.size > 0 && wanted.has(text(row.item_id)))) ready.add(branch);
  }
  for (const row of asRows(lots.data)) {
    const branch = text(row.branch_code);
    if (wanted.size > 0 && others.includes(branch) && wanted.has(text(row.item_id))) ready.add(branch);
  }
  if (ready.size === 0) return "";
  return `💡 สถานะอีกสาขา: ${[...ready].join(", ")} มีของใช้งานปกติวันนี้ -> พิจารณาโอนของข้ามสาขาหรือสั่งซื้อด่วน`;
}

export async function reportBranchShortageAction(input: {
  branchCode: string;
  brandCode: string;
  workDate: string;
  sourceSection: string;
  targetKey: string;
  itemId?: string;
  targetCode: string;
  targetName: string;
  reason: string;
  note?: string;
  actorSource: string;
  brandLock: string;
}): Promise<FnbActionResult<{ ok: boolean; menus: string[]; mismatch: boolean; stockQty: number; hint: string }>> {
  const blank = { ok: false, menus: [] as string[], mismatch: false, stockQty: 0, hint: "" };
  try {
    const actor = await resolveFnbActor({ actorSource: input.actorSource, brandLock: input.brandLock, branchCode: input.branchCode });
    if (!actor.ok) return result(blank, actor.error);
    const db = schemaAdmin().schema("fnb");
    const code = input.targetCode.trim().toUpperCase();
    const policyRow = await db.from("store_ops_policies").select("enable_stock_shortage_crosscheck,notify_mgmt_on_shortage,notify_branch_pos_menu_pause,mgmt_line_group_id,mgmt_line_channel_code").eq("brand_code", input.brandCode).maybeSingle();
    const policy = (policyRow.data || {}) as Record<string, unknown>;
    const itemIds: string[] = [];
    if (input.itemId) itemIds.push(input.itemId);
    const baseLines = code ? await db.from("prep_base_lines").select("item_id").eq("brand_code", input.brandCode).eq("base_code", code).limit(20) : null;
    for (const row of asRows(baseLines?.data)) if (text(row.item_id)) itemIds.push(text(row.item_id));
    if (!input.itemId && code) {
      const item = await db.from("items").select("id").eq("short_code", code).eq("is_active", true).limit(1);
      const id = text(asRows(item.data)[0]?.id);
      if (id) itemIds.push(id);
    }
    const uniqueItemIds = [...new Set(itemIds)];
    const resolvedItemId = input.itemId || uniqueItemIds[0] || "";
    const normalizedSection = normalizeShortageSection(input.sourceSection, Boolean(resolvedItemId));
    const stockQty = await onHandQty(input.branchCode, uniqueItemIds);
    const crosscheck = policy.enable_stock_shortage_crosscheck === true;
    const mismatch = crosscheck && stockQty > 0;
    const menus = await findAffectedMenusByShortage({ brandCode: input.brandCode, prepBaseCode: code, itemId: resolvedItemId, itemCode: code });
    const hint = await otherBranchHint(input.brandCode, input.branchCode, input.workDate || todayBangkok(), code, uniqueItemIds);
    const branch = await db.from("branches").select("branch_line_group_id,branch_line_channel_code").eq("branch_code", input.branchCode).maybeSingle();
    const branchGroup = text((branch.data as { branch_line_group_id?: string } | null)?.branch_line_group_id);
    const branchChannel = text((branch.data as { branch_line_channel_code?: string } | null)?.branch_line_channel_code);
    const inserted = await db.from("branch_daily_shortages").upsert({
      brand_code: input.brandCode,
      branch_code: input.branchCode,
      business_date: input.workDate || todayBangkok(),
      source_section: normalizedSection,
      target_key: input.targetKey,
      item_id: resolvedItemId || null,
      target_code: code,
      target_name_th: input.targetName,
      shortage_reason: input.reason,
      note: input.note || null,
      affected_menus_json: menus,
      system_stock_qty_snapshot: stockQty,
      stock_mismatch_warning: mismatch,
      other_branch_has_stock: Boolean(hint),
      other_branch_hint: hint || null,
      status: "SHORTAGE_ACTIVE",
      reported_at: new Date().toISOString(),
      resolved_at: null,
      resolved_by_name: null,
      reported_by_user_id: actor.actor.userId,
      reported_by_name: actor.actor.name,
    }, { onConflict: "branch_code,business_date,target_key" });
    if (inserted.error) return fail(blank, inserted.error, "บันทึกของขาดไม่สำเร็จ");
    if (normalizedSection === "CAT3_BAR_SAUCE" && resolvedItemId) {
      await db.from("bar_active_sauce_lots").update({
        lot_status: "CONSUMED",
        closed_at: new Date().toISOString(),
        closed_by_name: actor.actor.name,
        close_note: "ขวดเดิมใช้หมดและแจ้งของหมดคลังสาขา",
      }).eq("branch_code", input.branchCode).eq("item_id", resolvedItemId).eq("lot_status", "ACTIVE");
    }
    if (normalizedSection === "CAT3_BAR_SAUCE") {
      await db.from("bar_sauce_lot_logs").insert({
        branch_code: input.branchCode,
        business_date: input.workDate || todayBangkok(),
        item_id: input.itemId || null,
        action_code: "OUT_OF_STOCK_BRANCH",
        stock_deducted_base_qty: 0,
        note: input.note || shortageReasonLabel(input.reason),
        acted_by_user_id: actor.actor.userId,
        acted_by_name: actor.actor.name,
      });
    }
    const reason = shortageReasonLabel(input.reason);
    const when = clock();
    if (policy.notify_mgmt_on_shortage !== false && text(policy.mgmt_line_group_id)) {
      const mismatchLine = mismatch ? `\n⚠️ พนักงานแจ้งของหมด แต่สต็อกในระบบยังมีคงเหลือ ${stockQty} หน่วย (โปรดตรวจเช็กของจริงหลังร้าน)` : "";
      await pushFnbGroupText(input.brandCode, text(policy.mgmt_line_channel_code), text(policy.mgmt_line_group_id), [
        `⚠️ ของขาดจากสาขา ${input.branchCode}`,
        `${code} · ${input.targetName}`,
        `สาเหตุ: ${reason}${input.note ? ` (${input.note})` : ""}`,
        `ผู้แจ้ง: ${actor.actor.name} (${when})`,
        hint,
        mismatchLine,
      ].filter(Boolean).join("\n"));
    }
    if (policy.notify_branch_pos_menu_pause !== false && branchGroup) {
      await pushFnbGroupText(input.brandCode, branchChannel, branchGroup, [
        `⛔ แจ้งระงับการขายเมนูชั่วคราว (${input.branchCode})`,
        `วัตถุดิบหมด: ${code} · ${input.targetName}`,
        `ผู้แจ้ง: ${actor.actor.name} (${when})`,
        "",
        `👉 กรุณากด "ปิด/ระงับการขายชั่วคราว" บนเครื่อง POS หน้าร้าน, LINE MAN และ GrabFood ทันที สำหรับเมนูต่อไปนี้ (รวม ${menus.length} เมนู):`,
        menuText(menus) || "• ยังไม่พบเมนูที่ผูกสูตรนี้",
      ].join("\n"));
    }
    return result({ ok: true, menus, mismatch, stockQty, hint });
  } catch (error) {
    return caught(blank, error, "บันทึกของขาดไม่สำเร็จ");
  }
}

export async function resolveShortageAfterRestock(input: {
  branchCode: string;
  brandCode: string;
  workDate: string;
  targetKey: string;
  itemId?: string;
  actorName: string;
}): Promise<void> {
  const db = schemaAdmin().schema("fnb");
  const listed = await db.from("branch_daily_shortages").select("id,target_key,target_code,item_id,target_name_th,status").eq("branch_code", input.branchCode).eq("business_date", input.workDate).limit(40);
  const key = input.targetKey.toUpperCase();
  const open = asRows(listed.data).filter((row) => text(row.status) !== "RESTOCKED_RESOLVED" && (text(row.target_code).toUpperCase() === key || text(row.target_key) === input.targetKey || (input.itemId && text(row.item_id) === input.itemId)));
  if (open.length === 0) return;
  for (const row of open) {
    await db.from("branch_daily_shortages").update({
      status: "RESTOCKED_RESOLVED",
      resolved_by_name: input.actorName,
      resolved_at: new Date().toISOString(),
    }).eq("id", text(row.id));
  }
  const branch = await db.from("branches").select("branch_line_group_id,branch_line_channel_code").eq("branch_code", input.branchCode).maybeSingle();
  const groupId = text((branch.data as { branch_line_group_id?: string } | null)?.branch_line_group_id);
  const name = text(open[0]?.target_name_th) || input.targetKey;
  if (groupId) {
    await pushFnbGroupText(
      input.brandCode,
      text((branch.data as { branch_line_channel_code?: string } | null)?.branch_line_channel_code),
      groupId,
      `✅ วัตถุดิบ ${name} มีของพร้อมขายแล้ว — อย่าลืมกด "เปิดขายเมนูตามปกติ" บน POS, LINE MAN และ GrabFood!`,
    );
  }
}

export async function listBranchShortagesAction(brandCode: string, workDate: string): Promise<FnbActionResult<{ branchCode: string; code: string; name: string; reason: string; note: string; status: string; mismatch: boolean; stockQty: number; hint: string; menus: string[] }[]>> {
  try {
    await requireAnyFnbModule(["store_portal", "sop_shift_settings", "master_items_bom"]);
    const listed = await schemaAdmin().schema("fnb").from("branch_daily_shortages").select("branch_code,target_code,target_name_th,shortage_reason,note,status,stock_mismatch_warning,system_stock_qty_snapshot,other_branch_hint,affected_menus_json").eq("brand_code", brandCode).eq("business_date", workDate).limit(200);
    if (listed.error) return fail([], listed.error, "อ่านของขาดไม่สำเร็จ");
    return result(asRows(listed.data).map((row) => ({
      branchCode: text(row.branch_code),
      code: text(row.target_code),
      name: text(row.target_name_th),
      reason: shortageReasonLabel(text(row.shortage_reason)),
      note: text(row.note),
      status: text(row.status),
      mismatch: row.stock_mismatch_warning === true,
      stockQty: num(row.system_stock_qty_snapshot),
      hint: text(row.other_branch_hint),
      menus: Array.isArray(row.affected_menus_json) ? row.affected_menus_json.map((name) => text(name)).filter(Boolean) : [],
    })));
  } catch (error) {
    return caught([], error, "อ่านของขาดไม่สำเร็จ");
  }
}

export async function setPrepBaseAvailabilityAction(input: { brandCode: string; baseCode: string; mode: "AVAILABLE" | "FRANCHISE_SHORTAGE_PAUSED"; note?: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireAnyFnbModule(["master_items_bom", "sop_shift_settings"]);
    if (input.mode === "FRANCHISE_SHORTAGE_PAUSED" && (input.note || "").trim().length < 2) return result({ ok: false }, "ระบุหมายเหตุของขาดจากแฟรนไชส์");
    const saved = await schemaAdmin().schema("fnb").from("prep_bases").update({
      availability_mode: input.mode,
      shortage_pause_note: input.mode === "AVAILABLE" ? null : input.note?.trim(),
      shortage_paused_at: input.mode === "AVAILABLE" ? null : new Date().toISOString(),
      shortage_paused_by: input.mode === "AVAILABLE" ? null : ctx.userId,
    }).eq("brand_code", input.brandCode).eq("base_code", input.baseCode);
    if (saved.error) return fail({ ok: false }, saved.error, "ปรับสถานะเบสไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ปรับสถานะเบสไม่สำเร็จ");
  }
}

export async function setBarSauceAvailabilityAction(input: { id: string; mode: "AVAILABLE" | "FRANCHISE_SHORTAGE_PAUSED"; note?: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireAnyFnbModule(["master_items_bom", "sop_shift_settings"]);
    if (input.mode === "FRANCHISE_SHORTAGE_PAUSED" && (input.note || "").trim().length < 2) return result({ ok: false }, "ระบุหมายเหตุของขาดจากแฟรนไชส์");
    const saved = await schemaAdmin().schema("fnb").from("bar_sauce_configs").update({
      availability_mode: input.mode,
      shortage_pause_note: input.mode === "AVAILABLE" ? null : input.note?.trim(),
      shortage_paused_at: input.mode === "AVAILABLE" ? null : new Date().toISOString(),
      shortage_paused_by: input.mode === "AVAILABLE" ? null : ctx.userId,
    }).eq("id", input.id);
    if (saved.error) return fail({ ok: false }, saved.error, "ปรับสถานะซอสไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ปรับสถานะซอสไม่สำเร็จ");
  }
}

export async function listKnownLineGroupsAction(): Promise<FnbActionResult<{ id: string; name: string; source: string }[]>> {
  try {
    await requireAnyFnbModule(["sop_shift_settings", "store_portal"]);
    const [fnbGroups, publicGroups] = await Promise.all([
      schemaAdmin().schema("fnb").from("oa_known_groups").select("group_id,group_name").limit(80),
      schemaAdmin().from("line_known_groups").select("group_id,group_name").limit(80),
    ]);
    const rows = [
      ...asRows(fnbGroups.data).map((row) => ({ id: text(row.group_id), name: text(row.group_name) || text(row.group_id), source: "fnb" })),
      ...asRows(publicGroups.data).map((row) => ({ id: text(row.group_id), name: text(row.group_name) || text(row.group_id), source: "public" })),
    ].filter((row) => row.id);
    const seen = new Set<string>();
    return result(rows.filter((row) => seen.has(row.id) ? false : (seen.add(row.id), true)));
  } catch (error) {
    return caught([], error, "อ่านกลุ่ม LINE ไม่สำเร็จ");
  }
}

export async function saveStoreOpsPolicyAction(input: {
  brandCode: string;
  enableStockCrosscheck: boolean;
  mgmtGroupId: string;
  mgmtGroupLabel: string;
  mgmtChannelCode: string;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireAnyFnbModule(["sop_shift_settings"]);
    const db = schemaAdmin().schema("fnb");
    const existing = await db.from("store_ops_policies").select("brand_code").eq("brand_code", input.brandCode).maybeSingle();
    const payload = {
      brand_code: input.brandCode,
      enable_stock_shortage_crosscheck: input.enableStockCrosscheck,
      notify_mgmt_on_shortage: true,
      notify_branch_pos_menu_pause: true,
      mgmt_line_group_id: input.mgmtGroupId || null,
      mgmt_line_group_label: input.mgmtGroupLabel || null,
      mgmt_line_channel_code: input.mgmtChannelCode || null,
      updated_by: ctx.userId,
      updated_at: new Date().toISOString(),
    };
    const saved = existing.data
      ? await db.from("store_ops_policies").update(payload).eq("brand_code", input.brandCode)
      : await db.from("store_ops_policies").insert(payload);
    if (saved.error) return fail({ ok: false }, saved.error, "บันทึกนโยบายหน้าร้านไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "บันทึกนโยบายหน้าร้านไม่สำเร็จ");
  }
}

export async function saveBranchLineGroupAction(input: { branchCode: string; groupId: string; groupLabel: string; channelCode: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    await requireAnyFnbModule(["sop_shift_settings"]);
    const saved = await schemaAdmin().schema("fnb").from("branches").update({
      branch_line_group_id: input.groupId || null,
      branch_line_group_label: input.groupLabel || null,
      branch_line_channel_code: input.channelCode || null,
    }).eq("branch_code", input.branchCode);
    if (saved.error) return fail({ ok: false }, saved.error, "ผูกกลุ่มสาขาไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ผูกกลุ่มสาขาไม่สำเร็จ");
  }
}

export async function testLineGroupAction(input: { brandCode: string; channelCode: string; groupId: string }): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    await requireAnyFnbModule(["sop_shift_settings"]);
    const sent = await pushFnbGroupText(input.brandCode, input.channelCode, input.groupId, "🔔 ทดสอบข้อความจาก Supthavee F&B — กลุ่มนี้ผูกกับการแจ้งของขาดแล้ว");
    if (!sent.ok) return result({ ok: false }, sent.error || "ส่งทดสอบไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ส่งทดสอบไม่สำเร็จ");
  }
}

export async function getStoreOpsPolicyAction(brandCode: string): Promise<FnbActionResult<{ crosscheck: boolean; mgmtGroupId: string; mgmtGroupLabel: string; mgmtChannelCode: string }>> {
  const empty = { crosscheck: false, mgmtGroupId: "", mgmtGroupLabel: "", mgmtChannelCode: "" };
  try {
    await requireAnyFnbModule(["sop_shift_settings", "store_portal"]);
    const row = await schemaAdmin().schema("fnb").from("store_ops_policies").select("enable_stock_shortage_crosscheck,mgmt_line_group_id,mgmt_line_group_label,mgmt_line_channel_code").eq("brand_code", brandCode).maybeSingle();
    const data = (row.data || {}) as Record<string, unknown>;
    return result({
      crosscheck: data.enable_stock_shortage_crosscheck === true,
      mgmtGroupId: text(data.mgmt_line_group_id),
      mgmtGroupLabel: text(data.mgmt_line_group_label),
      mgmtChannelCode: text(data.mgmt_line_channel_code),
    });
  } catch (error) {
    return caught(empty, error, "อ่านนโยบายหน้าร้านไม่สำเร็จ");
  }
}
