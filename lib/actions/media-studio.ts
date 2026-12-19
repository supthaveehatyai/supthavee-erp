"use server";

import { schemaAdmin, schemaErrorMessage } from "@/lib/holding/schema-db";
import { requireSuperAdmin } from "@/lib/holding/workspace-access";
import { buildAutoEditorConfigJson, countSpokenChars, creativeProfile, estimateVoiceSeconds } from "@/lib/media/prompt-builder";
import { generateMediaStoryboard } from "@/lib/media/storyboard-ai";
import type {
  ErpCatalogReferenceItem,
  MediaAssetRole,
  MediaAudioMode,
  MediaBranchOption,
  MediaBrandCode,
  MediaBrandKit,
  MediaEpisodeDetail,
  MediaEpisodeScene,
  MediaEpisodeStatus,
  MediaEpisodeSummary,
  MediaMasterAsset,
  MediaMotionPreset,
  MediaRenderJob,
  MediaStudioWorkspace,
  MediaVisualKind,
} from "@/types/media-studio";

const BUCKET = "media_studio";
const PREFS_CODE = "BRAND_STUDIO_PREFS";
const BRANDS: MediaBrandCode[] = ["OWEN108", "SUPTHAVEE", "LUCKY_CUP", "CHATORN"];
const MOTIONS = new Set<MediaMotionPreset>(["zoom_in", "zoom_out", "pan_up", "pan_down", "static"]);

type Row = Record<string, unknown>;
type SceneDoc = {
  cards: string[];
  visualKind: MediaVisualKind;
  imagePromptEn: string;
  veoMotionPromptEn: string;
  scriptNotes: string;
  durationLockSec: number | null;
  clipAudioVolume: number;
  visualStoragePath: string | null;
  visualMime: string | null;
};
type SocialDraft = { draft: string; hashtags: string[]; bgmVolume: number | null };
type BrandPrefs = { calibratedCharsPerSec?: number; bgmVolume?: number; defaultBgmLocalName?: string | null };

function media() {
  return schemaAdmin().schema("media");
}

function fail(error: { message?: string; code?: string } | null, fallback: string): string {
  return schemaErrorMessage(error, fallback);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
}

