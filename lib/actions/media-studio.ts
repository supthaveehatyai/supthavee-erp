"use server";

import { schemaAdmin, schemaErrorMessage } from "@/lib/holding/schema-db";
import { requireSuperAdmin } from "@/lib/holding/workspace-access";
import { buildAutoEditorConfigJson, countSpokenChars, creativeProfile, estimateVoiceSeconds } from "@/lib/media/prompt-builder";
import { adjustMediaStoryboardLength, generateMediaStoryboard } from "@/lib/media/storyboard-ai";
import type {
  ErpCatalogReferenceItem,
  MediaAssetType,
  MediaAudioMode,
  MediaBranchOption,
  MediaBrandCode,
  MediaBrandKit,
  MediaEpisodeDetail,
  MediaEpisodeScene,
  MediaEpisodeStatus,
  MediaEpisodeSummary,
  MediaJobStatus,
  MediaMasterAsset,
  MediaMotionPreset,
  MediaRenderJob,
  MediaStudioWorkspace,
  MediaVisualKind,
} from "@/types/media-studio";

const BUCKET = "media_studio";
const BRANDS: MediaBrandCode[] = ["OWEN108", "SUPTHAVEE", "LUCKY_CUP", "CHATORN"];
const STATUSES = new Set<MediaEpisodeStatus>([
  "DRAFT_SCRIPT", "VOICE_RECORDED", "ASSETS_READY", "QUEUED_RENDER", "RENDERING",
  "PREVIEW_READY", "APPROVED", "PUBLISHED", "ARCHIVED",
]);
const JOBS = new Set<MediaJobStatus>(["QUEUED", "CLAIMED", "RENDERING", "COMPLETED", "FAILED", "CANCELLED"]);
const ASSET_TYPES = new Set<MediaAssetType>(["CHARACTER_SHEET", "PRODUCT_REF", "MENU_REF", "STOREFRONT_REF", "BGM_TRACK", "LOGO_OVERLAY"]);
const MOTIONS = new Set<MediaMotionPreset>(["zoom_in", "zoom_out", "pan_up", "pan_down", "static"]);
const FLEXIBLE = new Set(["DRAFT_SCRIPT", "VOICE_RECORDED", "ASSETS_READY"]);

const BRAND_COLUMNS = "brand_code,slug,display_name,legal_entity_code,target_duration_min_sec,target_duration_max_sec,default_scene_count,default_veo_scene_count,default_audio_mode,calibrated_chars_per_sec,default_atempo,default_bgm_volume,default_bgm_storage_path,default_bgm_local_name,logo_storage_path,highlight_hex,outline_hex,banner_bg_hex,banner_border_hex,banner_text_hex,font_name,font_size,outro_badge_default,visual_style_prompt,character_tokens_prompt,negative_prompt,script_formula_prompt,local_workspace_subdir,is_active,sort_order,updated_at";
const ASSET_COLUMNS = "id,brand_code,asset_code,asset_type,title,description,prompt_token_snippet,storage_path,local_filename,erp_source_schema,erp_source_table,erp_source_id,is_default_for_brand,is_active";
const EPISODE_COLUMNS = "id,brand_code,branch_code,episode_code,topic_prompt,title,hook_title,hook_duration_sec,outro_badge_text,audio_mode,status,target_duration_sec,estimated_spoken_chars,master_voiceover_storage_path,master_voiceover_local_name,voiceover_duration_sec,bgm_override_storage_path,bgm_volume,atempo,trim_silence,trim_internal_silence,output_video_storage_path,output_video_local_path,output_duration_sec,social_caption_draft,social_hashtags,created_by_user_id,updated_at";
const SCENE_COLUMNS = "id,episode_id,scene_no,visual_kind,motion_preset,fit_mode,short_clip_strategy,keep_clip_audio,clip_audio_volume,duration_lock_sec,weight,captions_json,script_notes,image_prompt_en,veo_motion_prompt_en,master_asset_id,visual_storage_path,visual_local_filename,visual_mime_type,aligned_start_sec,aligned_end_sec";
const JOB_COLUMNS = "id,job_no,episode_id,brand_code,job_status,worker_host,use_whisper,output_storage_path,output_local_path,output_duration_sec,error_message,queued_at,started_at,completed_at";

type Row = Record<string, unknown>;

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

function statusOf(value: unknown): MediaEpisodeStatus {
  const status = text(value) as MediaEpisodeStatus;
  return STATUSES.has(status) ? status : "DRAFT_SCRIPT";
}

function jobStatusOf(value: unknown): MediaJobStatus {
  const status = text(value) as MediaJobStatus;
  return JOBS.has(status) ? status : "QUEUED";
}

function assetTypeOf(value: unknown): MediaAssetType {
  const kind = text(value) as MediaAssetType;
  return ASSET_TYPES.has(kind) ? kind : "PRODUCT_REF";
}

function motionOf(value: unknown): MediaMotionPreset | null {
  const motion = text(value) as MediaMotionPreset;
  return MOTIONS.has(motion) ? motion : null;
}

function visualKindOf(value: unknown, fileName: string): MediaVisualKind {
  const kind = text(value);
  if (kind === "IMAGE" || kind === "VEO_VIDEO" || kind === "REAL_FOOTAGE") return kind;
  const lower = fileName.toLowerCase();
  return lower.endsWith(".mp4") || lower.endsWith(".mov") || lower.endsWith(".webm") ? "VEO_VIDEO" : "IMAGE";
}

function captionsOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => (typeof item === "string" ? item : text(item)));
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed)) return parsed.map((item) => text(item));
    } catch {
      return [];
    }
  }
  return [];
}

function tagsOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => text(item)).filter(Boolean);
  return [];
}

