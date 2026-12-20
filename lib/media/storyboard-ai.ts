import "server-only";

import { generateWithGeminiFallback, resolveGeminiApiKey } from "@/lib/ai/gemini-client";
import { splitCaptionCardsTwoLines } from "@/lib/media/prompt-builder";
import type {
  ErpCatalogReferenceItem,
  MediaAudioMode,
  MediaBrandKit,
  MediaMotionPreset,
  MediaVisualKind,
} from "@/types/media-studio";

export type StoryboardSceneDraft = {
  sceneNo: number;
  visualKind: MediaVisualKind;
  motionPreset: MediaMotionPreset;
  weight: number;
  durationLockSec: number | null;
  captions: string[];
  scriptNotes: string;
  imagePromptEn: string;
  veoMotionPromptEn: string;
};

export type StoryboardDraft = {
  episodeSlugEn: string;
  title: string;
  hookTitle: string;
  socialCaptionDraft: string;
  socialHashtags: string[];
  scenes: StoryboardSceneDraft[];
};

const MOTIONS = new Set<MediaMotionPreset>(["zoom_in", "zoom_out", "pan_up", "pan_down", "static"]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function extractJson(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced?.[1] ?? raw).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("AI ไม่ได้ส่ง JSON ของบทกลับมา");
  return JSON.parse(body.slice(start, end + 1));
}

function slug(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9]+/g, "");
  return (cleaned || "Episode").slice(0, 24);
}

function motionOf(value: unknown, fallback: MediaMotionPreset): MediaMotionPreset {
  const raw = text(value) as MediaMotionPreset;
  return MOTIONS.has(raw) ? raw : fallback;
}

function captionsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const cards = value.map((item) => text(item)).filter(Boolean);
  return splitCaptionCardsTwoLines(cards).slice(0, 4);
}

