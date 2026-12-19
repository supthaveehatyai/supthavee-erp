export type MediaBrandCode = "OWEN108" | "SUPTHAVEE" | "LUCKY_CUP" | "CHATORN";

export type MediaAudioMode = "VOICEOVER" | "BGM_ONLY";

export type MediaVisualKind = "IMAGE" | "VEO_VIDEO" | "REAL_FOOTAGE";

export type MediaMotionPreset = "zoom_in" | "zoom_out" | "pan_up" | "pan_down" | "static";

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

export type MediaAssetRole = "CHARACTER_STILL" | "BGM" | "LOGO" | "FONT" | "OTHER";

export type MediaBrandKit = {
  id: string;
  brandCode: MediaBrandCode;
  slug: string;
  displayName: string;
  legacyAlias: string | null;
  highlightHex: string;
  bannerBgHex: string;
  bannerBorderHex: string;
  bannerTextHex: string;
  outlineHex: string;
  defaultAtempo: number;
  tailHoldSec: number;
  isActive: boolean;
  calibratedCharsPerSec: number;
  targetDurationMinSec: number;
  targetDurationMaxSec: number;
  targetCharsMin: number;
  targetCharsMax: number;
  defaultSceneCount: number;
  visualStylePrompt: string;
  characterTokensPrompt: string;
  negativePrompt: string;
  defaultBgmLocalName: string | null;
  fontName: string;
  fontSize: number;
  bgmVolume: number;
};

export type MediaMasterAsset = {
  id: string;
  brandKitId: string;
  assetCode: string;
  assetRole: MediaAssetRole;
  displayName: string;
  fileName: string;
  mimeType: string | null;
  storagePath: string | null;
  localPath: string | null;
  promptTokenSnippet: string | null;
  signedUrl: string | null;
  isActive: boolean;
};

export type MediaEpisodeSummary = {
  id: string;
  brandKitId: string;
  episodeCode: string;
  title: string;
  hookTitle: string;
  outroBadgeText: string;
  audioMode: MediaAudioMode;
  episodeStatus: MediaEpisodeStatus;
  outputDurationSec: number | null;
  calibratedCharsPerSec: number;
  atempo: number;
  updatedAt: string;
};

export type MediaEpisodeScene = {
  id: string;
  episodeId: string;
  sceneNo: number;
  visualFileName: string;
  visualKind: MediaVisualKind;
  motionPreset: MediaMotionPreset | null;
  fitMode: "cover" | "contain";
  shortClipStrategy: "freeze_tail" | "slow_stretch";
  keepClipAudio: boolean;
  clipAudioVolume: number;
  weight: number;
  captions: string[];
  scriptNotes: string;
  imagePromptEn: string;
  veoMotionPromptEn: string;
  durationLockSec: number | null;
  durationSec: number;
  alignStartSec: number;
  alignEndSec: number;
  visualStoragePath: string | null;
  visualMime: string | null;
  visualSignedUrl: string | null;
  estimatedSpokenChars: number;
};

export type MediaEpisodeDetail = MediaEpisodeSummary & {
  brandCode: MediaBrandCode;
  slug: string;
  fps: number;
  width: number;
  height: number;
  xfadeSec: number;
  tailHoldSec: number;
  pipelineRevision: string;
  exportStoragePath: string | null;
  exportLocalPath: string | null;
  exportSignedUrl: string | null;
  voiceoverStoragePath: string | null;
  voiceoverLocalName: string | null;
  voiceoverSignedUrl: string | null;
  voiceoverDurationSec: number | null;
  bgmVolume: number;
  socialCaptionDraft: string;
  socialHashtags: string[];
  estimatedSpokenChars: number;
  scenes: MediaEpisodeScene[];
};

export type MediaRenderJob = {
  id: string;
  episodeId: string;
  jobCode: string;
  jobStatus: "QUEUED" | "RUNNING" | "PREVIEW_READY" | "APPROVED" | "FAILED" | "CANCELLED";
  pipelineRevision: string;
  outputStoragePath: string | null;
  outputLocalPath: string | null;
  outputDurationSec: number | null;
  errorMessage: string | null;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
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