function toBrand(row: Row, signed: Map<string, string>): MediaBrandKit {
  const code = brandCodeOf(row.brand_code);
  const profile = creativeProfile(code);
  const calibrated = num(row.calibrated_chars_per_sec, profile.calibratedCharsPerSec) || profile.calibratedCharsPerSec;
  const minSec = num(row.target_duration_min_sec, profile.targetDurationMinSec) || profile.targetDurationMinSec;
  const maxSec = num(row.target_duration_max_sec, profile.targetDurationMaxSec) || profile.targetDurationMaxSec;
  const bgmPath = text(row.default_bgm_storage_path) || null;
  const logoPath = text(row.logo_storage_path) || null;
  return {
    brandCode: code,
    slug: text(row.slug) || code.toLowerCase(),
    displayName: text(row.display_name) || code,
    legalEntityCode: text(row.legal_entity_code) || null,
    targetDurationMinSec: minSec,
    targetDurationMaxSec: maxSec,
    defaultSceneCount: Math.max(1, Math.trunc(num(row.default_scene_count, profile.defaultSceneCount))),
    defaultVeoSceneCount: Math.max(0, Math.trunc(num(row.default_veo_scene_count, code === "OWEN108" ? 2 : 1))),
    defaultAudioMode: audioOf(row.default_audio_mode),
    calibratedCharsPerSec: calibrated,
    defaultAtempo: num(row.default_atempo, profile.bgmVolume ? 1 : 1) || 1,
    defaultBgmVolume: num(row.default_bgm_volume, profile.bgmVolume),
    defaultBgmStoragePath: bgmPath,
    defaultBgmLocalName: text(row.default_bgm_local_name) || profile.defaultBgmLocalName,
    defaultBgmSignedUrl: bgmPath ? signed.get(bgmPath) ?? null : null,
    logoStoragePath: logoPath,
    logoSignedUrl: logoPath ? signed.get(logoPath) ?? null : null,
    highlightHex: text(row.highlight_hex) || "#E6B655",
    outlineHex: text(row.outline_hex) || "#000000",
    bannerBgHex: text(row.banner_bg_hex) || "#1E293B",
    bannerBorderHex: text(row.banner_border_hex) || "#E6B655",
    bannerTextHex: text(row.banner_text_hex) || "#F8FAFC",
    fontName: text(row.font_name) || profile.fontName,
    fontSize: Math.trunc(num(row.font_size, profile.fontSize)) || profile.fontSize,
    outroBadgeDefault: text(row.outro_badge_default),
    visualStylePrompt: text(row.visual_style_prompt) || profile.visualStylePrompt,
    characterTokensPrompt: text(row.character_tokens_prompt) || profile.characterTokensPrompt,
    negativePrompt: text(row.negative_prompt) || profile.negativePrompt,
    scriptFormulaPrompt: text(row.script_formula_prompt),
    localWorkspaceSubdir: text(row.local_workspace_subdir) || text(row.slug),
    isActive: row.is_active !== false,
    sortOrder: Math.trunc(num(row.sort_order)),
    targetCharsMin: Math.round(minSec * calibrated),
    targetCharsMax: Math.round(maxSec * calibrated),
    bgmVolume: num(row.default_bgm_volume, profile.bgmVolume),
  };
}

function toAsset(row: Row, signedUrl: string | null): MediaMasterAsset {
  const schema = text(row.erp_source_schema);
  return {
    id: text(row.id),
    brandCode: brandCodeOf(row.brand_code),
    assetCode: text(row.asset_code),
    assetType: assetTypeOf(row.asset_type),
    title: text(row.title),
    description: text(row.description) || null,
    promptTokenSnippet: text(row.prompt_token_snippet) || null,
    storagePath: text(row.storage_path) || null,
    localFilename: text(row.local_filename) || null,
    erpSourceSchema: schema === "public" || schema === "fnb" ? schema : null,
    erpSourceTable: text(row.erp_source_table) || null,
    erpSourceId: text(row.erp_source_id) || null,
    isDefaultForBrand: row.is_default_for_brand === true,
    signedUrl,
    isActive: row.is_active !== false,
  };
}

function toScene(row: Row, signedUrl: string | null): MediaEpisodeScene {
  const fileName = text(row.visual_local_filename);
  const captions = captionsOf(row.captions_json);
  const start = num(row.aligned_start_sec);
  const end = num(row.aligned_end_sec);
  const lock = num(row.duration_lock_sec);
  const duration = end > start ? end - start : lock > 0 ? lock : 0;
  return {
    id: text(row.id),
    episodeId: text(row.episode_id),
    sceneNo: Math.trunc(num(row.scene_no)),
    visualKind: visualKindOf(row.visual_kind, fileName),
    motionPreset: motionOf(row.motion_preset),
    fitMode: text(row.fit_mode) === "contain" ? "contain" : "cover",
    shortClipStrategy: text(row.short_clip_strategy) === "slow_stretch" ? "slow_stretch" : "freeze_tail",
    keepClipAudio: row.keep_clip_audio === true,
    clipAudioVolume: num(row.clip_audio_volume),
    durationLockSec: lock > 0 ? lock : null,
    weight: num(row.weight, 1),
    captions,
    scriptNotes: text(row.script_notes),
    imagePromptEn: text(row.image_prompt_en),
    veoMotionPromptEn: text(row.veo_motion_prompt_en),
    masterAssetId: text(row.master_asset_id) || null,
    visualStoragePath: text(row.visual_storage_path) || null,
    visualFileName: fileName,
    visualMime: text(row.visual_mime_type) || null,
    visualSignedUrl: signedUrl,
    alignStartSec: start,
    alignEndSec: end,
    durationSec: duration,
    estimatedSpokenChars: countSpokenChars(captions),
  };
}

function toSummary(row: Row): MediaEpisodeSummary {
  return {
    id: text(row.id),
    brandCode: brandCodeOf(row.brand_code),
    branchCode: text(row.branch_code) || null,
    episodeCode: text(row.episode_code),
    title: text(row.title),
    hookTitle: text(row.hook_title),
    outroBadgeText: text(row.outro_badge_text),
    audioMode: audioOf(row.audio_mode),
    episodeStatus: statusOf(row.status),
    outputDurationSec: row.output_duration_sec == null ? null : num(row.output_duration_sec),
    estimatedSpokenChars: Math.trunc(num(row.estimated_spoken_chars)),
    atempo: num(row.atempo, 1),
    updatedAt: text(row.updated_at),
  };
}

