"use server";

import { fnbOperationsStoragePath } from "@/lib/fnb/sign-operations-photo";
import { asRows, caught, fail, num, result, text } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireAnyFnbModule, requireFnbStoreOperationAccess } from "@/lib/holding/workspace-access";
import type { FnbActionResult } from "@/types/fnb";

type ItemContext = {
  isSuperAdmin: boolean;
  workspaceRole: string;
  userId: string;
  displayActorName: string;
  canApprove: boolean;
};

function queueOf(ctx: { isSuperAdmin: boolean; workspaceRole: string }): "PENDING_EXEC" | "PENDING_MANAGER" {
  return ctx.isSuperAdmin || ctx.workspaceRole === "FNB_BRANCH_MANAGER" ? "PENDING_EXEC" : "PENDING_MANAGER";
}

function proposalNo(): string {
  const stamp = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date()).slice(2).replaceAll("-", "");
  const rand = Math.floor(Math.random() * 36 ** 4).toString(36).toUpperCase().padStart(4, "0");
  return `IMP-${stamp}-${rand}`;
}

function itemProposalRow(input: {
  brand: string;
  branchCode: string;
  mode: string;
  itemId: string;
  shortCode: string;
  name: string;
  category: string;
  before: Record<string, unknown>;
  payload: Record<string, unknown>;
  photoUrl: string;
  reason: string;
  userId: string;
  actorName: string;
  queue: string;
}) {
  return {
    id: crypto.randomUUID(),
    proposal_no: proposalNo(),
    brand_code: input.brand,
    branch_code: input.branchCode || null,
    proposal_type: input.mode,
    target_item_id: input.itemId,
    short_code: input.shortCode,
    item_short_code: input.shortCode,
    item_name_th: input.name,
    item_category: input.category,
    before_snapshot_json: input.before,
    proposed_payload_json: input.payload,
    proposed_json: input.payload,
    photo_urls: input.photoUrl ? [input.photoUrl] : [],
    reason: input.reason,
    change_reason: input.reason,
    requested_by_user_id: input.userId,
    requested_by_name: input.actorName,
    status: input.queue,
  };
}

async function actorFor(branchCode: string): Promise<{ ok: true; ctx: ItemContext } | { ok: false; error: string }> {
  if (branchCode) {
    const access = await requireFnbStoreOperationAccess(branchCode);
    if (!access.ok) return { ok: false, error: access.error };
    return {
      ok: true,
      ctx: {
        isSuperAdmin: access.ctx.isSuperAdmin,
        workspaceRole: access.ctx.workspaceRole,
        userId: access.userId,
        displayActorName: access.displayActorName,
        canApprove: access.ctx.isSuperAdmin || access.ctx.workspaceRole === "FNB_BRANCH_MANAGER" || access.ctx.fnbGuardrailPermissions.can_approve_financial_edits,
      },
    };
  }
  const ctx = await requireAnyFnbModule(["master_items_bom", "store_portal", "branch_inventory_transfer"]);
  return {
    ok: true,
    ctx: {
      isSuperAdmin: ctx.isSuperAdmin,
      workspaceRole: ctx.workspaceRole,
      userId: ctx.userId,
      displayActorName: ctx.displayActorName,
      canApprove: ctx.isSuperAdmin || ctx.workspaceRole === "FNB_BRANCH_MANAGER" || ctx.fnbGuardrailPermissions.can_approve_financial_edits,
    },
  };
}

function buildCartonFields(perCount: number, perPurchase: number, purchaseUom: string) {
  const ratio = perCount > 0 ? perPurchase / perCount : 0;
  const hasCarton = purchaseUom !== "" && perPurchase > perCount && ratio >= 2;
  if (hasCarton) {
    return {
      has_carton_uom: true,
      packs_per_carton: Math.round(ratio * 100) / 100,
      carton_uom_label: (purchaseUom.trim() || "ลัง").slice(0, 20),
    };
  }
  return { has_carton_uom: false, packs_per_carton: null, carton_uom_label: "ลัง" };
}

