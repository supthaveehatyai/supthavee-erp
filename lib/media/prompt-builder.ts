import { CAMERA_SHOT_PRESETS } from "@/types/media-studio";
import type {
  MediaAutoEditorConfig,
  MediaBrandCode,
  MediaBrandKit,
  MediaCameraShotPreset,
  MediaEpisodeDetail,
  MediaEpisodeScene,
  MediaMasterAsset,
} from "@/types/media-studio";

export type BrandCreativeProfile = {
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
  hookDurationSec: number;
};

const SAFE_FRAME =
  "Vertical 9:16 portrait, 1080x1920. Keep the top 15% and the bottom 28% clear of faces, cups, and important objects so hook text and captions can sit there later. No letters, numbers, subtitles, captions, logos, or watermarks inside the image.";

export const BRAND_CREATIVE: Record<MediaBrandCode, BrandCreativeProfile> = {
  OWEN108: {
    calibratedCharsPerSec: 11.68,
    targetDurationMinSec: 60,
    targetDurationMaxSec: 65,
    targetCharsMin: 700,
    targetCharsMax: 760,
    defaultSceneCount: 7,
    visualStylePrompt: `${SAFE_FRAME} Warm stylized 3D storybook illustration inside a cozy wooden science study room with softly blurred bookshelves, warm desk lamp bokeh, soft matte clay-and-fabric tactile texture, low-stimulation regulated warm color palette, soft rounded forms, gentle light, no harsh contrast.`,
    characterTokensPrompt:
      "The host is Owen. Attach Owen-D.jpeg and lock his face and wardrobe: round tortoiseshell glasses, backwards cream-and-navy baseball cap, mustard-yellow t-shirt under an olive-green explorer utility vest with badges, and a compass lanyard. Do not redesign him.",
    negativePrompt: "subtitles, captions, letters, watermarks, extra fingers, distorted face, horizontal frame, crowded lower third, plain white background, isolated white studio backdrop, blank background, character turnaround sheet, multiple copies of the same character, split panel character sheet, English text labels, diagram text callouts, floating words, arrows with text",
    defaultBgmLocalName: "Under_the_Softened_Sky.mp3",
    fontName: "Leelawadee UI",
    fontSize: 58,
    bgmVolume: 0.1,
    hookDurationSec: 4.5,
  },
  SUPTHAVEE: {
    calibratedCharsPerSec: 12,
    targetDurationMinSec: 45,
    targetDurationMaxSec: 55,
    targetCharsMin: 540,
    targetCharsMax: 660,
    defaultSceneCount: 6,
    visualStylePrompt: `${SAFE_FRAME} Clean apparel catalog light, true fabric color, soft studio shadow, premium Hat Yai screen-print shop mood in blue and white.`,
    characterTokensPrompt:
      "Show the real garment or printed product. Attach the ERP product photo and keep the cut, color, and print placement identical.",
    negativePrompt: "subtitles, captions, invented logos, warped prints, extra limbs, horizontal frame, cluttered lower third, English text labels, diagram text callouts, floating words, arrows with text, plain white background, character turnaround sheet",
    defaultBgmLocalName: null,
    fontName: "Leelawadee UI",
    fontSize: 56,
    bgmVolume: 0.12,
    hookDurationSec: 3.5,
  },
  LUCKY_CUP: {
    calibratedCharsPerSec: 12,
    targetDurationMinSec: 20,
    targetDurationMaxSec: 30,
    targetCharsMin: 240,
    targetCharsMax: 360,
    defaultSceneCount: 5,
    visualStylePrompt: `${SAFE_FRAME} Bright cafe light, fresh fruit, condensation on a red cup, cheerful close-ups, Lucky Cup red as the accent.`,
    characterTokensPrompt:
      "Lock the drink to the real menu item. Attach the menu photo when one is provided. Keep the cup red and the garnish believable.",
    negativePrompt: "subtitles, captions, misspelled labels, melted fruit, extra hands, horizontal frame, dirty counter, English text labels, diagram text callouts, floating words, arrows with text, plain white background, character turnaround sheet",
    defaultBgmLocalName: null,
    fontName: "Leelawadee UI",
    fontSize: 56,
    bgmVolume: 0.14,
    hookDurationSec: 3,
  },
  CHATORN: {
    calibratedCharsPerSec: 12,
    targetDurationMinSec: 25,
    targetDurationMaxSec: 35,
    targetCharsMin: 300,
    targetCharsMax: 420,
    defaultSceneCount: 6,
    visualStylePrompt: `${SAFE_FRAME} Deep maroon and warm gold, Thai tea steam, evening shop light, calm and premium, Chatorn Tamot mood.`,
    characterTokensPrompt:
      "Lock the tea, cup, and garnish to the real menu photo when one is attached. Keep the maroon-and-gold brand feeling without painting text into the frame.",
    negativePrompt: "subtitles, captions, random English signs, spilled tea, extra hands, horizontal frame, harsh neon, English text labels, diagram text callouts, floating words, arrows with text, plain white background, character turnaround sheet",
    defaultBgmLocalName: null,
    fontName: "Leelawadee UI",
    fontSize: 56,
    bgmVolume: 0.12,
    hookDurationSec: 3.2,
  },
};