function toJob(row: Row): MediaRenderJob {
  return {
    id: text(row.id),
    episodeId: text(row.episode_id),
    brandCode: text(row.brand_code),
    jobCode: text(row.job_no),
    jobStatus: jobStatusOf(row.job_status),
    workerHost: text(row.worker_host) || null,
    useWhisper: row.use_whisper !== false,
    outputStoragePath: text(row.output_storage_path) || null,
    outputLocalPath: text(row.output_local_path) || null,
    outputDurationSec: row.output_duration_sec == null ? null : num(row.output_duration_sec),
    errorMessage: text(row.error_message) || null,
    queuedAt: text(row.queued_at),
    startedAt: text(row.started_at) || null,
    completedAt: text(row.completed_at) || null,
  };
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

function hex(value: string): string {
  const color = value.trim();
  if (!/^#[0-9A-Fa-f]{6}$/.test(color)) throw new Error("รหัสสีต้องเป็น #RRGGBB");
  return color.toUpperCase();
}

export async function getMediaStudioWorkspaceAction(brandCode?: string): Promise<MediaStudioWorkspace> {
  await requireSuperAdmin();
  const listed = await media().from("brand_kits").select(BRAND_COLUMNS).order("sort_order").limit(10);
  if (listed.error) throw new Error(fail(listed.error, "อ่านโปรไฟล์แบรนด์ไม่สำเร็จ"));
  const brandRows = rows(listed.data);
  const brandPaths = brandRows.flatMap((row) => [text(row.default_bgm_storage_path), text(row.logo_storage_path)]).filter(Boolean);
  const brandSigned = await signedMap(brandPaths);
  const brands = brandRows.map((row) => toBrand(row, brandSigned)).filter((brand) => brand.isActive);
  const active = brands.find((brand) => brand.brandCode === brandCode) ?? brands.find((brand) => brand.brandCode === "OWEN108") ?? brands[0];
  if (!active) throw new Error("ยังไม่มีโปรไฟล์แบรนด์ใน media.brand_kits");
  const [episodes, jobs, assets, branches] = await Promise.all([
    media().from("episodes").select(EPISODE_COLUMNS).eq("brand_code", active.brandCode).order("updated_at", { ascending: false }).limit(50),
    media().from("render_jobs").select(JOB_COLUMNS).order("queued_at", { ascending: false }).limit(10),
    media().from("master_assets").select(ASSET_COLUMNS).eq("brand_code", active.brandCode).eq("is_active", true).limit(80),
    schemaAdmin().schema("fnb").from("branches").select("branch_code,brand_code,branch_name_th,branch_status,target_open_date").limit(30),
  ]);
  if (episodes.error) throw new Error(fail(episodes.error, "อ่านรายการตอนไม่สำเร็จ"));
  if (jobs.error) throw new Error(fail(jobs.error, "อ่านคิวเรนเดอร์ไม่สำเร็จ"));
  if (assets.error) throw new Error(fail(assets.error, "อ่านไฟล์แม่ไม่สำเร็จ"));
  const assetRows = rows(assets.data);
  const urls = await signedMap(assetRows.map((row) => text(row.storage_path)));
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
    assets: assetRows.map((row) => toAsset(row, urls.get(text(row.storage_path)) ?? null)),
    episodes: rows(episodes.data).map(toSummary),
    jobs: rows(jobs.data).map(toJob),
    branches: branchRows,
  };
}

export async function updateMediaBrandKitAction(input: {
  brandCode: MediaBrandCode;
  displayName: string;
  highlightHex: string;
  bannerBgHex: string;
  bannerBorderHex: string;
  bannerTextHex: string;
  outlineHex: string;
  defaultAtempo: number;
  calibratedCharsPerSec: number;
  defaultBgmVolume: number;
  defaultBgmLocalName: string | null;
  targetDurationMinSec: number;
  targetDurationMaxSec: number;
  defaultSceneCount: number;
  defaultVeoSceneCount: number;
  defaultAudioMode: MediaAudioMode;
  fontName: string;
  fontSize: number;
  outroBadgeDefault: string;
  visualStylePrompt: string;
  characterTokensPrompt: string;
  negativePrompt: string;
  scriptFormulaPrompt: string;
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
    calibrated_chars_per_sec: input.calibratedCharsPerSec,
    default_bgm_volume: input.defaultBgmVolume,
    default_bgm_local_name: input.defaultBgmLocalName,
    target_duration_min_sec: input.targetDurationMinSec,
    target_duration_max_sec: input.targetDurationMaxSec,
    default_scene_count: input.defaultSceneCount,
    default_veo_scene_count: input.defaultVeoSceneCount,
    default_audio_mode: input.defaultAudioMode,
    font_name: input.fontName.trim() || "Leelawadee UI",
    font_size: input.fontSize,
    outro_badge_default: input.outroBadgeDefault,
    visual_style_prompt: input.visualStylePrompt,
    character_tokens_prompt: input.characterTokensPrompt,
    negative_prompt: input.negativePrompt,
    script_formula_prompt: input.scriptFormulaPrompt,
  }).eq("brand_code", input.brandCode);
  if (updated.error) return { ok: false as const, error: fail(updated.error, "บันทึกโปรไฟล์แบรนด์ไม่สำเร็จ") };
  return { ok: true as const };
}