function num(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function rows(data: unknown): Row[] {
  return Array.isArray(data) ? data.filter((row): row is Row => !!row && typeof row === "object") : [];
}

function one(data: unknown): Row | null {
  return data && typeof data === "object" && !Array.isArray(data) ? data as Row : null;
}

function brandCodeOf(value: unknown): MediaBrandCode {
  const code = text(value) as MediaBrandCode;
  return BRANDS.includes(code) ? code : "OWEN108";
}

function audioOf(value: unknown): MediaAudioMode {
  return text(value) === "BGM_ONLY" ? "BGM_ONLY" : "VOICEOVER";
}

function roleOf(value: unknown): MediaAssetRole {
  const role = text(value);
  if (role === "CHARACTER_STILL" || role === "BGM" || role === "LOGO" || role === "FONT" || role === "OTHER") return role;
  return "OTHER";
}

function presentStatus(dbStatus: string, latestJob: string | null): MediaEpisodeStatus {
  if (latestJob === "QUEUED") return "QUEUED_RENDER";
  if (latestJob === "RUNNING") return "RENDERING";
  if (dbStatus === "VOICE_READY") return "VOICE_RECORDED";
  if (dbStatus === "ALIGNED") return "ASSETS_READY";
  if (dbStatus === "APPROVED") return "APPROVED";
  if (dbStatus === "PUBLISHED") return "PUBLISHED";
  if (dbStatus === "RENDERED") return "PREVIEW_READY";
  return "DRAFT_SCRIPT";
}

function jobStatusOf(value: unknown): MediaRenderJob["jobStatus"] {
  const status = text(value);
  if (status === "RUNNING" || status === "PREVIEW_READY" || status === "APPROVED" || status === "FAILED" || status === "CANCELLED" || status === "QUEUED") {
    return status;
  }
  return "QUEUED";
}

function prefsOf(asset: Row | null): BrandPrefs {
  if (!asset) return {};
  try {
    const parsed = JSON.parse(text(asset.local_path)) as BrandPrefs;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function toBrand(row: Row, prefs: BrandPrefs, bgmName: string | null): MediaBrandKit {
  const code = brandCodeOf(row.brand_code);
  const profile = creativeProfile(code);
  const calibrated = num(prefs.calibratedCharsPerSec, profile.calibratedCharsPerSec);
  return {
    id: text(row.id),
    brandCode: code,
    slug: text(row.slug),
    displayName: text(row.display_name),
    legacyAlias: text(row.legacy_alias) || null,
    highlightHex: text(row.highlight_hex) || "#E6B655",
    bannerBgHex: text(row.banner_bg_hex) || "#1E293B",
    bannerBorderHex: text(row.banner_border_hex) || "#E6B655",
    bannerTextHex: text(row.banner_text_hex) || "#F8FAFC",
    outlineHex: text(row.outline_hex) || "#000000",
    defaultAtempo: num(row.default_atempo, 1),
    tailHoldSec: num(row.tail_hold_sec, 1.2),
    isActive: row.is_active !== false,
    calibratedCharsPerSec: calibrated,
    targetDurationMinSec: profile.targetDurationMinSec,
    targetDurationMaxSec: profile.targetDurationMaxSec,
    targetCharsMin: code === "OWEN108" ? profile.targetCharsMin : Math.round(profile.targetDurationMinSec * calibrated),
    targetCharsMax: code === "OWEN108" ? profile.targetCharsMax : Math.round(profile.targetDurationMaxSec * calibrated),
    defaultSceneCount: profile.defaultSceneCount,
    visualStylePrompt: profile.visualStylePrompt,
    characterTokensPrompt: profile.characterTokensPrompt,
    negativePrompt: profile.negativePrompt,
    defaultBgmLocalName: prefs.defaultBgmLocalName ?? bgmName ?? profile.defaultBgmLocalName,
    fontName: profile.fontName,
    fontSize: profile.fontSize,
    bgmVolume: num(prefs.bgmVolume, profile.bgmVolume),
  };
}

function snippetFor(row: Row): string | null {
  if (roleOf(row.asset_role) === "CHARACTER_STILL") {
    return `Attach the reference file ${text(row.file_name) || "Owen-D.jpeg"} and keep the subject identical.`;
  }
  if (roleOf(row.asset_role) === "LOGO") return `Use ${text(row.file_name)} only as an attached reference, never paint text into the frame.`;
  return null;
}

function toAsset(row: Row, signedUrl: string | null): MediaMasterAsset {
  return {
    id: text(row.id),
    brandKitId: text(row.brand_kit_id),
    assetCode: text(row.asset_code),
    assetRole: roleOf(row.asset_role),
    displayName: text(row.display_name),
    fileName: text(row.file_name),
    mimeType: text(row.mime_type) || null,
    storagePath: text(row.storage_path) || null,
    localPath: text(row.local_path) || null,
    promptTokenSnippet: snippetFor(row),
    signedUrl,
    isActive: row.is_active !== false,
  };
}

function inferKind(fileName: string, keepClipAudio: boolean): MediaVisualKind {
  const lower = fileName.toLowerCase();
  const video = lower.endsWith(".mp4") || lower.endsWith(".mov") || lower.endsWith(".webm");
  if (!video) return "IMAGE";
  return keepClipAudio ? "REAL_FOOTAGE" : "VEO_VIDEO";
}

function sceneDoc(value: unknown, fileName: string, keepClipAudio: boolean): SceneDoc {
  if (Array.isArray(value)) {
    return {
      cards: value.map((item) => text(item)).filter(Boolean),
      visualKind: inferKind(fileName, keepClipAudio),
      imagePromptEn: "",
      veoMotionPromptEn: "",
      scriptNotes: "",
      durationLockSec: null,
      clipAudioVolume: keepClipAudio ? 1 : 0,
      visualStoragePath: null,
      visualMime: null,
    };
  }
  const row = one(value);
  const cards = Array.isArray(row?.cards) ? row.cards.map((item) => text(item)).filter(Boolean) : [];
  const kindText = text(row?.visual_kind);
  const visualKind: MediaVisualKind = kindText === "VEO_VIDEO" || kindText === "REAL_FOOTAGE" || kindText === "IMAGE"
    ? kindText
    : inferKind(fileName, keepClipAudio);
  const lock = num(row?.duration_lock_sec, 0);
  return {
    cards,
    visualKind,
    imagePromptEn: text(row?.image_prompt_en),
    veoMotionPromptEn: text(row?.veo_motion_prompt_en),
    scriptNotes: text(row?.script_notes),
    durationLockSec: lock > 0 ? lock : null,
    clipAudioVolume: num(row?.clip_audio_volume, keepClipAudio ? 1 : 0),
    visualStoragePath: text(row?.visual_storage_path) || null,
    visualMime: text(row?.visual_mime) || null,
  };
}

function packScene(doc: SceneDoc): Row {
  return {
    cards: doc.cards,
    visual_kind: doc.visualKind,
    image_prompt_en: doc.imagePromptEn,
    veo_motion_prompt_en: doc.veoMotionPromptEn,
    script_notes: doc.scriptNotes,
    duration_lock_sec: doc.durationLockSec,
    clip_audio_volume: doc.clipAudioVolume,
    visual_storage_path: doc.visualStoragePath,
    visual_mime: doc.visualMime,
  };
}

function motionOf(value: unknown): MediaMotionPreset | null {
  const motion = text(value) as MediaMotionPreset;
  return MOTIONS.has(motion) ? motion : null;
}

function toScene(row: Row, signedUrl: string | null): MediaEpisodeScene {
  const fileName = text(row.visual_file_name);
  const keep = row.keep_clip_audio === true;
  const doc = sceneDoc(row.captions, fileName, keep);
  const spoken = countSpokenChars(doc.cards);
  return {
    id: text(row.id),
    episodeId: text(row.episode_id),
    sceneNo: Math.trunc(num(row.scene_no)),
    visualFileName: fileName,
    visualKind: doc.visualKind,
    motionPreset: motionOf(row.motion),
    fitMode: text(row.fit_mode) === "contain" ? "contain" : "cover",
    shortClipStrategy: text(row.short_clip_strategy) === "slow_stretch" ? "slow_stretch" : "freeze_tail",
    keepClipAudio: keep,
    clipAudioVolume: doc.clipAudioVolume,
    weight: num(row.weight, 1),
    captions: doc.cards,
    scriptNotes: doc.scriptNotes,
    imagePromptEn: doc.imagePromptEn,
    veoMotionPromptEn: doc.veoMotionPromptEn,
    durationLockSec: doc.durationLockSec,
    durationSec: num(row.duration_sec),
    alignStartSec: num(row.align_start_sec),
    alignEndSec: num(row.align_end_sec),
    visualStoragePath: doc.visualStoragePath,
    visualMime: doc.visualMime,
    visualSignedUrl: signedUrl,
    estimatedSpokenChars: spoken,
  };
}

function toSummary(row: Row, latestJob: string | null): MediaEpisodeSummary {
  return {
    id: text(row.id),
    brandKitId: text(row.brand_kit_id),
    episodeCode: text(row.episode_code),
    title: text(row.title),
    hookTitle: text(row.hook_title),
    outroBadgeText: text(row.outro_badge_text),
    audioMode: audioOf(row.audio_mode),
    episodeStatus: presentStatus(text(row.episode_status), latestJob),
    outputDurationSec: row.output_duration_sec == null ? null : num(row.output_duration_sec),
    calibratedCharsPerSec: num(row.calibrated_chars_per_sec, 11.68),
    atempo: num(row.atempo, 1),
    updatedAt: text(row.updated_at),
  };
}

function toJob(row: Row): MediaRenderJob {
  const revision = text(row.pipeline_revision);
  return {
    id: text(row.id),
    episodeId: text(row.episode_id),
    jobCode: revision.startsWith("MRJ-") ? revision : text(row.id).slice(0, 8),
    jobStatus: jobStatusOf(row.job_status),
    pipelineRevision: revision,
    outputStoragePath: text(row.output_storage_path) || null,
    outputLocalPath: text(row.output_local_path) || null,
    outputDurationSec: row.output_duration_sec == null ? null : num(row.output_duration_sec),
    errorMessage: text(row.error_message) || null,
    queuedAt: text(row.queued_at),
    startedAt: text(row.started_at) || null,
    finishedAt: text(row.finished_at) || null,
  };
}

function socialOf(row: Row | null, fallbackVolume: number): SocialDraft {
  if (!row) return { draft: "", hashtags: [], bgmVolume: null };
  const raw = text(row.caption);
  try {
    const parsed = JSON.parse(raw) as { draft?: string; hashtags?: string[]; bgmVolume?: number };
    if (parsed && typeof parsed === "object" && ("draft" in parsed || "hashtags" in parsed)) {
      return {
        draft: text(parsed.draft),
        hashtags: Array.isArray(parsed.hashtags) ? parsed.hashtags.map((tag) => text(tag)).filter(Boolean) : [],
        bgmVolume: parsed.bgmVolume == null ? null : num(parsed.bgmVolume, fallbackVolume),
      };
    }
  } catch {
    // caption เดิมที่เป็นข้อความธรรมดา
  }
  const tags = raw.split(/\s+/).filter((part) => part.startsWith("#"));
  return { draft: raw, hashtags: tags, bgmVolume: null };
}

async function signedMap(paths: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(paths.filter(Boolean))];
  const map = new Map<string, string>();
  if (unique.length === 0) return map;
  const signed = await schemaAdmin().storage.from(BUCKET).createSignedUrls(unique, 3600);
  unique.forEach((path, index) => {
    const url = signed.data?.[index]?.signedUrl;
    if (url) map.set(path, url);
  });
  return map;
}

async function loadBrandRows(): Promise<{ brands: MediaBrandKit[]; assets: Row[]; prefs: Map<string, BrandPrefs> }> {
  const listed = await media().from("brand_kits").select("*").order("display_name").limit(10);
  if (listed.error) throw new Error(fail(listed.error, "อ่านโปรไฟล์แบรนด์ไม่สำเร็จ"));
  const assets = await media().from("master_assets").select("*").eq("is_active", true).limit(200);
  if (assets.error) throw new Error(fail(assets.error, "อ่านไฟล์แม่ไม่สำเร็จ"));
  const assetRows = rows(assets.data);
  const prefs = new Map<string, BrandPrefs>();
  for (const row of assetRows) {
    if (text(row.asset_code) === PREFS_CODE) prefs.set(text(row.brand_kit_id), prefsOf(row));
  }
  const brands = rows(listed.data).map((row) => {
    const bgm = assetRows.find((asset) => text(asset.brand_kit_id) === text(row.id) && roleOf(asset.asset_role) === "BGM");
    return toBrand(row, prefs.get(text(row.id)) ?? {}, bgm ? text(bgm.file_name) : null);
  });
  return { brands, assets: assetRows, prefs };
}

function latestJobByEpisode(jobs: MediaRenderJob[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const job of jobs) {
    if (!map.has(job.episodeId)) map.set(job.episodeId, job.jobStatus);
  }
  return map;
}

export async function getMediaStudioWorkspaceAction(brandCode?: string): Promise<MediaStudioWorkspace> {
  await requireSuperAdmin();
  const { brands, assets } = await loadBrandRows();
  const active = brands.find((brand) => brand.brandCode === brandCode) ?? brands.find((brand) => brand.brandCode === "OWEN108") ?? brands[0];
  if (!active) throw new Error("ยังไม่มีโปรไฟล์แบรนด์ใน media.brand_kits");
  const [episodes, jobs, branches] = await Promise.all([
    media().from("episodes").select("*").eq("brand_kit_id", active.id).order("updated_at", { ascending: false }).limit(50),
    media().from("render_jobs").select("*").order("queued_at", { ascending: false }).limit(10),
    schemaAdmin().schema("fnb").from("branches").select("branch_code,brand_code,branch_name_th,branch_status,target_open_date").limit(30),
  ]);
  if (episodes.error) throw new Error(fail(episodes.error, "อ่านรายการตอนไม่สำเร็จ"));
  if (jobs.error) throw new Error(fail(jobs.error, "อ่านคิวเรนเดอร์ไม่สำเร็จ"));
  const jobRows = rows(jobs.data).map(toJob);
  const latest = latestJobByEpisode(jobRows);
  const visibleAssets = assets.filter((row) => text(row.brand_kit_id) === active.id && text(row.asset_code) !== PREFS_CODE && !text(row.asset_code).startsWith("VOICE_"));
  const urls = await signedMap(visibleAssets.map((row) => text(row.storage_path)));
  const branchRows: MediaBranchOption[] = branches.error ? [] : rows(branches.data).map((row) => ({
    branchCode: text(row.branch_code),
    brandCode: text(row.brand_code),
    branchNameTh: text(row.branch_name_th),
    branchStatus: text(row.branch_status),
    targetOpenDate: text(row.target_open_date) || null,
  }));
  return {
    brands,
    activeBrandCode: active.brandCode,
    assets: visibleAssets.map((row) => toAsset(row, urls.get(text(row.storage_path)) ?? null)),
    episodes: rows(episodes.data).map((row) => toSummary(row, latest.get(text(row.id)) ?? null)),
    jobs: jobRows,
    branches: branchRows,
  };
}

function hex(value: string): string {
  const color = value.trim();
  if (!/^#[0-9A-Fa-f]{6}$/.test(color)) throw new Error("รหัสสีต้องเป็น #RRGGBB");
  return color.toUpperCase();
}

export async function updateMediaBrandKitAction(input: {
  id: string;
  displayName: string;
  highlightHex: string;
  bannerBgHex: string;
  bannerBorderHex: string;
  bannerTextHex: string;
  outlineHex: string;
  defaultAtempo: number;
  tailHoldSec: number;
  calibratedCharsPerSec: number;
  bgmVolume: number;
  defaultBgmLocalName: string | null;
}) {
  await requireSuperAdmin();
  let colors: { highlight: string; banner: string; border: string; text: string; outline: string };
  try {
    colors = {
      highlight: hex(input.highlightHex),
      banner: hex(input.bannerBgHex),
      border: hex(input.bannerBorderHex),
      text: hex(input.bannerTextHex),
      outline: hex(input.outlineHex),
    };
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : "รหัสสีไม่ถูกต้อง" };
  }
  const updated = await media().from("brand_kits").update({
    display_name: input.displayName.trim(),
    highlight_hex: colors.highlight,
    banner_bg_hex: colors.banner,
    banner_border_hex: colors.border,
    banner_text_hex: colors.text,
    outline_hex: colors.outline,
    default_atempo: input.defaultAtempo,
    tail_hold_sec: input.tailHoldSec,
  }).eq("id", input.id);
  if (updated.error) return { ok: false as const, error: fail(updated.error, "บันทึกโปรไฟล์แบรนด์ไม่สำเร็จ") };
  const prefs: BrandPrefs = {
    calibratedCharsPerSec: input.calibratedCharsPerSec,
    bgmVolume: input.bgmVolume,
    defaultBgmLocalName: input.defaultBgmLocalName,
  };
  const existing = await media().from("master_assets").select("id").eq("brand_kit_id", input.id).eq("asset_code", PREFS_CODE).maybeSingle();
  if (existing.error) return { ok: false as const, error: fail(existing.error, "อ่านค่าปรับแบรนด์ไม่สำเร็จ") };
  const payload = {
    display_name: "ค่าปรับแบรนด์",
    file_name: "brand-prefs.json",
    mime_type: "application/json",
    local_path: JSON.stringify(prefs),
    is_active: true,
  };
  const saved = one(existing.data)
    ? await media().from("master_assets").update(payload).eq("id", text(one(existing.data)?.id))
    : await media().from("master_assets").insert({
      brand_kit_id: input.id,
      asset_code: PREFS_CODE,
      asset_role: "OTHER",
      storage_path: "internal/brand-prefs.json",
      ...payload,
    });
  if (saved.error) return { ok: false as const, error: fail(saved.error, "บันทึกค่าปรับแบรนด์ไม่สำเร็จ") };
  return { ok: true as const };
}

export async function registerMasterAssetUploadAction(input: {
  brandKitId: string;
  assetCode: string;
  assetRole: MediaAssetRole;
  displayName: string;
  fileName: string;
  mimeType: string;
  storagePath: string;
  localPath: string | null;
}) {
  await requireSuperAdmin();
  const assetCode = input.assetCode.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60) || `ASSET_${Date.now()}`;
  const existing = await media().from("master_assets").select("id").eq("brand_kit_id", input.brandKitId).eq("asset_code", assetCode).maybeSingle();
  if (existing.error) return { ok: false as const, error: fail(existing.error, "ตรวจไฟล์แม่ไม่สำเร็จ") };
  const payload = {
    asset_role: input.assetRole,
    display_name: input.displayName.trim() || input.fileName,
    file_name: input.fileName,
    mime_type: input.mimeType || null,
    storage_path: input.storagePath,
    local_path: input.localPath,
    is_active: true,
  };
  const saved = one(existing.data)
    ? await media().from("master_assets").update(payload).eq("id", text(one(existing.data)?.id))
    : await media().from("master_assets").insert({ brand_kit_id: input.brandKitId, asset_code: assetCode, ...payload });
  if (saved.error) return { ok: false as const, error: fail(saved.error, "บันทึกไฟล์แม่ไม่สำเร็จ") };
  return { ok: true as const, assetCode };
}

function includesQuery(haystack: string, query: string): boolean {
  return haystack.toLowerCase().includes(query.toLowerCase());
}

export async function searchErpCatalogForMediaAction(input: { brandCode: string; query: string }): Promise<{ ok: true; items: ErpCatalogReferenceItem[] } | { ok: false; error: string }> {
  await requireSuperAdmin();
  const query = input.query.trim();
  if (query.length < 1) return { ok: true, items: [] };
  if (input.brandCode === "LUCKY_CUP" || input.brandCode === "CHATORN") {
    const listed = await schemaAdmin().schema("fnb").from("menus").select("id,brand_code,menu_code,menu_name_th,cup_size,temperature,retail_price,is_active,is_provisional_hidden").eq("brand_code", input.brandCode).limit(400);
    if (listed.error) return { ok: false, error: fail(listed.error, "ค้นเมนูไม่สำเร็จ") };
    const items = rows(listed.data)
      .filter((row) => row.is_provisional_hidden !== true && row.is_active !== false)
      .filter((row) => includesQuery(`${text(row.menu_code)} ${text(row.menu_name_th)}`, query))
      .slice(0, 15)
      .map((row): ErpCatalogReferenceItem => ({
        source: "FNB_MENU",
        id: text(row.id),
        code: text(row.menu_code),
        name: text(row.menu_name_th),
        subtitle: [text(row.cup_size), text(row.temperature)].filter(Boolean).join(" · ") || null,
        imageUrl: null,
      }));
    return { ok: true, items };
  }
  if (input.brandCode !== "SUPTHAVEE") return { ok: true, items: [] };
  const listed = await schemaAdmin().from("product_models").select("id,model_code,name,catalog_name,catalog_image_url,image_url,is_active").order("model_code").limit(800);
  if (listed.error) return { ok: false, error: fail(listed.error, "ค้นรุ่นสินค้าไม่สำเร็จ") };
  const matched = rows(listed.data)
    .filter((row) => row.is_active !== false)
    .filter((row) => includesQuery(`${text(row.model_code)} ${text(row.name)} ${text(row.catalog_name)}`, query))
    .slice(0, 15);
  const ids = matched.map((row) => text(row.id)).filter(Boolean);
  const colors = ids.length
    ? await schemaAdmin().from("product_model_color_images").select("id,model_id,color_name,image_url").in("model_id", ids).limit(80)
    : { data: [], error: null };
  const colorByModel = new Map<string, string>();
  if (!colors.error) {
    for (const row of rows(colors.data)) {
      const modelId = text(row.model_id);
      const image = text(row.image_url);
      if (modelId && image && !colorByModel.has(modelId)) colorByModel.set(modelId, image);
    }
  }
  return {
    ok: true,
    items: matched.map((row): ErpCatalogReferenceItem => ({
      source: "PRODUCT_MODEL",
      id: text(row.id),
      code: text(row.model_code),
      name: text(row.catalog_name) || text(row.name),
      subtitle: text(row.name) && text(row.catalog_name) ? text(row.name) : null,
      imageUrl: text(row.catalog_image_url) || text(row.image_url) || colorByModel.get(text(row.id)) || null,
    })),
  };
}

function bangkokStamp(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", year: "2-digit", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${pick("year")}${pick("month")}${pick("day")}`;
}

function nextEpisodeCode(brand: MediaBrandCode, slug: string, existing: string[]): string {
  if (brand === "OWEN108") {
    const max = existing.reduce((highest, code) => {
      const match = /^(\d{3})-/.exec(code);
      return match ? Math.max(highest, Number(match[1])) : highest;
    }, 0);
    return `${String(max + 1).padStart(3, "0")}-${slug}`;
  }
  const prefix = brand === "LUCKY_CUP" ? "LC" : brand === "CHATORN" ? "CT" : "STV";
  const stamp = bangkokStamp();
  const head = `${prefix}-${stamp}-`;
  const max = existing.reduce((highest, code) => {
    if (!code.startsWith(head)) return highest;
    return Math.max(highest, Number(code.slice(head.length)) || 0);
  }, 0);
  return `${head}${String(max + 1).padStart(2, "0")}`;
}

function sceneFileName(sceneNo: number, kind: MediaVisualKind): string {
  const pad = String(sceneNo).padStart(2, "0");
  return kind === "IMAGE" ? `Scene-${pad}.png` : `VDO-Scene-${pad}.mp4`;
}

function timeline(scenes: Array<{ spoken: number; lock: number | null; weight: number }>, rate: number, mode: MediaAudioMode) {
  return scenes.map((scene) => {
    if (mode === "BGM_ONLY" || (scene.lock != null && scene.lock > 0)) {
      return Math.max(0.6, scene.lock ?? 2);
    }
    const seconds = estimateVoiceSeconds(scene.spoken, rate);
    return Math.max(0.8, seconds || scene.weight);
  });
}

async function saveSocial(episodeId: string, draft: string, hashtags: string[], bgmVolume: number) {
  const existing = await media().from("social_posts").select("id").eq("episode_id", episodeId).eq("platform", "YOUTUBE_SHORTS").order("created_at", { ascending: false }).limit(1);
  if (existing.error) return existing.error;
  const caption = JSON.stringify({ draft, hashtags, bgmVolume });
  const row = rows(existing.data)[0];
  if (row) return (await media().from("social_posts").update({ caption, post_status: "DRAFT" }).eq("id", text(row.id))).error;
  return (await media().from("social_posts").insert({
    episode_id: episodeId,
    platform: "YOUTUBE_SHORTS",
    publish_mode: "PUSH",
    post_status: "DRAFT",
    caption,
  })).error;
}

async function loadDetail(episodeId: string): Promise<MediaEpisodeDetail> {
  const episode = await media().from("episodes").select("*").eq("id", episodeId).maybeSingle();
  if (episode.error) throw new Error(fail(episode.error, "อ่านตอนไม่สำเร็จ"));
  const row = one(episode.data);
  if (!row) throw new Error("ไม่พบตอนนี้");
  const brand = await media().from("brand_kits").select("*").eq("id", text(row.brand_kit_id)).maybeSingle();
  if (brand.error || !one(brand.data)) throw new Error(fail(brand.error, "ไม่พบแบรนด์ของตอนนี้"));
  const [scenes, social, voice, jobs] = await Promise.all([
    media().from("episode_scenes").select("*").eq("episode_id", episodeId).order("scene_no").limit(40),
    media().from("social_posts").select("*").eq("episode_id", episodeId).eq("platform", "YOUTUBE_SHORTS").order("created_at", { ascending: false }).limit(1),
    media().from("master_assets").select("*").eq("brand_kit_id", text(row.brand_kit_id)).eq("asset_code", `VOICE_${text(row.episode_code)}`).maybeSingle(),
    media().from("render_jobs").select("*").eq("episode_id", episodeId).order("queued_at", { ascending: false }).limit(1),
  ]);
  if (scenes.error) throw new Error(fail(scenes.error, "อ่านฉากไม่สำเร็จ"));
  const prefsRow = await media().from("master_assets").select("*").eq("brand_kit_id", text(row.brand_kit_id)).eq("asset_code", PREFS_CODE).maybeSingle();
  const bgm = await media().from("master_assets").select("file_name,asset_role").eq("brand_kit_id", text(row.brand_kit_id)).eq("asset_role", "BGM").limit(1);
  const kit = toBrand(one(brand.data)!, prefsOf(one(prefsRow.data)), text(rows(bgm.data)[0]?.file_name) || null);
  const voiceRow = one(voice.data);
  const sceneRows = rows(scenes.data);
  const paths = [
    text(voiceRow?.storage_path),
    text(row.export_storage_path),
    ...sceneRows.map((scene) => text(sceneDoc(scene.captions, text(scene.visual_file_name), scene.keep_clip_audio === true).visualStoragePath)),
  ].filter(Boolean);
  const urls = await signedMap(paths);
  const socialDraft = socialOf(rows(social.data)[0] ?? null, kit.bgmVolume);
  const mapped = sceneRows.map((scene) => {
    const doc = sceneDoc(scene.captions, text(scene.visual_file_name), scene.keep_clip_audio === true);
    return toScene(scene, doc.visualStoragePath ? urls.get(doc.visualStoragePath) ?? null : null);
  });
  const summary = toSummary(row, text(rows(jobs.data)[0]?.job_status) || null);
  return {
    ...summary,
    calibratedCharsPerSec: num(row.calibrated_chars_per_sec, kit.calibratedCharsPerSec),
    brandCode: kit.brandCode,
    slug: kit.slug,
    fps: Math.trunc(num(row.fps, 30)),
    width: Math.trunc(num(row.width, 1080)),
    height: Math.trunc(num(row.height, 1920)),
    xfadeSec: num(row.xfade_sec, 0.3),
    tailHoldSec: num(row.tail_hold_sec, 1.8),
    pipelineRevision: text(row.pipeline_revision),
    exportStoragePath: text(row.export_storage_path) || null,
    exportLocalPath: text(row.export_local_path) || null,
    exportSignedUrl: text(row.export_storage_path) ? urls.get(text(row.export_storage_path)) ?? null : null,
    voiceoverStoragePath: text(voiceRow?.storage_path) || null,
    voiceoverLocalName: text(voiceRow?.file_name) || null,
    voiceoverSignedUrl: text(voiceRow?.storage_path) ? urls.get(text(voiceRow?.storage_path)) ?? null : null,
    voiceoverDurationSec: summary.episodeStatus === "DRAFT_SCRIPT" ? null : num(row.voice_align_end_sec) - num(row.voice_align_start_sec),
    bgmVolume: socialDraft.bgmVolume ?? kit.bgmVolume,
    socialCaptionDraft: socialDraft.draft,
    socialHashtags: socialDraft.hashtags,
    estimatedSpokenChars: countSpokenChars(mapped.flatMap((scene) => scene.captions)),
    scenes: mapped,
  };
}

export async function generateNewEpisodeWithAiAction(input: {
  brandCode: MediaBrandCode;
  topicPrompt: string;
  audioMode: MediaAudioMode;
  catalogItems: ErpCatalogReferenceItem[];
  branchLabel: string | null;
  outroBadgeText: string | null;
}) {
  await requireSuperAdmin();
  const topic = input.topicPrompt.trim();
  if (topic.length < 4) return { ok: false as const, error: "ใส่โจทย์อย่างน้อย 4 ตัวอักษร" };
  const { brands } = await loadBrandRows();
  const brand = brands.find((item) => item.brandCode === input.brandCode);
  if (!brand) return { ok: false as const, error: "ไม่พบแบรนด์นี้" };
  const existing = await media().from("episodes").select("episode_code").eq("brand_kit_id", brand.id).limit(200);
  if (existing.error) return { ok: false as const, error: fail(existing.error, "อ่านรหัสตอนเดิมไม่สำเร็จ") };
  let draft;
  try {
    draft = await generateMediaStoryboard({
      brandKit: brand,
      topicPrompt: topic,
      catalogItems: input.catalogItems,
      audioMode: input.audioMode,
      sceneCount: brand.defaultSceneCount,
      branchLabel: input.branchLabel,
    });
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : "สร้างบทไม่สำเร็จ" };
  }
  const episodeCode = nextEpisodeCode(input.brandCode, draft.episodeSlugEn, rows(existing.data).map((row) => text(row.episode_code)));
  const durations = timeline(draft.scenes.map((scene) => ({
    spoken: countSpokenChars(scene.captions),
    lock: scene.durationLockSec,
    weight: scene.weight,
  })), brand.calibratedCharsPerSec, input.audioMode);
  const total = durations.reduce((sum, item) => sum + item, 0);
  const outro = input.outroBadgeText?.trim() || `${brand.displayName}`;
  const inserted = await media().from("episodes").insert({
    brand_kit_id: brand.id,
    episode_code: episodeCode,
    title: draft.title,
    hook_title: draft.hookTitle,
    outro_badge_text: outro,
    audio_mode: input.audioMode,
    episode_status: "DRAFT",
    voice_align_start_sec: 0,
    voice_align_end_sec: Number(total.toFixed(2)),
    calibrated_chars_per_sec: brand.calibratedCharsPerSec,
    fps: 30,
    width: 1080,
    height: 1920,
    xfade_sec: 0.3,
    tail_hold_sec: 1.8,
    atempo: brand.defaultAtempo,
    pipeline_revision: "MediaWorker rev04",
  });
  if (inserted.error) return { ok: false as const, error: fail(inserted.error, "สร้างตอนไม่สำเร็จ") };
  const created = await media().from("episodes").select("id").eq("brand_kit_id", brand.id).eq("episode_code", episodeCode).maybeSingle();
  const episodeId = text(one(created.data)?.id);
  if (!episodeId) return { ok: false as const, error: "สร้างตอนแล้วแต่ค้นไม่พบ" };
  let cursor = 0;
  for (const [index, scene] of draft.scenes.entries()) {
    const duration = Number(durations[index].toFixed(2));
    const start = Number(cursor.toFixed(2));
    const end = Number((cursor + duration).toFixed(2));
    cursor = end;
    const kind = scene.visualKind;
    const saved = await media().from("episode_scenes").insert({
      episode_id: episodeId,
      scene_no: scene.sceneNo,
      visual_file_name: sceneFileName(scene.sceneNo, kind),
      motion: scene.motionPreset,
      fit_mode: "cover",
      short_clip_strategy: kind === "IMAGE" ? "freeze_tail" : "slow_stretch",
      keep_clip_audio: false,
      weight: scene.weight,
      captions: packScene({
        cards: scene.captions.length > 0 ? scene.captions : ["", ""],
        visualKind: kind,
        imagePromptEn: scene.imagePromptEn,
        veoMotionPromptEn: scene.veoMotionPromptEn,
        scriptNotes: scene.scriptNotes,
        durationLockSec: scene.durationLockSec,
        clipAudioVolume: 0,
        visualStoragePath: null,
        visualMime: null,
      }),
      align_start_sec: start,
      align_end_sec: Math.max(end, start + 0.2),
      duration_sec: Math.max(duration, 0.2),
    });
    if (saved.error) return { ok: false as const, error: fail(saved.error, `บันทึกฉาก ${scene.sceneNo} ไม่สำเร็จ`) };
  }
  const socialError = await saveSocial(episodeId, draft.socialCaptionDraft, draft.socialHashtags, brand.bgmVolume);
  if (socialError) return { ok: false as const, error: fail(socialError, "บันทึกแคปชันไม่สำเร็จ") };
  const detail = await loadDetail(episodeId);
  return { ok: true as const, detail };
}

