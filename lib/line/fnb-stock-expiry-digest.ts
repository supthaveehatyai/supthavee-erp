import "server-only";

import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, num, text, todayBangkok } from "@/lib/fnb/rows";
import { formatFnbDateTH } from "@/lib/utils/fnb-format";
import { locationShortLabel } from "@/lib/utils/fnb-location-label";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { pushFnbGroupText } from "@/lib/line/fnb-shortage-line";
import type { FnbBrandCode } from "@/types/fnb";

type DigestTarget = "BRANCH_ONLY" | "MGMT_ONLY" | "BOTH";

type DigestResult = {
  ok: boolean;
  skippedAlreadySent?: boolean;
  sentBranches: number;
  sentMgmt: boolean;
  branchMessages: Record<string, string>;
  mgmtMessage: string;
  lowCount: number;
  expiryCount: number;
  branchBound: Record<string, boolean>;
  mgmtBound: boolean;
  error?: string;
};

type LowRow = {
  itemId: string;
  code: string;
  name: string;
  uom: string;
  totalQty: number;
  daily: number;
  daysOfSupply: number | null;
  minPar: number;
  level: "CRITICAL" | "PLAN_BATCH";
  zones: string;
  suggest: number;
  suggestText: string;
};

type ExpRow = {
  itemId: string;
  code: string;
  name: string;
  uom: string;
  location: string;
  expiry: string;
  qty: number;
  daysLeft: number;
  level: "URGENT_EXP" | "WATCH_EXP";
  openedBar: boolean;
};

type BranchDigest = {
  branchCode: string;
  branchName: string;
  groupId: string;
  channelCode: string;
  low: LowRow[];
  expiry: ExpRow[];
  stockByItem: Map<string, { qty: number; days: number | null; minPar: number; uom: string }>;
};

function qtyText(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

function daysUntil(expiry: string, workDate: string): number | null {
  const end = expiry.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end) || !/^\d{4}-\d{2}-\d{2}$/.test(workDate)) return null;
  const left = Date.parse(`${end}T00:00:00+07:00`);
  const start = Date.parse(`${workDate}T00:00:00+07:00`);
  if (!Number.isFinite(left) || !Number.isFinite(start)) return null;
  return Math.round((left - start) / 86_400_000);
}

function zoneLabel(zoneType: string, shortLabel: string, name: string, code: string): string {
  if (zoneType === "FRONT_DISPLAY") return "ตู้หน้า";
  if (zoneType === "SUB_STOCK") return "ใต้เคาน์เตอร์";
  if (zoneType === "BACKROOM") return "ด้านหลัง";
  if (zoneType === "WAREHOUSE") return "ชั้น 2";
  return locationShortLabel(code, name, shortLabel);
}