export async function registerMasterAssetUploadAction(input: {
  brandCode: MediaBrandCode;
  assetCode: string;
  assetType: MediaAssetType;
  title: string;
  description: string | null;
  promptTokenSnippet: string | null;
  storagePath: string;
  localFilename: string;
  isDefaultForBrand: boolean;
}) {
  await requireSuperAdmin();
  const assetCode = input.assetCode.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60) || `ASSET_${Date.now()}`;
  if (input.isDefaultForBrand) {
    const cleared = await media().from("master_assets").update({ is_default_for_brand: false }).eq("brand_code", input.brandCode).eq("asset_type", input.assetType);
    if (cleared.error) return { ok: false as const, error: fail(cleared.error, "ปรับไฟล์แม่เริ่มต้นไม่สำเร็จ") };
  }
  const existing = await media().from("master_assets").select("id").eq("asset_code", assetCode).maybeSingle();
  if (existing.error) return { ok: false as const, error: fail(existing.error, "ตรวจไฟล์แม่ไม่สำเร็จ") };
  const siblings = await media().from("master_assets").select("id,storage_path").eq("brand_code", input.brandCode).eq("asset_type", input.assetType).limit(40);
  if (siblings.error) return { ok: false as const, error: fail(siblings.error, "ตรวจไฟล์แม่ไม่สำเร็จ") };
  const placeholderId = text(rows(siblings.data).find((row) => !text(row.storage_path))?.id);
  const payload = {
    brand_code: input.brandCode,
    asset_type: input.assetType,
    title: input.title.trim() || input.localFilename,
    description: input.description,
    prompt_token_snippet: input.promptTokenSnippet,
    storage_path: input.storagePath,
    local_filename: input.localFilename,
    is_default_for_brand: input.isDefaultForBrand,
    is_active: true,
  };
  const targetId = text(one(existing.data)?.id) || placeholderId;
  const saved = targetId
    ? await media().from("master_assets").update(payload).eq("id", targetId)
    : await media().from("master_assets").insert({ asset_code: assetCode, ...payload });
  if (saved.error) return { ok: false as const, error: fail(saved.error, "บันทึกไฟล์แม่ไม่สำเร็จ") };
  if (input.assetType === "BGM_TRACK" && input.isDefaultForBrand) {
    await media().from("brand_kits").update({
      default_bgm_storage_path: input.storagePath,
      default_bgm_local_name: input.localFilename,
    }).eq("brand_code", input.brandCode);
  }
  if (input.assetType === "LOGO_OVERLAY" && input.isDefaultForBrand) {
    await media().from("brand_kits").update({ logo_storage_path: input.storagePath }).eq("brand_code", input.brandCode);
  }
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
  const max = existing.reduce((highest, code) => (code.startsWith(head) ? Math.max(highest, Number(code.slice(head.length)) || 0) : highest), 0);
  return `${head}${String(max + 1).padStart(2, "0")}`;
}

function sceneFileName(sceneNo: number, kind: MediaVisualKind): string {
  const pad = String(sceneNo).padStart(2, "0");
  return kind === "IMAGE" ? `Scene-${pad}.png` : `VDO-Scene-${pad}.mp4`;
}

function timeline(scenes: Array<{ spoken: number; lock: number | null; weight: number }>, rate: number, mode: MediaAudioMode) {
  return scenes.map((scene) => {
    if (mode === "BGM_ONLY" || (scene.lock != null && scene.lock > 0)) return Math.max(0.6, scene.lock ?? 2);
    return Math.max(0.8, estimateVoiceSeconds(scene.spoken, rate) || scene.weight);
  });
}

async function loadBrand(brandCode: string): Promise<MediaBrandKit> {
  const brand = await media().from("brand_kits").select(BRAND_COLUMNS).eq("brand_code", brandCode).maybeSingle();
  if (brand.error || !one(brand.data)) throw new Error(fail(brand.error, "ไม่พบแบรนด์"));
  const row = one(brand.data)!;
  const signed = await signedMap([text(row.default_bgm_storage_path), text(row.logo_storage_path)].filter(Boolean));
  return toBrand(row, signed);
}

async function loadDetail(episodeId: string): Promise<MediaEpisodeDetail> {
  const episode = await media().from("episodes").select(EPISODE_COLUMNS).eq("id", episodeId).maybeSingle();
  if (episode.error) throw new Error(fail(episode.error, "อ่านตอนไม่สำเร็จ"));
  const row = one(episode.data);
  if (!row) throw new Error("ไม่พบตอนนี้");
  const kit = await loadBrand(text(row.brand_code));
  const scenes = await media().from("episode_scenes").select(SCENE_COLUMNS).eq("episode_id", episodeId).order("scene_no").limit(40);
  if (scenes.error) throw new Error(fail(scenes.error, "อ่านฉากไม่สำเร็จ"));
  const sceneRows = rows(scenes.data);
  const voicePath = text(row.master_voiceover_storage_path);
  const videoPath = text(row.output_video_storage_path);
  const urls = await signedMap([voicePath, videoPath, ...sceneRows.map((scene) => text(scene.visual_storage_path))].filter(Boolean));
  const mapped = sceneRows.map((scene) => toScene(scene, text(scene.visual_storage_path) ? urls.get(text(scene.visual_storage_path)) ?? null : null));
  const spoken = countSpokenChars(mapped.flatMap((scene) => scene.captions));
  return {
    ...toSummary(row),
    estimatedSpokenChars: Math.trunc(num(row.estimated_spoken_chars, spoken)) || spoken,
    slug: kit.slug,
    topicPrompt: text(row.topic_prompt),
    hookDurationSec: num(row.hook_duration_sec, creativeProfile(kit.brandCode).hookDurationSec) || creativeProfile(kit.brandCode).hookDurationSec,
    targetDurationSec: row.target_duration_sec == null ? null : num(row.target_duration_sec),
    voiceoverStoragePath: voicePath || null,
    voiceoverLocalName: text(row.master_voiceover_local_name) || null,
    voiceoverSignedUrl: voicePath ? urls.get(voicePath) ?? null : null,
    voiceoverDurationSec: row.voiceover_duration_sec == null ? null : num(row.voiceover_duration_sec),
    bgmOverrideStoragePath: text(row.bgm_override_storage_path) || null,
    bgmVolume: num(row.bgm_volume, kit.defaultBgmVolume),
    trimSilence: row.trim_silence !== false,
    trimInternalSilence: row.trim_internal_silence !== false,
    outputVideoStoragePath: videoPath || null,
    outputVideoLocalPath: text(row.output_video_local_path) || null,
    exportSignedUrl: videoPath ? urls.get(videoPath) ?? null : null,
    socialCaptionDraft: text(row.social_caption_draft),
    socialHashtags: tagsOf(row.social_hashtags),
    scenes: mapped,
  };
}