export async function getMediaEpisodeDetailAction(episodeId: string) {
  await requireSuperAdmin();
  try {
    return { ok: true as const, detail: await loadDetail(episodeId) };
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : "อ่านตอนไม่สำเร็จ" };
  }
}

export async function saveMediaEpisodeDraftAction(input: {
  episodeId: string;
  title: string;
  hookTitle: string;
  outroBadgeText: string;
  audioMode: MediaAudioMode;
  atempo: number;
  calibratedCharsPerSec: number;
  bgmVolume: number;
  socialCaptionDraft: string;
  socialHashtags: string[];
  scenes: Array<{
    id: string;
    captions: string[];
    visualKind: MediaVisualKind;
    motionPreset: MediaMotionPreset | null;
    keepClipAudio: boolean;
    clipAudioVolume: number;
    shortClipStrategy: "freeze_tail" | "slow_stretch";
    durationLockSec: number | null;
    weight: number;
    imagePromptEn: string;
    veoMotionPromptEn: string;
    scriptNotes: string;
    visualFileName: string;
  }>;
}) {
  await requireSuperAdmin();
  const current = await media().from("episodes").select("id,episode_status,brand_kit_id").eq("id", input.episodeId).maybeSingle();
  if (current.error || !one(current.data)) return { ok: false as const, error: fail(current.error, "ไม่พบตอน") };
  const status = text(one(current.data)?.episode_status);
  const flexible = status === "DRAFT" || status === "VOICE_READY" || status === "ALIGNED";
  const updated = await media().from("episodes").update({
    title: input.title.trim(),
    hook_title: input.hookTitle.trim(),
    outro_badge_text: input.outroBadgeText.trim(),
    audio_mode: input.audioMode,
    atempo: input.atempo,
    calibrated_chars_per_sec: input.calibratedCharsPerSec,
  }).eq("id", input.episodeId);
  if (updated.error) return { ok: false as const, error: fail(updated.error, "บันทึกตอนไม่สำเร็จ") };
  const existingScenes = await media().from("episode_scenes").select("*").eq("episode_id", input.episodeId).order("scene_no").limit(40);
  if (existingScenes.error) return { ok: false as const, error: fail(existingScenes.error, "อ่านฉากเดิมไม่สำเร็จ") };
  const byId = new Map(rows(existingScenes.data).map((row) => [text(row.id), row]));
  const durations = timeline(input.scenes.map((scene) => ({
    spoken: countSpokenChars(scene.captions),
    lock: scene.durationLockSec,
    weight: scene.weight,
  })), input.calibratedCharsPerSec, input.audioMode);
  let cursor = 0;
  for (const [index, scene] of input.scenes.entries()) {
    const previous = byId.get(scene.id);
    const previousDoc = sceneDoc(previous?.captions, text(previous?.visual_file_name), previous?.keep_clip_audio === true);
    const duration = Number((durations[index] ?? 1).toFixed(2));
    const start = Number(cursor.toFixed(2));
    const end = Number((cursor + duration).toFixed(2));
    cursor = end;
    const patch: Row = {
      visual_file_name: scene.visualFileName || text(previous?.visual_file_name) || sceneFileName(index + 1, scene.visualKind),
      motion: scene.motionPreset,
      short_clip_strategy: scene.shortClipStrategy,
      keep_clip_audio: scene.keepClipAudio,
      weight: scene.weight,
      captions: packScene({
        cards: scene.captions,
        visualKind: scene.visualKind,
        imagePromptEn: scene.imagePromptEn,
        veoMotionPromptEn: scene.veoMotionPromptEn,
        scriptNotes: scene.scriptNotes,
        durationLockSec: input.audioMode === "BGM_ONLY" ? scene.durationLockSec : null,
        clipAudioVolume: scene.clipAudioVolume,
        visualStoragePath: previousDoc.visualStoragePath,
        visualMime: previousDoc.visualMime,
      }),
    };
    if (flexible) {
      patch.align_start_sec = start;
      patch.align_end_sec = Math.max(end, start + 0.2);
      patch.duration_sec = Math.max(duration, 0.2);
    }
    const saved = await media().from("episode_scenes").update(patch).eq("id", scene.id);
    if (saved.error) return { ok: false as const, error: fail(saved.error, `บันทึกฉาก ${index + 1} ไม่สำเร็จ`) };
  }
  if (flexible) {
    await media().from("episodes").update({ voice_align_start_sec: 0, voice_align_end_sec: Number(cursor.toFixed(2)) }).eq("id", input.episodeId);
  }
  const socialError = await saveSocial(input.episodeId, input.socialCaptionDraft, input.socialHashtags, input.bgmVolume);
  if (socialError) return { ok: false as const, error: fail(socialError, "บันทึกแคปชันไม่สำเร็จ") };
  return { ok: true as const, detail: await loadDetail(input.episodeId) };
}

