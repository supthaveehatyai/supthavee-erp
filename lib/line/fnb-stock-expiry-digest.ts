import "server-only";

import { callFnbRpc } from "@/lib/fnb/rpc";
import { asRows, num, text, todayBangkok } from "@/lib/fnb/rows";
import { formatFnbDateTH } from "@/lib/utils/fnb-format";
import { locationShortLabel } from "@/lib/utils/fnb-location-label";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { pushFnbGroupFlex } from "@/lib/line/fnb-shortage-line";
import type { FnbBrandCode } from "@/types/fnb";

type DigestTarget = "BRANCH_ONLY" | "MGMT_ONLY" | "BOTH";

export type StockDigestPreviewItem = {
  name: string;
  color: string;
  lines: string[];
};

export type StockDigestPreviewSection = {
  title: string;
  items: StockDigestPreviewItem[];
};

type DigestResult = {
  ok: boolean;
  skippedAlreadySent?: boolean;
  sentBranches: number;
  sentMgmt: boolean;
  branchMessages: Record<string, string>;
  mgmtMessage: string;
  branchSections: Record<string, StockDigestPreviewSection[]>;
  mgmtSections: StockDigestPreviewSection[];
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
  effectiveQty: number;
  daily: number;
  daysOfSupply: number | null;
  minPar: number;
  level: "CRITICAL" | "PLAN_BATCH" | "NEGATIVE_AUDIT";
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

function dayWord(daysLeft: number, expiry: string): string {
  if (daysLeft === 0) return "วันนี้";
  if (daysLeft === 1) return "พรุ่งนี้";
  if (daysLeft === -1) return "เมื่อวาน";
  return formatFnbDateTH(expiry);
}

function itemTitle(row: { code: string; name: string }): string {
  return `${row.code} · ${row.name}`;
}

function groupedExpiry(rows: ExpRow[]): { urgent: StockDigestPreviewItem[]; watch: StockDigestPreviewItem[]; stale: StockDigestPreviewItem[] } {
  const sorted = [...rows].sort((left, right) => left.daysLeft - right.daysLeft || left.expiry.localeCompare(right.expiry));
  const urgentMap = new Map<string, ExpRow[]>();
  const watchMap = new Map<string, ExpRow[]>();
  const staleMap = new Map<string, ExpRow[]>();
  for (const row of sorted) {
    const urgent = (!row.openedBar && row.daysLeft >= 0 && row.daysLeft <= 7) || (row.openedBar && row.daysLeft >= -1 && row.daysLeft <= 1);
    const watch = !urgent && row.daysLeft >= 8 && row.daysLeft <= 21;
    const bucket = urgent ? urgentMap : watch ? watchMap : row.daysLeft < 0 ? staleMap : null;
    if (!bucket) continue;
    bucket.set(row.itemId, [...(bucket.get(row.itemId) ?? []), row]);
  }
  const detail = (list: Map<string, ExpRow[]>, color: string): StockDigestPreviewItem[] => [...list.values()].map((lots) => ({
    name: itemTitle(lots[0]),
    color,
    lines: lots.map((lot) => `↳ ${lot.location} · หมด ${formatFnbDateTH(lot.expiry)} (${dayWord(lot.daysLeft, lot.expiry)}) · ${qtyText(lot.qty)} ${lot.uom}`),
  }));
  const stale = [...staleMap.values()].map((lots) => {
    const dates = [...lots].map((lot) => lot.expiry.slice(0, 10)).sort();
    const qty = lots.reduce((sum, lot) => sum + lot.qty, 0);
    const span = dates[0] === dates[dates.length - 1] ? formatFnbDateTH(dates[0]) : `${formatFnbDateTH(dates[0])}–${formatFnbDateTH(dates[dates.length - 1])}`;
    return {
      name: itemTitle(lots[0]),
      color: "#64748B",
      lines: [`ค้าง ${lots.length} ล็อตเก่า (${span}) รวม ${qtyText(qty)} ${lots[0].uom}`],
    };
  });
  return { urgent: detail(urgentMap, "#DC2626"), watch: detail(watchMap, "#D97706"), stale };
}

function lowItem(row: LowRow, color: string, donors: string[] = []): StockDigestPreviewItem {
  const lines = [
    `คงเหลือ ${qtyText(row.effectiveQty)} ${row.uom}${row.daysOfSupply != null ? ` (~${qtyText(row.daysOfSupply)} วัน)` : ""}`,
  ];
  if (row.zones) lines.push(`จุดจัดเก็บ: ${row.zones}`);
  if (row.level !== "NEGATIVE_AUDIT") lines.push(`แนะนำสั่งเติม ${row.suggestText}`);
  else lines.push("บัญชีคลังติดลบ — รอนับปรับยอดจริง");
  lines.push(...donors);
  return { name: itemTitle(row), color, lines };
}

function branchSections(branch: BranchDigest, workDate: string, forceEmpty: boolean): StockDigestPreviewSection[] {
  if (branch.low.length === 0 && branch.expiry.length === 0) {
    return forceEmpty ? [{ title: `สาขา ${branch.branchCode}`, items: [{ name: "อยู่ในเกณฑ์ปกติทุกรายการ", color: "#047857", lines: [`วันที่ ${formatFnbDateTH(workDate)}`] }] }] : [];
  }
  const expiry = groupedExpiry(branch.expiry);
  const sections: StockDigestPreviewSection[] = [];
  const critical = branch.low.filter((row) => row.level === "CRITICAL");
  const plan = branch.low.filter((row) => row.level === "PLAN_BATCH");
  const negative = branch.low.filter((row) => row.level === "NEGATIVE_AUDIT");
  if (critical.length > 0) sections.push({ title: "🔴 ของใกล้หมดด่วน (≤ 3 วัน)", items: critical.map((row) => lowItem(row, "#DC2626")) });
  if (plan.length > 0) sections.push({ title: "🟠 เตรียมพ่วงรอบสั่งซื้อถัดไป (4-7 วัน)", items: plan.map((row) => lowItem(row, "#B45309")) });
  if (negative.length > 0) sections.push({ title: "บัญชีคลังติดลบ — รอนับปรับยอดจริง", items: negative.map((row) => lowItem(row, "#7C2D12")) });
  if (expiry.urgent.length > 0) sections.push({ title: "🔴 ใกล้หมดอายุด่วน (วันนี้ – 7 วัน)", items: expiry.urgent });
  if (expiry.watch.length > 0) sections.push({ title: "🟠 เฝ้าระวัง / เสี่ยงใช้ไม่ทัน (8 – 21 วัน)", items: expiry.watch });
  if (expiry.stale.length > 0) sections.push({ title: "⚪ ล็อตค้างเก่าเลยกำหนดในระบบ (รอกดเคลียร์ตัดเสีย/นับปรับยอด)", items: expiry.stale });
  return sections;
}

function mgmtSections(brand: FnbBrandCode, workDate: string, branches: BranchDigest[]): StockDigestPreviewSection[] {
  const sections: StockDigestPreviewSection[] = [];
  for (const branch of branches) {
    if (branch.low.length === 0 && branch.expiry.length === 0) {
      sections.push({ title: `สาขา ${branch.branchCode} ${branch.branchName}`, items: [{ name: "อยู่ในเกณฑ์ปกติ", color: "#047857", lines: [formatFnbDateTH(workDate)] }] });
      continue;
    }
    const items: StockDigestPreviewItem[] = [];
    for (const row of branch.low) {
      const color = row.level === "CRITICAL" ? "#DC2626" : row.level === "NEGATIVE_AUDIT" ? "#7C2D12" : "#B45309";
      const donors = row.level === "CRITICAL" ? branches.filter((other) => other.branchCode !== branch.branchCode).flatMap((other) => {
        const stock = other.stockByItem.get(row.itemId);
        if (!stock) return [];
        const enoughDays = stock.days != null && stock.days > 18;
        const enoughPar = row.minPar > 0 && stock.qty > row.minPar * 2;
        if (!enoughDays && !enoughPar) return [];
        return [`💡 เกลี่ยพ่วงรอบรถปกติได้: ${other.branchCode} มีเหลือ ${qtyText(stock.qty)} ${stock.uom}${stock.days != null ? ` (~${qtyText(stock.days)} วัน)` : ""}`];
      }) : [];
      if (row.level === "CRITICAL" && donors.length === 0) donors.push("🛒 ควรสั่งซัพพลายเออร์เข้าคลังรวมกันรอบถัดไป");
      items.push(lowItem(row, color, donors));
    }
    const expiry = groupedExpiry(branch.expiry);
    items.push(...expiry.urgent, ...expiry.watch, ...expiry.stale);
    sections.push({ title: `สาขา ${branch.branchCode} ${branch.branchName} · ${brand}`, items });
  }
  return sections;
}

function sectionsText(header: string, sections: StockDigestPreviewSection[]): string {
  const lines = [header];
  for (const section of sections) {
    lines.push("", section.title);
    for (const item of section.items) {
      lines.push(`• ${item.name}`);
      for (const line of item.lines) lines.push(`  ${line}`);
    }
  }
  return lines.join("\n");
}

function brandColor(brand: FnbBrandCode): string {
  return brand === "CHATORN" ? "#6B0F1A" : "#DC2626";
}

function flexBubbles(brand: FnbBrandCode, header: string, sections: StockDigestPreviewSection[]): Record<string, unknown>[] {
  const flat = sections.flatMap((section) => section.items.map((item) => ({ section: section.title, item })));
  const chunks: typeof flat[] = [];
  for (let index = 0; index < Math.max(flat.length, 1); index += 12) chunks.push(flat.slice(index, index + 12));
  return chunks.map((chunk, page) => {
    const contents: Record<string, unknown>[] = [];
    let lastSection = "";
    for (const row of chunk) {
      if (row.section !== lastSection) {
        contents.push({ type: "text", text: row.section.slice(0, 80), weight: "bold", size: "sm", color: "#0F172A", wrap: true, margin: contents.length ? "md" : "none" });
        lastSection = row.section;
      }
      contents.push({ type: "text", text: row.item.name.slice(0, 80), weight: "bold", size: "sm", color: row.item.color, wrap: true });
      for (const line of row.item.lines) contents.push({ type: "text", text: line.slice(0, 120), size: "xs", color: "#475569", wrap: true });
    }
    if (contents.length === 0) contents.push({ type: "text", text: "ไม่มีรายการเข้าเกณฑ์", size: "sm", color: "#475569" });
    return {
      type: "bubble",
      header: {
        type: "box",
        layout: "vertical",
        backgroundColor: brandColor(brand),
        contents: [{ type: "text", text: `${header}${chunks.length > 1 ? ` (${page + 1}/${chunks.length})` : ""}`.slice(0, 80), color: "#FFFFFF", weight: "bold", wrap: true, size: "sm" }],
      },
      body: { type: "box", layout: "vertical", spacing: "sm", contents },
    };
  });
}

async function pushDigest(brand: FnbBrandCode, channelCode: string, groupId: string, header: string, sections: StockDigestPreviewSection[], fallback: string): Promise<{ ok: boolean; error: string | null }> {
  const bubbles = flexBubbles(brand, header, sections);
  for (let index = 0; index < bubbles.length; index += 12) {
    const slice = bubbles.slice(index, index + 12);
    const contents = slice.length === 1 ? slice[0] : { type: "carousel", contents: slice };
    const sent = await pushFnbGroupFlex(brand, channelCode, groupId, header, contents, fallback);
    if (!sent.ok) return sent;
  }
  return { ok: true, error: null };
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
    const per = num(rec.recipe_per_count_uom) || 1;
    const openInCount = per > 0 ? Math.max(0, num(rec.open_remainder_recipe_qty)) / per : 0;
    const effectiveQty = Math.round((totalQty + openInCount) * 100) / 100;
    const daily = num(rec.avg_daily_count_qty);
    const daysOfSupply = rec.days_of_supply == null || rec.days_of_supply === "" ? null : num(rec.days_of_supply);
    const par = pars.get(`${branchCode}:${itemId}`);
    const minPar = par && par.alert_enabled !== false && num(par.min_par_count_qty) > 0 ? num(par.min_par_count_qty) : num(item.reorder_point_count_qty);
    stockByItem.set(itemId, { qty: effectiveQty, days: daysOfSupply, minPar, uom });
    const byLocation = rec.by_location_recipe_qty && typeof rec.by_location_recipe_qty === "object" ? rec.by_location_recipe_qty as Record<string, unknown> : {};
    const zoneParts = Object.entries(byLocation)
      .map(([code, qty]) => ({ label: locations.get(code) || code, qty: num(qty) / per }))
      .filter((row) => Math.abs(row.qty) >= 0.01)
      .map((row) => `${row.label} ${qtyText(row.qty)} ${uom}`);
    if (openInCount >= 0.05) zoneParts.push("(รวมเปิดใช้หน้าบาร์)");
    const zones = zoneParts.join(" / ");
    const packs = num(item.packs_per_carton) || num(rec.packs_per_carton);
    const targetQty = Math.max(daily * 14, minPar * 2);
    const suggest = Math.max(0, Math.ceil(targetQty - Math.max(0, effectiveQty)));
    const base = {
      itemId,
      code: text(rec.short_code) || text(item.short_code),
      name: text(rec.name_th) || text(item.name_th),
      uom,
      totalQty,
      effectiveQty,
      daily,
      daysOfSupply,
      minPar,
      zones,
      suggest,
      suggestText: cartonSuggest(suggest, packs, text(item.carton_uom_label) || text(rec.carton_uom_label), uom),
    };
    if (totalQty < -0.01) {
      low.push({ ...base, level: "NEGATIVE_AUDIT" });
    } else {
      const critical = effectiveQty >= 0 && ((daily > 0 && daysOfSupply != null && daysOfSupply <= 3) || (minPar > 0 && effectiveQty <= minPar * 0.5 && (daysOfSupply == null || daysOfSupply <= 7)) || (effectiveQty <= 0.05 && (daily > 0 || minPar > 0)));
      const plan = !critical && effectiveQty >= 0 && ((daily > 0 && daysOfSupply != null && daysOfSupply <= 7) || (minPar > 0 && effectiveQty <= minPar && (daysOfSupply == null || daysOfSupply <= 10)));
      if (critical || plan) low.push({ ...base, level: critical ? "CRITICAL" : "PLAN_BATCH" });
    }
    const lots = (Array.isArray(rec.expiry_lots) ? rec.expiry_lots : [])
      .map((lot) => {
        const row = lot && typeof lot === "object" ? lot as Record<string, unknown> : {};
        return { location: text(row.location_code), expiry: text(row.expiry_date), qty: num(row.qty) };
      })
      .filter((lot) => lot.qty > 0 && lot.expiry);
    let consumed = 0;
    const ordered = [...lots].sort((left, right) => left.expiry.localeCompare(right.expiry));
    for (const lot of ordered) {
      const left = daysUntil(lot.expiry, workDate);
      if (left == null) continue;
      consumed += lot.qty;
      const urgent = left >= 0 && left <= 7;
      const watchWindow = left >= 8 && left <= 14;
      const burnRisk = left >= 0 && left <= 21 && daily > 0 && consumed > daily * Math.max(left, 0);
      const stale = left < 0;
      if (!urgent && !watchWindow && !burnRisk && !stale) continue;
      expiry.push({
        itemId,
        code: base.code,
        name: base.name,
        uom,
        location: locations.get(lot.location) || lot.location || "คลัง",
        expiry: lot.expiry,
        qty: lot.qty,
        daysLeft: left,
        openedBar: false,
      });
    }
    const opened = text(rec.opened_bar_expiry_date);
    const openedLeft = opened ? daysUntil(opened, workDate) : null;
    if (openedLeft != null && openedLeft <= 1) {
      expiry.push({
        itemId,
        code: base.code,
        name: base.name,
        uom,
        location: "หน้าบาร์",
        expiry: opened,
        qty: Math.max(openInCount, 0.01),
        daysLeft: openedLeft,
        openedBar: true,
      });
    }
  }
  expiry.sort((left, right) => left.daysLeft - right.daysLeft);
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
    branchSections: {},
    mgmtSections: [],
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
  const branchSections: Record<string, StockDigestPreviewSection[]> = {};
  const branchBound: Record<string, boolean> = {};
  const forceEmpty = input.force === true || input.previewOnly === true;
  for (const branch of focus) {
    const sections = branchSectionsFor(branch, workDate, forceEmpty);
    if (sections.length > 0) {
      branchSections[branch.branchCode] = sections;
      branchMessages[branch.branchCode] = sectionsText(`📦 สรุปสต็อกใกล้หมด & วันหมดอายุประจำวัน — สาขา ${branch.branchCode} (${formatFnbDateTH(workDate)})`, sections);
    }
    branchBound[branch.branchCode] = Boolean(branch.groupId);
  }
  const mgmt = mgmtSections(input.brand, workDate, digests);
  const mgmtText = sectionsText(`📦 สรุปสต็อกใกล้หมด & วันหมดอายุผู้บริหาร — ${input.brand} (${formatFnbDateTH(workDate)})`, mgmt);
  const policyRow = policy.data && typeof policy.data === "object" ? policy.data as Record<string, unknown> : {};
  const mgmtGroup = text(policyRow.mgmt_line_group_id);
  const mgmtChannel = text(policyRow.mgmt_line_channel_code);
  const lowCount = focus.reduce((sum, row) => sum + row.low.length, 0);
  const expiryCount = focus.reduce((sum, row) => sum + row.expiry.length, 0);
  if (input.previewOnly) {
    return { ok: true, sentBranches: 0, sentMgmt: false, branchMessages, mgmtMessage: mgmtText, branchSections, mgmtSections: mgmt, lowCount, expiryCount, branchBound, mgmtBound: Boolean(mgmtGroup) };
  }
  const target = input.target || "BOTH";
  let sentBranches = 0;
  let sentMgmt = false;
  const errors: string[] = [];
  if (target !== "MGMT_ONLY") {
    for (const branch of focus) {
      const message = branchMessages[branch.branchCode];
      const sections = branchSections[branch.branchCode];
      if (!message || !sections) continue;
      if (!branch.groupId) {
        errors.push(`สาขา ${branch.branchCode} ยังไม่ได้ผูกกลุ่ม LINE`);
        continue;
      }
      const sent = await pushDigest(input.brand, branch.channelCode, branch.groupId, `สต็อกสาขา ${branch.branchCode}`, sections, message);
      if (sent.ok) sentBranches += 1;
      else errors.push(sent.error || `ส่งกลุ่มสาขา ${branch.branchCode} ไม่สำเร็จ`);
    }
  }
  const anyAlert = digests.some((row) => row.low.length > 0 || row.expiry.length > 0);
  if (target !== "BRANCH_ONLY" && (anyAlert || input.force === true)) {
    if (!mgmtGroup) errors.push("ยังไม่ได้ผูกกลุ่ม LINE ผู้บริหาร");
    else {
      const sent = await pushDigest(input.brand, mgmtChannel, mgmtGroup, `สต็อกผู้บริหาร ${input.brand}`, mgmt, mgmtText);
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
    mgmtMessage: mgmtText,
    branchSections,
    mgmtSections: mgmt,
    lowCount,
    expiryCount,
    branchBound,
    mgmtBound: Boolean(mgmtGroup),
    error: errors[0],
  };
}

function branchSectionsFor(branch: BranchDigest, workDate: string, forceEmpty: boolean): StockDigestPreviewSection[] {
  return branchSections(branch, workDate, forceEmpty);
}
