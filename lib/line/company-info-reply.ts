import { replyLineMessages } from "@/lib/line/line-oa";
import { schemaAdmin } from "@/lib/holding/schema-db";
import {
  evaluateRealtimeStoreStatus,
  formatStorefrontScheduleLines,
  normalizeStorefrontHours,
  type HolidayOverrideConfig,
  type StorefrontHoursJson,
} from "@/lib/holding/storefront-hours";

type ReplyStatus = "REPLIED_OK" | "REPLIED_FALLBACK" | "SKIPPED" | "FAILED";
type Kind = "tax" | "address" | "map" | "hours";

type Front = {
  published: boolean;
  hours: StorefrontHoursJson;
  lastOrder: number | null;
  holiday: HolidayOverrideConfig;
  lineman: string;
  grab: string;
};

type EntityInfo = Front & {
  id: string;
  code: string;
  name: string;
  taxId: string;
  vatBranch: string;
  address: string;
  phone: string;
  landmark: string;
  maps: string;
  image: string;
  aliases: string[];
};

type BranchInfo = Front & {
  code: string;
  brand: string;
  name: string;
  entityId: string;
  vatBranch: string;
  taxMode: "BRANCH_OWN" | "HEAD_OFFICE";
  taxAddress: string;
  address: string;
  phone: string;
  landmark: string;
  maps: string;
  image: string;
  aliases: string[];
  status: string;
  targetOpen: string;
  groupId: string;
};

type Target = { kind: "entity"; entity: EntityInfo } | { kind: "branch"; branch: BranchInfo; entity: EntityInfo | null };

const TAX_ALIASES = ["#ออกใบกำกับภาษี", "#ข้อมูลใบกำกับภาษี", "#ขอใบกำกับภาษี", "#ใบกำกับภาษี", "#tax"];
const ADDRESS_ALIASES = ["#ที่อยู่จัดส่ง", "#ที่อยู่ร้าน", "#ที่อยู่", "#ส่งของ", "#address"];
const MAP_ALIASES = ["#แผนที่ร้าน", "#แผนที่", "#โลเคชั่น", "#โลเคชัน", "#พิกัด", "#location", "#map"];
const HOURS_ALIASES = ["#เวลาทำการ", "#เวลาเปิดปิด", "#เวลาเปิด-ปิด", "#เวลาเปิดร้าน", "#เวลาเปิด", "#เวลาปิด", "#เปิดกี่โมง", "#ปิดกี่โมง", "#hours", "#open"];
const BRANDS = [
  { brand: "LUCKY_CUP", keys: ["luckycup", "lucky", "ลัคกี้คัพ", "ลัคกี้"] },
  { brand: "CHATORN", keys: ["chatorn", "ชาทรตะโหมด", "ชาทร"] },
];
const ENTITY_BASE = "id,entity_code,entity_name_th,tax_id,vat_branch_code,head_office_address,phone,landmark_note,google_maps_url,map_image_url,line_aliases,is_active";
const BRANCH_BASE = "branch_code,brand_code,branch_name_th,legal_entity_id,vat_branch_code,tax_billing_mode,tax_invoice_address_override,address,phone,landmark_note,google_maps_url,map_image_url,line_aliases,opening_time,closing_time,branch_line_group_id,branch_status,is_active";
const FRONT_COLUMNS = "is_hours_published,storefront_hours_json,last_order_before_close_min,holiday_override_start,holiday_override_end,holiday_override_mode,holiday_override_open,holiday_override_close,holiday_override_note,lineman_url,grabfood_url";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
}

function aliasesOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => text(item)).filter(Boolean);
  return text(value).split(",").map((item) => item.trim()).filter(Boolean);
}

function compact(value: string): string {
  return value.toLowerCase().replace(/[\s.\-_/]+/g, "");
}