function snapshotOf(row: Record<string, unknown>) {
  return {
    name_th: text(row.name_th),
    item_category: text(row.item_category),
    recipe_uom: text(row.recipe_uom),
    count_uom: text(row.count_uom),
    recipe_per_count_uom: num(row.recipe_per_count_uom) || 1,
    default_purchase_uom: text(row.default_purchase_uom),
    base_uom_label: text(row.base_uom_label),
    recipe_per_purchase_uom: num(row.recipe_per_purchase_uom),
    has_carton_uom: row.has_carton_uom === true,
    packs_per_carton: row.packs_per_carton == null ? null : num(row.packs_per_carton),
    carton_uom_label: text(row.carton_uom_label) || "ลัง",
    shelf_life_value: num(row.shelf_life_value),
    shelf_life_unit: text(row.shelf_life_unit) || "MONTHS",
    shelf_life_months: row.shelf_life_months == null ? null : num(row.shelf_life_months),
    backroom_count_schedule: text(row.backroom_count_schedule) || "WEEKLY_2X",
    display_sub_group: row.display_sub_group == null ? null : text(row.display_sub_group),
    track_front_display_daily: row.track_front_display_daily === true,
    closing_cabinet_group: row.closing_cabinet_group == null ? null : text(row.closing_cabinet_group),
    is_active: row.is_active !== false,
    is_provisional_hidden: row.is_provisional_hidden === true,
    approval_status: text(row.approval_status),
  };
}

export async function listStoreItemProposalContextAction(brand: string): Promise<FnbActionResult<{ items: { id: string; code: string; name: string; category: string; countUom: string; recipeUom: string; baseUom: string; recipePer: number; purchaseUom: string; packsPerCarton: number; shelfValue: number; shelfUnit: string; schedule: string; displayGroup: string }[] }>> {
  try {
    await requireAnyFnbModule(["master_items_bom", "store_portal", "branch_inventory_transfer"]);
    const listed = await schemaAdmin().schema("fnb").from("items").select("id,short_code,name_th,item_category,count_uom,recipe_uom,base_uom_label,recipe_per_count_uom,default_purchase_uom,recipe_per_purchase_uom,has_carton_uom,packs_per_carton,shelf_life_value,shelf_life_unit,backroom_count_schedule,display_sub_group,brand_scope,is_active").eq("brand_scope", brand).eq("is_active", true).order("short_code", { ascending: true }).limit(800);
    if (listed.error) return fail({ items: [] }, listed.error, "อ่านวัตถุดิบไม่สำเร็จ");
    return result({
      items: asRows(listed.data).map((row) => {
        const storedPacks = num(row.packs_per_carton);
        const perCount = num(row.recipe_per_count_uom);
        const perPurchase = num(row.recipe_per_purchase_uom);
        const purchaseRatio = perCount > 0 ? perPurchase / perCount : 0;
        const packsPerCarton = row.has_carton_uom === true && storedPacks >= 2
          ? storedPacks
          : purchaseRatio >= 2
            ? Math.round(purchaseRatio * 100) / 100
            : 0;
        return {
          id: text(row.id),
          code: text(row.short_code),
          name: text(row.name_th),
          category: text(row.item_category),
          countUom: text(row.count_uom) || "ชิ้น",
          recipeUom: text(row.recipe_uom) || "g",
          baseUom: text(row.base_uom_label) || (text(row.recipe_uom) === "g" ? "g" : text(row.recipe_uom) === "ml" ? "ml" : "ชิ้น"),
          recipePer: perCount || 1,
          purchaseUom: text(row.default_purchase_uom) || text(row.count_uom) || "ชิ้น",
          packsPerCarton,
          shelfValue: num(row.shelf_life_value),
          shelfUnit: text(row.shelf_life_unit) || "MONTHS",
          schedule: text(row.backroom_count_schedule) || "WEEKLY_2X",
          displayGroup: text(row.display_sub_group),
        };
      }),
    });
  } catch (error) {
    return caught({ items: [] }, error, "อ่านวัตถุดิบไม่สำเร็จ");
  }
}

