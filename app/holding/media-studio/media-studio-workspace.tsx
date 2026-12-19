"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  attachEpisodeVoiceoverAction,
  attachSceneVisualAssetAction,
  generateNewEpisodeWithAiAction,
  getMediaEpisodeDetailAction,
  getMediaStudioWorkspaceAction,
  queueEpisodeRenderJobAction,
  registerMasterAssetUploadAction,
  saveMediaEpisodeDraftAction,
  searchErpCatalogForMediaAction,
  updateMediaBrandKitAction,
} from "@/lib/actions/media-studio";
import {
  buildAutoEditorConfigJson,
  buildSceneImagePrompt,
  buildSceneVeoPrompt,
  countSpokenChars,
  estimateVoiceSeconds,
} from "@/lib/media/prompt-builder";
import type {
  ErpCatalogReferenceItem,
  MediaAudioMode,
  MediaBrandCode,
  MediaBrandKit,
  MediaEpisodeDetail,
  MediaEpisodeScene,
  MediaEpisodeStatus,
  MediaMasterAsset,
  MediaMotionPreset,
  MediaStudioWorkspace,
  MediaVisualKind,
} from "@/types/media-studio";

const CHIPS: Record<MediaBrandCode, { label: string; bg: string; fg: string }> = {
  OWEN108: { label: "Owen108", bg: "#E6B655", fg: "#1E293B" },
  SUPTHAVEE: { label: "ทรัพย์ทวี หาดใหญ่", bg: "#1D4ED8", fg: "#F8FAFC" },
  LUCKY_CUP: { label: "Lucky Cup", bg: "#DC2626", fg: "#FFFFFF" },
  CHATORN: { label: "ชาทรตะโหมด", bg: "#6B0F1A", fg: "#FDE047" },
};

const STATUS_LABEL: Record<MediaEpisodeStatus, string> = {
  DRAFT_SCRIPT: "ร่างบท",
  VOICE_RECORDED: "เสียงพร้อม",
  ASSETS_READY: "ฟุตเทจครบ",
  QUEUED_RENDER: "เข้าคิว",
  RENDERING: "กำลังเรนเดอร์",
  PREVIEW_READY: "พรีวิวพร้อม",
  APPROVED: "อนุมัติแล้ว",
  PUBLISHED: "เผยแพร่แล้ว",
  ARCHIVED: "เก็บถาวร",
};

const MOTIONS: MediaMotionPreset[] = ["zoom_in", "zoom_out", "pan_up", "pan_down", "static"];

type TabId = "story" | "voice" | "visual" | "export";

function HighlightedCaption({ text, color }: { text: string; color: string }) {
  const parts = text.split(/(\[[^\]]+\])/g);
  return (
    <p className="whitespace-pre-wrap leading-relaxed">
      {parts.map((part, index) => (
        part.startsWith("[") && part.endsWith("]")
          ? <span key={index} style={{ color }} className="font-semibold">{part.slice(1, -1)}</span>
          : <span key={index}>{part}</span>
      ))}
    </p>
  );
}

async function copyText(value: string) {
  await navigator.clipboard.writeText(value);
}

async function uploadDirect(file: File, meta: {
  brandSlug: string;
  episodeCode: string;
  kind: "voiceover" | "scene_visual" | "master_asset";
  sceneNo?: number;
}) {
  const response = await fetch("/api/holding/media-studio/upload-url", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...meta,
      originalFilename: file.name,
      contentType: file.type || "application/octet-stream",
    }),
  });
  const payload = await response.json() as { error?: string; signedUrl?: string; storagePath?: string; suggestedLocalName?: string };
  if (!response.ok || !payload.signedUrl || !payload.storagePath || !payload.suggestedLocalName) {
    throw new Error(payload.error || "ขอลิงก์อัปโหลดไม่สำเร็จ");
  }
  const form = new FormData();
  form.append("cacheControl", "3600");
  form.append("", file);
  const uploaded = await fetch(payload.signedUrl, { method: "PUT", headers: { "x-upsert": "true" }, body: form });
  if (!uploaded.ok) throw new Error("อัปโหลดขึ้นคลัง media_studio ไม่สำเร็จ");
  return { storagePath: payload.storagePath, suggestedLocalName: payload.suggestedLocalName };
}

function thaiOpenDate(value: string | null): string {
  if (!value) return "";
  const date = new Date(`${value.slice(0, 10)}T00:00:00+07:00`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("th-TH-u-ca-buddhist", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "2-digit" }).format(date);
}

