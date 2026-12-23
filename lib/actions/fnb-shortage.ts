"use server";

import { cookies } from "next/headers";
import { findAffectedMenusByShortage } from "@/lib/fnb/affected-menus";
import { FNB_LIFF_COOKIE, resolveFnbActor } from "@/lib/fnb/actor";
import { asRows, caught, fail, num, result, text, todayBangkok } from "@/lib/fnb/rows";
import { shortageReasonLabel } from "@/lib/fnb/shortage-labels";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule, requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import { pushFnbGroupText } from "@/lib/line/fnb-shortage-line";
import { buildAndSendDailyStockAndExpiryDigest } from "@/lib/line/fnb-stock-expiry-digest";
import type { FnbActionResult, FnbBrandCode } from "@/types/fnb";

function clock(): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
}

function menuText(names: string[]): string {
  return names.map((name) => `• ${name}`).join("\n");
}

async function onHandQty(branchCode: string, itemIds: string[]): Promise<number> {
  if (itemIds.length === 0) return 0;
  const listed = await schemaAdmin().schema("fnb").from("stock_ledger").select("item_id,qty_delta").eq("branch_code", branchCode).in("item_id", itemIds).limit(4000);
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

async function desktopManagerBypass(branchCode: string): Promise<boolean> {
  const access = await requireFnbStoreOperationAccess(branchCode);
  if (!access.ok) return false;
  const jar = await cookies();
  if (jar.get(FNB_LIFF_COOKIE)?.value) return false;
  return access.ctx.isSuperAdmin || access.ctx.workspaceRole === "FNB_BRANCH_MANAGER";
}

async function confirmEmployeePin(employeeId: string, pin: string): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  if (!/^\d{6}$/.test(pin)) return { ok: false, error: "กรอกรหัส PIN 6 หลักก่อนยืนยัน" };
  const employee = await schemaAdmin().schema("fnb").from("employees").select("id,nickname,full_name_th,user_id,employment_status,is_active").eq("id", employeeId).limit(1);
  const row = asRows(employee.data)[0];
  if (!row || text(row.employment_status) !== "ACTIVE" || row.is_active === false) return { ok: false, error: "ไม่พบพนักงานที่ใช้งานอยู่" };
  const userId = text(row.user_id);
  if (!userId) return { ok: false, error: "พนักงานคนนี้ยังไม่มีรหัส PIN" };
  const profile = await schemaAdmin().from("user_profiles").select("pin_code").eq("id", userId).maybeSingle();
  const saved = text((profile.data as { pin_code?: string } | null)?.pin_code);
  if (!saved || saved !== pin) return { ok: false, error: "รหัส PIN ไม่ตรงกับพนักงานที่เลือก" };
  return { ok: true, name: text(row.nickname) || text(row.full_name_th) || "พนักงาน" };
}