export async function generateMediaStoryboard(input: {
  brandKit: MediaBrandKit;
  topicPrompt: string;
  catalogItems: ErpCatalogReferenceItem[];
  audioMode: MediaAudioMode;
  sceneCount: number;
  branchLabel: string | null;
}): Promise<StoryboardDraft> {
  const apiKey = resolveGeminiApiKey();
  const catalog = input.catalogItems.slice(0, 8).map((item) => `${item.code} ${item.name}${item.subtitle ? ` (${item.subtitle})` : ""}`).join("\n") || "ไม่มีสินค้าหรือเมนูแนบ";
  const veoNote = input.brandKit.brandCode === "OWEN108"
    ? "ฉากที่ 1 เป็น VEO_VIDEO ฮุกเปิด และเลือกอีก 1 ฉากช่วงกลไกกลางเรื่องเป็น VEO_VIDEO ที่เหลือเป็น IMAGE"
    : "ฉากที่ 1 เป็น VEO_VIDEO ฮุกเปิด ที่เหลือเป็น IMAGE เว้นแต่โจทย์ต้องโชว์มือชงหรือโรงงานจริง ค่อยใช้ VEO_VIDEO ไม่เกิน 2 ฉาก";
  const lockNote = input.audioMode === "BGM_ONLY"
    ? "duration_lock_sec ต้องเป็นตัวเลขมากกว่า 0 ทุกฉาก และผลรวมอยู่ในกรอบเวลาเป้าหมาย"
    : "duration_lock_sec เป็น null ทุกฉาก เพราะเวลาจะมาจากเสียงพากย์";
  const perSceneMin = Math.max(30, Math.round(input.brandKit.targetCharsMin / Math.max(1, input.sceneCount)));
  const perSceneMax = Math.max(perSceneMin + 8, Math.round(input.brandKit.targetCharsMax / Math.max(1, input.sceneCount)));
  const prompt = [
    "คุณเป็นผู้กำกับคลิปสั้นแนวตั้ง 9:16 ของแบรนด์ในเครือทรัพย์ทวี",
    "ตอบเป็น JSON วัตถุเดียวเท่านั้น ห้ามมีคำอธิบายนอก JSON และห้ามห่อ markdown ถ้าไม่จำเป็น",
    `แบรนด์: ${input.brandKit.displayName} (${input.brandKit.brandCode})`,
    `โหมดเสียง: ${input.audioMode}`,
    `จำนวนฉาก: ${input.sceneCount}`,
    `จำนวนฉาก VEO_VIDEO: ${input.brandKit.defaultVeoSceneCount} ฉาก โดยฉากที่ 1 เป็นฮุกเปิดเสมอ`,
    `ตัวอักษรพูดทั้งตอนต้องอยู่ระหว่าง ${input.brandKit.targetCharsMin} ถึง ${input.brandKit.targetCharsMax} ตัว (นับเฉพาะตัวอักษรที่เปล่งเสียง ไม่นับช่องว่าง วรรคตอน และไม้ยมก)`,
    input.brandKit.scriptFormulaPrompt ? `สูตรบท: ${input.brandKit.scriptFormulaPrompt}` : "",
    input.audioMode === "VOICEOVER"
      ? `ในโหมด VOICEOVER แต่ละฉากต้องมีตัวอักษรพูดประมาณ ${perSceneMin}-${perSceneMax} ตัวอักษร รวมทุกฉาก ${input.brandKit.targetCharsMin}-${input.brandKit.targetCharsMax} ตัวอักษรพูด ห้ามเขียนสั้นต่ำกว่าเกณฑ์`
      : "",
    `ป้ายสาขา: ${input.branchLabel || "ไม่ระบุ"}`,
    `โจทย์: ${input.topicPrompt}`,
    "สินค้าหรือเมนูอ้างอิง:",
    catalog,
    "สไตล์ภาพ:",
    input.brandKit.visualStylePrompt,
    input.brandKit.characterTokensPrompt,
    veoNote,
    lockNote,
    "hook_title เป็นภาษาไทย 1-2 บรรทัด คั่นด้วย \\n บรรทัดละไม่เกิน 18 ตัวอักษรฐาน และห้ามตัดกลางพยางค์",
    "captions ของแต่ละฉากเป็นอาเรย์การ์ดซับภาษาไทย ใส่ [คีย์เวิร์ด] ครอบคำสำคัญรวม 1-2 จุดต่อฉาก",
    "การ์ดซับแต่ละใบใน captions ห้ามเกิน 2 บรรทัด ใส่ \\n ได้ไม่เกิน 1 ครั้งต่อการ์ด บรรทัดละไม่เกิน 26 ตัวอักษรฐาน หากบทพูดในฉากยาวประมาณ 100 ตัวอักษร ให้แบ่งเป็น 2 ถึง 3 การ์ด การ์ดละ 2 บรรทัด",
    "image_prompt_en เป็นภาษาอังกฤษ บรรยายฉาก แสง มุมกล้อง และท่าทางแบบละเอียด",
    "ต้องมีคีย์ episode_setting_en เป็นภาษาอังกฤษ 1 ประโยค บอกสถานที่และบรรยากาศแสงหลักของทั้งตอน เช่น inside P'Owen's cozy wooden science explorer study room with warm bookshelves, wooden table, and soft golden lamp bokeh",
    "image_prompt_en ของทุกฉากตั้งแต่ฉาก 1 ถึงฉากสุดท้าย ต้องระบุฉากหลังและโทนแสงในสถานที่เดียวกันกับ episode_setting_en ห้ามสั่งวาดพื้นหลังสีขาวโล่ง isolated white background เพื่อให้ภาพนิ่งและคลิป Veo อยู่ในห้องเดียวกันตลอดทั้งเรื่อง",
    "veo_motion_prompt_en มีเฉพาะฉาก VEO_VIDEO เป็นภาษาอังกฤษ บรรยายการเคลื่อนไหวกล้องและตัวแบบอย่างนุ่มนวลประมาณ 8 วินาที ฉาก IMAGE ให้เป็นสตริงว่าง",
    "social_hashtags เป็นอาเรย์ 4-6 แท็ก ขึ้นต้นด้วย #",
    "คีย์ที่ต้องมี: episode_slug_en, episode_setting_en, title, hook_title, social_caption_draft, social_hashtags, scenes",
    "แต่ละฉากมี: scene_no, visual_kind, motion_preset, weight, duration_lock_sec, captions, script_notes, image_prompt_en, veo_motion_prompt_en",
    "episode_slug_en เป็นภาษาอังกฤษ ASCII สั้นๆ เช่น IceFloats หรือ FreshFruitTea",
    "visual_kind เป็น IMAGE หรือ VEO_VIDEO เท่านั้น",
    "motion_preset เป็น zoom_in, zoom_out, pan_up, pan_down หรือ static",
  ].join("\n");

  const result = await generateWithGeminiFallback({
    apiKey,
    parts: [{ text: prompt }],
    fastOcr: false,
    timeoutMs: 45_000,
  });
  const parsed = asRecord(extractJson(result.text));
  if (!parsed) throw new Error("โครงสร้างบทจาก AI ไม่ใช่ JSON object");
  const scenesRaw = Array.isArray(parsed.scenes) ? parsed.scenes : [];
  const episodeSetting = text(parsed.episode_setting_en);
  const scenes = scenesRaw.map((item, index) => {
    const row = asRecord(item) ?? {};
    const visualKind: MediaVisualKind = text(row.visual_kind) === "VEO_VIDEO" ? "VEO_VIDEO" : "IMAGE";
    const lock = Number(row.duration_lock_sec);
    const imagePrompt = text(row.image_prompt_en);
    const hasSetting = episodeSetting.length > 0 && imagePrompt.toLowerCase().includes(episodeSetting.toLowerCase());
    return {
      sceneNo: index + 1,
      visualKind,
      motionPreset: motionOf(row.motion_preset, visualKind === "IMAGE" ? "zoom_in" : "static"),
      weight: Number.isFinite(Number(row.weight)) && Number(row.weight) > 0 ? Number(row.weight) : 1,
      durationLockSec: input.audioMode === "BGM_ONLY" && Number.isFinite(lock) && lock > 0 ? lock : null,
      captions: captionsOf(row.captions),
      scriptNotes: text(row.script_notes),
      imagePromptEn: episodeSetting && imagePrompt && !hasSetting ? `${imagePrompt} ${episodeSetting}` : imagePrompt || episodeSetting,
      veoMotionPromptEn: visualKind === "VEO_VIDEO" ? text(row.veo_motion_prompt_en) : "",
    } satisfies StoryboardSceneDraft;
  }).filter((scene) => scene.captions.length > 0 || scene.imagePromptEn);

  if (scenes.length === 0) throw new Error("AI ไม่ได้ส่งฉากที่ใช้งานได้");
  const hashtags = Array.isArray(parsed.social_hashtags)
    ? parsed.social_hashtags.map((tag) => text(tag)).filter((tag) => tag.startsWith("#")).slice(0, 6)
    : [];
  return {
    episodeSlugEn: slug(text(parsed.episode_slug_en)),
    title: text(parsed.title) || input.topicPrompt.slice(0, 80),
    hookTitle: text(parsed.hook_title) || text(parsed.title).slice(0, 18),
    socialCaptionDraft: text(parsed.social_caption_draft),
    socialHashtags: hashtags,
    scenes: scenes.map((scene, index) => ({ ...scene, sceneNo: index + 1 })),
  };
}