function https(value: string): string {
  if (!value.toLowerCase().startsWith("https://")) return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function rows(data: unknown): Record<string, unknown>[] {
  return Array.isArray(data) ? data.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object") : [];
}

function columnMissing(error: { code?: string; message?: string } | null): boolean {
  const code = String(error?.code ?? "");
  const message = String(error?.message ?? "");
  return Boolean(error) && (code === "42703" || code === "PGRST204" || /column|schema cache/i.test(message));
}

function holidayOf(row: Record<string, unknown>): HolidayOverrideConfig {
  const mode = text(row.holiday_override_mode);
  return {
    start: text(row.holiday_override_start).slice(0, 10) || null,
    end: text(row.holiday_override_end).slice(0, 10) || null,
    mode: mode === "CLOSED" || mode === "CUSTOM_HOURS" ? mode : null,
    open: text(row.holiday_override_open) || null,
    close: text(row.holiday_override_close) || null,
    note: text(row.holiday_override_note) || null,
  };
}

function frontOf(row: Record<string, unknown>): Front {
  const lastOrder = Number(row.last_order_before_close_min);
  return {
    published: row.is_hours_published === true,
    hours: normalizeStorefrontHours(row.storefront_hours_json),
    lastOrder: Number.isFinite(lastOrder) && lastOrder > 0 ? lastOrder : null,
    holiday: holidayOf(row),
    lineman: https(text(row.lineman_url)),
    grab: https(text(row.grabfood_url)),
  };
}

function parseCommand(raw: string): { kind: Kind; query: string } | null {
  const source = raw.trim();
  const lower = source.toLowerCase();
  const groups: [Kind, string[]][] = [["tax", TAX_ALIASES], ["address", ADDRESS_ALIASES], ["map", MAP_ALIASES], ["hours", HOURS_ALIASES]];
  for (const [kind, aliases] of groups) {
    const hit = [...aliases].sort((left, right) => right.length - left.length).find((alias) => {
      if (!lower.startsWith(alias.toLowerCase())) return false;
      const next = lower[alias.length] ?? "";
      return next === "" || /\s/.test(next);
    });
    if (hit) return { kind, query: source.slice(hit.length).trim() };
  }
  return null;
}

function named(name: string, suffix: string): string {
  const base = name.replace(/\s*\((สำนักงานใหญ่|สาขาที่\s*\d+)\)\s*$/u, "").trim();
  return `${base} (${suffix})`;
}

function face(target: Target): Front & { name: string; address: string; phone: string; landmark: string; maps: string; image: string; status: string; targetOpen: string } {
  if (target.kind === "entity") return { ...target.entity, status: "", targetOpen: "" };
  return { ...target.branch, name: target.branch.name };
}

function liveOf(target: Target) {
  const place = face(target);
  return evaluateRealtimeStoreStatus({
    isHoursPublished: place.published,
    hours: place.hours,
    lastOrderBeforeCloseMin: place.lastOrder,
    branchStatus: place.status,
    targetOpenDate: place.targetOpen || null,
    holiday: place.holiday,
  });
}

function publicHourLines(target: Target): string[] {
  const place = face(target);
  const live = liveOf(target);
  if (live.code === "PRE_OPENING") return [live.badgeText];
  if (!place.published) return [];
  return [live.badgeText, ...formatStorefrontScheduleLines(place.hours, place.lastOrder), live.activeHolidayRangeText, live.upcomingHolidayText].filter(Boolean);
}

function taxText(target: Target): string {
  if (target.kind === "entity") {
    return [named(target.entity.name, "สำนักงานใหญ่"), target.entity.taxId ? `เลขประจำตัวผู้เสียภาษี ${target.entity.taxId}` : "", target.entity.address, target.entity.phone ? `โทร. ${target.entity.phone}` : ""].filter(Boolean).join("\n");
  }
  const entity = target.entity;
  if (target.branch.taxMode === "HEAD_OFFICE") {
    const name = entity?.name || target.branch.name;
    return [named(name, "สำนักงานใหญ่"), entity?.taxId ? `เลขประจำตัวผู้เสียภาษี ${entity.taxId}` : "", entity?.address || "", entity?.phone ? `โทร. ${entity.phone}` : ""].filter(Boolean).join("\n");
  }
  const name = entity?.name || target.branch.name;
  return [named(name, `สาขาที่ ${target.branch.vatBranch || "00000"}`), entity?.taxId ? `เลขประจำตัวผู้เสียภาษี ${entity.taxId}` : "", target.branch.taxAddress || target.branch.address, target.branch.phone ? `โทร. ${target.branch.phone}` : ""].filter(Boolean).join("\n");
}

function addressText(target: Target): string {
  const place = face(target);
  return [place.name, place.address, place.phone ? `โทร. ${place.phone}` : "", ...publicHourLines(target), place.landmark ? `จุดสังเกต: ${place.landmark}` : "", place.maps ? `แผนที่: ${place.maps}` : ""].filter(Boolean).join("\n");
}

function hoursPlain(target: Target): string {
  const place = face(target);
  const live = liveOf(target);
  return [
    place.name,
    live.badgeText,
    ...(place.published && live.code !== "PRE_OPENING" ? formatStorefrontScheduleLines(place.hours, place.lastOrder) : []),
    live.activeHolidayRangeText,
    live.upcomingHolidayText,
    place.landmark ? `จุดสังเกต: ${place.landmark}` : "",
    place.address,
    place.phone ? `โทร. ${place.phone}` : "",
    place.lineman ? `LINE MAN: ${place.lineman}` : "",
    place.grab ? `GrabFood: ${place.grab}` : "",
    place.maps ? `แผนที่: ${place.maps}` : "",
  ].filter(Boolean).join("\n");
}

function telUri(phone: string): string {
  const compactPhone = phone.replace(/[^\d+]/g, "");
  return compactPhone.replace(/\D/g, "").length >= 9 ? `tel:${compactPhone}` : "";
}

function footer(place: ReturnType<typeof face>): Record<string, unknown> | null {
  const buttons = [
    place.lineman ? { type: "button", style: "primary", height: "sm", action: { type: "uri", label: "🛵 สั่งผ่าน LINE MAN", uri: place.lineman } } : null,
    place.grab ? { type: "button", style: "primary", height: "sm", action: { type: "uri", label: "🟢 สั่งผ่าน GrabFood", uri: place.grab } } : null,
    place.maps ? { type: "button", style: "link", height: "sm", action: { type: "uri", label: "🗺️ เปิดนำทาง Google Maps", uri: place.maps } } : null,
    telUri(place.phone) ? { type: "button", style: "link", height: "sm", action: { type: "uri", label: "📞 โทรติดต่อร้าน", uri: telUri(place.phone) } } : null,
  ].filter(Boolean);
  return buttons.length > 0 ? { type: "box", layout: "vertical", spacing: "sm", contents: buttons } : null;
}

function bubble(target: Target): Record<string, unknown> {
  const place = face(target);
  const footerBox = footer(place);
  const body = [
    { type: "text", text: place.name || "แผนที่", weight: "bold", wrap: true },
    ...publicHourLines(target).map((line) => ({ type: "text", text: line, wrap: true, size: "sm" })),
    place.landmark ? { type: "text", text: place.landmark, wrap: true, size: "sm", color: "#64748b" } : null,
    place.address ? { type: "text", text: place.address, wrap: true, size: "sm" } : null,
    place.phone ? { type: "text", text: `โทร. ${place.phone}`, wrap: true, size: "sm" } : null,
  ].filter(Boolean);
  return { type: "bubble", body: { type: "box", layout: "vertical", spacing: "sm", contents: body }, ...(footerBox ? { footer: footerBox } : {}) };
}

function hoursBubble(target: Target): Record<string, unknown> {
  const place = face(target);
  const live = liveOf(target);
  const schedule = place.published && live.code !== "PRE_OPENING" ? formatStorefrontScheduleLines(place.hours, place.lastOrder) : [];
  const notices = [live.activeHolidayRangeText, live.upcomingHolidayText].filter(Boolean);
  const footerBox = footer(place);
  const body = [
    { type: "text", text: place.name || "เวลาทำการ", weight: "bold", wrap: true },
    { type: "box", layout: "vertical", backgroundColor: live.badgeColor, cornerRadius: "md", paddingAll: "8px", contents: [{ type: "text", text: live.badgeText, color: "#ffffff", weight: "bold", wrap: true, size: "sm" }] },
    ...schedule.map((line) => ({ type: "text", text: line, wrap: true, size: "sm" })),
    ...notices.map((line) => ({ type: "box", layout: "vertical", backgroundColor: "#FEF3C7", cornerRadius: "md", paddingAll: "8px", contents: [{ type: "text", text: line, wrap: true, size: "sm", color: "#92400E" }] })),
    place.landmark ? { type: "text", text: place.landmark, wrap: true, size: "xs", color: "#64748b" } : null,
    place.address ? { type: "text", text: place.address, wrap: true, size: "xs", color: "#475569" } : null,
  ].filter(Boolean);
  return { type: "bubble", body: { type: "box", layout: "vertical", spacing: "sm", contents: body }, ...(footerBox ? { footer: footerBox } : {}) };
}

function flexOf(targets: Target[], kind: "map" | "hours"): Record<string, unknown> {
  const bubbles = targets.slice(0, 10).map((target) => kind === "hours" ? hoursBubble(target) : bubble(target));
  const name = face(targets[0]).name;
  return {
    type: "flex",
    altText: kind === "hours" ? (targets.length > 1 ? "เวลาทำการสาขาในเครือ" : `เวลาทำการ ${name}`) : (targets.length > 1 ? "แผนที่สาขาในเครือ" : `แผนที่ ${name}`),
    contents: bubbles.length === 1 ? bubbles[0] : { type: "carousel", contents: bubbles },
  };
}

function textMessage(value: string): Record<string, unknown> {
  return { type: "text", text: value.slice(0, 4900) };
}

function imageMessage(url: string): Record<string, unknown> {
  return { type: "image", originalContentUrl: url, previewImageUrl: url };
}

function entityMatches(entity: EntityInfo, queryKey: string): number {
  const keys = [entity.code, entity.taxId, entity.name, ...entity.aliases].map(compact).filter(Boolean);
  if (keys.some((key) => key === queryKey)) return 100;
  if (queryKey.length >= 4 && keys.some((key) => key.includes(queryKey) || queryKey.includes(key))) return 60;
  return 0;
}

function branchMatches(branch: BranchInfo, queryKey: string): number {
  const keys = [branch.code, branch.vatBranch, branch.name, ...branch.aliases].map(compact).filter(Boolean);
  if (keys.some((key) => key === queryKey)) return 100;
  if (queryKey.length >= 4 && keys.some((key) => key.includes(queryKey) || queryKey.includes(key))) return 50;
  return 0;
}

function isNamed(entity: EntityInfo, needle: string, taxId: string): boolean {
  return entity.name.includes(needle) || entity.taxId === taxId || compact(entity.code) === compact(needle);
}

async function selectTable(schema: "holding" | "fnb", table: string, full: string, base: string, activeOnly: boolean) {
  const run = (columns: string) => {
    const query = schemaAdmin().schema(schema).from(table).select(columns);
    return (activeOnly ? query.eq("is_active", true) : query).limit(50);
  };
  const listed = await run(full);
  if (!listed.error || !columnMissing(listed.error)) return listed;
  return run(base);
}

type CalendarDayRow = {
  scope_code?: string;
  calendar_date?: string;
  title_th?: string;
  operating_mode?: string;
  branch_codes?: unknown;
  custom_open_time?: string | null;
  custom_close_time?: string | null;
  is_active?: boolean;
};

function addDaysIso(iso: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function bangkokToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
}

function branchCodesOf(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => text(item)).filter(Boolean) : [];
}