export async function submitStoreItemProposalAction(input: {
  brand: string;
  branchCode: string;
  mode: "CREATE_ITEM" | "UPDATE_ITEM" | "REMOVE_NONEXISTENT" | "DEACTIVATE_DISCONTINUED";
  itemId?: string;
  shortCode?: string;
  name: string;
  category?: string;
  recipeUom?: string;
  baseUomLabel?: string;
  countUom?: string;
  recipePer?: number;
  purchaseUom?: string;
  externalCode?: string;
  packsPerCarton?: number;
  recipePerPurchase?: number;
  shelfValue?: number;
  shelfUnit?: string;
  schedule?: string;
  displayGroup?: string;
  photoUrl?: string;
  reason?: string;
}): Promise<FnbActionResult<{ ok: boolean; itemCode: string }>> {
  try {
    const actor = await actorFor(input.branchCode);
    if (!actor.ok) return result({ ok: false, itemCode: "" }, actor.error);
    if (input.brand !== "LUCKY_CUP" && input.brand !== "CHATORN") return result({ ok: false, itemCode: "" }, "เลือกแบรนด์ร้านน้ำ");
    const db = schemaAdmin().schema("fnb");
    const queue = queueOf(actor.ctx);
    const name = input.name.trim();
    if (input.mode === "CREATE_ITEM") {
      const typedShort = text(input.shortCode).trim().toUpperCase();
      const typedExternal = text(input.externalCode).trim().toUpperCase();
      const shortCode = typedShort || typedExternal;
      const externalCode = typedExternal || (/^X\d+/i.test(shortCode) ? shortCode : "");
      if (!shortCode || !name) return result({ ok: false, itemCode: "" }, "กรอกรหัสย่อและชื่อวัตถุดิบ");
      const clash = await db.from("items").select("id").eq("short_code", shortCode).eq("brand_scope", input.brand).limit(1);
      if (asRows(clash.data).length > 0) return result({ ok: false, itemCode: shortCode }, `รหัส ${shortCode} มีอยู่แล้ว`);
      const category = input.category || "RAW_MATERIAL";
      const countUom = (input.countUom || "ชิ้น").slice(0, 20);
      const purchaseUom = (input.purchaseUom || countUom).slice(0, 20);
      const recipePer = Number(input.recipePer) || 1;
      const samePack = purchaseUom === countUom;
      const packs = samePack ? 0 : Number(input.packsPerCarton) || 0;
      const perPurchase = samePack ? recipePer : Number(input.recipePerPurchase) || recipePer * (packs || 1);
      const shelf = Number(input.shelfValue);
      const hasShelf = shelf > 0;
      const shelfUnit = input.shelfUnit || "MONTHS";
      const durable = category === "EQUIPMENT_CAPEX" || category === "CLEANING_SUPPLY" || category === "MERCHANDISE";
      const optionalExpiry = durable || category === "PACKAGING";
      const itemId = crypto.randomUUID();
      const created = await db.from("items").insert({
        id: itemId,
        short_code: shortCode,
        external_code: externalCode || null,
        brand_scope: input.brand,
        item_category: category,
        name_th: name,
        recipe_uom: input.recipeUom === "g" || input.recipeUom === "ml" ? input.recipeUom : "pcs",
        base_uom_label: input.recipeUom === "g" ? "g" : input.recipeUom === "ml" ? "ml" : (text(input.baseUomLabel).trim() || "ชิ้น"),
        count_uom: countUom,
        recipe_per_count_uom: recipePer,
        default_purchase_uom: purchaseUom,
        recipe_per_purchase_uom: perPurchase,
        ...buildCartonFields(recipePer, perPurchase, purchaseUom),
        reference_purchase_price: 0,
        default_vat_mode: "EX_VAT",
        is_active: true,
        approval_status: "PENDING_APPROVAL",
        shelf_life_value: hasShelf ? shelf : null,
        shelf_life_unit: shelfUnit,
        shelf_life_months: hasShelf && shelfUnit === "MONTHS" ? shelf : null,
        display_sub_group: input.displayGroup || null,
        track_front_display_daily: Boolean(input.displayGroup),
        image_urls: input.photoUrl ? [input.photoUrl] : [],
        image_url: input.photoUrl || null,
        image_storage_path: input.photoUrl ? (fnbOperationsStoragePath(input.photoUrl) || null) : null,
        requires_expiry_tracking: optionalExpiry ? hasShelf : true,
        backroom_count_schedule: input.schedule || (durable && !hasShelf ? "MONTHLY_ONLY" : "WEEKLY_2X"),
      });
      if (created.error) return fail({ ok: false, itemCode: shortCode }, created.error, "เปิดใช้วัตถุดิบชั่วคราวไม่สำเร็จ");
      const saved = await db.from("item_master_proposals").insert(itemProposalRow({
        brand: input.brand,
        branchCode: input.branchCode,
        mode: "CREATE_ITEM",
        itemId,
        shortCode,
        name,
        category: input.category || "RAW_MATERIAL",
        before: {},
        payload: { name, category: input.category || "RAW_MATERIAL", countUom: input.countUom || "ชิ้น", recipePer: Number(input.recipePer) || 1, photoUrl: input.photoUrl || "" },
        photoUrl: input.photoUrl || "",
        reason: input.reason?.trim() || "เพิ่มวัตถุดิบใหม่",
        userId: actor.ctx.userId,
        actorName: actor.ctx.displayActorName,
        queue,
      }));
      if (saved.error) return fail({ ok: false, itemCode: shortCode }, saved.error, "บันทึกคำขอวัตถุดิบไม่สำเร็จ");
      if (actor.ctx.isSuperAdmin) {
        const problem = await finalizeItem(itemId, "CREATE_ITEM", actor.ctx, undefined);
        if (problem) return result({ ok: false, itemCode: shortCode }, problem);
        await db.from("item_master_proposals").update({ status: "APPROVED" }).eq("target_item_id", itemId).eq("status", queue);
      }
      return result({ ok: true, itemCode: shortCode });
    }
    const current = asRows((await db.from("items").select("*").eq("id", input.itemId || "").limit(1)).data)[0];
    if (!current) return result({ ok: false, itemCode: "" }, "ไม่พบวัตถุดิบเดิม");
    const before = snapshotOf(current);
    if (input.mode === "UPDATE_ITEM") {
      if (!name) return result({ ok: false, itemCode: text(current.short_code) }, "กรอกชื่อวัตถุดิบ");
      const shelf = Number(input.shelfValue);
      const hasShelf = shelf > 0;
      const shelfUnit = input.shelfUnit || before.shelf_life_unit;
      const ledgerRecipe = input.recipeUom === "g" || input.recipeUom === "ml" ? input.recipeUom : "pcs";
      const nextCountUom = (input.countUom || before.count_uom).slice(0, 20);
      const nextRecipePer = Number(input.recipePer) || before.recipe_per_count_uom;
      const nextPurchaseUom = (input.purchaseUom || before.default_purchase_uom).slice(0, 20);
      const nextPerPurchase = nextPurchaseUom === nextCountUom
        ? nextRecipePer
        : Number(input.recipePerPurchase) || (Number(input.packsPerCarton) >= 2 ? nextRecipePer * Number(input.packsPerCarton) : before.recipe_per_purchase_uom);
      const patch: Record<string, unknown> = {
        name_th: name,
        recipe_uom: ledgerRecipe,
        base_uom_label: ledgerRecipe === "g" ? "g" : ledgerRecipe === "ml" ? "ml" : (text(input.baseUomLabel).trim() || "ชิ้น"),
        count_uom: nextCountUom,
        recipe_per_count_uom: nextRecipePer,
        default_purchase_uom: nextPurchaseUom,
        recipe_per_purchase_uom: nextPerPurchase,
        ...buildCartonFields(nextRecipePer, nextPerPurchase, nextPurchaseUom),
        shelf_life_value: hasShelf ? shelf : null,
        shelf_life_unit: shelfUnit,
        shelf_life_months: hasShelf && shelfUnit === "MONTHS" ? shelf : null,
        backroom_count_schedule: input.schedule || before.backroom_count_schedule,
        display_sub_group: input.displayGroup || null,
        track_front_display_daily: Boolean(input.displayGroup),
        approval_status: "PENDING_APPROVAL",
      };
      if (input.photoUrl) {
        patch.image_urls = [input.photoUrl];
        patch.image_url = input.photoUrl;
        patch.image_storage_path = fnbOperationsStoragePath(input.photoUrl) || null;
      }
      const updated = await db.from("items").update(patch).eq("id", text(current.id));
      if (updated.error) return fail({ ok: false, itemCode: text(current.short_code) }, updated.error, "แก้ไขวัตถุดิบชั่วคราวไม่สำเร็จ");
    } else {
      const hidden = await db.from("items").update({ is_provisional_hidden: true, approval_status: "PENDING_APPROVAL" }).eq("id", text(current.id));
      if (hidden.error) return fail({ ok: false, itemCode: text(current.short_code) }, hidden.error, "ซ่อนวัตถุดิบชั่วคราวไม่สำเร็จ");
    }
    const saved = await db.from("item_master_proposals").insert(itemProposalRow({
      brand: input.brand,
      branchCode: input.branchCode,
      mode: input.mode,
      itemId: text(current.id),
      shortCode: text(current.short_code),
      name: name || text(current.name_th),
      category: text(current.item_category),
      before,
      payload: { name: name || text(current.name_th), countUom: input.countUom || before.count_uom, recipePer: Number(input.recipePer) || before.recipe_per_count_uom, photoUrl: input.photoUrl || "" },
      photoUrl: input.photoUrl || "",
      reason: input.reason?.trim() || input.mode,
      userId: actor.ctx.userId,
      actorName: actor.ctx.displayActorName,
      queue,
    }));
    if (saved.error) return fail({ ok: false, itemCode: text(current.short_code) }, saved.error, "บันทึกคำขอวัตถุดิบไม่สำเร็จ");
    if (actor.ctx.isSuperAdmin) {
      const problem = await finalizeItem(text(current.id), input.mode, actor.ctx, before);
      if (problem) return result({ ok: false, itemCode: text(current.short_code) }, problem);
      await db.from("item_master_proposals").update({ status: "APPROVED" }).eq("target_item_id", text(current.id)).eq("status", queue);
    }
    return result({ ok: true, itemCode: text(current.short_code) });
  } catch (error) {
    return caught({ ok: false, itemCode: "" }, error, "ส่งคำขอวัตถุดิบไม่สำเร็จ");
  }
}