export async function generateNewEpisodeWithAiAction(input: {
  brandCode: MediaBrandCode;
  topicPrompt: string;
  audioMode: MediaAudioMode;
  catalogItems: ErpCatalogReferenceItem[];
  branchCode: string | null;
  branchLabel: string | null;
  outroBadgeText: string | null;
}) {
  const admin = await requireSuperAdmin();
  const topic = input.topicPrompt.trim();
  if (topic.length < 4) return { ok: false as const, error: "ใส่โจทย์อย่างน้อย 4 ตัวอักษร" };
  let brand: MediaBrandKit;
  try {
    brand = await loadBrand(input.brandCode);
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : "ไม่พบแบรนด์นี้" };
  }
  const existing = await media().from("episodes").select("episode_code").eq("brand_code", brand.brandCode).limit(200);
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
  const spoken = countSpokenChars(draft.scenes.flatMap((scene) => scene.captions));
  const total = durations.reduce((sum, item) => sum + item, 0);
  const inserted = await media().from("episodes").insert({
    brand_code: brand.brandCode,
    branch_code: input.branchCode,
    episode_code: episodeCode,
    topic_prompt: topic,
    title: draft.title,
    hook_title: draft.hookTitle,
    hook_duration_sec: creativeProfile(brand.brandCode).hookDurationSec,
    outro_badge_text: input.outroBadgeText?.trim() || brand.outroBadgeDefault || brand.displayName,
    audio_mode: input.audioMode,
    status: "DRAFT_SCRIPT",
    target_duration_sec: Number(total.toFixed(2)),
    estimated_spoken_chars: spoken,
    bgm_volume: brand.defaultBgmVolume,
    atempo: brand.defaultAtempo,
    trim_silence: true,
    trim_internal_silence: true,
    social_caption_draft: draft.socialCaptionDraft,
    social_hashtags: draft.socialHashtags,
    created_by_user_id: admin.userId,
  });
  if (inserted.error) return { ok: false as const, error: fail(inserted.error, "สร้างตอนไม่สำเร็จ") };
  const created = await media().from("episodes").select("id").eq("episode_code", episodeCode).maybeSingle();
  const episodeId = text(one(created.data)?.id);
  if (!episodeId) return { ok: false as const, error: "สร้างตอนแล้วแต่ค้นไม่พบ" };
  let cursor = 0;
  for (const [index, scene] of draft.scenes.entries()) {
    const duration = Number(durations[index].toFixed(2));
    const start = Number(cursor.toFixed(2));
    const end = Number((cursor + duration).toFixed(2));
    cursor = end;
    const saved = await media().from("episode_scenes").insert({
      episode_id: episodeId,
      scene_no: scene.sceneNo,
      visual_kind: scene.visualKind,
      motion_preset: scene.motionPreset,
      fit_mode: "cover",
      short_clip_strategy: scene.visualKind === "IMAGE" ? "freeze_tail" : "slow_stretch",
      keep_clip_audio: false,
      clip_audio_volume: 0,
      duration_lock_sec: input.audioMode === "BGM_ONLY" ? scene.durationLockSec : null,
      weight: scene.weight,
      captions_json: scene.captions.length > 0 ? scene.captions : ["", ""],
      script_notes: scene.scriptNotes,
      image_prompt_en: scene.imagePromptEn,
      veo_motion_prompt_en: scene.veoMotionPromptEn,
      visual_local_filename: sceneFileName(scene.sceneNo, scene.visualKind),
      aligned_start_sec: start,
      aligned_end_sec: Math.max(end, start + 0.2),
    });
    if (saved.error) return { ok: false as const, error: fail(saved.error, `บันทึกฉาก ${scene.sceneNo} ไม่สำเร็จ`) };
  }
  const detail = await loadDetail(episodeId);
  const config = buildAutoEditorConfigJson(brand, detail, detail.scenes);
  await media().from("episodes").update({ config_snapshot_json: config }).eq("id", episodeId);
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

async function writeStoryboardScenes(
  episodeId: string,
  scenes: Array<{
    sceneNo: number;
    visualKind: MediaVisualKind;
    motionPreset: MediaMotionPreset;
    durationLockSec: number | null;
    weight: number;
    captions: string[];
    scriptNotes: string;
    imagePromptEn: string;
    veoMotionPromptEn: string;
  }>,
  audioMode: MediaAudioMode,
  rate: number,
): Promise<{ ok: true; total: number } | { ok: false; error: string }> {
  const durations = timeline(scenes.map((scene) => ({
    spoken: countSpokenChars(scene.captions),
    lock: scene.durationLockSec,
    weight: scene.weight,
  })), rate, audioMode);
  let cursor = 0;
  for (const [index, scene] of scenes.entries()) {
    const duration = Number((durations[index] ?? 1).toFixed(2));
    const start = Number(cursor.toFixed(2));
    const end = Number((cursor + duration).toFixed(2));
    cursor = end;
    const saved = await media().from("episode_scenes").insert({
      episode_id: episodeId,
      scene_no: scene.sceneNo,
      visual_kind: scene.visualKind,
      motion_preset: scene.motionPreset,
      fit_mode: "cover",
      short_clip_strategy: scene.visualKind === "IMAGE" ? "freeze_tail" : "slow_stretch",
      keep_clip_audio: false,
      clip_audio_volume: 0,
      duration_lock_sec: audioMode === "BGM_ONLY" ? scene.durationLockSec : null,
      weight: scene.weight,
      captions_json: scene.captions.length > 0 ? scene.captions : ["", ""],
      script_notes: scene.scriptNotes,
      image_prompt_en: scene.imagePromptEn,
      veo_motion_prompt_en: scene.veoMotionPromptEn,
      visual_local_filename: sceneFileName(scene.sceneNo, scene.visualKind),
      aligned_start_sec: start,
      aligned_end_sec: Math.max(end, start + 0.2),
    });
    if (saved.error) return { ok: false, error: fail(saved.error, `บันทึกฉาก ${scene.sceneNo} ไม่สำเร็จ`) };
  }
  return { ok: true, total: Number(cursor.toFixed(2)) };
}

