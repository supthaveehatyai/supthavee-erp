export type MediaBrandCode = "OWEN108" | "SUPTHAVEE" | "LUCKY_CUP" | "CHATORN";

export type MediaAudioMode = "VOICEOVER" | "BGM_ONLY";

export type MediaVisualKind = "IMAGE" | "VEO_VIDEO" | "REAL_FOOTAGE";

export type MediaMotionPreset = "zoom_in" | "zoom_out" | "pan_up" | "pan_down" | "static";

export type MediaCameraShotPreset =
  | "MEDIUM_WAIST_UP"
  | "THREE_QUARTER_DESK"
  | "MACRO_TABLETOP_PROP"
  | "OVER_SHOULDER_DIAGRAM"
  | "OUTDOOR_EXPLORER_DECK"
  | "WIDE_ENVIRONMENT";

export const CAMERA_SHOT_PRESETS: Array<{ id: MediaCameraShotPreset; labelTh: string; cameraEn: string }> = [
  {
    id: "MEDIUM_WAIST_UP",
    labelTh: "ครึ่งตัวระดับเอว (เห็นหน้า+พร็อพชัด)",
    cameraEn: "Medium waist-up shot (framed from the waist up — DO NOT show legs, lower pants, or shoes; P'Owen and the prop fill the middle frame clearly).",
  },
  {
    id: "THREE_QUARTER_DESK",
    labelTh: "มุมเฉียง 35° หลังโต๊ะทดลอง",
    cameraEn: "Three-quarter 35-degree angle medium shot standing or leaning behind a warm wooden science workbench with subtle foreground depth (framed from hips up).",
  },
  {
    id: "MACRO_TABLETOP_PROP",
    labelTh: "ซูมโมเดลบนโต๊ะ (เห็นเฉพาะมือชี้/แว่นขยาย)",
    cameraEn: "Close-up tabletop macro shot focusing tightly on the 3D miniature science model/diorama resting on a wooden workbench, showing ONLY P'Owen's hands pointing or holding a magnifying glass (face out of frame for visual variety).",
  },
  {
    id: "OVER_SHOULDER_DIAGRAM",
    labelTh: "มองข้ามไหล่ไปที่กระดานแผนภาพ 3D",
    cameraEn: "Over-the-shoulder medium close-up angle looking past P'Owen toward a warm corkboard / wooden display board with 3D tactile clay diagrams.",
  },
  {
    id: "OUTDOOR_EXPLORER_DECK",
    labelTh: "มุมระเบียงไม้ / สวนธรรมชาติแสงอุ่น",
    cameraEn: "Medium shot on a cozy wooden explorer balcony deck or sunny garden patio with soft natural foliage bokeh.",
  },
  {
    id: "WIDE_ENVIRONMENT",
    labelTh: "มุมกว้างเห็นบรรยากาศห้อง (ใช้เฉพาะเปิด/ปิดตอน)",
    cameraEn: "Medium-wide environmental shot showing P'Owen in the room space with warm ambient depth.",
  },
];

export type MediaEpisodeStatus =
  | "DRAFT_SCRIPT"
  | "VOICE_RECORDED"
  | "ASSETS_READY"
  | "QUEUED_RENDER"
  | "RENDERING"
  | "PREVIEW_READY"
  | "APPROVED"
  | "PUBLISHED"
  | "ARCHIVED";

export type MediaAssetType =
  | "CHARACTER_SHEET"
  | "PRODUCT_REF"
  | "MENU_REF"
  | "STOREFRONT_REF"
  | "BGM_TRACK"
  | "LOGO_OVERLAY";

export type MediaJobStatus = "QUEUED" | "CLAIMED" | "RENDERING" | "COMPLETED" | "FAILED" | "CANCELLED";

export type MediaBrandKit = {
  brandCode: MediaBrandCode;
  slug: string;
  displayName: string;
  legalEntityCode: string | null;
  targetDurationMinSec: number;
  targetDurationMaxSec: number;
  defaultSceneCount: number;
  defaultVeoSceneCount: number;
  defaultAudioMode: MediaAudioMode;
  calibratedCharsPerSec: number;
  defaultAtempo: number;
  defaultBgmVolume: number;
  defaultBgmStoragePath: string | null;
  defaultBgmLocalName: string | null;
  defaultBgmSignedUrl: string | null;
  logoStoragePath: string | null;
  logoSignedUrl: string | null;
  highlightHex: string;
  outlineHex: string;
  bannerBgHex: string;
  bannerBorderHex: string;
  bannerTextHex: string;
  fontName: string;
  fontSize: number;
  outroBadgeDefault: string;
  visualStylePrompt: string;
  characterTokensPrompt: string;
  negativePrompt: string;
  scriptFormulaPrompt: string;
  localWorkspaceSubdir: string;
  isActive: boolean;
  sortOrder: number;
  targetCharsMin: number;
  targetCharsMax: number;
  bgmVolume: number;
};