export async function adjustMediaStoryboardLength(input: {
  brandKit: MediaBrandKit;
  title: string;
  hookTitle: string;
  scenes: Array<{ sceneNo: number; visualKind: MediaVisualKind; captions: string[]; scriptNotes: string }>;
}): Promise<Array<{ sceneNo: number; captions: string[] }>> {
  const apiKey = resolveGeminiApiKey();
  const spoken = input.scenes.map((scene) => `ฉาก ${scene.sceneNo} (${scene.visualKind})\n${scene.captions.join("\n")}\nหมายเหตุ: ${scene.scriptNotes}`).join("\n\n");
  const prompt = [
    "ปรับความยาวบทพากย์ของคลิปสั้น โดยรักษาโครงฉาก ความหมายของภาพ และคำใน [คีย์เวิร์ด] เดิมไว้",
    "ตอบเป็น JSON วัตถุเดียวเท่านั้น มีคีย์ scenes เป็นอาเรย์ของ { scene_no, captions }",
    `ชื่อตอน: ${input.title}`,
    `Hook: ${input.hookTitle}`,
    `ผลรวมตัวอักษรพูดทั้งตอนต้องอยู่ระหว่าง ${input.brandKit.targetCharsMin} ถึง ${input.brandKit.targetCharsMax}`,
    "ถ้าตอนนี้สั้นกว่าเกณฑ์ ให้ขยายรายละเอียดการเปรียบเทียบ ถ้ายาวเกิน ให้กระชับคำพูด",
    "แต่ละการ์ดใน captions ห้ามเกิน 2 บรรทัด ใส่ \\n ได้ไม่เกิน 1 ครั้งต่อการ์ด และแต่ละฉากมีได้ไม่เกิน 4 การ์ด",
    input.brandKit.scriptFormulaPrompt ? `สูตรบท: ${input.brandKit.scriptFormulaPrompt}` : "",
    "บทปัจจุบัน:",
    spoken,
  ].filter(Boolean).join("\n");
  const result = await generateWithGeminiFallback({
    apiKey,
    parts: [{ text: prompt }],
    fastOcr: false,
    timeoutMs: 45_000,
  });
  const parsed = asRecord(extractJson(result.text));
  const scenesRaw = Array.isArray(parsed?.scenes) ? parsed.scenes : [];
  const adjusted = scenesRaw.map((item) => {
    const row = asRecord(item) ?? {};
    return {
      sceneNo: Math.trunc(Number(row.scene_no) || 0),
      captions: captionsOf(row.captions),
    };
  }).filter((scene) => scene.sceneNo > 0 && scene.captions.length > 0);
  if (adjusted.length === 0) throw new Error("AI ไม่ได้ส่งบทที่ปรับความยาวกลับมา");
  return adjusted;
}