export async function regenerateEpisodeStoryboardAction(input: {
  episodeId: string;
  topicPrompt: string;
  audioMode: MediaAudioMode;
  catalogItems: ErpCatalogReferenceItem[];
  branchCode: string | null;
  branchLabel: string | null;
  outroBadgeText: string | null;
}) {
  await requireSuperAdmin();
  const topic = input.topicPrompt.trim();
  if (topic.length < 4) return { ok: false as const, error: "ใส่โจทย์อย่างน้อย 4 ตัวอักษร" };
  const current = await media().from("episodes").select("id,status,brand_code,episode_code").eq("id", input.episodeId).maybeSingle();
  if (current.error || !one(current.data)) return { ok: false as const, error: fail(current.error, "ไม่พบตอน") };
  const status = text(one(current.data)?.status);
  if (!FLEXIBLE.has(status)) return { ok: false as const, error: "ร่างบททับได้เฉพาะตอนที่ยังไม่เข้าคิวหรืออนุมัติ" };
  let brand: MediaBrandKit;
  try {
    brand = await loadBrand(text(one(current.data)?.brand_code));
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : "ไม่พบแบรนด์นี้" };
  }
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
  const spoken = countSpokenChars(draft.scenes.flatMap((scene) => scene.captions));
  const updated = await media().from("episodes").update({
    topic_prompt: topic,
    branch_code: input.branchCode,
    title: draft.title,
    hook_title: draft.hookTitle,
    outro_badge_text: input.outroBadgeText?.trim() || brand.outroBadgeDefault || brand.displayName,
    audio_mode: input.audioMode,
    estimated_spoken_chars: spoken,
    social_caption_draft: draft.socialCaptionDraft,
    social_hashtags: draft.socialHashtags,
  }).eq("id", input.episodeId);
  if (updated.error) return { ok: false as const, error: fail(updated.error, "อัปเดตตอนไม่สำเร็จ") };
  const removed = await media().from("episode_scenes").delete().eq("episode_id", input.episodeId);
  if (removed.error) return { ok: false as const, error: fail(removed.error, "ลบฉากเดิมไม่สำเร็จ") };
  const written = await writeStoryboardScenes(input.episodeId, draft.scenes, input.audioMode, brand.calibratedCharsPerSec);
  if (!written.ok) return { ok: false as const, error: written.error };
  await media().from("episodes").update({ target_duration_sec: written.total }).eq("id", input.episodeId);
  const detail = await loadDetail(input.episodeId);
  const config = buildAutoEditorConfigJson(brand, detail, detail.scenes);
  await media().from("episodes").update({ config_snapshot_json: config }).eq("id", input.episodeId);
  return { ok: true as const, detail: await loadDetail(input.episodeId) };
}

export async function adjustEpisodeScriptLengthAction(input: { episodeId: string }) {
  await requireSuperAdmin();
  let detail: MediaEpisodeDetail;
  try {
    detail = await loadDetail(input.episodeId);
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : "อ่านตอนไม่สำเร็จ" };
  }
  if (!FLEXIBLE.has(detail.episodeStatus)) return { ok: false as const, error: "ปรับความยาวบทได้เฉพาะตอนที่ยังแก้ไขได้" };
  const brand = await loadBrand(detail.brandCode);
  let adjusted;
  try {
    adjusted = await adjustMediaStoryboardLength({
      brandKit: brand,
      title: detail.title,
      hookTitle: detail.hookTitle,
      scenes: detail.scenes.map((scene) => ({
        sceneNo: scene.sceneNo,
        visualKind: scene.visualKind,
        captions: scene.captions,
        scriptNotes: scene.scriptNotes,
      })),
    });
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : "ปรับความยาวบทไม่สำเร็จ" };
  }
  const byNo = new Map(adjusted.map((scene) => [scene.sceneNo, scene.captions]));
  const nextScenes = detail.scenes.map((scene) => ({
    ...scene,
    captions: byNo.get(scene.sceneNo) ?? scene.captions,
  }));
  const durations = timeline(nextScenes.map((scene) => ({
    spoken: countSpokenChars(scene.captions),
    lock: scene.durationLockSec,
    weight: scene.weight,
  })), brand.calibratedCharsPerSec, detail.audioMode);
  let cursor = 0;
  for (const [index, scene] of nextScenes.entries()) {
    const duration = Number((durations[index] ?? 1).toFixed(2));
    const start = Number(cursor.toFixed(2));
    const end = Number((cursor + duration).toFixed(2));
    cursor = end;
    const saved = await media().from("episode_scenes").update({
      captions_json: scene.captions,
      aligned_start_sec: start,
      aligned_end_sec: Math.max(end, start + 0.2),
    }).eq("id", scene.id);
    if (saved.error) return { ok: false as const, error: fail(saved.error, `บันทึกฉาก ${scene.sceneNo} ไม่สำเร็จ`) };
  }
  const spoken = countSpokenChars(nextScenes.flatMap((scene) => scene.captions));
  await media().from("episodes").update({
    estimated_spoken_chars: spoken,
    target_duration_sec: Number(cursor.toFixed(2)),
  }).eq("id", input.episodeId);
  const fresh = await loadDetail(input.episodeId);
  const config = buildAutoEditorConfigJson(brand, fresh, fresh.scenes);
  await media().from("episodes").update({ config_snapshot_json: config }).eq("id", input.episodeId);
  return { ok: true as const, detail: await loadDetail(input.episodeId) };
}