async function finalizeItem(itemId: string, mode: string, actor: ItemContext, before: ReturnType<typeof snapshotOf> | undefined, price?: number, vatMode?: string): Promise<string | null> {
  const db = schemaAdmin().schema("fnb");
  if (mode === "CREATE_ITEM" || mode === "UPDATE_ITEM") {
    const patch: Record<string, unknown> = { approval_status: "APPROVED", is_provisional_hidden: false };
    if (actor.isSuperAdmin && price != null && price > 0) {
      patch.reference_purchase_price = price;
      patch.default_vat_mode = vatMode || "EX_VAT";
    }
    const saved = await db.from("items").update(patch).eq("id", itemId);
    return saved.error ? saved.error.message || "ล็อกวัตถุดิบไม่สำเร็จ" : null;
  }
  const [ledger, receipts, bom] = await Promise.all([
    db.from("stock_ledger").select("id").eq("item_id", itemId).limit(1),
    db.from("goods_receipt_lines").select("id").eq("item_id", itemId).limit(1),
    db.from("menu_bom_lines").select("id").eq("item_id", itemId).limit(1),
  ]);
  const history = asRows(ledger.data).length + asRows(receipts.data).length + asRows(bom.data).length > 0;
  if (!history) {
    const removed = await db.from("items").delete().eq("id", itemId);
    return removed.error ? removed.error.message || "ลบวัตถุดิบไม่สำเร็จ" : null;
  }
  const archived = await db.from("items").update({
    is_active: false,
    track_front_display_daily: false,
    closing_cabinet_group: null,
    is_provisional_hidden: false,
    approval_status: "APPROVED",
  }).eq("id", itemId);
  return archived.error ? archived.error.message || "ระงับวัตถุดิบไม่สำเร็จ" : null;
}