function holidayActiveOn(holiday: HolidayOverrideConfig, todayIso: string): boolean {
  return Boolean(holiday.mode && holiday.start && holiday.end && holiday.start <= todayIso && holiday.end >= todayIso);
}

function resolveCalendarHolidayOverride(
  entries: CalendarDayRow[],
  scopeCode: string,
  branchCode: string | null,
  todayIso: string,
): HolidayOverrideConfig | null {
  const applicable = entries
    .filter((row) => text(row.scope_code) === scopeCode && row.is_active !== false)
    .filter((row) => {
      const codes = branchCodesOf(row.branch_codes);
      return codes.length === 0 || !branchCode || codes.includes(branchCode);
    })
    .map((row) => ({
      date: text(row.calendar_date).slice(0, 10),
      mode: text(row.operating_mode) === "CUSTOM_HOURS" ? "CUSTOM_HOURS" as const : "CLOSED" as const,
      title: text(row.title_th),
      open: text(row.custom_open_time) || null,
      close: text(row.custom_close_time) || null,
    }))
    .filter((row) => row.date && (text(row.mode) === "CLOSED" || text(row.mode) === "CUSTOM_HOURS"))
    .sort((left, right) => left.date.localeCompare(right.date));
  if (applicable.length === 0) return null;
  const ranges: { start: string; end: string; mode: "CLOSED" | "CUSTOM_HOURS"; open: string | null; close: string | null; note: string }[] = [];
  for (const item of applicable) {
    const last = ranges[ranges.length - 1];
    if (last && last.mode === item.mode && last.note === item.title && addDaysIso(last.end, 1) === item.date) {
      last.end = item.date;
      continue;
    }
    ranges.push({ start: item.date, end: item.date, mode: item.mode, open: item.open, close: item.close, note: item.title });
  }
  const active = ranges.find((range) => range.start <= todayIso && range.end >= todayIso);
  const upcoming = ranges
    .filter((range) => range.start > todayIso)
    .sort((left, right) => left.start.localeCompare(right.start))
    .find((range) => {
      const days = Math.round((Date.parse(`${range.start}T00:00:00+07:00`) - Date.parse(`${todayIso}T00:00:00+07:00`)) / 86400000);
      return days >= 0 && days <= 7;
    });
  const chosen = active || upcoming;
  if (!chosen) return null;
  return { start: chosen.start, end: chosen.end, mode: chosen.mode, open: chosen.open, close: chosen.close, note: chosen.note || null };
}