export async function deleteDraftEpisodeAction(input: { episodeId: string }) {
  await requireSuperAdmin();
  const episode = await media().from("episodes").select("id,status,master_voiceover_storage_path,output_video_storage_path,bgm_override_storage_path").eq("id", input.episodeId).maybeSingle();
  if (episode.error || !one(episode.data)) return { ok: false as const, error: fail(episode.error, "ไม่พบตอน") };
  const status = text(one(episode.data)?.status);
  if (status === "APPROVED" || status === "PUBLISHED") {
    return { ok: false as const, error: "ไม่อนุญาตให้ลบตอนที่อนุมัติหรือเผยแพร่แล้ว" };
  }
  const [scenes, jobs] = await Promise.all([
    media().from("episode_scenes").select("visual_storage_path").eq("episode_id", input.episodeId).limit(40),
    media().from("render_jobs").select("output_storage_path").eq("episode_id", input.episodeId).limit(20),
  ]);
  const paths = [
    text(one(episode.data)?.master_voiceover_storage_path),
    text(one(episode.data)?.output_video_storage_path),
    text(one(episode.data)?.bgm_override_storage_path),
    ...rows(scenes.data).map((row) => text(row.visual_storage_path)),
    ...rows(jobs.data).map((row) => text(row.output_storage_path)),
  ].filter(Boolean);
  if (paths.length > 0) {
    await schemaAdmin().storage.from(BUCKET).remove(paths);
  }
  await media().from("episode_scenes").delete().eq("episode_id", input.episodeId);
  await media().from("render_jobs").delete().eq("episode_id", input.episodeId);
  await media().from("social_posts").delete().eq("episode_id", input.episodeId);
  const removed = await media().from("episodes").delete().eq("id", input.episodeId);
  if (removed.error) return { ok: false as const, error: fail(removed.error, "ลบตอนไม่สำเร็จ") };
  return { ok: true as const };
}

export async function saveMediaEpisodeDraftAction(input: {
  episodeId: string;
  episodeCode?: string;
  title: string;
  hookTitle: string;
  hookDurationSec: number;
  outroBadgeText: string;
  audioMode: MediaAudioMode;
  atempo: number;
  bgmVolume: number;
  trimSilence: boolean;
  trimInternalSilence: boolean;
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
  const current = await media().from("episodes").select("id,status,brand_code,episode_code").eq("id", input.episodeId).maybeSingle();
  if (current.error || !one(current.data)) return { ok: false as const, error: fail(current.error, "ไม่พบตอน") };
  const status = text(one(current.data)?.status);
  const brand = await loadBrand(text(one(current.data)?.brand_code));
  const flexible = FLEXIBLE.has(status);
  const spoken = countSpokenChars(input.scenes.flatMap((scene) => scene.captions));
  const nextCode = input.episodeCode?.trim() ?? "";
  const currentCode = text(one(current.data)?.episode_code);
  if (nextCode && nextCode !== currentCode) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(nextCode)) {
      return { ok: false as const, error: "รหัสตอนต้องเป็นภาษาอังกฤษ ตัวเลข จุด ขีด หรือขีดล่าง และยาว 2-64 ตัว" };
    }
    const clash = await media().from("episodes").select("id").eq("episode_code", nextCode).maybeSingle();
    if (clash.error) return { ok: false as const, error: fail(clash.error, "ตรวจรหัสตอนไม่สำเร็จ") };
    if (text(one(clash.data)?.id) && text(one(clash.data)?.id) !== input.episodeId) {
      return { ok: false as const, error: "รหัสตอนนี้ถูกใช้แล้ว" };
    }
  }
  const updated = await media().from("episodes").update({
    ...(nextCode && nextCode !== currentCode ? { episode_code: nextCode } : {}),
    title: input.title.trim(),
    hook_title: input.hookTitle.trim(),
    hook_duration_sec: input.hookDurationSec,
    outro_badge_text: input.outroBadgeText.trim(),
    audio_mode: input.audioMode,
    atempo: input.atempo,
    bgm_volume: input.bgmVolume,
    trim_silence: input.trimSilence,
    trim_internal_silence: input.trimInternalSilence,
    social_caption_draft: input.socialCaptionDraft,
    social_hashtags: input.socialHashtags,
    estimated_spoken_chars: spoken,
  }).eq("id", input.episodeId);
  if (updated.error) return { ok: false as const, error: fail(updated.error, "บันทึกตอนไม่สำเร็จ") };
  const durations = timeline(input.scenes.map((scene) => ({
    spoken: countSpokenChars(scene.captions),
    lock: scene.durationLockSec,
    weight: scene.weight,
  })), brand.calibratedCharsPerSec, input.audioMode);
  let cursor = 0;
  for (const [index, scene] of input.scenes.entries()) {
    const duration = Number((durations[index] ?? 1).toFixed(2));
    const start = Number(cursor.toFixed(2));
    const end = Number((cursor + duration).toFixed(2));
    cursor = end;
    const patch: Row = {
      visual_kind: scene.visualKind,
      motion_preset: scene.motionPreset ?? "static",
      short_clip_strategy: scene.shortClipStrategy,
      keep_clip_audio: scene.keepClipAudio,
      clip_audio_volume: scene.clipAudioVolume,
      duration_lock_sec: input.audioMode === "BGM_ONLY" ? scene.durationLockSec : null,
      weight: scene.weight,
      captions_json: scene.captions,
      script_notes: scene.scriptNotes,
      image_prompt_en: scene.imagePromptEn,
      veo_motion_prompt_en: scene.veoMotionPromptEn,
      visual_local_filename: scene.visualFileName || sceneFileName(index + 1, scene.visualKind),
    };
    if (flexible) {
      patch.aligned_start_sec = start;
      patch.aligned_end_sec = Math.max(end, start + 0.2);
    }
    const saved = await media().from("episode_scenes").update(patch).eq("id", scene.id);
    if (saved.error) return { ok: false as const, error: fail(saved.error, `บันทึกฉาก ${index + 1} ไม่สำเร็จ`) };
  }
  if (flexible) {
    await media().from("episodes").update({ target_duration_sec: Number(cursor.toFixed(2)) }).eq("id", input.episodeId);
  }
  const detail = await loadDetail(input.episodeId);
  const config = buildAutoEditorConfigJson(brand, detail, detail.scenes);
  await media().from("episodes").update({ config_snapshot_json: config }).eq("id", input.episodeId);
  return { ok: true as const, detail };
}