async function rejectItem(proposal: Record<string, unknown>): Promise<string | null> {
  const db = schemaAdmin().schema("fnb");
  const itemId = text(proposal.target_item_id);
  const mode = text(proposal.proposal_type);
  if (!itemId) return "คำขอไม่มีวัตถุดิบเป้าหมาย";
  if (mode === "CREATE_ITEM") {
    const ledger = await db.from("stock_ledger").select("id").eq("item_id", itemId).limit(1);
    if (asRows(ledger.data).length === 0) {
      const removed = await db.from("items").delete().eq("id", itemId);
      return removed.error ? removed.error.message || "ยกเลิกวัตถุดิบไม่สำเร็จ" : null;
    }
    const hidden = await db.from("items").update({ is_active: false, approval_status: "REJECTED" }).eq("id", itemId);
    return hidden.error ? hidden.error.message || "ปิดวัตถุดิบไม่สำเร็จ" : null;
  }
  if (mode === "UPDATE_ITEM") {
    const before = proposal.before_snapshot_json && typeof proposal.before_snapshot_json === "object" ? proposal.before_snapshot_json as Record<string, unknown> : null;
    if (!before) return "ไม่มีค่าเดิมให้ย้อนกลับ";
    const restored = await db.from("items").update({ ...snapshotOf(before), approval_status: text(before.approval_status) || "APPROVED" }).eq("id", itemId);
    return restored.error ? restored.error.message || "ย้อนค่าวัตถุดิบไม่สำเร็จ" : null;
  }
  const restored = await db.from("items").update({ is_provisional_hidden: false, approval_status: "APPROVED" }).eq("id", itemId);
  return restored.error ? restored.error.message || "เปิดวัตถุดิบกลับไม่สำเร็จ" : null;
}