async function loadDirectory(): Promise<{ entities: EntityInfo[]; branches: BranchInfo[] }> {
  const todayIso = bangkokToday();
  const minIso = addDaysIso(todayIso, -3);
  const maxIso = addDaysIso(todayIso, 14);
  const [entityRows, branchRows] = await Promise.all([
    selectTable("holding", "legal_entities", `${ENTITY_BASE},${FRONT_COLUMNS}`, ENTITY_BASE, true),
    selectTable("fnb", "branches", `${BRANCH_BASE},${FRONT_COLUMNS},target_open_date`, BRANCH_BASE, false),
  ]);
  let calendarRows: CalendarDayRow[] = [];
  try {
    const listed = await schemaAdmin().schema("holding").from("enterprise_calendar_days")
      .select("scope_code,calendar_date,title_th,operating_mode,branch_codes,custom_open_time,custom_close_time,is_active")
      .eq("is_active", true)
      .in("operating_mode", ["STORE_CLOSED", "CUSTOM_HOURS"])
      .gte("calendar_date", minIso)
      .lte("calendar_date", maxIso)
      .limit(400);
    if (!listed.error) calendarRows = rows(listed.data) as CalendarDayRow[];
  } catch {
    calendarRows = [];
  }
  const entities = rows(entityRows.data).map((row) => {
    const front = frontOf(row);
    if (text(row.entity_code) === "SUPTHAVEE" && !holidayActiveOn(front.holiday, todayIso)) {
      const resolved = resolveCalendarHolidayOverride(calendarRows, "SUPTHAVEE", null, todayIso);
      if (resolved) front.holiday = resolved;
    }
    return {
    ...front,
    id: text(row.id),
    code: text(row.entity_code),
    name: text(row.entity_name_th),
    taxId: text(row.tax_id),
    vatBranch: text(row.vat_branch_code) || "00000",
    address: text(row.head_office_address),
    phone: text(row.phone),
    landmark: text(row.landmark_note),
    maps: https(text(row.google_maps_url)),
    image: https(text(row.map_image_url)),
    aliases: aliasesOf(row.line_aliases),
    };
  });
  const branches = rows(branchRows.data).filter((row) => row.is_active !== false && text(row.branch_status) !== "INACTIVE").map((row) => {
    const front = frontOf(row);
    const brand = text(row.brand_code);
    if ((brand === "LUCKY_CUP" || brand === "CHATORN") && !holidayActiveOn(front.holiday, todayIso)) {
      const resolved = resolveCalendarHolidayOverride(calendarRows, brand, text(row.branch_code), todayIso);
      if (resolved) front.holiday = resolved;
    }
    return {
    ...front,
    code: text(row.branch_code),
    brand: text(row.brand_code),
    name: text(row.branch_name_th),
    entityId: text(row.legal_entity_id),
    vatBranch: text(row.vat_branch_code).replace(/\D/g, "").padStart(5, "0").slice(-5),
    taxMode: text(row.tax_billing_mode) === "HEAD_OFFICE" ? "HEAD_OFFICE" as const : "BRANCH_OWN" as const,
    taxAddress: text(row.tax_invoice_address_override),
    address: text(row.address),
    phone: text(row.phone),
    landmark: text(row.landmark_note),
    maps: https(text(row.google_maps_url)),
    image: https(text(row.map_image_url)),
    aliases: aliasesOf(row.line_aliases),
    status: text(row.branch_status),
    targetOpen: text(row.target_open_date).slice(0, 10),
    groupId: text(row.branch_line_group_id),
    };
  });
  return { entities, branches };
}