export async function attachEpisodeVoiceoverAction(input: { episodeId: string; storagePath: string; localFilename: string; durationSec?: number }) {
  await requireSuperAdmin();
  const episode = await media().from("episodes").select("id,status").eq("id", input.episodeId).maybeSingle();
  if (episode.error || !one(episode.data)) return { ok: false as const, error: fail(episode.error, "ไม่พบตอน") };
  const status = text(one(episode.data)?.status);
  const patch: Row = {
    master_voiceover_storage_path: input.storagePath,
    master_voiceover_local_name: input.localFilename,
  };
  if (input.durationSec && input.durationSec > 0) patch.voiceover_duration_sec = Number(input.durationSec.toFixed(2));
  if (status === "DRAFT_SCRIPT") patch.status = "VOICE_RECORDED";
  const saved = await media().from("episodes").update(patch).eq("id", input.episodeId);
  if (saved.error) return { ok: false as const, error: fail(saved.error, "ผูกไฟล์เสียงไม่สำเร็จ") };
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
  const scene = await media().from("episode_scenes").select("id,visual_kind,keep_clip_audio").eq("id", input.sceneId).eq("episode_id", input.episodeId).maybeSingle();
  if (scene.error || !one(scene.data)) return { ok: false as const, error: fail(scene.error, "ไม่พบฉาก") };
  const currentKind = visualKindOf(one(scene.data)?.visual_kind, input.localFilename);
  const kind = input.visualKind ?? (input.mimeType.startsWith("video/") ? (currentKind === "REAL_FOOTAGE" ? "REAL_FOOTAGE" : "VEO_VIDEO") : "IMAGE");
  const saved = await media().from("episode_scenes").update({
    visual_kind: kind,
    visual_storage_path: input.storagePath,
    visual_local_filename: input.localFilename,
    visual_mime_type: input.mimeType,
  }).eq("id", input.sceneId);
  if (saved.error) return { ok: false as const, error: fail(saved.error, "ผูกไฟล์ฉากไม่สำเร็จ") };
  const episode = await media().from("episodes").select("status").eq("id", input.episodeId).maybeSingle();
  const status = text(one(episode.data)?.status);
  if (status === "DRAFT_SCRIPT" || status === "VOICE_RECORDED") {
    const all = await media().from("episode_scenes").select("visual_storage_path,visual_local_filename").eq("episode_id", input.episodeId).limit(40);
    const ready = rows(all.data).length > 0 && rows(all.data).every((item) => Boolean(text(item.visual_storage_path)));
    if (ready) await media().from("episodes").update({ status: "ASSETS_READY" }).eq("id", input.episodeId);
  }
  return { ok: true as const, detail: await loadDetail(input.episodeId) };
}

export async function queueEpisodeRenderJobAction(input: { episodeId: string; useWhisper?: boolean }) {
  await requireSuperAdmin();
  const detail = await loadDetail(input.episodeId);
  const brand = await loadBrand(detail.brandCode);
  const config = buildAutoEditorConfigJson(brand, detail, detail.scenes);
  const listed = await media().from("render_jobs").select("job_no").order("queued_at", { ascending: false }).limit(40);
  if (listed.error) return { ok: false as const, error: fail(listed.error, "อ่านเลขงานไม่สำเร็จ") };
  const stamp = bangkokStamp();
  const head = `MRJ-${stamp}-`;
  const max = rows(listed.data).reduce((highest, row) => {
    const code = text(row.job_no);
    return code.startsWith(head) ? Math.max(highest, Number(code.slice(head.length)) || 0) : highest;
  }, 0);
  const jobNo = `${head}${String(max + 1).padStart(4, "0")}`;
  const useWhisper = input.useWhisper !== false;
  const inserted = await media().from("render_jobs").insert({
    job_no: jobNo,
    episode_id: input.episodeId,
    brand_code: detail.brandCode,
    job_status: "QUEUED",
    use_whisper: useWhisper,
    config_payload_json: config,
    queued_at: new Date().toISOString(),
  });
  if (inserted.error) return { ok: false as const, error: fail(inserted.error, "สร้างคิวเรนเดอร์ไม่สำเร็จ") };
  const marked = await media().from("episodes").update({
    status: "QUEUED_RENDER",
    config_snapshot_json: config,
  }).eq("id", input.episodeId);
  if (marked.error) return { ok: false as const, error: fail(marked.error, "อัปเดตสถานะคิวไม่สำเร็จ") };
  const loaded = await media().from("render_jobs").select(JOB_COLUMNS).eq("job_no", jobNo).maybeSingle();
  const configPath = `C:\\STV_MEDIA\\${detail.slug}\\projects\\${detail.episodeCode}\\config.json`;
  const powershell = `& "C:\\STV_ERP\\supthavee-erp\\tools\\media-worker\\.venv\\Scripts\\python.exe" "C:\\STV_ERP\\supthavee-erp\\tools\\media-worker\\auto_editor.py" "${configPath}"`;
  return {
    ok: true as const,
    job: loaded.error || !one(loaded.data) ? null : toJob(one(loaded.data)!),
    config,
    configText: JSON.stringify(config, null, 2),
    powershell,
    useWhisper,
    detail: await loadDetail(input.episodeId),
  };
}