export function MediaStudioWorkspaceView({ initial }: { initial: MediaStudioWorkspace }) {
  const [workspace, setWorkspace] = useState(initial);
  const [detail, setDetail] = useState<MediaEpisodeDetail | null>(null);
  const [tab, setTab] = useState<TabId>("story");
  const [listOpen, setListOpen] = useState(true);
  const [kitOpen, setKitOpen] = useState(false);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [topic, setTopic] = useState("");
  const [audioMode, setAudioMode] = useState<MediaAudioMode>("VOICEOVER");
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogHits, setCatalogHits] = useState<ErpCatalogReferenceItem[]>([]);
  const [pickedCatalog, setPickedCatalog] = useState<ErpCatalogReferenceItem[]>([]);
  const [branchCode, setBranchCode] = useState("");
  const [powershell, setPowershell] = useState("");
  const brand = workspace.brands.find((item) => item.brandCode === workspace.activeBrandCode) ?? workspace.brands[0];

  useEffect(() => {
    const block = (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);

  useEffect(() => {
    const first = workspace.episodes[0];
    if (!first || detail?.brandCode === workspace.activeBrandCode) return;
    void openEpisode(first.id);
    // เปิดตอนล่าสุดของแบรนด์ที่เลือกครั้งแรก รวมตอนที่ seed ไว้
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace.activeBrandCode]);

  const spoken = countSpokenChars(detail?.scenes.flatMap((scene) => scene.captions) ?? []);
  const seconds = estimateVoiceSeconds(spoken, brand?.calibratedCharsPerSec ?? 11.68);
  const characterAsset = workspace.assets.find((asset) => asset.assetType === "CHARACTER_SHEET" && asset.isDefaultForBrand)
    ?? workspace.assets.find((asset) => asset.assetType === "CHARACTER_SHEET")
    ?? workspace.assets[0]
    ?? null;
  const branches = workspace.branches.filter((item) => brand && (brand.brandCode === "LUCKY_CUP" || brand.brandCode === "CHATORN") ? item.brandCode === brand.brandCode : false);
  const selectedBranch = branches.find((item) => item.branchCode === branchCode) ?? null;

  async function openEpisode(episodeId: string) {
    setBusy("กำลังเปิดตอน");
    setError("");
    const loaded = await getMediaEpisodeDetailAction(episodeId);
    setBusy("");
    if (!loaded.ok) {
      setError(loaded.error);
      return;
    }
    setDetail(loaded.detail);
    setAudioMode(loaded.detail.audioMode);
    setPowershell("");
  }

  async function switchBrand(code: MediaBrandCode) {
    setBusy("กำลังสลับแบรนด์");
    setError("");
    setDetail(null);
    const next = await getMediaStudioWorkspaceAction(code);
    setWorkspace(next);
    setPickedCatalog([]);
    setCatalogHits([]);
    setBusy("");
  }

  function patchDetail(patch: Partial<MediaEpisodeDetail>) {
    setDetail((current) => current ? { ...current, ...patch } : current);
  }

  function patchScene(sceneId: string, patch: Partial<MediaEpisodeScene>) {
    setDetail((current) => {
      if (!current) return current;
      const scenes = current.scenes.map((scene) => scene.id === sceneId ? { ...scene, ...patch } : scene);
      return { ...current, scenes, estimatedSpokenChars: countSpokenChars(scenes.flatMap((scene) => scene.captions)) };
    });
  }

  async function createEpisode() {
    if (!brand) return;
    setBusy("กำลังให้ AI ร่างบท");
    setError("");
    const branchLabel = selectedBranch
      ? `${CHIPS[brand.brandCode].label} สาขา${selectedBranch.branchNameTh}${selectedBranch.targetOpenDate ? ` เปิด ${thaiOpenDate(selectedBranch.targetOpenDate)}` : ""}`
      : null;
    const created = await generateNewEpisodeWithAiAction({
      brandCode: brand.brandCode,
      topicPrompt: topic,
      audioMode,
      catalogItems: pickedCatalog,
      branchCode: branchCode || null,
      branchLabel,
      outroBadgeText: branchLabel,
    });
    setBusy("");
    if (!created.ok) {
      setError(created.error);
      return;
    }
    setDetail(created.detail);
    setWorkspace((current) => ({
      ...current,
      episodes: [{
        id: created.detail.id,
        brandCode: created.detail.brandCode,
        branchCode: created.detail.branchCode,
        episodeCode: created.detail.episodeCode,
        title: created.detail.title,
        hookTitle: created.detail.hookTitle,
        outroBadgeText: created.detail.outroBadgeText,
        audioMode: created.detail.audioMode,
        episodeStatus: created.detail.episodeStatus,
        outputDurationSec: created.detail.outputDurationSec,
        estimatedSpokenChars: created.detail.estimatedSpokenChars,
        atempo: created.detail.atempo,
        updatedAt: created.detail.updatedAt,
      }, ...current.episodes.filter((item) => item.id !== created.detail.id)],
    }));
    setNotice(`สร้างตอน ${created.detail.episodeCode} แล้ว`);
    setTab("story");
  }

  async function saveDraft() {
    if (!detail) return;
    setBusy("กำลังบันทึกบท");
    setError("");
    const saved = await saveMediaEpisodeDraftAction({
      episodeId: detail.id,
      title: detail.title,
      hookTitle: detail.hookTitle,
      hookDurationSec: detail.hookDurationSec,
      outroBadgeText: detail.outroBadgeText,
      audioMode: detail.audioMode,
      atempo: detail.atempo,
      bgmVolume: detail.bgmVolume,
      trimSilence: detail.trimSilence,
      trimInternalSilence: detail.trimInternalSilence,
      socialCaptionDraft: detail.socialCaptionDraft,
      socialHashtags: detail.socialHashtags,
      scenes: detail.scenes.map((scene) => ({
        id: scene.id,
        captions: scene.captions,
        visualKind: scene.visualKind,
        motionPreset: scene.motionPreset,
        keepClipAudio: scene.keepClipAudio,
        clipAudioVolume: scene.clipAudioVolume,
        shortClipStrategy: scene.shortClipStrategy,
        durationLockSec: scene.durationLockSec,
        weight: scene.weight,
        imagePromptEn: scene.imagePromptEn,
        veoMotionPromptEn: scene.veoMotionPromptEn,
        scriptNotes: scene.scriptNotes,
        visualFileName: scene.visualFileName,
      })),
    });
    setBusy("");
    if (!saved.ok) {
      setError(saved.error);
      return;
    }
    setDetail(saved.detail);
    setNotice("บันทึกฉบับร่างแล้ว");
  }

  async function searchCatalog() {
    if (!brand) return;
    setBusy("กำลังค้นจาก ERP");
    const found = await searchErpCatalogForMediaAction({ brandCode: brand.brandCode, query: catalogQuery });
    setBusy("");
    if (!found.ok) {
      setError(found.error);
      return;
    }
    setCatalogHits(found.items);
  }

  if (!brand) return <p className="text-sm text-slate-600">ยังไม่มีโปรไฟล์แบรนด์</p>;

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-slate-950 text-slate-100">
      <div className="border-b border-slate-800 px-4 py-4">
        <p className="text-xs font-semibold tracking-wide text-slate-400">MEDIA STUDIO</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {workspace.brands.map((item) => {
            const chip = CHIPS[item.brandCode];
            const active = item.brandCode === brand.brandCode;
            return (
              <button
                key={item.brandCode}
                type="button"
                onClick={() => void switchBrand(item.brandCode)}
                className="rounded-full px-4 py-2 text-sm font-semibold"
                style={{ background: chip.bg, color: chip.fg, outline: active ? "2px solid white" : "none" }}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      </div>
      {(error || notice || busy) && (
        <div className="px-4 pt-3 text-sm">
          {busy && <p className="text-slate-300">{busy}</p>}
          {notice && <p className="text-emerald-300">{notice}</p>}
          {error && <p className="text-rose-300">{error}</p>}
        </div>
      )}
      <div className="grid gap-4 p-4 lg:grid-cols-[280px_minmax(0,1fr)]">
        {listOpen && (
          <aside className="rounded-2xl border border-slate-800 bg-slate-900 p-3">
            <div className="flex gap-2">
              <button type="button" onClick={() => { setDetail(null); setTab("story"); }} className="flex-1 rounded-lg bg-white px-3 py-2 text-sm font-semibold text-slate-900">+ สร้างตอนใหม่ด้วย AI</button>
            </div>
            <button type="button" onClick={() => setKitOpen(true)} className="mt-2 w-full rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200">Brand Kit & Master Assets</button>
            <div className="mt-3 space-y-2">
              {workspace.episodes.map((episode) => (
                <button key={episode.id} type="button" onClick={() => void openEpisode(episode.id)} className={`w-full rounded-xl border px-3 py-2 text-left ${detail?.id === episode.id ? "border-white bg-slate-800" : "border-slate-800"}`}>
                  <p className="text-xs text-slate-400">{episode.episodeCode}</p>
                  <p className="text-sm font-medium">{episode.title}</p>
                  <p className="text-xs text-slate-400">{STATUS_LABEL[episode.episodeStatus]}</p>
                </button>
              ))}
              {workspace.episodes.length === 0 && <p className="text-sm text-slate-400">ยังไม่มีตอนในแบรนด์นี้</p>}
            </div>
          </aside>
        )}
        <section className="min-w-0">
          <div className="mb-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => setListOpen((open) => !open)} className="rounded-lg border border-slate-700 px-3 py-2 text-sm">{listOpen ? "พับรายการตอน" : "เปิดรายการตอน"}</button>
            {([
              ["story", "1. โจทย์ & บท"],
              ["voice", "2. จอพากย์"],
              ["visual", "3. ภาพและ Veo"],
              ["export", "4. เรนเดอร์"],
            ] as const).map(([id, label]) => (
              <button key={id} type="button" onClick={() => setTab(id)} className={`rounded-lg px-3 py-2 text-sm ${tab === id ? "bg-white text-slate-900" : "border border-slate-700"}`}>{label}</button>
            ))}
          </div>
          {tab === "story" && (
            <StoryTab
              brand={brand}
              detail={detail}
              topic={topic}
              audioMode={audioMode}
              catalogQuery={catalogQuery}
              catalogHits={catalogHits}
              pickedCatalog={pickedCatalog}
              branches={branches}
              branchCode={branchCode}
              spoken={spoken}
              seconds={seconds}
              onTopic={setTopic}
              onMode={(mode) => { setAudioMode(mode); if (detail) patchDetail({ audioMode: mode }); }}
              onQuery={setCatalogQuery}
              onSearch={() => void searchCatalog()}
              onPick={(item) => setPickedCatalog((current) => current.some((picked) => picked.id === item.id) ? current : [...current, item].slice(0, 6))}
              onBranch={setBranchCode}
              onCreate={() => void createEpisode()}
              onSave={() => void saveDraft()}
              onDetail={patchDetail}
              onScene={patchScene}
            />
          )}
          {tab === "voice" && detail && (
            <Teleprompter
              detail={detail}
              color={brand.highlightHex}
              targetSeconds={brand.targetDurationMaxSec}
              onAttached={(next) => setDetail(next)}
              onError={setError}
              onBusy={setBusy}
            />
          )}
          {tab === "visual" && detail && (
            <VisualTab
              brand={brand}
              detail={detail}
              master={characterAsset}
              onScene={patchScene}
              onAttached={(next) => setDetail(next)}
              onError={setError}
              onBusy={setBusy}
            />
          )}
          {tab === "export" && detail && (
            <ExportTab
              brand={brand}
              detail={detail}
              jobs={workspace.jobs.filter((job) => workspace.episodes.some((episode) => episode.id === job.episodeId) || job.episodeId === detail.id)}
              powershell={powershell}
              onDetail={patchDetail}
              onQueued={(next, command) => { setDetail(next); setPowershell(command); }}
              onError={setError}
              onBusy={setBusy}
            />
          )}
          {tab !== "story" && !detail && <p className="text-sm text-slate-400">เลือกตอนจากแถบซ้าย หรือสร้างตอนใหม่ก่อน</p>}
        </section>
      </div>
      {kitOpen && <BrandKitDrawer brand={brand} assets={workspace.assets} onClose={() => setKitOpen(false)} onSaved={async () => { setWorkspace(await getMediaStudioWorkspaceAction(brand.brandCode)); setKitOpen(false); }} onError={setError} />}
    </div>
  );
}

function StoryTab(props: {
  brand: MediaBrandKit;
  detail: MediaEpisodeDetail | null;
  topic: string;
  audioMode: MediaAudioMode;
  catalogQuery: string;
  catalogHits: ErpCatalogReferenceItem[];
  pickedCatalog: ErpCatalogReferenceItem[];
  branches: MediaStudioWorkspace["branches"];
  branchCode: string;
  spoken: number;
  seconds: number;
  onTopic: (value: string) => void;
  onMode: (value: MediaAudioMode) => void;
  onQuery: (value: string) => void;
  onSearch: () => void;
  onPick: (item: ErpCatalogReferenceItem) => void;
  onBranch: (value: string) => void;
  onCreate: () => void;
  onSave: () => void;
  onDetail: (patch: Partial<MediaEpisodeDetail>) => void;
  onScene: (sceneId: string, patch: Partial<MediaEpisodeScene>) => void;
}) {
  const inBand = props.spoken >= props.brand.targetCharsMin && props.spoken <= props.brand.targetCharsMax;
  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
        <label className="text-sm text-slate-300">โจทย์สั้นๆ</label>
        <textarea value={props.topic} onChange={(event) => props.onTopic(event.target.value)} rows={3} className="mt-2 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm" placeholder="เช่น ทำไมท้องฟ้ากลางคืนไม่เป็นสีฟ้า หรือโปรโมชันชาผลไม้สาขาบ้านพรุ" />
        <div className="mt-3 flex flex-wrap gap-2">
          <select value={props.audioMode} onChange={(event) => props.onMode(event.target.value as MediaAudioMode)} className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm">
            <option value="VOICEOVER">VOICEOVER</option>
            <option value="BGM_ONLY">BGM_ONLY</option>
          </select>
          {props.branches.length > 0 && (
            <select value={props.branchCode} onChange={(event) => props.onBranch(event.target.value)} className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm">
              <option value="">ไม่ใส่ป้ายสาขา</option>
              {props.branches.map((branch) => (
                <option key={branch.branchCode} value={branch.branchCode}>{branch.branchNameTh} · {branch.branchStatus}{branch.targetOpenDate ? ` · เปิด ${thaiOpenDate(branch.targetOpenDate)}` : ""}</option>
              ))}
            </select>
          )}
          <button type="button" onClick={props.onCreate} className="rounded-lg bg-amber-300 px-3 py-2 text-sm font-semibold text-slate-900">ให้ AI ร่างบท & แตก Storyboard</button>
        </div>
        {props.brand.brandCode !== "OWEN108" && (
          <div className="mt-3 flex gap-2">
            <input value={props.catalogQuery} onChange={(event) => props.onQuery(event.target.value)} className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm" placeholder={props.brand.brandCode === "SUPTHAVEE" ? "ค้นรุ่นเสื้อจาก ERP" : "ค้นเมนูจาก ERP"} />
            <button type="button" onClick={props.onSearch} className="rounded-lg border border-slate-600 px-3 py-2 text-sm">ดึงจาก ERP</button>
          </div>
        )}
        <div className="mt-2 flex flex-wrap gap-2">
          {props.pickedCatalog.map((item) => <span key={item.id} className="rounded-full bg-slate-800 px-3 py-1 text-xs">{item.code} {item.name}</span>)}
        </div>
        {props.catalogHits.length > 0 && (
          <div className="mt-2 grid gap-2 md:grid-cols-2">
            {props.catalogHits.map((item) => (
              <button key={item.id} type="button" onClick={() => props.onPick(item)} className="rounded-xl border border-slate-800 px-3 py-2 text-left text-sm">
                <span className="text-slate-400">{item.code}</span> {item.name}
                {item.subtitle ? <span className="block text-xs text-slate-500">{item.subtitle}</span> : null}
              </button>
            ))}
          </div>
        )}
      </div>
      {props.detail && (
        <div className="space-y-3">
          <div className={`rounded-2xl border px-4 py-3 text-sm ${inBand ? "border-emerald-700 bg-emerald-950" : "border-amber-700 bg-amber-950"}`}>
            {props.spoken} ตัวอักษรพูด ≈ {props.seconds.toFixed(1)} วินาที @ {props.brand.calibratedCharsPerSec} ตัว/วิ · เป้าหมาย {props.brand.targetCharsMin}-{props.brand.targetCharsMax}
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="text-sm">ชื่อตอน
              <input value={props.detail.title} onChange={(event) => props.onDetail({ title: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" />
            </label>
            <label className="text-sm">ความยาวฮุก (วินาที)
              <input type="number" step="0.1" value={props.detail.hookDurationSec} onChange={(event) => props.onDetail({ hookDurationSec: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" />
            </label>
            <label className="text-sm md:col-span-2">Hook title
              <textarea value={props.detail.hookTitle} onChange={(event) => props.onDetail({ hookTitle: event.target.value })} rows={2} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" />
            </label>
            <label className="text-sm md:col-span-2">ป้ายปิดท้าย
              <input value={props.detail.outroBadgeText} onChange={(event) => props.onDetail({ outroBadgeText: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" />
            </label>
          </div>
          {props.detail.scenes.map((scene) => (
            <article key={scene.id} className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
              <p className="text-sm font-semibold">ฉาก {scene.sceneNo} · {scene.visualKind} · {scene.estimatedSpokenChars} ตัว</p>
              {scene.captions.map((caption, index) => (
                <textarea key={index} value={caption} rows={2} onChange={(event) => {
                  const captions = [...scene.captions];
                  captions[index] = event.target.value;
                  props.onScene(scene.id, { captions, estimatedSpokenChars: countSpokenChars(captions) });
                }} className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm" />
              ))}
              <div className="mt-2 rounded-xl bg-slate-950 p-3 text-sm">
                {scene.captions.map((caption, index) => <HighlightedCaption key={index} text={caption} color={props.brand.highlightHex} />)}
              </div>
            </article>
          ))}
          <button type="button" onClick={props.onSave} className="rounded-lg bg-white px-4 py-2 text-sm font-semibold text-slate-900">บันทึกฉบับร่าง</button>
        </div>
      )}
    </div>
  );
}

function Teleprompter(props: {
  detail: MediaEpisodeDetail;
  color: string;
  targetSeconds: number;
  onAttached: (detail: MediaEpisodeDetail) => void;
  onError: (message: string) => void;
  onBusy: (message: string) => void;
}) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const [fontSize, setFontSize] = useState(42);
  const [speed, setSpeed] = useState(28);
  const [scrolling, setScrolling] = useState(false);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [micId, setMicId] = useState("");
  const [level, setLevel] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [recording, setRecording] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [audioUrl, setAudioUrl] = useState<string | null>(props.detail.voiceoverSignedUrl);
  const blobRef = useRef<Blob | null>(null);
  const script = props.detail.scenes.flatMap((scene) => scene.captions).join("\n\n");

  useEffect(() => {
    if (!scrolling) return;
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const node = scroller.current;
      if (node) node.scrollTop += ((speed / 1000) * (now - last));
      last = now;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [scrolling, speed]);

  useEffect(() => {
    void navigator.mediaDevices?.enumerateDevices().then((devices) => {
      setMics(devices.filter((device) => device.kind === "audioinput"));
    }).catch(() => undefined);
  }, []);

  async function record() {
    props.onError("");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: micId ? { deviceId: { exact: micId } } : true });
    } catch (error) {
      props.onError(error instanceof Error ? error.message : "เปิดไมโครโฟนไม่สำเร็จ");
      return;
    }
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    let raf = 0;
    const watch = () => {
      analyser.getByteTimeDomainData(samples);
      const rms = Math.sqrt(samples.reduce((sum, value) => sum + ((value - 128) / 128) ** 2, 0) / samples.length);
      setLevel(Math.min(100, Math.round(rms * 180)));
      raf = requestAnimationFrame(watch);
    };
    for (let step = 3; step >= 1; step -= 1) {
      setCountdown(step);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    setCountdown(0);
    const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
    const recorder = new MediaRecorder(stream, MediaRecorder.isTypeSupported(mime) ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data); };
    const started = Date.now();
    const timer = window.setInterval(() => setSeconds((Date.now() - started) / 1000), 200);
    recorder.onstop = () => {
      window.clearInterval(timer);
      cancelAnimationFrame(raf);
      stream.getTracks().forEach((track) => track.stop());
      void context.close();
      const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
      blobRef.current = blob;
      setAudioUrl(URL.createObjectURL(blob));
      setRecording(false);
    };
    recorder.start();
    setRecording(true);
    watch();
    (scroller.current as HTMLDivElement & { __stop?: () => void }).__stop = () => recorder.stop();
  }

  function stopRecording() {
    const node = scroller.current as (HTMLDivElement & { __stop?: () => void }) | null;
    node?.__stop?.();
  }

  async function saveCloud() {
    const blob = blobRef.current;
    if (!blob) {
      props.onError("ยังไม่มีไฟล์เสียงในหน้านี้");
      return;
    }
    props.onBusy("กำลังอัปโหลดเสียง");
    try {
      const file = new File([blob], `${props.detail.episodeCode}_voice.webm`, { type: blob.type || "audio/webm" });
      const uploaded = await uploadDirect(file, { brandSlug: props.detail.slug, episodeCode: props.detail.episodeCode, kind: "voiceover" });
      const saved = await attachEpisodeVoiceoverAction({
        episodeId: props.detail.id,
        storagePath: uploaded.storagePath,
        localFilename: uploaded.suggestedLocalName,
        durationSec: seconds || undefined,
      });
      props.onBusy("");
      if (!saved.ok) {
        props.onError(saved.error);
        return;
      }
      props.onAttached(saved.detail);
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = uploaded.suggestedLocalName;
      link.click();
    } catch (error) {
      props.onBusy("");
      props.onError(error instanceof Error ? error.message : "อัปโหลดเสียงไม่สำเร็จ");
    }
  }

  async function uploadExisting(file: File) {
    props.onBusy("กำลังอัปโหลดไฟล์เสียง");
    try {
      const uploaded = await uploadDirect(file, { brandSlug: props.detail.slug, episodeCode: props.detail.episodeCode, kind: "voiceover" });
      const saved = await attachEpisodeVoiceoverAction({
        episodeId: props.detail.id,
        storagePath: uploaded.storagePath,
        localFilename: uploaded.suggestedLocalName,
      });
      props.onBusy("");
      if (!saved.ok) {
        props.onError(saved.error);
        return;
      }
      props.onAttached(saved.detail);
      setAudioUrl(saved.detail.voiceoverSignedUrl);
    } catch (error) {
      props.onBusy("");
      props.onError(error instanceof Error ? error.message : "อัปโหลดเสียงไม่สำเร็จ");
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label>ขนาดตัวอักษร <input type="range" min={28} max={72} value={fontSize} onChange={(event) => setFontSize(Number(event.target.value))} /></label>
        <label>ความเร็วเลื่อน <input type="range" min={8} max={80} value={speed} onChange={(event) => setSpeed(Number(event.target.value))} /></label>
        <button type="button" onClick={() => setScrolling((value) => !value)} className="rounded-lg border border-slate-600 px-3 py-2">{scrolling ? "หยุดเลื่อน" : "เลื่อนบท"}</button>
        <select value={micId} onChange={(event) => setMicId(event.target.value)} className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-2">
          <option value="">ไมโครโฟนเริ่มต้น</option>
          {mics.map((mic) => <option key={mic.deviceId} value={mic.deviceId}>{mic.label || "ไมโครโฟน"}</option>)}
        </select>
        {!recording ? <button type="button" onClick={() => void record()} className="rounded-lg bg-rose-500 px-3 py-2 font-semibold">อัดเสียง</button> : <button type="button" onClick={stopRecording} className="rounded-lg bg-white px-3 py-2 font-semibold text-slate-900">หยุด</button>}
      </div>
      <div className="flex items-center gap-3 text-sm">
        <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-800"><div className="h-full bg-emerald-400" style={{ width: `${level}%` }} /></div>
        <span>{seconds.toFixed(1)} วิ / เป้า {props.targetSeconds} วิ</span>
        {countdown > 0 && <span className="text-2xl font-bold">{countdown}</span>}
      </div>
      <div ref={scroller} className="h-[52vh] overflow-y-auto rounded-2xl bg-slate-900 p-8" style={{ fontSize }}>
        <HighlightedCaption text={script} color={props.color} />
      </div>
      {audioUrl && <audio controls src={audioUrl} className="w-full" />}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void saveCloud()} className="rounded-lg bg-white px-3 py-2 text-sm font-semibold text-slate-900">บันทึกเสียงขึ้น Cloud + ดาวน์โหลด</button>
        <label className="rounded-lg border border-slate-600 px-3 py-2 text-sm">อัปโหลดจากมือถือ
          <input type="file" accept=".aac,.m4a,.wav,.mp3,audio/*" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadExisting(file); }} />
        </label>
      </div>
    </div>
  );
}

function VisualTab(props: {
  brand: MediaBrandKit;
  detail: MediaEpisodeDetail;
  master: MediaMasterAsset | null;
  onScene: (sceneId: string, patch: Partial<MediaEpisodeScene>) => void;
  onAttached: (detail: MediaEpisodeDetail) => void;
  onError: (message: string) => void;
  onBusy: (message: string) => void;
}) {
  const allPrompts = props.detail.scenes.map((scene) => {
    const image = buildSceneImagePrompt(props.brand, scene, props.master);
    const veo = scene.visualKind === "VEO_VIDEO" ? buildSceneVeoPrompt(props.brand, scene, props.master) : "";
    return `ฉาก ${scene.sceneNo}\n${image}${veo ? `\n\n${veo}` : ""}`;
  }).join("\n\n---\n\n");

  async function dropFile(scene: MediaEpisodeScene, file: File) {
    props.onBusy(`กำลังอัปโหลดฉาก ${scene.sceneNo}`);
    try {
      const uploaded = await uploadDirect(file, {
        brandSlug: props.detail.slug,
        episodeCode: props.detail.episodeCode,
        kind: "scene_visual",
        sceneNo: scene.sceneNo,
      });
      const saved = await attachSceneVisualAssetAction({
        episodeId: props.detail.id,
        sceneId: scene.id,
        storagePath: uploaded.storagePath,
        localFilename: uploaded.suggestedLocalName,
        mimeType: file.type || "application/octet-stream",
        visualKind: file.type.startsWith("video/") ? (scene.keepClipAudio ? "REAL_FOOTAGE" : scene.visualKind === "IMAGE" ? "VEO_VIDEO" : scene.visualKind) : "IMAGE",
      });
      props.onBusy("");
      if (!saved.ok) {
        props.onError(saved.error);
        return;
      }
      props.onAttached(saved.detail);
    } catch (error) {
      props.onBusy("");
      props.onError(error instanceof Error ? error.message : "อัปโหลดฟุตเทจไม่สำเร็จ");
    }
  }

  return (
    <div className="space-y-3">
      {props.master && (
        <article className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4">
          {props.master.signedUrl && /\.(jpe?g|png|webp)$/i.test(props.master.localFilename ?? "") && <img src={props.master.signedUrl} alt={props.master.title} className="h-24 w-16 rounded-lg object-cover" />}
          <div>
            <p className="font-semibold">{props.master.title}</p>
            <p className="text-sm text-slate-400">{props.master.localFilename}</p>
            {props.master.signedUrl && <a href={props.master.signedUrl} download={props.master.localFilename ?? props.master.assetCode} className="text-sm text-amber-300">ดาวน์โหลดไว้แนบใน Gemini</a>}
          </div>
          <button type="button" onClick={() => void copyText(allPrompts)} className="rounded-lg bg-white px-3 py-2 text-sm font-semibold text-slate-900">คัดลอก Prompt ทั้งตอน</button>
        </article>
      )}
      {props.detail.scenes.map((scene) => (
        <article key={scene.id} className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="flex flex-wrap gap-2 text-sm">
            <span className="font-semibold">ฉาก {scene.sceneNo}</span>
            <select value={scene.visualKind} onChange={(event) => props.onScene(scene.id, { visualKind: event.target.value as MediaVisualKind })} className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1">
              <option value="IMAGE">IMAGE</option>
              <option value="VEO_VIDEO">VEO_VIDEO</option>
              <option value="REAL_FOOTAGE">REAL_FOOTAGE</option>
            </select>
            <select value={scene.motionPreset ?? "static"} onChange={(event) => props.onScene(scene.id, { motionPreset: event.target.value as MediaMotionPreset })} className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1">
              {MOTIONS.map((motion) => <option key={motion} value={motion}>{motion}</option>)}
            </select>
            <label className="flex items-center gap-2"><input type="checkbox" checked={scene.keepClipAudio} onChange={(event) => props.onScene(scene.id, { keepClipAudio: event.target.checked, clipAudioVolume: event.target.checked ? 1 : 0 })} />เปิดเสียงคลิปจริง</label>
            <button type="button" onClick={() => void copyText(buildSceneImagePrompt(props.brand, scene, props.master))} className="rounded-lg border border-slate-600 px-2 py-1">คัดลอก Image Prompt 9:16</button>
            <button type="button" onClick={() => void copyText(buildSceneVeoPrompt(props.brand, scene, props.master))} className="rounded-lg border border-slate-600 px-2 py-1">คัดลอก Veo Motion Prompt</button>
          </div>
          <div
            className="mt-3 rounded-xl border border-dashed border-slate-600 p-4 text-sm text-slate-300"
            onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
            onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
              const file = event.dataTransfer.files?.[0];
              if (file) void dropFile(scene, file);
            }}
          >
            ลากรูปหรือคลิป .mp4 มาวางที่ฉากนี้
            <input type="file" accept="image/*,video/mp4,video/webm,video/quicktime" className="mt-2 block text-xs" onChange={(event) => { const file = event.target.files?.[0]; if (file) void dropFile(scene, file); }} />
            {scene.visualSignedUrl && (scene.visualMime?.startsWith("video/") || /\.(mp4|mov|webm)$/i.test(scene.visualFileName)) && <video src={scene.visualSignedUrl} controls className="mt-3 max-h-80 rounded-lg" />}
            {scene.visualSignedUrl && !(scene.visualMime?.startsWith("video/") || /\.(mp4|mov|webm)$/i.test(scene.visualFileName)) && <img src={scene.visualSignedUrl} alt="" className="mt-3 max-h-80 rounded-lg" />}
            {!scene.visualSignedUrl && <p className="mt-2 text-xs text-slate-500">ไฟล์ในเครื่อง: {scene.visualFileName}</p>}
          </div>
        </article>
      ))}
    </div>
  );
}

function ExportTab(props: {
  brand: MediaBrandKit;
  detail: MediaEpisodeDetail;
  jobs: MediaStudioWorkspace["jobs"];
  powershell: string;
  onDetail: (patch: Partial<MediaEpisodeDetail>) => void;
  onQueued: (detail: MediaEpisodeDetail, powershell: string) => void;
  onError: (message: string) => void;
  onBusy: (message: string) => void;
}) {
  const config = useMemo(() => buildAutoEditorConfigJson(props.brand, props.detail, props.detail.scenes), [props.brand, props.detail]);
  const voiceReady = props.detail.audioMode === "BGM_ONLY" || Boolean(props.detail.voiceoverStoragePath) || props.detail.episodeStatus === "PREVIEW_READY" || props.detail.episodeStatus === "APPROVED" || props.detail.episodeStatus === "PUBLISHED";
  const visualsReady = props.detail.scenes.every((scene) => scene.visualStoragePath || scene.visualFileName);
  const scriptReady = props.detail.estimatedSpokenChars > 0;
  const command = props.powershell || `& "C:\\STV_ERP\\supthavee-erp\\tools\\media-worker\\.venv\\Scripts\\python.exe" "C:\\STV_ERP\\supthavee-erp\\tools\\media-worker\\auto_editor.py" "C:\\STV_MEDIA\\${props.detail.slug}\\projects\\${props.detail.episodeCode}\\config.json"`;

  function downloadConfig() {
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "config.json";
    link.click();
  }

  async function queue() {
    props.onBusy("กำลังส่งเข้าคิว");
    const saved = await saveMediaEpisodeDraftAction({
      episodeId: props.detail.id,
      title: props.detail.title,
      hookTitle: props.detail.hookTitle,
      hookDurationSec: props.detail.hookDurationSec,
      outroBadgeText: props.detail.outroBadgeText,
      audioMode: props.detail.audioMode,
      atempo: props.detail.atempo,
      bgmVolume: props.detail.bgmVolume,
      trimSilence: props.detail.trimSilence,
      trimInternalSilence: props.detail.trimInternalSilence,
      socialCaptionDraft: props.detail.socialCaptionDraft,
      socialHashtags: props.detail.socialHashtags,
      scenes: props.detail.scenes.map((scene) => ({
        id: scene.id,
        captions: scene.captions,
        visualKind: scene.visualKind,
        motionPreset: scene.motionPreset,
        keepClipAudio: scene.keepClipAudio,
        clipAudioVolume: scene.clipAudioVolume,
        shortClipStrategy: scene.shortClipStrategy,
        durationLockSec: scene.durationLockSec,
        weight: scene.weight,
        imagePromptEn: scene.imagePromptEn,
        veoMotionPromptEn: scene.veoMotionPromptEn,
        scriptNotes: scene.scriptNotes,
        visualFileName: scene.visualFileName,
      })),
    });
    if (!saved.ok) {
      props.onBusy("");
      props.onError(saved.error);
      return;
    }
    const queued = await queueEpisodeRenderJobAction({ episodeId: props.detail.id, useWhisper: props.detail.audioMode === "VOICEOVER" });
    props.onBusy("");
    if (!queued.ok) {
      props.onError(queued.error);
      return;
    }
    props.onQueued(queued.detail, queued.powershell);
  }

  return (
    <div className="space-y-4">
      <ul className="space-y-1 text-sm">
        <li>{scriptReady ? "พร้อม" : "ยังขาด"} · บทพูด</li>
        <li>{voiceReady ? "พร้อม" : "ยังขาด"} · เสียงพากย์หรือโหมดเพลงอย่างเดียว</li>
        <li>{visualsReady ? "พร้อม" : "ยังขาด"} · ชื่อไฟล์ฟุตเทจครบทุกฉาก</li>
      </ul>
      <p className="text-sm text-slate-400">วาง config.json ที่ C:\STV_MEDIA\{props.detail.slug}\projects\{props.detail.episodeCode}\config.json</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={downloadConfig} className="rounded-lg bg-white px-3 py-2 text-sm font-semibold text-slate-900">ดาวน์โหลด config.json</button>
        <button type="button" onClick={() => void copyText(command)} className="rounded-lg border border-slate-600 px-3 py-2 text-sm">คัดลอกคำสั่ง PowerShell</button>
        <button type="button" onClick={() => void queue()} className="rounded-lg bg-amber-300 px-3 py-2 text-sm font-semibold text-slate-900">ส่งเข้าคิวเรนเดอร์</button>
      </div>
      <textarea readOnly value={command} rows={3} className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs" />
      {props.detail.exportSignedUrl && <video src={props.detail.exportSignedUrl} controls className="max-h-96 rounded-xl" />}
      <label className="block text-sm">แคปชัน
        <textarea value={props.detail.socialCaptionDraft} onChange={(event) => props.onDetail({ socialCaptionDraft: event.target.value })} rows={4} className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2" />
      </label>
      <label className="block text-sm">แฮชแท็ก คั่นด้วยช่องว่าง
        <input value={props.detail.socialHashtags.join(" ")} onChange={(event) => props.onDetail({ socialHashtags: event.target.value.split(/\s+/).filter(Boolean) })} className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2" />
      </label>
      <table className="w-full text-left text-sm">
        <thead className="text-slate-400"><tr><th>รหัสงาน</th><th>สถานะ</th><th>เวลาเข้าคิว</th></tr></thead>
        <tbody>
          {props.jobs.map((job) => (
            <tr key={job.id} className="border-t border-slate-800">
              <td className="py-2">{job.jobCode}</td>
              <td>{job.jobStatus}</td>
              <td>{job.queuedAt ? new Date(job.queuedAt).toLocaleString("th-TH", { timeZone: "Asia/Bangkok" }) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BrandKitDrawer(props: {
  brand: MediaBrandKit;
  assets: MediaMasterAsset[];
  onClose: () => void;
  onSaved: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const [form, setForm] = useState(props.brand);
  const [assetCode, setAssetCode] = useState("OWEN_CHARACTER_SHEET");
  const [role, setRole] = useState<MediaMasterAsset["assetType"]>("CHARACTER_SHEET");

  async function save() {
    const saved = await updateMediaBrandKitAction({
      brandCode: form.brandCode,
      displayName: form.displayName,
      highlightHex: form.highlightHex,
      bannerBgHex: form.bannerBgHex,
      bannerBorderHex: form.bannerBorderHex,
      bannerTextHex: form.bannerTextHex,
      outlineHex: form.outlineHex,
      defaultAtempo: form.defaultAtempo,
      calibratedCharsPerSec: form.calibratedCharsPerSec,
      defaultBgmVolume: form.defaultBgmVolume,
      defaultBgmLocalName: form.defaultBgmLocalName,
      targetDurationMinSec: form.targetDurationMinSec,
      targetDurationMaxSec: form.targetDurationMaxSec,
      defaultSceneCount: form.defaultSceneCount,
      defaultVeoSceneCount: form.defaultVeoSceneCount,
      defaultAudioMode: form.defaultAudioMode,
      fontName: form.fontName,
      fontSize: form.fontSize,
      outroBadgeDefault: form.outroBadgeDefault,
      visualStylePrompt: form.visualStylePrompt,
      characterTokensPrompt: form.characterTokensPrompt,
      negativePrompt: form.negativePrompt,
      scriptFormulaPrompt: form.scriptFormulaPrompt,
    });
    if (!saved.ok) {
      props.onError(saved.error);
      return;
    }
    await props.onSaved();
  }

  async function uploadAsset(file: File) {
    try {
      const uploaded = await uploadDirect(file, { brandSlug: form.slug, episodeCode: "master", kind: "master_asset" });
      const saved = await registerMasterAssetUploadAction({
        brandCode: form.brandCode,
        assetCode,
        assetType: role,
        title: file.name,
        description: null,
        promptTokenSnippet: role === "CHARACTER_SHEET" ? `Attach the reference file ${uploaded.suggestedLocalName} and keep the subject identical.` : null,
        storagePath: uploaded.storagePath,
        localFilename: uploaded.suggestedLocalName,
        isDefaultForBrand: true,
      });
      if (!saved.ok) {
        props.onError(saved.error);
        return;
      }
      await props.onSaved();
    } catch (error) {
      props.onError(error instanceof Error ? error.message : "อัปโหลดไฟล์แม่ไม่สำเร็จ");
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-950/70">
      <div className="h-full w-full max-w-md overflow-y-auto bg-slate-900 p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Brand Kit</h2>
          <button type="button" onClick={props.onClose} className="text-sm text-slate-300">ปิด</button>
        </div>
        <div className="mt-4 space-y-2 text-sm">
          <label className="block">ชื่อที่แสดง<input value={form.displayName} onChange={(event) => setForm({ ...form, displayName: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" /></label>
          <label className="block">สีไฮไลต์ซับ<input value={form.highlightHex} onChange={(event) => setForm({ ...form, highlightHex: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" /></label>
          <label className="block">สีเส้นขอบ<input value={form.outlineHex} onChange={(event) => setForm({ ...form, outlineHex: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" /></label>
          <label className="block">atempo<input type="number" step="0.01" value={form.defaultAtempo} onChange={(event) => setForm({ ...form, defaultAtempo: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" /></label>
          <label className="block">ความเร็วพูดเริ่มต้น (ตัว/วิ)<input type="number" step="0.01" value={form.calibratedCharsPerSec} onChange={(event) => setForm({ ...form, calibratedCharsPerSec: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" /></label>
          <label className="block">ความดังเพลงประกอบ<input type="number" step="0.01" value={form.defaultBgmVolume} onChange={(event) => setForm({ ...form, defaultBgmVolume: Number(event.target.value), bgmVolume: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" /></label>
          <label className="block">ชื่อไฟล์เพลงในเครื่อง<input value={form.defaultBgmLocalName ?? ""} onChange={(event) => setForm({ ...form, defaultBgmLocalName: event.target.value || null })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" /></label>
        </div>
        <button type="button" onClick={() => void save()} className="mt-4 rounded-lg bg-white px-3 py-2 text-sm font-semibold text-slate-900">บันทึกโปรไฟล์</button>
        <div className="mt-6 border-t border-slate-800 pt-4 text-sm">
          <p className="font-semibold">อัปโหลด Owen-D.jpeg / โลโก้ / เพลง</p>
          <input value={assetCode} onChange={(event) => setAssetCode(event.target.value)} className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" />
          <select value={role} onChange={(event) => setRole(event.target.value as MediaMasterAsset["assetType"])} className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2">
            <option value="CHARACTER_SHEET">CHARACTER_SHEET</option>
            <option value="PRODUCT_REF">PRODUCT_REF</option>
            <option value="MENU_REF">MENU_REF</option>
            <option value="STOREFRONT_REF">STOREFRONT_REF</option>
            <option value="BGM_TRACK">BGM_TRACK</option>
            <option value="LOGO_OVERLAY">LOGO_OVERLAY</option>
          </select>
          <input type="file" className="mt-2 block" onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadAsset(file); }} />
          <ul className="mt-3 space-y-1 text-slate-300">
            {props.assets.map((asset) => <li key={asset.id}>{asset.assetType} · {asset.localFilename || asset.title}</li>)}
          </ul>
        </div>
      </div>
    </div>
  );
}