function mimeFromName(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "mp3") return "audio/mpeg";
  if (ext === "wav") return "audio/wav";
  if (ext === "m4a" || ext === "aac") return "audio/aac";
  if (ext === "mp4") return "video/mp4";
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  return "audio/webm";
}

export async function attachEpisodeVoiceoverAction(input: { episodeId: string; storagePath: string; localFilename: string; durationSec?: number }) {
  await requireSuperAdmin();
  const episode = await media().from("episodes").select("id,brand_kit_id,episode_code,episode_status").eq("id", input.episodeId).maybeSingle();
  if (episode.error || !one(episode.data)) return { ok: false as const, error: fail(episode.error, "ไม่พบตอน") };
  const row = one(episode.data)!;
  const assetCode = `VOICE_${text(row.episode_code)}`;
  const existing = await media().from("master_assets").select("id").eq("brand_kit_id", text(row.brand_kit_id)).eq("asset_code", assetCode).maybeSingle();
  if (existing.error) return { ok: false as const, error: fail(existing.error, "ตรวจไฟล์เสียงไม่สำเร็จ") };
  const payload = {
    asset_role: "OTHER",
    display_name: `เสียงพากย์ ${text(row.episode_code)}`,
    file_name: input.localFilename,
    mime_type: mimeFromName(input.localFilename),
    storage_path: input.storagePath,
    local_path: input.localFilename,
    is_active: true,
  };
  const saved = one(existing.data)
    ? await media().from("master_assets").update(payload).eq("id", text(one(existing.data)?.id))
    : await media().from("master_assets").insert({ brand_kit_id: text(row.brand_kit_id), asset_code: assetCode, ...payload });
  if (saved.error) return { ok: false as const, error: fail(saved.error, "ผูกไฟล์เสียงไม่สำเร็จ") };
  const patch: Row = {};
  if (text(row.episode_status) === "DRAFT") patch.episode_status = "VOICE_READY";
  if (input.durationSec && input.durationSec > 0 && (text(row.episode_status) === "DRAFT" || text(row.episode_status) === "VOICE_READY")) {
    patch.voice_align_start_sec = 0;
    patch.voice_align_end_sec = Number(input.durationSec.toFixed(2));
  }
  if (Object.keys(patch).length > 0) {
    const status = await media().from("episodes").update(patch).eq("id", input.episodeId);
    if (status.error) return { ok: false as const, error: fail(status.error, "อัปเดตสถานะเสียงไม่สำเร็จ") };
  }
  return { ok: true as const, detail: await loadDetail(input.episodeId) };
}