export type MediaMasterAsset = {
  id: string;
  brandCode: MediaBrandCode;
  assetCode: string;
  assetType: MediaAssetType;
  title: string;
  description: string | null;
  promptTokenSnippet: string | null;
  storagePath: string | null;
  localFilename: string | null;
  erpSourceSchema: "public" | "fnb" | null;
  erpSourceTable: string | null;
  erpSourceId: string | null;
  isDefaultForBrand: boolean;
  signedUrl: string | null;
  isActive: boolean;
};

export type MediaEpisodeSummary = {
  id: string;
  brandCode: MediaBrandCode;
  branchCode: string | null;
  episodeCode: string;
  title: string;
  hookTitle: string;
  outroBadgeText: string;
  audioMode: MediaAudioMode;
  episodeStatus: MediaEpisodeStatus;
  outputDurationSec: number | null;
  estimatedSpokenChars: number;
  atempo: number;
  updatedAt: string;
};

export type MediaEpisodeScene = {
  id: string;
  episodeId: string;
  sceneNo: number;
  visualKind: MediaVisualKind;
  motionPreset: MediaMotionPreset | null;
  fitMode: "cover" | "contain";
  shortClipStrategy: "freeze_tail" | "slow_stretch";
  keepClipAudio: boolean;
  clipAudioVolume: number;
  durationLockSec: number | null;
  weight: number;
  captions: string[];
  scriptNotes: string;
  imagePromptEn: string;
  veoMotionPromptEn: string;
  masterAssetId: string | null;
  visualStoragePath: string | null;
  visualFileName: string;
  visualMime: string | null;
  visualSignedUrl: string | null;
  alignStartSec: number;
  alignEndSec: number;
  durationSec: number;
  estimatedSpokenChars: number;
};

export type MediaEpisodeDetail = MediaEpisodeSummary & {
  slug: string;
  topicPrompt: string;
  hookDurationSec: number;
  targetDurationSec: number | null;
  voiceoverStoragePath: string | null;
  voiceoverLocalName: string | null;
  voiceoverSignedUrl: string | null;
  voiceoverDurationSec: number | null;
  bgmOverrideStoragePath: string | null;
  bgmVolume: number;
  trimSilence: boolean;
  trimInternalSilence: boolean;
  outputVideoStoragePath: string | null;
  outputVideoLocalPath: string | null;
  exportSignedUrl: string | null;
  socialCaptionDraft: string;
  socialHashtags: string[];
  scenes: MediaEpisodeScene[];
};

export type MediaRenderJob = {
  id: string;
  episodeId: string;
  brandCode: string;
  jobCode: string;
  jobStatus: MediaJobStatus;
  workerHost: string | null;
  useWhisper: boolean;
  outputStoragePath: string | null;
  outputLocalPath: string | null;
  outputDurationSec: number | null;
  errorMessage: string | null;
  queuedAt: string;
  startedAt: string | null;
  completedAt: string | null;
};

export type ErpCatalogReferenceItem = {
  source: "PRODUCT_MODEL" | "FNB_MENU";
  id: string;
  code: string;
  name: string;
  subtitle: string | null;
  imageUrl: string | null;
};

export type MediaBranchOption = {
  branchCode: string;
  brandCode: string;
  branchNameTh: string;
  branchStatus: string;
  targetOpenDate: string | null;
};

export type MediaStudioWorkspace = {
  brands: MediaBrandKit[];
  activeBrandCode: MediaBrandCode;
  assets: MediaMasterAsset[];
  episodes: MediaEpisodeSummary[];
  jobs: MediaRenderJob[];
  branches: MediaBranchOption[];
};

export type MediaAutoEditorScene = {
  visual_path: string;
  motion: MediaMotionPreset | null;
  fit_mode: "cover" | "contain";
  keep_clip_audio: boolean;
  clip_audio_volume: number;
  short_clip_strategy: "freeze_tail" | "slow_stretch";
  duration_sec?: number;
  weight: number;
  captions: string[];
};

export type MediaAutoEditorConfig = {
  brand_code: MediaBrandCode;
  episode_code: string;
  title: string;
  hook_title: string;
  hook_duration_sec: number;
  outro_badge_text: string;
  audio_mode: MediaAudioMode;
  master_voiceover_path: string;
  trim_silence: boolean;
  trim_internal_silence: boolean;
  silence_min_duration: number;
  silence_threshold_db: number;
  keep_pause_sec: number;
  atempo: number;
  bgm_path: string;
  bgm_volume: number;
  xfade_sec: number;
  tail_hold_sec: number;
  fps: number;
  font_name: string;
  font_size: number;
  margin_v: number;
  highlight_color: string;
  outline_color: string;
  whisper_model: "small";
  scenes: MediaAutoEditorScene[];
};