function branchTarget(branch: BranchInfo, entities: EntityInfo[]): Target {
  return { kind: "branch", branch, entity: entities.find((entity) => entity.id === branch.entityId) || null };
}

async function groupBranch(groupId: string, channelCode: string, branches: BranchInfo[]): Promise<BranchInfo | null> {
  const direct = branches.find((branch) => branch.groupId && branch.groupId === groupId);
  if (direct) return direct;
  const routed = await schemaAdmin().schema("holding").from("line_group_routings").select("default_branch_code,channel_code").eq("group_id", groupId).limit(5);
  const hit = rows(routed.data).find((row) => text(row.default_branch_code) && (!text(row.channel_code) || text(row.channel_code) === channelCode));
  return branches.find((branch) => branch.code === text(hit?.default_branch_code)) || null;
}

function ownerTargets(channelCode: string, workspaceKey: string, kind: Kind, entities: EntityInfo[], branches: BranchInfo[]): Target[] {
  const supthavee = entities.find((entity) => isNamed(entity, "ทรัพย์ทวี", "0905564000520"));
  const jasmine = entities.find((entity) => isNamed(entity, "จัสมิน", "0905569002377"));
  const lim = entities.find((entity) => entity.name.includes("ลิ่มวรวิวัฒน์") || entity.name.includes("ลิ้มวรวิวัฒน์"));
  const lucky = branches.filter((branch) => branch.brand === "LUCKY_CUP").map((branch) => branchTarget(branch, entities));
  const chatorn = branches.filter((branch) => branch.brand === "CHATORN").map((branch) => branchTarget(branch, entities));
  if (channelCode === "SUPTHAVEE_MAIN" || workspaceKey === "supthavee") return supthavee ? [{ kind: "entity", entity: supthavee }] : [];
  if (channelCode === "FNB_LUCKY_CUP") return lucky;
  if (channelCode === "FNB_CHATORN") return kind === "tax" ? (jasmine ? [{ kind: "entity", entity: jasmine }] : []) : chatorn;
  return lim ? [{ kind: "entity", entity: lim }] : [];
}

