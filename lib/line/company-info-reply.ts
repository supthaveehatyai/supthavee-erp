import { replyLineMessages } from "@/lib/line/line-oa";
import { schemaAdmin } from "@/lib/holding/schema-db";

type ReplyStatus = "REPLIED_OK" | "REPLIED_FALLBACK" | "SKIPPED" | "FAILED";
type Kind = "tax" | "address" | "map";

type EntityInfo = {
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

type BranchInfo = {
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
  opens: string;
  closes: string;
  groupId: string;
};

type Target = { kind: "entity"; entity: EntityInfo } | { kind: "branch"; branch: BranchInfo; entity: EntityInfo | null };

const TAX_ALIASES = ["#ออกใบกำกับภาษี", "#ข้อมูลใบกำกับภาษี", "#ขอใบกำกับภาษี", "#ใบกำกับภาษี", "#tax"];
const ADDRESS_ALIASES = ["#ที่อยู่จัดส่ง", "#ที่อยู่ร้าน", "#ที่อยู่", "#ส่งของ", "#address"];
const MAP_ALIASES = ["#แผนที่ร้าน", "#แผนที่", "#โลเคชั่น", "#โลเคชัน", "#พิกัด", "#location", "#map"];
const BRANDS = [
  { brand: "LUCKY_CUP", keys: ["luckycup", "lucky", "ลัคกี้คัพ", "ลัคกี้"] },
  { brand: "CHATORN", keys: ["chatorn", "ชาทรตะโหมด", "ชาทร"] },
];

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

function clock(value: string): string {
  return value.slice(0, 5);
}

function rows(data: unknown): Record<string, unknown>[] {
  return Array.isArray(data) ? data.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object") : [];
}

function parseCommand(raw: string): { kind: Kind; query: string } | null {
  const source = raw.trim();
  const lower = source.toLowerCase();
  const groups: [Kind, string[]][] = [["tax", TAX_ALIASES], ["address", ADDRESS_ALIASES], ["map", MAP_ALIASES]];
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
  if (target.kind === "entity") {
    return [target.entity.name, target.entity.address, target.entity.phone ? `โทร. ${target.entity.phone}` : "", target.entity.landmark ? `จุดสังเกต: ${target.entity.landmark}` : "", target.entity.maps ? `แผนที่: ${target.entity.maps}` : ""].filter(Boolean).join("\n");
  }
  const hours = target.branch.opens && target.branch.closes ? `เวลาทำการ ${clock(target.branch.opens)}–${clock(target.branch.closes)}` : "";
  return [target.branch.name, target.branch.address, target.branch.phone ? `โทร. ${target.branch.phone}` : "", hours, target.branch.landmark ? `จุดสังเกต: ${target.branch.landmark}` : "", target.branch.maps ? `แผนที่: ${target.branch.maps}` : ""].filter(Boolean).join("\n");
}

function placeOf(target: Target): { name: string; address: string; phone: string; landmark: string; maps: string; image: string; opens: string; closes: string } {
  if (target.kind === "entity") return { name: target.entity.name, address: target.entity.address, phone: target.entity.phone, landmark: target.entity.landmark, maps: target.entity.maps, image: target.entity.image, opens: "", closes: "" };
  return { name: target.branch.name, address: target.branch.address, phone: target.branch.phone, landmark: target.branch.landmark, maps: target.branch.maps, image: target.branch.image, opens: target.branch.opens, closes: target.branch.closes };
}

function telUri(phone: string): string {
  const compactPhone = phone.replace(/[^\d+]/g, "");
  return compactPhone.replace(/\D/g, "").length >= 9 ? `tel:${compactPhone}` : "";
}

function bubble(target: Target): Record<string, unknown> {
  const place = placeOf(target);
  const body = [
    { type: "text", text: place.name || "แผนที่", weight: "bold", wrap: true },
    place.landmark ? { type: "text", text: place.landmark, wrap: true, size: "sm", color: "#64748b" } : null,
    place.address ? { type: "text", text: place.address, wrap: true, size: "sm" } : null,
    place.opens && place.closes ? { type: "text", text: `เวลาทำการ ${clock(place.opens)}–${clock(place.closes)}`, wrap: true, size: "sm" } : null,
    place.phone ? { type: "text", text: `โทร. ${place.phone}`, wrap: true, size: "sm" } : null,
  ].filter(Boolean);
  const buttons = [
    place.maps ? { type: "button", style: "primary", height: "sm", action: { type: "uri", label: "🗺️ เปิดนำทาง Google Maps", uri: place.maps } } : null,
    telUri(place.phone) ? { type: "button", style: "link", height: "sm", action: { type: "uri", label: "📞 โทรติดต่อร้าน", uri: telUri(place.phone) } } : null,
  ].filter(Boolean);
  return {
    type: "bubble",
    body: { type: "box", layout: "vertical", spacing: "sm", contents: body },
    ...(buttons.length > 0 ? { footer: { type: "box", layout: "vertical", spacing: "sm", contents: buttons } } : {}),
  };
}

function flexMessage(targets: Target[]): Record<string, unknown> {
  const bubbles = targets.slice(0, 10).map(bubble);
  return {
    type: "flex",
    altText: targets.length > 1 ? "แผนที่สาขาในเครือ" : `แผนที่ ${placeOf(targets[0]).name}`,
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

async function loadDirectory(): Promise<{ entities: EntityInfo[]; branches: BranchInfo[] }> {
  const db = schemaAdmin();
  const [entityRows, branchRows] = await Promise.all([
    db.schema("holding").from("legal_entities").select("id,entity_code,entity_name_th,tax_id,vat_branch_code,head_office_address,phone,landmark_note,google_maps_url,map_image_url,line_aliases,is_active").eq("is_active", true).limit(50),
    db.schema("fnb").from("branches").select("branch_code,brand_code,branch_name_th,legal_entity_id,vat_branch_code,tax_billing_mode,tax_invoice_address_override,address,phone,landmark_note,google_maps_url,map_image_url,line_aliases,opening_time,closing_time,branch_line_group_id,branch_status,is_active").limit(30),
  ]);
  const entities = rows(entityRows.data).map((row) => ({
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
  }));
  const branches = rows(branchRows.data).filter((row) => row.is_active !== false && text(row.branch_status) !== "INACTIVE").map((row) => ({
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
    opens: text(row.opening_time),
    closes: text(row.closing_time),
    groupId: text(row.branch_line_group_id),
  }));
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
  const images = targets.map((target) => placeOf(target).image).filter(Boolean).slice(0, 4).map(imageMessage);
  const flex = flexMessage(targets);
  return [...images, flex].slice(0, 5);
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
    const grouped = !command.query && input.groupId ? await groupBranch(input.groupId, input.channelCode, directory.branches) : null;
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
    const plain = fallback.length > 0 ? fallback : [textMessage(targets.map(addressText).join("\n\n"))];
    const retried = await replyLineMessages(input.token, input.replyToken, plain.slice(0, 5));
    return retried.ok ? { status: "REPLIED_FALLBACK", error: null } : { status: "FAILED", error: retried.error || sent.error };
  } catch (error) {
    return { status: "FAILED", error: error instanceof Error ? error.message : "ตอบข้อมูลบริษัทไม่สำเร็จ" };
  }
}