export async function attachSceneVisualAssetAction(input: {
  episodeId: string;
  sceneId: string;
  storagePath: string;
  localFilename: string;
  mimeType: string;
  visualKind?: MediaVisualKind;
}) {
  await requireSuperAdmin();
  const scene = await media().from("episode_scenes").select("*").eq("id", input.sceneId).eq("episode_id", input.episodeId).maybeSingle();
  if (scene.error || !one(scene.data)) return { ok: false as const, error: fail(scene.error, "ไม่พบฉาก") };
  const row = one(scene.data)!;
  const doc = sceneDoc(row.captions, text(row.visual_file_name), row.keep_clip_audio === true);
  const kind = input.visualKind ?? (input.mimeType.startsWith("video/") ? (doc.visualKind === "REAL_FOOTAGE" ? "REAL_FOOTAGE" : "VEO_VIDEO") : "IMAGE");
  const saved = await media().from("episode_scenes").update({
    visual_file_name: input.localFilename,
    captions: packScene({ ...doc, visualKind: kind, visualStoragePath: input.storagePath, visualMime: input.mimeType }),
  }).eq("id", input.sceneId);
  if (saved.error) return { ok: false as const, error: fail(saved.error, "ผูกไฟล์ฉากไม่สำเร็จ") };
  const episode = await media().from("episodes").select("episode_status").eq("id", input.episodeId).maybeSingle();
  const status = text(one(episode.data)?.episode_status);
  if (status === "DRAFT" || status === "VOICE_READY") {
    const all = await media().from("episode_scenes").select("id,visual_file_name,captions,keep_clip_audio").eq("episode_id", input.episodeId).limit(40);
    const ready = rows(all.data).every((item) => {
      const packed = sceneDoc(item.captions, text(item.visual_file_name), item.keep_clip_audio === true);
      return Boolean(packed.visualStoragePath);
    });
    if (ready) await media().from("episodes").update({ episode_status: "ALIGNED" }).eq("id", input.episodeId);
  }
  return { ok: true as const, detail: await loadDetail(input.episodeId) };
}