export async function reviewStoreItemProposalAction(input: {
  proposalId: string;
  decision: "PASS" | "REJECT" | "FINAL" | "SKIP";
  note?: string;
  purchasePrice?: number;
  vatMode?: string;
}): Promise<FnbActionResult<{ ok: boolean }>> {
  try {
    const ctx = await requireAnyFnbModule(["master_items_bom", "store_portal", "branch_inventory_transfer", "own_branch_menu_sales"]);
    const exec = ctx.isSuperAdmin;
    const manager = exec || ctx.workspaceRole === "FNB_BRANCH_MANAGER" || ctx.fnbGuardrailPermissions.can_approve_financial_edits;
    if (!manager) return result({ ok: false }, "เฉพาะผู้จัดการกะหรือพี่มะเส็งพิจารณาคำขอวัตถุดิบได้");
    const db = schemaAdmin().schema("fnb");
    const proposal = asRows((await db.from("item_master_proposals").select("*").eq("id", input.proposalId).limit(1)).data)[0];
    const status = text(proposal?.status);
    if (!proposal || !["PENDING_MANAGER", "PENDING_EXEC", "PENDING_APPROVAL"].includes(status)) return result({ ok: false }, "ไม่พบคำขอวัตถุดิบที่รออนุมัติ");
    if (!exec && status === "PENDING_EXEC") return result({ ok: false }, "รอพี่มะเส็งอนุมัติขั้นสุดท้าย");
    if (input.decision === "REJECT") {
      const problem = await rejectItem(proposal);
      if (problem) return result({ ok: false }, problem);
      const marked = await db.from("item_master_proposals").update({ status: "REJECTED" }).eq("id", input.proposalId);
      if (marked.error) return fail({ ok: false }, marked.error, "ปฏิเสธคำขอไม่สำเร็จ");
      return result({ ok: true });
    }
    if (!exec) {
      const forwarded = await db.from("item_master_proposals").update({ status: "PENDING_EXEC" }).eq("id", input.proposalId);
      if (forwarded.error) return fail({ ok: false }, forwarded.error, "ส่งต่อพี่มะเส็งไม่สำเร็จ");
      return result({ ok: true });
    }
    const problem = await finalizeItem(text(proposal.target_item_id), text(proposal.proposal_type), {
      isSuperAdmin: true,
      workspaceRole: ctx.workspaceRole,
      userId: ctx.userId,
      displayActorName: ctx.displayActorName,
      canApprove: true,
    }, undefined, Number(input.purchasePrice) || 0, input.vatMode);
    if (problem) return result({ ok: false }, problem);
    const marked = await db.from("item_master_proposals").update({ status: "APPROVED" }).eq("id", input.proposalId);
    if (marked.error) return fail({ ok: false }, marked.error, "ปิดคำขอวัตถุดิบไม่สำเร็จ");
    return result({ ok: true });
  } catch (error) {
    return caught({ ok: false }, error, "พิจารณาคำขอวัตถุดิบไม่สำเร็จ");
  }
}