export function creativeProfile(code: MediaBrandCode): BrandCreativeProfile {
  return BRAND_CREATIVE[code];
}

export function splitCaptionCardsTwoLines(captions: string[]): string[] {
  const cards: string[] = [];
  for (const caption of captions) {
    const lines = caption.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
    if (lines.length === 0) continue;
    if (lines.length <= 2) {
      cards.push(lines.join("\n"));
      continue;
    }
    for (let index = 0; index < lines.length; index += 2) {
      cards.push(lines.slice(index, index + 2).join("\n"));
    }
  }
  return cards;
}

export function countSpokenChars(textOrCaptions: string | string[]): number {
  const text = Array.isArray(textOrCaptions) ? textOrCaptions.join("") : textOrCaptions;
  const spoken = text.replace(/\[([^\]]*)\]/g, "$1").replace(/ๆ/g, "");
  return spoken.toLowerCase().replace(/[^0-9a-z\u0e00-\u0e7f]/g, "").length;
}

export function estimateVoiceSeconds(chars: number, calibratedCharsPerSec: number): number {
  if (!Number.isFinite(chars) || chars <= 0) return 0;
  if (!Number.isFinite(calibratedCharsPerSec) || calibratedCharsPerSec <= 0) return 0;
  return chars / calibratedCharsPerSec;
}

const SHOT_AVOID = "English text labels, diagram text callouts, floating words, arrows with text, plain white background, character turnaround sheet";

export function readSceneShotPreset(scene: { scriptNotes?: string; imagePromptEn?: string }): MediaCameraShotPreset | "" {
  const tagged = /\[(MEDIUM_WAIST_UP|THREE_QUARTER_DESK|MACRO_TABLETOP_PROP|OVER_SHOULDER_DIAGRAM|OUTDOOR_EXPLORER_DECK|WIDE_ENVIRONMENT)\]/.exec(scene.scriptNotes || "");
  if (tagged) return tagged[1] as MediaCameraShotPreset;
  const prompt = scene.imagePromptEn || "";
  const matched = CAMERA_SHOT_PRESETS.find((preset) => prompt.includes(preset.id) || prompt.includes(preset.cameraEn));
  return matched?.id ?? "";
}

export function writeSceneShotPreset(scriptNotes: string, preset: MediaCameraShotPreset | ""): string {
  const zone = scriptNotes.replace(/^\s*\[[A-Z0-9_]+\]\s*·?\s*/, "").trim();
  if (!preset) return zone;
  return zone ? `[${preset}] · ${zone}` : `[${preset}]`;
}

function shotCameraLine(scene: { scriptNotes?: string; imagePromptEn?: string }): string {
  const preset = readSceneShotPreset(scene);
  const found = CAMERA_SHOT_PRESETS.find((item) => item.id === preset);
  return found ? `Camera Shot Framing [${found.id}]: ${found.cameraEn}` : "";
}

function owenFramingRule(brandCode: MediaBrandCode, scene: { scriptNotes?: string; imagePromptEn?: string }, hasMaster: boolean): string {
  if (brandCode !== "OWEN108" || !hasMaster) return "";
  if (readSceneShotPreset(scene) === "MACRO_TABLETOP_PROP") {
    return "REFERENCE LOCK RULE: Focus tightly on the 3D miniature model on the wooden workbench and ONLY P'Owen's hands, mustard-yellow t-shirt sleeves, and wristwatch. Do NOT draw P'Owen standing full-body in this scene. Use Owen-D.jpeg only for hand, sleeve, and wardrobe identity. DO NOT copy the plain white background or the 4-pose turnaround layout.";
  }
  return "POSE & FRAMING OVERRIDE: Use Owen-D.jpeg ONLY for facial identity, glasses, cap, and outfit details. DO NOT copy the static front-facing full-body head-to-toe standing pose from Owen-D.jpeg! Strictly obey the requested Camera Shot Framing, camera angle, body posture, and specific room zone/environment of this scene. Never repeat the exact same bookshelf-and-window corner across scenes. Render ONLY ONE single character. DO NOT copy the plain white background or the 4-pose turnaround layout from the reference sheet.";
}