function searchTargets(query: string, entities: EntityInfo[], branches: BranchInfo[]): Target[] {
  const queryKey = compact(query);
  const brand = BRANDS.find((item) => item.keys.some((key) => compact(key) === queryKey));
  if (brand) return branches.filter((branch) => branch.brand === brand.brand).map((branch) => branchTarget(branch, entities));
  const foundBranches = branches.map((branch) => ({ branch, score: branchMatches(branch, queryKey) })).filter((item) => item.score > 0).sort((left, right) => right.score - left.score);
  const foundEntities = entities.map((entity) => ({ entity, score: entityMatches(entity, queryKey) })).filter((item) => item.score > 0).sort((left, right) => right.score - left.score);
  const best = Math.max(foundBranches[0]?.score || 0, foundEntities[0]?.score || 0);
  if (best === 0) return [];
  if ((foundBranches[0]?.score || 0) >= (foundEntities[0]?.score || 0)) return foundBranches.filter((item) => item.score === best).map((item) => branchTarget(item.branch, entities));
  return foundEntities.filter((item) => item.score === best).map((item) => ({ kind: "entity" as const, entity: item.entity }));
}

function messagesFor(kind: Kind, targets: Target[], namedBranch: boolean): Record<string, unknown>[] {
  if (kind === "tax") {
    const texts = [...new Set(targets.map(taxText))];
    const notes = namedBranch ? targets.filter((target) => target.kind === "branch" && target.branch.taxMode === "HEAD_OFFICE") : [];
    const note = notes.length === 1 && notes[0].kind === "branch"
      ? `ℹ️ สำหรับบิลซื้อของสาขา ${notes[0].branch.code} (${notes[0].branch.name}) ออกใบกำกับภาษีในนาม สำนักงานใหญ่ ตามข้อความด้านบนครับ (กดค้างกล่องข้อความบนเพื่อคัดลอกได้เลย)`
      : notes.length > 1
        ? `ℹ️ สำหรับบิลซื้อของสาขา ${notes.flatMap((target) => target.kind === "branch" ? [target.branch.code] : []).join(", ")} ออกใบกำกับภาษีในนาม สำนักงานใหญ่ ตามข้อความด้านบนครับ (กดค้างกล่องข้อความบนเพื่อคัดลอกได้เลย)`
        : "";
    return [...texts.map(textMessage), ...(note ? [textMessage(note)] : [])].slice(0, 5);
  }
  if (kind === "address") return targets.map((target) => textMessage(addressText(target))).slice(0, 5);
  if (kind === "hours") return [flexOf(targets, "hours")];
  const images = targets.map((target) => face(target).image).filter(Boolean).slice(0, 4).map(imageMessage);
  return [...images, flexOf(targets, "map")].slice(0, 5);
}