function splitMessages(message: string): string[] {
  if (message.length <= 4000) return [message];
  const chunks: string[] = [];
  let current = "";
  for (const line of message.split("\n")) {
    const next = current ? `${current}\n${line}` : line;
    if (next.length > 4000 && current) {
      chunks.push(current);
      current = line;
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

async function pushLong(brand: string, channelCode: string, groupId: string, message: string): Promise<{ ok: boolean; error: string | null }> {
  let last = { ok: true, error: null as string | null };
  for (const chunk of splitMessages(message)) {
    last = await pushFnbGroupText(brand, channelCode, groupId, chunk);
    if (!last.ok) return last;
  }
  return last;
}

function cartonSuggest(suggest: number, packs: number, cartonLabel: string, uom: string): string {
  if (suggest <= 0) return "ไม่ต้องสั่งเพิ่ม";
  if (packs >= 2) {
    const cartons = Math.floor(suggest / packs);
    const loose = Math.round((suggest - cartons * packs) * 100) / 100;
    if (cartons > 0 && loose > 0) return `${cartons} ${cartonLabel || "ลัง"} + ${qtyText(loose)} ${uom}`;
    if (cartons > 0) return `${cartons} ${cartonLabel || "ลัง"}`;
  }
  return `${qtyText(suggest)} ${uom}`;
}

function branchMessage(branch: BranchDigest, workDate: string, forceEmpty: boolean): string | null {
  if (branch.low.length === 0 && branch.expiry.length === 0) {
    return forceEmpty ? `✅ สต็อกและวันหมดอายุของสาขา ${branch.branchCode} อยู่ในเกณฑ์ปกติทุกรายการ` : null;
  }
  const critical = branch.low.filter((row) => row.level === "CRITICAL");
  const plan = branch.low.filter((row) => row.level === "PLAN_BATCH");
  const lines = [`📦 สรุปสต็อกใกล้หมด & วันหมดอายุประจำวัน — สาขา ${branch.branchCode} (${formatFnbDateTH(workDate)})`];
  if (critical.length > 0) {
    lines.push("", "🔴 ของใกล้หมดด่วน (≤ 3 วัน)");
    for (const row of critical) {
      lines.push(`• ${row.code} ${row.name} คงเหลือ ${qtyText(row.totalQty)} ${row.uom}${row.daysOfSupply != null ? ` (~${qtyText(row.daysOfSupply)} วัน)` : ""}`);
      if (row.zones) lines.push(`  จุดจัดเก็บ: ${row.zones}`);
      lines.push(`  แนะนำสั่งเติม ${row.suggestText}`);
    }
  }
  if (plan.length > 0) {
    lines.push("", "🟠 เตรียมพ่วงรอบสั่งซื้อถัดไป (4-7 วัน — สั่งล่วงหน้าลดการยืมข้ามสาขา)");
    for (const row of plan) {
      lines.push(`• ${row.code} ${row.name} คงเหลือ ${qtyText(row.totalQty)} ${row.uom}${row.daysOfSupply != null ? ` (~${qtyText(row.daysOfSupply)} วัน)` : ""}`);
      if (row.zones) lines.push(`  จุดจัดเก็บ: ${row.zones}`);
      lines.push(`  แนะนำสั่งเติม ${row.suggestText}`);
    }
  }
  if (branch.expiry.length > 0) {
    lines.push("", "⏳ ล็อตใกล้หมดอายุ FEFO / ขวดเปิดหน้าบาร์");
    for (const row of branch.expiry) {
      const mark = row.level === "URGENT_EXP" ? "ด่วน" : "เฝ้าระวัง";
      const kind = row.openedBar ? "ขวดเปิดหน้าบาร์" : "ล็อตยังไม่แกะ";
      lines.push(`• [${mark}] ${row.code} ${row.name} · ${kind} · ${row.location} · หมดอายุ ${formatFnbDateTH(row.expiry)} · คงเหลือ ${qtyText(row.qty)} ${row.uom} · เหลือ ${row.daysLeft} วัน`);
    }
  }
  return lines.join("\n");
}

function mgmtMessage(brand: FnbBrandCode, workDate: string, branches: BranchDigest[]): string {
  const lines = [`📦 สรุปสต็อกใกล้หมด & วันหมดอายุผู้บริหาร — ${brand} (${formatFnbDateTH(workDate)})`];
  for (const branch of branches) {
    lines.push("", `สาขา ${branch.branchCode} ${branch.branchName}`);
    if (branch.low.length === 0 && branch.expiry.length === 0) {
      lines.push("• อยู่ในเกณฑ์ปกติ");
      continue;
    }
    for (const row of branch.low) {
      const tag = row.level === "CRITICAL" ? "ด่วน" : "เตรียมสั่ง";
      lines.push(`• [${tag}] ${row.code} ${row.name} คงเหลือ ${qtyText(row.totalQty)} ${row.uom}${row.daysOfSupply != null ? ` (~${qtyText(row.daysOfSupply)} วัน)` : ""} · แนะนำ ${row.suggestText}`);
      if (row.level !== "CRITICAL") continue;
      const donors = branches.filter((other) => other.branchCode !== branch.branchCode).flatMap((other) => {
        const stock = other.stockByItem.get(row.itemId);
        if (!stock) return [];
        const enoughDays = stock.days != null && stock.days > 18;
        const enoughPar = row.minPar > 0 && stock.qty > row.minPar * 2;
        if (!enoughDays && !enoughPar) return [];
        return [`💡 เกลี่ยพ่วงรอบรถปกติได้: ${other.branchCode} มีเหลือ ${qtyText(stock.qty)} ${stock.uom}${stock.days != null ? ` (~${qtyText(stock.days)} วัน)` : ""}`];
      });
      if (donors.length > 0) lines.push(...donors.map((line) => `  ${line}`));
      else lines.push("  🛒 ควรสั่งซัพพลายเออร์เข้าคลังรวมกันรอบถัดไป");
    }
    for (const row of branch.expiry) {
      lines.push(`• [${row.level === "URGENT_EXP" ? "หมดอายุด่วน" : "เฝ้าระวังหมดอายุ"}] ${row.code} ${row.name} · ${row.location} · ${formatFnbDateTH(row.expiry)} · ${qtyText(row.qty)} ${row.uom} · เหลือ ${row.daysLeft} วัน`);
    }
  }
  return lines.join("\n");
}

async function loadBranchDigest(branchCode: string, branchName: string, groupId: string, channelCode: string, workDate: string, items: Map<string, Record<string, unknown>>, pars: Map<string, Record<string, unknown>>): Promise<BranchDigest> {
  const saved = await callFnbRpc("get_executive_inventory_overview", { p_branch_code: branchCode });
  const body = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
  const locations = new Map<string, string>();
  for (const row of Array.isArray(body.locations) ? body.locations : []) {
    const rec = row && typeof row === "object" ? row as Record<string, unknown> : {};
    locations.set(text(rec.location_code), zoneLabel(text(rec.zone_type), text(rec.short_label), text(rec.location_name_th), text(rec.location_code)));
  }
  const low: LowRow[] = [];
  const expiry: ExpRow[] = [];
  const stockByItem = new Map<string, { qty: number; days: number | null; minPar: number; uom: string }>();
  for (const raw of Array.isArray(body.items) ? body.items : []) {
    const rec = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    const itemId = text(rec.item_id);
    const item = items.get(itemId);
    if (!item || item.is_active === false || item.is_provisional_hidden === true) continue;
    const uom = text(rec.count_uom) || text(item.count_uom) || "ชิ้น";
    const totalQty = num(rec.total_count_qty);
    const daily = num(rec.avg_daily_count_qty);
    const daysOfSupply = rec.days_of_supply == null || rec.days_of_supply === "" ? null : num(rec.days_of_supply);
    const par = pars.get(`${branchCode}:${itemId}`);
    const minPar = par && par.alert_enabled !== false && num(par.min_par_count_qty) > 0 ? num(par.min_par_count_qty) : num(item.reorder_point_count_qty);
    stockByItem.set(itemId, { qty: totalQty, days: daysOfSupply, minPar, uom });
    const critical = (daily > 0 && daysOfSupply != null && daysOfSupply <= 3) || (minPar > 0 && totalQty <= minPar * 0.5) || (totalQty <= 0 && (daily > 0 || minPar > 0));
    const plan = !critical && ((daily > 0 && daysOfSupply != null && daysOfSupply <= 7) || (minPar > 0 && totalQty <= minPar));
    if (critical || plan) {
      const byLocation = rec.by_location_recipe_qty && typeof rec.by_location_recipe_qty === "object" ? rec.by_location_recipe_qty as Record<string, unknown> : {};
      const per = num(rec.recipe_per_count_uom) || 1;
      const zones = Object.entries(byLocation)
        .map(([code, qty]) => ({ label: locations.get(code) || code, qty: num(qty) / per }))
        .filter((row) => row.qty > 0)
        .map((row) => `${row.label} ${qtyText(row.qty)} ${uom}`)
        .join(" / ");
      const packs = num(item.packs_per_carton) || num(rec.packs_per_carton);
      const targetQty = Math.max(daily * 14, minPar * 2);
      const suggest = Math.max(0, Math.ceil(targetQty - Math.max(0, totalQty)));
      low.push({
        itemId,
        code: text(rec.short_code) || text(item.short_code),
        name: text(rec.name_th) || text(item.name_th),
        uom,
        totalQty,
        daily,
        daysOfSupply,
        minPar,
        level: critical ? "CRITICAL" : "PLAN_BATCH",
        zones,
        suggest,
        suggestText: cartonSuggest(suggest, packs, text(item.carton_uom_label) || text(rec.carton_uom_label), uom),
      });
    }
    const lots = (Array.isArray(rec.expiry_lots) ? rec.expiry_lots : [])
      .map((lot) => {
        const row = lot && typeof lot === "object" ? lot as Record<string, unknown> : {};
        return { location: text(row.location_code), expiry: text(row.expiry_date), qty: num(row.qty) };
      })
      .filter((lot) => lot.qty > 0 && lot.expiry)
      .sort((left, right) => left.expiry.localeCompare(right.expiry));
    let consumed = 0;
    for (const lot of lots) {
      const left = daysUntil(lot.expiry, workDate);
      if (left == null) continue;
      consumed += lot.qty;
      const urgent = left <= 7;
      const watchWindow = left >= 8 && left <= 14;
      const burnRisk = left <= 21 && daily > 0 && consumed > daily * Math.max(left, 0);
      if (!urgent && !watchWindow && !burnRisk) continue;
      expiry.push({
        itemId,
        code: text(rec.short_code) || text(item.short_code),
        name: text(rec.name_th) || text(item.name_th),
        uom,
        location: locations.get(lot.location) || lot.location || "คลัง",
        expiry: lot.expiry,
        qty: lot.qty,
        daysLeft: left,
        level: urgent ? "URGENT_EXP" : "WATCH_EXP",
        openedBar: false,
      });
    }
    const opened = text(rec.opened_bar_expiry_date);
    const openedLeft = opened ? daysUntil(opened, workDate) : null;
    if (openedLeft != null && openedLeft <= 1) {
      expiry.push({
        itemId,
        code: text(rec.short_code) || text(item.short_code),
        name: text(rec.name_th) || text(item.name_th),
        uom,
        location: "หน้าบาร์",
        expiry: opened,
        qty: 1,
        daysLeft: openedLeft,
        level: "URGENT_EXP",
        openedBar: true,
      });
    }
  }
  return { branchCode, branchName, groupId, channelCode, low, expiry, stockByItem };
}

export async function buildAndSendDailyStockAndExpiryDigest(input: {
  brand: FnbBrandCode;
  workDate?: string;
  force?: boolean;
  branchCode?: string;
  target?: DigestTarget;
  previewOnly?: boolean;
}): Promise<DigestResult> {
  const workDate = input.workDate || todayBangkok();
  const empty: DigestResult = {
    ok: false,
    sentBranches: 0,
    sentMgmt: false,
    branchMessages: {},
    mgmtMessage: "",
    lowCount: 0,
    expiryCount: 0,
    branchBound: {},
    mgmtBound: false,
  };
  const db = schemaAdmin().schema("fnb");
  if (input.force !== true && !input.previewOnly) {
    const prior = await db.from("audit_logs").select("id").eq("module_code", "STOCK_EXPIRY_LINE_DIGEST").eq("record_id", `${input.brand}:${workDate}`).limit(1);
    if (asRows(prior.data).length > 0) return { ...empty, ok: true, skippedAlreadySent: true };
  }
  const [branches, itemRows, parRows, policy] = await Promise.all([
    db.from("branches").select("branch_code,branch_name_th,branch_status,is_active,branch_line_group_id,branch_line_channel_code").eq("brand_code", input.brand).limit(20),
    db.from("items").select("id,short_code,name_th,count_uom,is_active,is_provisional_hidden,item_category,requires_expiry_tracking,has_carton_uom,packs_per_carton,carton_uom_label,reorder_point_count_qty").limit(2000),
    db.from("branch_item_par_levels").select("branch_code,item_id,min_par_count_qty,lead_time_days,alert_enabled").limit(4000),
    db.from("store_ops_policies").select("mgmt_line_group_id,mgmt_line_channel_code").eq("brand_code", input.brand).maybeSingle(),
  ]);
  const activeBranches = asRows(branches.data).filter((row) => text(row.branch_status) === "ACTIVE" && row.is_active !== false);
  const items = new Map(asRows(itemRows.data).map((row) => [text(row.id), row]));
  const pars = new Map(asRows(parRows.data).map((row) => [`${text(row.branch_code)}:${text(row.item_id)}`, row]));
  const digests: BranchDigest[] = [];
  for (const branch of activeBranches) {
    digests.push(await loadBranchDigest(
      text(branch.branch_code),
      text(branch.branch_name_th) || text(branch.branch_code),
      text(branch.branch_line_group_id),
      text(branch.branch_line_channel_code),
      workDate,
      items,
      pars,
    ));
  }
  const focus = input.branchCode ? digests.filter((row) => row.branchCode === input.branchCode) : digests;
  const branchMessages: Record<string, string> = {};
  const branchBound: Record<string, boolean> = {};
  for (const branch of focus) {
    const message = branchMessage(branch, workDate, input.force === true || input.previewOnly === true);
    if (message) branchMessages[branch.branchCode] = message;
    branchBound[branch.branchCode] = Boolean(branch.groupId);
  }
  const mgmt = mgmtMessage(input.brand, workDate, digests);
  const policyRow = policy.data && typeof policy.data === "object" ? policy.data as Record<string, unknown> : {};
  const mgmtGroup = text(policyRow.mgmt_line_group_id);
  const mgmtChannel = text(policyRow.mgmt_line_channel_code);
  const lowCount = focus.reduce((sum, row) => sum + row.low.length, 0);
  const expiryCount = focus.reduce((sum, row) => sum + row.expiry.length, 0);
  if (input.previewOnly) {
    return { ok: true, sentBranches: 0, sentMgmt: false, branchMessages, mgmtMessage: mgmt, lowCount, expiryCount, branchBound, mgmtBound: Boolean(mgmtGroup) };
  }
  const target = input.target || "BOTH";
  let sentBranches = 0;
  let sentMgmt = false;
  const errors: string[] = [];
  if (target !== "MGMT_ONLY") {
    for (const branch of focus) {
      const message = branchMessages[branch.branchCode];
      if (!message) continue;
      if (!branch.groupId) {
        errors.push(`สาขา ${branch.branchCode} ยังไม่ได้ผูกกลุ่ม LINE`);
        continue;
      }
      const sent = await pushLong(input.brand, branch.channelCode, branch.groupId, message);
      if (sent.ok) sentBranches += 1;
      else errors.push(sent.error || `ส่งกลุ่มสาขา ${branch.branchCode} ไม่สำเร็จ`);
    }
  }
  const anyAlert = digests.some((row) => row.low.length > 0 || row.expiry.length > 0);
  if (target !== "BRANCH_ONLY" && (anyAlert || input.force === true)) {
    if (!mgmtGroup) errors.push("ยังไม่ได้ผูกกลุ่ม LINE ผู้บริหาร");
    else {
      const sent = await pushLong(input.brand, mgmtChannel, mgmtGroup, mgmt);
      sentMgmt = sent.ok;
      if (!sent.ok) errors.push(sent.error || "ส่งกลุ่มผู้บริหารไม่สำเร็จ");
    }
  }
  if (input.force !== true && errors.length === 0) {
    await db.from("audit_logs").insert({
      brand_code: input.brand,
      branch_code: null,
      module_code: "STOCK_EXPIRY_LINE_DIGEST",
      table_name: "stock_expiry_line_digest",
      record_id: `${input.brand}:${workDate}`,
      record_label: `สรุปเตือนสต็อกใกล้หมด & วันหมดอายุ ${input.brand} ${workDate}`,
      action: "INSERT",
      changed_by_name: "ระบบแจ้งเตือนสต็อก LINE",
      new_data: { work_date: workDate, sent_branches: sentBranches, sent_mgmt: sentMgmt },
    });
  }
  return {
    ok: errors.length === 0,
    sentBranches,
    sentMgmt,
    branchMessages,
    mgmtMessage: mgmt,
    lowCount,
    expiryCount,
    branchBound,
    mgmtBound: Boolean(mgmtGroup),
    error: errors[0],
  };
}