export function buildSceneImagePrompt(
  brandKit: MediaBrandKit,
  scene: Pick<MediaEpisodeScene, "imagePromptEn" | "sceneNo"> & { scriptNotes?: string },
  masterAsset: Pick<MediaMasterAsset, "promptTokenSnippet" | "localFilename"> | null,
): string {
  const reference = masterAsset?.promptTokenSnippet
    || (masterAsset?.localFilename ? `Attach the reference file ${masterAsset.localFilename}.` : "");
  return [
    brandKit.visualStylePrompt,
    "",
    "Identity lock:",
    brandKit.characterTokensPrompt,
    reference,
    masterAsset && brandKit.brandCode !== "OWEN108" ? "REFERENCE LOCK RULE: Use the attached character sheet ONLY for the single host's face, glasses, cap, and outfit identity. Render ONLY ONE single character in this scene. DO NOT copy the plain white background or the 4-pose turnaround layout from the reference sheet. Always render a complete, rich 3D background environment matching the scene setting." : "",
    owenFramingRule(brandKit.brandCode, scene, Boolean(masterAsset)),
    shotCameraLine(scene),
    "",
    `Scene ${scene.sceneNo}:`,
    scene.imagePromptEn.trim(),
    "",
    `Avoid: ${brandKit.negativePrompt}, ${SHOT_AVOID}`,
  ].filter((line) => line !== "").join("\n");
}

export function buildSceneVeoPrompt(
  brandKit: MediaBrandKit,
  scene: Pick<MediaEpisodeScene, "veoMotionPromptEn" | "imagePromptEn" | "sceneNo"> & { scriptNotes?: string },
  masterAsset: Pick<MediaMasterAsset, "promptTokenSnippet" | "localFilename"> | null,
): string {
  const reference = masterAsset?.localFilename
    ? `Attach the still frame of scene ${scene.sceneNo}, or ${masterAsset.localFilename}, and lock the face, product, and colors so they stay identical for the whole clip.`
    : `Attach the still frame of scene ${scene.sceneNo} and lock the subject so it stays identical for the whole clip.`;
  return [
    "Generate one vertical 9:16 video, about 8 seconds, 1080x1920.",
    "No on-screen text, subtitles, or logos.",
    brandKit.characterTokensPrompt,
    reference,
    masterAsset?.promptTokenSnippet ?? "",
    owenFramingRule(brandKit.brandCode, scene, Boolean(masterAsset)),
    shotCameraLine(scene),
    `Scene ${scene.sceneNo} motion:`,
    (scene.veoMotionPromptEn || scene.imagePromptEn).trim(),
    "Camera and subject move gently. Keep the top 15% and bottom 28% reasonably clear.",
    `Avoid: ${brandKit.negativePrompt}, ${SHOT_AVOID}`,
  ].filter((line) => line !== "").join("\n");
}

export function buildAutoEditorConfigJson(
  brandKit: MediaBrandKit,
  episode: MediaEpisodeDetail,
  scenes: MediaEpisodeScene[],
): MediaAutoEditorConfig {
  const voiceName = episode.audioMode === "VOICEOVER"
    ? (episode.voiceoverLocalName || `${episode.episodeCode}_voice.webm`)
    : "";
  return {
    brand_code: episode.brandCode,
    episode_code: episode.episodeCode,
    title: episode.title,
    hook_title: episode.hookTitle,
    hook_duration_sec: episode.hookDurationSec,
    outro_badge_text: episode.outroBadgeText,
    audio_mode: episode.audioMode,
    master_voiceover_path: voiceName,
    trim_silence: episode.trimSilence,
    trim_internal_silence: episode.trimInternalSilence,
    silence_min_duration: 0.55,
    silence_threshold_db: -38,
    keep_pause_sec: 0.25,
    atempo: episode.atempo,
    bgm_path: brandKit.defaultBgmLocalName || "",
    bgm_volume: episode.bgmVolume,
    xfade_sec: 0.3,
    tail_hold_sec: 1.8,
    fps: 30,
    font_name: brandKit.fontName,
    font_size: brandKit.fontSize,
    margin_v: 300,
    highlight_color: brandKit.highlightHex,
    outline_color: brandKit.outlineHex,
    whisper_model: "small",
    scenes: scenes.map((scene) => {
      const row: MediaAutoEditorConfig["scenes"][number] = {
        visual_path: scene.visualFileName,
        motion: scene.visualKind === "IMAGE" ? scene.motionPreset : scene.motionPreset,
        fit_mode: scene.fitMode,
        keep_clip_audio: scene.keepClipAudio,
        clip_audio_volume: scene.clipAudioVolume,
        short_clip_strategy: scene.shortClipStrategy,
        weight: scene.weight,
        captions: scene.captions,
      };
      const locked = scene.durationLockSec != null && scene.durationLockSec > 0;
      if (locked || episode.audioMode === "BGM_ONLY") {
        row.duration_sec = locked ? scene.durationLockSec! : scene.durationSec;
      }
      return row;
    }),
  };
}