export async function tryReplyCompanyInfoLineCommand(input: {
  channelCode: string;
  workspaceKey: string;
  token: string;
  replyToken: string;
  text: string;
  groupId?: string | null;
}): Promise<{ status: ReplyStatus; error: string | null }> {
  const command = parseCommand(input.text);
  if (!command) return { status: "SKIPPED", error: null };
  try {
    const directory = await loadDirectory();
    const brandHours = command.kind === "hours" && (input.channelCode === "FNB_LUCKY_CUP" || input.channelCode === "FNB_CHATORN");
    const grouped = !command.query && !brandHours && input.groupId ? await groupBranch(input.groupId, input.channelCode, directory.branches) : null;
    const targets = command.query
      ? searchTargets(command.query, directory.entities, directory.branches)
      : grouped
        ? [branchTarget(grouped, directory.entities)]
        : ownerTargets(input.channelCode, input.workspaceKey, command.kind, directory.entities, directory.branches);
    if (targets.length === 0) {
      const missing = await replyLineMessages(input.token, input.replyToken, [textMessage("ยังไม่พบข้อมูลที่ค้นหา ลองระบุรหัสสาขา เช่น LC-HDY, LC-PSU, CT-KLN หรือชื่อบริษัท")]);
      return missing.ok ? { status: "REPLIED_OK", error: null } : { status: "FAILED", error: missing.error };
    }
    const messages = messagesFor(command.kind, targets, Boolean(command.query || grouped));
    const sent = await replyLineMessages(input.token, input.replyToken, messages);
    if (sent.ok) return { status: "REPLIED_OK", error: null };
    const fallback = messages.filter((message) => message.type === "text");
    const plain = fallback.length > 0 ? fallback : [textMessage(targets.map((target) => command.kind === "hours" ? hoursPlain(target) : addressText(target)).join("\n\n"))];
    const retried = await replyLineMessages(input.token, input.replyToken, plain.slice(0, 5));
    return retried.ok ? { status: "REPLIED_FALLBACK", error: null } : { status: "FAILED", error: retried.error || sent.error };
  } catch (error) {
    return { status: "FAILED", error: error instanceof Error ? error.message : "ตอบข้อมูลบริษัทไม่สำเร็จ" };
  }
}