function zoneFace(zoneType: string, shortLabel: string, name: string): string {
  if (zoneType === "FRONT_DISPLAY") return "ตู้หน้า";
  if (zoneType === "SUB_STOCK") return "ใต้เคาน์เตอร์";
  if (zoneType === "BACKROOM") return "คลังหลังร้าน";
  if (zoneType === "WAREHOUSE") return "ชั้น 2 / โกดัง";
  return shortLabel || name || "คลัง";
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
  employeeId?: string;
  pin?: string;
}): Promise<FnbActionResult<{ ok: boolean; menus: string[]; mismatch: boolean; stockQty: number; hint: string }>> {
  const blank = { ok: false, menus: [] as string[], mismatch: false, stockQty: 0, hint: "" };
  try {
    const actor = await resolveFnbActor({ actorSource: input.actorSource, brandLock: input.brandLock, branchCode: input.branchCode });
    if (!actor.ok) return result(blank, actor.error);
    const bypass = await desktopManagerBypass(input.branchCode);
    let reporterName = actor.actor.name;
    if (!bypass) {
      const confirmed = await confirmEmployeePin(input.employeeId || "", input.pin || "");
      if (!confirmed.ok) return result(blank, confirmed.error);
      reporterName = confirmed.name;
    }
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
      reported_by_name: reporterName,
    }, { onConflict: "branch_code,business_date,target_key" });
    if (inserted.error) return fail(blank, inserted.error, "บันทึกของขาดไม่สำเร็จ");
    if (normalizedSection === "CAT3_BAR_SAUCE" && resolvedItemId) {
      await db.from("bar_active_sauce_lots").update({
        lot_status: "CONSUMED",
        closed_at: new Date().toISOString(),
        closed_by_name: reporterName,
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
        acted_by_name: reporterName,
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
        `ผู้แจ้ง: ${reporterName} (${when})`,
        hint,
        mismatchLine,
      ].filter(Boolean).join("\n"));
    }
    if (policy.notify_branch_pos_menu_pause !== false && branchGroup) {
      await pushFnbGroupText(input.brandCode, branchChannel, branchGroup, [
        `⛔ แจ้งระงับการขายเมนูชั่วคราว (${input.branchCode})`,
        `วัตถุดิบหมด: ${code} · ${input.targetName}`,
        `ผู้แจ้ง: ${reporterName} (${when})`,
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
  const listed = await db.from("branch_daily_shortages").select("id,target_key,target_code,item_id,target_name_th,status").eq("branch_code", input.branchCode).lte("business_date", input.workDate).limit(200);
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

export async function getShortageConfirmContextAction(input: { branchCode: string; brandCode: string; targetCode: string; itemId?: string }): Promise<FnbActionResult<{ zones: { label: string; qty: number }[]; menus: string[]; employees: { id: string; name: string; userId: string }[]; defaultEmployeeId: string; bypassPin: boolean }>> {
  const empty = { zones: [] as { label: string; qty: number }[], menus: [] as string[], employees: [] as { id: string; name: string; userId: string }[], defaultEmployeeId: "", bypassPin: false };
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result(empty, access.error);
    const db = schemaAdmin().schema("fnb");
    const code = input.targetCode.trim().toUpperCase();
    const itemIds: string[] = [];
    if (input.itemId) itemIds.push(input.itemId);
    if (!input.itemId && code) {
      const item = await db.from("items").select("id").eq("short_code", code).eq("is_active", true).limit(1);
      const id = text(asRows(item.data)[0]?.id);
      if (id) itemIds.push(id);
    }
    const baseLines = code ? await db.from("prep_base_lines").select("item_id").eq("brand_code", input.brandCode).eq("base_code", code).limit(20) : null;
    for (const row of asRows(baseLines?.data)) if (text(row.item_id)) itemIds.push(text(row.item_id));
    const unique = [...new Set(itemIds)];
    const [places, ledger, people] = await Promise.all([
      db.from("storage_locations").select("location_code,location_name_th,short_label,zone_type,sort_order").eq("branch_code", input.branchCode).eq("is_active", true).order("sort_order", { ascending: true }).limit(40),
      unique.length > 0 ? db.from("stock_ledger").select("item_id,location_code,qty_delta").eq("branch_code", input.branchCode).in("item_id", unique).limit(4000) : Promise.resolve({ data: [], error: null }),
      db.from("employees").select("id,nickname,full_name_th,user_id,primary_branch_code,allowed_branch_codes,employment_status,is_active").eq("employment_status", "ACTIVE").eq("is_active", true).limit(200),
    ]);
    const wanted = new Set(unique);
    const qtyByLocation = new Map<string, number>();
    for (const row of asRows(ledger.data)) {
      if (!wanted.has(text(row.item_id))) continue;
      const codeKey = text(row.location_code) || "UNASSIGNED";
      qtyByLocation.set(codeKey, (qtyByLocation.get(codeKey) || 0) + num(row.qty_delta));
    }
    const zones = asRows(places.data).map((row) => ({
      label: zoneFace(text(row.zone_type), text(row.short_label), text(row.location_name_th)),
      qty: Math.round((qtyByLocation.get(text(row.location_code)) || 0) * 1000) / 1000,
    }));
    const employees = asRows(people.data).filter((row) => {
      const allowed = Array.isArray(row.allowed_branch_codes) ? row.allowed_branch_codes.map((code) => text(code)) : [];
      return text(row.primary_branch_code) === input.branchCode || allowed.includes(input.branchCode);
    }).map((row) => ({ id: text(row.id), name: text(row.nickname) || text(row.full_name_th), userId: text(row.user_id) }));
    const menus = await findAffectedMenusByShortage({ brandCode: input.brandCode, prepBaseCode: code, itemId: input.itemId || unique[0] || "", itemCode: code });
    const mine = employees.find((row) => row.userId && row.userId === access.userId);
    return result({
      zones,
      menus,
      employees,
      defaultEmployeeId: mine?.id || employees[0]?.id || "",
      bypassPin: await desktopManagerBypass(input.branchCode),
    });
  } catch (error) {
    return caught(empty, error, "อ่านยอดคงเหลือไม่สำเร็จ");
  }
}

export async function cancelBranchShortageAction(input: {
  branchCode: string;
  brandCode: string;
  workDate: string;
  targetCode: string;
  targetKey?: string;
  itemId?: string;
  cancelMode: "FALSE_ALARM" | "RESTOCKED";
  note?: string;
  employeeId?: string;
  pin?: string;
  actorSource: string;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result({ ok: false }, access.error);
    const bypass = await desktopManagerBypass(input.branchCode);
    let resolverName = access.displayActorName;
    if (!bypass) {
      const confirmed = await confirmEmployeePin(input.employeeId || "", input.pin || "");
      if (!confirmed.ok) return result({ ok: false }, confirmed.error);
      resolverName = confirmed.name;
    }
    const db = schemaAdmin().schema("fnb");
    const listed = await db.from("branch_daily_shortages").select("id,target_key,target_code,item_id,target_name_th,status,source_section,note").eq("branch_code", input.branchCode).eq("business_date", input.workDate).limit(80);
    const key = input.targetCode.trim().toUpperCase();
    const open = asRows(listed.data).filter((row) => text(row.status) !== "RESTOCKED_RESOLVED" && (text(row.target_code).toUpperCase() === key || (input.targetKey && text(row.target_key) === input.targetKey) || (input.itemId && text(row.item_id) === input.itemId)));
    if (open.length === 0) return result({ ok: false }, "ไม่พบรายการแจ้งของหมดที่ยังเปิดอยู่");
    const tag = input.cancelMode === "FALSE_ALARM" ? "[ยกเลิกแจ้งของหมด (เผลอกดผิด)]" : "[เติมของเข้าคลังแล้ว]";
    const note = [tag, (input.note || "").trim()].filter(Boolean).join(" ");
    const now = new Date().toISOString();
    for (const row of open) {
      const updated = await db.from("branch_daily_shortages").update({
        status: "RESTOCKED_RESOLVED",
        resolved_by_name: resolverName,
        resolved_at: now,
        note: [note, text(row.note)].filter(Boolean).join(" · "),
      }).eq("id", text(row.id));
      if (updated.error) return fail({ ok: false }, updated.error, "ยกเลิกการแจ้งของหมดไม่สำเร็จ");
    }
    const sauce = open.some((row) => text(row.source_section) === "CAT3_BAR_SAUCE");
    const resolvedItemId = input.itemId || text(open.find((row) => text(row.item_id))?.item_id);
    if (input.cancelMode === "FALSE_ALARM" && sauce && resolvedItemId) {
      const active = await db.from("bar_active_sauce_lots").select("id").eq("branch_code", input.branchCode).eq("item_id", resolvedItemId).eq("lot_status", "ACTIVE").limit(3);
      if (asRows(active.data).length === 0) {
        const closed = await db.from("bar_active_sauce_lots").select("id,closed_at,bar_expires_date,close_note").eq("branch_code", input.branchCode).eq("item_id", resolvedItemId).eq("lot_status", "CONSUMED").eq("close_note", "ขวดเดิมใช้หมดและแจ้งของหมดคลังสาขา").limit(20);
        const candidate = asRows(closed.data).filter((row) => text(row.closed_at).slice(0, 10) === input.workDate && text(row.bar_expires_date) > input.workDate).sort((left, right) => text(right.closed_at).localeCompare(text(left.closed_at)))[0];
        if (candidate) {
          await db.from("bar_active_sauce_lots").update({ lot_status: "ACTIVE", closed_at: null, closed_by_name: null, close_note: null }).eq("id", text(candidate.id));
        }
      }
    }
    const branch = await db.from("branches").select("branch_line_group_id,branch_line_channel_code").eq("branch_code", input.branchCode).maybeSingle();
    const groupId = text((branch.data as { branch_line_group_id?: string } | null)?.branch_line_group_id);
    const name = text(open[0]?.target_name_th) || input.targetCode;
    if (groupId) {
      await pushFnbGroupText(
        input.brandCode,
        text((branch.data as { branch_line_channel_code?: string } | null)?.branch_line_channel_code),
        groupId,
        `✅ ยกเลิกการแจ้งของหมด ${name} ที่สาขา ${input.branchCode} แล้ว — สามารถเปิดขายเมนูตามปกติบน POS, LINE MAN และ GrabFood`,
      );
    }
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ยกเลิกการแจ้งของหมดไม่สำเร็จ");
  }
}

export async function listBranchShortagesAction(brandCode: string, workDate: string): Promise<FnbActionResult<{ id: string; branchCode: string; targetKey: string; itemId: string; code: string; name: string; reason: string; note: string; status: string; mismatch: boolean; stockQty: number; hint: string; menus: string[]; reportedBy: string }[]>> {
  try {
    await requireAnyFnbModule(["store_portal", "sop_shift_settings", "master_items_bom"]);
    const listed = await schemaAdmin().schema("fnb").from("branch_daily_shortages").select("id,branch_code,target_key,item_id,target_code,target_name_th,shortage_reason,note,status,stock_mismatch_warning,system_stock_qty_snapshot,other_branch_hint,affected_menus_json,reported_by_name").eq("brand_code", brandCode).eq("business_date", workDate).limit(200);
    if (listed.error) return fail([], listed.error, "อ่านของขาดไม่สำเร็จ");
    return result(asRows(listed.data).map((row) => ({
      id: text(row.id),
      branchCode: text(row.branch_code),
      targetKey: text(row.target_key),
      itemId: text(row.item_id),
      code: text(row.target_code),
      name: text(row.target_name_th),
      reportedBy: text(row.reported_by_name),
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

export async function listKnownLineGroupsAction(): Promise<FnbActionResult<{ id: string; name: string; source: string; suggestedChannelCode: string }[]>> {
  try {
    await requireAnyFnbModule(["sop_shift_settings", "store_portal", "branch_inventory_transfer", "all_branch_analytics"]);
    const [routings, fnbGroups, wfmGroups, publicGroups] = await Promise.all([
      schemaAdmin().schema("holding").from("line_group_routings").select("group_id,group_label,channel_code").limit(120),
      schemaAdmin().schema("fnb").from("oa_known_groups").select("group_id,group_name,channel_code").limit(120),
      schemaAdmin().schema("fnb").from("wfm_line_known_targets").select("target_id,display_name,target_type,channel_mode").eq("target_type", "group").limit(120),
      schemaAdmin().from("line_known_groups").select("group_id,group_name").limit(120),
    ]);
    const suggested = new Map<string, string>();
    for (const row of asRows(routings.data)) {
      const id = text(row.group_id);
      if (id && text(row.channel_code)) suggested.set(id, text(row.channel_code));
    }
    const rows = [
      ...asRows(routings.data).map((row) => ({ id: text(row.group_id), name: text(row.group_label) || text(row.group_id), source: "routing", suggestedChannelCode: text(row.channel_code) })),
      ...asRows(fnbGroups.data).map((row) => ({ id: text(row.group_id), name: text(row.group_name) || text(row.group_id), source: "fnb", suggestedChannelCode: suggested.get(text(row.group_id)) || text(row.channel_code) })),
      ...asRows(wfmGroups.data).map((row) => ({ id: text(row.target_id), name: text(row.display_name) || text(row.target_id), source: "wfm", suggestedChannelCode: suggested.get(text(row.target_id)) || "" })),
      ...asRows(publicGroups.data).map((row) => ({ id: text(row.group_id), name: text(row.group_name) || text(row.group_id), source: "public", suggestedChannelCode: suggested.get(text(row.group_id)) || "" })),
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
    const ctx = await requireAnyFnbModule(["sop_shift_settings", "branch_inventory_transfer", "all_branch_analytics"]);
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
    await requireAnyFnbModule(["sop_shift_settings", "branch_inventory_transfer", "all_branch_analytics"]);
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
    await requireAnyFnbModule(["sop_shift_settings", "branch_inventory_transfer", "all_branch_analytics"]);
    const sent = await pushFnbGroupText(input.brandCode, input.channelCode, input.groupId, "🔔 ทดสอบข้อความจาก Supthavee F&B — กลุ่มนี้ผูกกับการแจ้งของขาดแล้ว");
    if (!sent.ok) return result({ ok: false }, sent.error || "ส่งทดสอบไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "ส่งทดสอบไม่สำเร็จ");
  }
}

export async function getBranchLineBindingContextAction(brandCode: string, branchCode: string): Promise<FnbActionResult<{
  crosscheck: boolean;
  mgmtGroupId: string;
  mgmtGroupLabel: string;
  mgmtChannelCode: string;
  branchGroupId: string;
  branchGroupLabel: string;
  branchChannelCode: string;
  groups: { id: string; name: string; source: string; suggestedChannelCode: string }[];
  channels: { channelCode: string; channelName: string; oaBasicId: string }[];
}>> {
  const empty = { crosscheck: false, mgmtGroupId: "", mgmtGroupLabel: "", mgmtChannelCode: "", branchGroupId: "", branchGroupLabel: "", branchChannelCode: "", groups: [] as { id: string; name: string; source: string; suggestedChannelCode: string }[], channels: [] as { channelCode: string; channelName: string; oaBasicId: string }[] };
  try {
    await requireAnyFnbModule(["sop_shift_settings", "store_portal", "branch_inventory_transfer", "all_branch_analytics"]);
    const [policy, branch, groups, channels] = await Promise.all([
      schemaAdmin().schema("fnb").from("store_ops_policies").select("enable_stock_shortage_crosscheck,mgmt_line_group_id,mgmt_line_group_label,mgmt_line_channel_code").eq("brand_code", brandCode).maybeSingle(),
      schemaAdmin().schema("fnb").from("branches").select("branch_line_group_id,branch_line_group_label,branch_line_channel_code").eq("branch_code", branchCode).maybeSingle(),
      listKnownLineGroupsAction(),
      schemaAdmin().schema("holding").from("line_channels").select("channel_code,channel_name,oa_basic_id,is_active").eq("is_active", true).limit(40),
    ]);
    const policyRow = (policy.data || {}) as Record<string, unknown>;
    const branchRow = (branch.data || {}) as Record<string, unknown>;
    return result({
      crosscheck: policyRow.enable_stock_shortage_crosscheck === true,
      mgmtGroupId: text(policyRow.mgmt_line_group_id),
      mgmtGroupLabel: text(policyRow.mgmt_line_group_label),
      mgmtChannelCode: text(policyRow.mgmt_line_channel_code),
      branchGroupId: text(branchRow.branch_line_group_id),
      branchGroupLabel: text(branchRow.branch_line_group_label),
      branchChannelCode: text(branchRow.branch_line_channel_code),
      groups: groups.data ?? [],
      channels: asRows(channels.data).map((row) => ({ channelCode: text(row.channel_code), channelName: text(row.channel_name) || text(row.channel_code), oaBasicId: text(row.oa_basic_id) })),
    });
  } catch (error) {
    return caught(empty, error, "อ่านการผูกกลุ่ม LINE ไม่สำเร็จ");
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

function brandCodeOf(value: string): FnbBrandCode | null {
  return value === "LUCKY_CUP" || value === "CHATORN" ? value : null;
}

export async function previewStockAndExpiryLineAlertAction(input: { brandCode: string; branchCode?: string }): Promise<FnbActionResult<{ branchMessages: Record<string, string>; mgmtMessage: string; branchSections: Record<string, { title: string; items: { name: string; color: string; lines: string[] }[] }[]>; mgmtSections: { title: string; items: { name: string; color: string; lines: string[] }[] }[]; lowCount: number; expiryCount: number; branchBound: Record<string, boolean>; mgmtBound: boolean }>> {
  const empty = { branchMessages: {} as Record<string, string>, mgmtMessage: "", branchSections: {} as Record<string, { title: string; items: { name: string; color: string; lines: string[] }[] }[]>, mgmtSections: [] as { title: string; items: { name: string; color: string; lines: string[] }[] }[], lowCount: 0, expiryCount: 0, branchBound: {} as Record<string, boolean>, mgmtBound: false };
  try {
    await requireAnyFnbModule(["branch_inventory_transfer", "sop_shift_settings", "all_branch_analytics"]);
    const brand = brandCodeOf(input.brandCode);
    if (!brand) return result(empty, "แบรนด์ไม่ถูกต้อง");
    const built = await buildAndSendDailyStockAndExpiryDigest({ brand, branchCode: input.branchCode, previewOnly: true, force: true });
    return result({
      branchMessages: built.branchMessages,
      mgmtMessage: built.mgmtMessage,
      branchSections: built.branchSections,
      mgmtSections: built.mgmtSections,
      lowCount: built.lowCount,
      expiryCount: built.expiryCount,
      branchBound: built.branchBound,
      mgmtBound: built.mgmtBound,
    }, built.ok ? null : built.error || "สร้างตัวอย่างข้อความไม่สำเร็จ");
  } catch (error) {
    return caught(empty, error, "สร้างตัวอย่างข้อความไม่สำเร็จ");
  }
}

export async function sendStockAndExpiryLineAlertNowAction(input: { brandCode: string; branchCode?: string; target: "BRANCH_ONLY" | "MGMT_ONLY" | "BOTH" }): Promise<FnbActionResult<{ ok: boolean; sentBranches: number; sentMgmt: boolean }>> {
  const empty = { ok: false, sentBranches: 0, sentMgmt: false };
  try {
    await requireAnyFnbModule(["branch_inventory_transfer", "sop_shift_settings", "all_branch_analytics"]);
    const brand = brandCodeOf(input.brandCode);
    if (!brand) return result(empty, "แบรนด์ไม่ถูกต้อง");
    const sent = await buildAndSendDailyStockAndExpiryDigest({
      brand,
      branchCode: input.branchCode,
      target: input.target,
      force: true,
    });
    return result({ ok: sent.ok, sentBranches: sent.sentBranches, sentMgmt: sent.sentMgmt }, sent.ok ? null : sent.error || "ส่งแจ้งเตือนสต็อกไม่สำเร็จ");
  } catch (error) {
    return caught(empty, error, "ส่งแจ้งเตือนสต็อกไม่สำเร็จ");
  }
}

export async function getConeTempCupSubstitutionStatusAction(branchCode: string, workDate: string): Promise<FnbActionResult<{ active: boolean; sinceDate: string; note: string }>> {
  const blank = { active: false, sinceDate: "", note: "" };
  try {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return result(blank, access.error);
    const listed = await schemaAdmin().schema("fnb").from("branch_daily_shortages").select("business_date,note,status,target_code").eq("branch_code", branchCode).eq("status", "SHORTAGE_ACTIVE").lte("business_date", workDate).in("target_code", ["IC", "CONE"]).limit(80);
    const rows = asRows(listed.data).filter((row) => text(row.note).includes("[SUBSTITUTE_TEMP_CUP]")).sort((left, right) => text(left.business_date).localeCompare(text(right.business_date)));
    const row = rows[0];
    if (!row) return result(blank);
    return result({ active: true, sinceDate: text(row.business_date), note: text(row.note) });
  } catch (error) {
    return caught(blank, error, "อ่านสถานะโคนหมดชั่วคราวไม่สำเร็จ");
  }
}

export async function toggleConeTempCupSubstitutionAction(input: { branchCode: string; brandCode: string; workDate: string; active: boolean; actorSource: string }): Promise<FnbActionResult<{ ok: boolean; active: boolean }>> {
  const blank = { ok: false, active: false };
  try {
    const access = await requireFnbStoreOperationAccess(input.branchCode);
    if (!access.ok) return result(blank, access.error);
    const db = schemaAdmin().schema("fnb");
    if (input.active) {
      const item = asRows((await db.from("items").select("id,short_code,name_th").eq("short_code", "IC").eq("is_active", true).limit(1)).data)[0]
        || asRows((await db.from("items").select("id,short_code,name_th").eq("short_code", "CONE").eq("is_active", true).limit(1)).data)[0];
      const saved = await db.from("branch_daily_shortages").upsert({
        brand_code: input.brandCode,
        branch_code: input.branchCode,
        business_date: input.workDate || todayBangkok(),
        source_section: "CAT1_FRESH_FRUIT",
        target_key: "IC",
        item_id: text(item?.id) || null,
        target_code: "IC",
        target_name_th: "โคนกรอบไอศกรีม",
        shortage_reason: "OUT_OF_BRANCH_STOCK",
        note: "[SUBSTITUTE_TEMP_CUP] โคนหมดคลังชั่วคราว — ขายไอศกรีมต่อโดยตักใส่แก้วสำรอง (งดตัดสต็อกโคนชั่วคราว)",
        status: "SHORTAGE_ACTIVE",
        reported_at: new Date().toISOString(),
        resolved_at: null,
        resolved_by_name: null,
        reported_by_user_id: access.userId,
        reported_by_name: access.displayActorName,
      }, { onConflict: "branch_code,business_date,target_key" });
      if (saved.error) return fail(blank, saved.error, "เปิดโหมดตักใส่แก้วสำรองไม่สำเร็จ");
      return result({ ok: true, active: true });
    }
    const listed = await db.from("branch_daily_shortages").select("id,target_code,status").eq("branch_code", input.branchCode).eq("status", "SHORTAGE_ACTIVE").in("target_code", ["IC", "CONE"]).limit(80);
    for (const row of asRows(listed.data)) {
      const updated = await db.from("branch_daily_shortages").update({
        status: "RESTOCKED_RESOLVED",
        resolved_at: new Date().toISOString(),
        resolved_by_name: access.displayActorName,
      }).eq("id", text(row.id));
      if (updated.error) return fail(blank, updated.error, "ปิดโหมดตักใส่แก้วสำรองไม่สำเร็จ");
    }
    return result({ ok: true, active: false });
  } catch (error) {
    return caught(blank, error, "สลับโหมดโคนหมดชั่วคราวไม่สำเร็จ");
  }
}