function jobCode(): string {
  const stamp = bangkokStamp();
  const salt = String(Date.now()).slice(-4);
  return `MRJ-${stamp}-${salt}`;
}

export async function queueEpisodeRenderJobAction(input: { episodeId: string; useWhisper?: boolean }) {
  await requireSuperAdmin();
  const detail = await loadDetail(input.episodeId);
  const brandRow = await media().from("brand_kits").select("*").eq("brand_code", detail.brandCode).maybeSingle();
  if (!one(brandRow.data)) return { ok: false as const, error: "ไม่พบแบรนด์" };
  const prefsRow = await media().from("master_assets").select("*").eq("brand_kit_id", text(one(brandRow.data)?.id)).eq("asset_code", PREFS_CODE).maybeSingle();
  const kit = toBrand(one(brandRow.data)!, prefsOf(one(prefsRow.data)), null);
  const config = buildAutoEditorConfigJson(kit, detail, detail.scenes);
  const code = jobCode();
  const inserted = await media().from("render_jobs").insert({
    episode_id: input.episodeId,
    job_status: "QUEUED",
    pipeline_revision: code,
    queued_at: new Date().toISOString(),
  });
  if (inserted.error) return { ok: false as const, error: fail(inserted.error, "สร้างคิวเรนเดอร์ไม่สำเร็จ") };
  const loaded = await media().from("render_jobs").select("*").eq("episode_id", input.episodeId).eq("pipeline_revision", code).maybeSingle();
  const configText = JSON.stringify(config, null, 2);
  const configPath = `C:\\STV_MEDIA\\${detail.slug}\\projects\\${detail.episodeCode}\\config.json`;
  const powershell = `& "C:\\STV_ERP\\supthavee-erp\\tools\\media-worker\\.venv\\Scripts\\python.exe" "C:\\STV_ERP\\supthavee-erp\\tools\\media-worker\\auto_editor.py" "${configPath}"`;
  return {
    ok: true as const,
    job: loaded.error || !one(loaded.data) ? null : toJob(one(loaded.data)!),
    config,
    configText,
    powershell,
    useWhisper: input.useWhisper !== false,
    detail: await loadDetail(input.episodeId),
  };
}
