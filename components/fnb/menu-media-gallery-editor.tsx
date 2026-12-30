"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  saveFnbBrandMenuPostersAction,
  saveFnbCategoryPosterAlbumAction,
  saveFnbMenuAlbumAndStepsAction,
  saveFnbPrepBaseSopAlbumAction,
  uploadFnbMenuAlbumPhotoAction,
} from "@/lib/actions/fnb-menus";
import { PhotoLightbox } from "@/components/fnb/photo-attachment-slot";
import type { FnbMenuPhotoVisibility, FnbMenuRow, FnbPosCategoryOption, FnbPrepBaseRow } from "@/types/fnb";

type AlbumPhoto = {
  url: string;
  caption: string;
  visibility: FnbMenuPhotoVisibility;
};

function photosOf(menu: FnbMenuRow): AlbumPhoto[] {
  const urls = menu.image_urls ?? [];
  return urls.map((url, index) => ({
    url,
    caption: menu.image_captions?.[index] ?? "",
    visibility: menu.image_visibilities?.[index] === "INTERNAL_SOP" ? "INTERNAL_SOP" : "PUBLIC_CUSTOMER",
  }));
}

function postersOf(category: FnbPosCategoryOption | undefined): { url: string; caption: string }[] {
  const urls = category?.posterImageUrls ?? [];
  return urls.map((url, index) => ({ url, caption: category?.posterCaptions?.[index] ?? "" }));
}

async function uploadFiles(files: File[], brandCode: string, folderKind: "item" | "category" | "base", codeKey: string): Promise<string[]> {
  const urls: string[] = [];
  for (const file of files) {
    const body = new FormData();
    body.set("file", file);
    body.set("brandCode", brandCode);
    body.set("folderKind", folderKind);
    body.set("codeKey", codeKey);
    const uploaded = await uploadFnbMenuAlbumPhotoAction(body);
    if (uploaded.error || !uploaded.data.url) throw new Error(uploaded.error || "อัปโหลดรูปไม่สำเร็จ");
    urls.push(uploaded.data.url);
  }
  return urls;
}

export function MenuPhotoThumbBadge(props: { urls: string[]; title: string }) {
  if (props.urls.length === 0) return null;
  return (
    <span className="relative inline-flex h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-slate-100 ring-1 ring-slate-200">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={props.urls[0]} alt={props.title} className="h-10 w-10 object-cover" />
      {props.urls.length > 1 ? (
        <span className="absolute right-0 bottom-0 rounded-tl bg-slate-900/80 px-1 text-[10px] font-semibold text-white">
          +{props.urls.length - 1}
        </span>
      ) : null}
    </span>
  );
}

export function MenuAlbumAndStepsSection(props: {
  menu: FnbMenuRow;
  siblingCount: number;
  isSuperAdmin: boolean;
  readOnlyStudy?: boolean;
}) {
  const router = useRouter();
  const initial = useMemo(() => photosOf(props.menu), [props.menu]);
  const [photos, setPhotos] = useState<AlbumPhoto[]>(initial);
  const [index, setIndex] = useState(0);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [steps, setSteps] = useState(props.menu.brewing_steps_th ?? "");
  const [keywords, setKeywords] = useState((props.menu.line_search_keywords ?? []).join(", "));
  const [applySiblings, setApplySiblings] = useState(props.siblingCount > 1);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const current = photos[Math.min(index, Math.max(photos.length - 1, 0))] ?? null;
  const brewing = (props.menu.brewing_steps_th ?? "").trim();

  function move(from: number, to: number) {
    if (to < 0 || to >= photos.length) return;
    setPhotos((currentPhotos) => {
      const next = [...currentPhotos];
      const [picked] = next.splice(from, 1);
      next.splice(to, 0, picked);
      return next;
    });
    setIndex(to);
  }

  return (
    <div className="space-y-3">
      {photos.length > 0 && current ? (
        <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <button type="button" className="block w-full overflow-hidden rounded-xl bg-white" onClick={() => setLightbox(current.url)}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={current.url} alt={current.caption || props.menu.menu_name_th} className="max-h-64 w-full object-contain" />
          </button>
          <div className="flex gap-2 overflow-x-auto">
            {photos.map((photo, photoIndex) => (
              <button
                key={`${photo.url}-${photoIndex}`}
                type="button"
                className={`h-12 w-12 shrink-0 overflow-hidden rounded-lg ring-2 ${photoIndex === index ? "ring-slate-900" : "ring-transparent"}`}
                onClick={() => setIndex(photoIndex)}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={photo.url} alt={photo.caption || `${photoIndex + 1}`} className="h-12 w-12 object-cover" />
              </button>
            ))}
          </div>
          <p className="text-xs text-slate-500">{index + 1}/{photos.length}</p>
          {current.caption ? <p className="text-sm text-slate-700">{current.caption}</p> : null}
          {props.isSuperAdmin ? (
            <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${current.visibility === "INTERNAL_SOP" ? "bg-amber-100 text-amber-900" : "bg-emerald-100 text-emerald-900"}`}>
              {current.visibility === "INTERNAL_SOP" ? "🔒 รูปขั้นตอนชงภายใน" : "🟢 รูปส่งลูกค้า LINE OA"}
            </span>
          ) : current.visibility === "INTERNAL_SOP" ? (
            <span className="inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-950">📖 ภาพขั้นตอนชงมาตรฐาน · แตะที่รูปเพื่อซูมขยาย</span>
          ) : null}
        </div>
      ) : null}

      {brewing ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
          <p className="text-sm font-semibold text-amber-950">📋 ขั้นตอนการชง & เทคนิคหน้าบาร์</p>
          <p className="mt-2 whitespace-pre-line text-sm text-amber-950">{brewing}</p>
        </div>
      ) : null}

      {props.isSuperAdmin && !props.readOnlyStudy ? (
        <details className="rounded-xl border border-slate-200 bg-white p-3">
          <summary className="cursor-pointer text-sm font-semibold">📸 จัดการอัลบั้มรูปเมนู ({photos.length} รูป) · สิทธิ์ส่ง LINE & วิธีชง</summary>
          <div className="mt-3 space-y-3">
            <label className="block text-sm">
              อัปโหลดรูปเมนู
              <input
                className="mt-1 block w-full text-sm"
                type="file"
                accept="image/*"
                multiple
                disabled={uploading}
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])];
                  event.target.value = "";
                  if (files.length === 0) return;
                  setUploading(true);
                  void uploadFiles(files, props.menu.brand_code, "item", props.menu.menu_code)
                    .then((urls) => {
                      setPhotos((currentPhotos) => [
                        ...currentPhotos,
                        ...urls.map((url) => ({ url, caption: "", visibility: "PUBLIC_CUSTOMER" as const })),
                      ].slice(0, 12));
                      toast.success(`อัปโหลดแล้ว ${urls.length} รูป`);
                    })
                    .catch((error: unknown) => toast.error(error instanceof Error ? error.message : "อัปโหลดรูปไม่สำเร็จ"))
                    .finally(() => setUploading(false));
                }}
              />
            </label>
            {uploading ? <p className="text-xs text-slate-500">กำลังอัปโหลดรูป...</p> : null}
            {photos.map((photo, photoIndex) => (
              <div key={`${photo.url}-edit-${photoIndex}`} className="space-y-2 rounded-lg border p-2">
                <div className="flex items-center gap-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={photo.url} alt="" className="h-12 w-12 rounded object-cover" />
                  <button
                    type="button"
                    className="rounded-full bg-slate-100 px-2 py-1 text-xs"
                    onClick={() => setPhotos((currentPhotos) => currentPhotos.map((item, itemIndex) => itemIndex === photoIndex ? { ...item, visibility: item.visibility === "INTERNAL_SOP" ? "PUBLIC_CUSTOMER" : "INTERNAL_SOP" } : item))}
                  >
                    {photo.visibility === "INTERNAL_SOP" ? "🔒 เฉพาะพนักงานหลังบาร์" : "🟢 ส่งลูกค้า LINE ได้"}
                  </button>
                </div>
                <input
                  className="h-9 w-full rounded-md border px-2 text-sm"
                  value={photo.caption}
                  placeholder="คำบรรยายรูป"
                  onChange={(event) => setPhotos((currentPhotos) => currentPhotos.map((item, itemIndex) => itemIndex === photoIndex ? { ...item, caption: event.target.value } : item))}
                />
                <div className="flex flex-wrap gap-1">
                  <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => move(photoIndex, 0)}>[⭐ ตั้งเป็นปก]</button>
                  <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => move(photoIndex, photoIndex - 1)}>[◀]</button>
                  <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => move(photoIndex, photoIndex + 1)}>[▶]</button>
                  <button type="button" className="rounded border px-2 py-1 text-xs text-red-700" onClick={() => { setPhotos((currentPhotos) => currentPhotos.filter((_, itemIndex) => itemIndex !== photoIndex)); setIndex(0); }}>[✕ ลบ]</button>
                </div>
              </div>
            ))}
            {props.siblingCount > 1 ? (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={applySiblings} onChange={(event) => setApplySiblings(event.target.checked)} />
                <span>☑️ ใช้รูปชุดนี้และคำค้น LINE ร่วมกับทุกไซส์/ร้อน-เย็น-ปั่น ของเมนู &quot;{props.menu.menu_name_th}&quot; ({props.siblingCount} รายการ)</span>
              </label>
            ) : null}
            <label className="block text-sm">
              📋 ขั้นตอนการชง / เทคนิคแยกชั้น / การชักชา (แสดงเฉพาะพนักงานในแอป & LIFF)
              <textarea className="mt-1 min-h-24 w-full rounded-md border px-3 py-2 text-sm" rows={4} value={steps} onChange={(event) => setSteps(event.target.value)} />
            </label>
            <label className="block text-sm">
              🔎 คำค้นเสริมสำหรับบอท LINE #เมนู (คั่นด้วยลูกน้ำ เช่น กาแฟส้ม, ส้ม)
              <input className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={keywords} onChange={(event) => setKeywords(event.target.value)} />
            </label>
            <button
              type="button"
              className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white"
              disabled={saving}
              onClick={() => {
                setSaving(true);
                void saveFnbMenuAlbumAndStepsAction({
                  menuId: props.menu.id,
                  applyToSiblings: props.siblingCount > 1 && applySiblings,
                  imageUrls: photos.map((photo) => photo.url),
                  imageCaptions: photos.map((photo) => photo.caption),
                  imageVisibilities: photos.map((photo) => photo.visibility),
                  brewingStepsTh: steps.trim() || null,
                  lineSearchKeywords: keywords.split(/[,，]/).map((item) => item.trim()).filter(Boolean),
                }).then((saved) => {
                  if (saved.error || !saved.data.ok) {
                    toast.error(saved.error || "บันทึกอัลบั้มไม่สำเร็จ");
                    return;
                  }
                  toast.success(`บันทึกอัลบั้มแล้ว ${saved.data.updatedCount} รายการ`);
                  router.refresh();
                }).finally(() => setSaving(false));
              }}
            >
              {saving ? "กำลังบันทึก..." : "บันทึกอัลบั้มและวิธีชง"}
            </button>
          </div>
        </details>
      ) : null}

      {lightbox ? <PhotoLightbox src={lightbox} label={props.menu.menu_name_th} onClose={() => setLightbox(null)} /> : null}
    </div>
  );
}

export function PrepBaseSopGallerySection(props: {
  base: FnbPrepBaseRow;
  brand: "LUCKY_CUP" | "CHATORN";
  isSuperAdmin: boolean;
  readOnlyStudy?: boolean;
}) {
  const router = useRouter();
  const [urls, setUrls] = useState(props.base.sop_image_urls ?? []);
  const [captions, setCaptions] = useState(props.base.sop_image_captions ?? []);
  const [notes, setNotes] = useState(props.base.notes ?? "");
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);

  function move(from: number, to: number) {
    if (to < 0 || to >= urls.length) return;
    setUrls((current) => {
      const next = [...current];
      const [picked] = next.splice(from, 1);
      next.splice(to, 0, picked);
      return next;
    });
    setCaptions((current) => {
      const next = [...current];
      const [picked] = next.splice(from, 1);
      next.splice(to, 0, picked);
      return next;
    });
  }

  return (
    <details className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
      <summary className="cursor-pointer text-xs font-semibold text-slate-700">📋 วิธีต้มเบส & ภาพขั้นตอนมาตรฐาน ({(props.base.sop_image_urls ?? []).length} รูป)</summary>
      <div className="mt-2 space-y-2">
        {notes.trim() ? <p className="whitespace-pre-line text-xs text-slate-700">{notes}</p> : (props.base.notes ? <p className="whitespace-pre-line text-xs text-slate-700">{props.base.notes}</p> : null)}
        <div className="flex flex-wrap gap-2">
          {urls.map((url, index) => (
            <button key={`${url}-${index}`} type="button" onClick={() => setLightbox(url)}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} alt={captions[index] || props.base.base_name_th} className="h-16 w-24 rounded border object-contain bg-white" />
            </button>
          ))}
        </div>
        {props.isSuperAdmin && !props.readOnlyStudy ? (
          <div className="space-y-2">
            <input
              className="block w-full text-xs"
              type="file"
              accept="image/*"
              multiple
              disabled={uploading}
              onChange={(event) => {
                const files = [...(event.target.files ?? [])];
                event.target.value = "";
                if (files.length === 0) return;
                setUploading(true);
                void uploadFiles(files, props.brand, "base", props.base.base_code)
                  .then((uploaded) => {
                    setUrls((current) => [...current, ...uploaded].slice(0, 12));
                    setCaptions((current) => [...current, ...uploaded.map(() => "")].slice(0, 12));
                    toast.success(`อัปโหลดแล้ว ${uploaded.length} รูป`);
                  })
                  .catch((error: unknown) => toast.error(error instanceof Error ? error.message : "อัปโหลดรูปไม่สำเร็จ"))
                  .finally(() => setUploading(false));
              }}
            />
            {urls.map((url, index) => (
              <div key={`${url}-edit-${index}`} className="flex flex-wrap items-center gap-1">
                <input className="h-8 min-w-40 flex-1 rounded border px-2 text-xs" value={captions[index] ?? ""} placeholder="คำบรรยายภาพวิธีต้ม" onChange={(event) => setCaptions((current) => current.map((item, itemIndex) => itemIndex === index ? event.target.value : item))} />
                <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => move(index, index - 1)}>[◀]</button>
                <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => move(index, index + 1)}>[▶]</button>
                <button type="button" className="rounded border px-2 py-1 text-xs text-red-700" onClick={() => { setUrls((current) => current.filter((_, itemIndex) => itemIndex !== index)); setCaptions((current) => current.filter((_, itemIndex) => itemIndex !== index)); }}>[✕ ลบ]</button>
              </div>
            ))}
            <textarea className="min-h-16 w-full rounded border px-2 py-1 text-xs" value={notes} placeholder="บันทึกวิธีต้มเบส" onChange={(event) => setNotes(event.target.value)} />
            <button
              type="button"
              className="rounded-md bg-slate-900 px-3 py-1.5 text-xs text-white"
              disabled={saving}
              onClick={() => {
                setSaving(true);
                void saveFnbPrepBaseSopAlbumAction({
                  brandCode: props.brand,
                  baseCode: props.base.base_code,
                  sopImageUrls: urls,
                  sopImageCaptions: captions,
                  notes,
                }).then((saved) => {
                  if (saved.error || !saved.data.ok) {
                    toast.error(saved.error || "บันทึกวิธีต้มเบสไม่สำเร็จ");
                    return;
                  }
                  toast.success("บันทึกวิธีต้มเบสแล้ว");
                  router.refresh();
                }).finally(() => setSaving(false));
              }}
            >
              {saving ? "กำลังบันทึก..." : "[ 💾 บันทึกวิธีต้มเบส ]"}
            </button>
          </div>
        ) : null}
      </div>
      {lightbox ? <PhotoLightbox src={lightbox} label={props.base.base_name_th} onClose={() => setLightbox(null)} /> : null}
    </details>
  );
}

export function CategoryPosterButtonAndModal(props: {
  category: FnbPosCategoryOption | undefined;
  brand: "LUCKY_CUP" | "CHATORN";
  isSuperAdmin: boolean;
}) {
  const router = useRouter();
  const posters = postersOf(props.category);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(posters);
  const [keywords, setKeywords] = useState((props.category?.lineSearchKeywords ?? []).join(", "));
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!props.category) return null;
  if (!props.isSuperAdmin && posters.length === 0) return null;

  return (
    <>
      <button
        type="button"
        className="rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-700"
        onClick={(event) => {
          event.stopPropagation();
          setDraft(postersOf(props.category));
          setKeywords((props.category?.lineSearchKeywords ?? []).join(", "));
          setOpen(true);
        }}
      >
        {props.isSuperAdmin ? `🖼️ ใบเมนูหมวด (${posters.length})` : `🖼️ ดูใบเมนู (${posters.length})`}
      </button>
      {open ? (
        <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 p-3 sm:items-center" onClick={() => setOpen(false)}>
          <div className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-4" onClick={(event) => event.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <p className="font-semibold">{props.category.label}</p>
              <button type="button" onClick={() => setOpen(false)}>✕</button>
            </div>
            {props.isSuperAdmin ? (
              <div className="space-y-3">
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  disabled={busy}
                  onChange={(event) => {
                    const files = [...(event.target.files ?? [])];
                    event.target.value = "";
                    if (files.length === 0 || !props.category) return;
                    setBusy(true);
                    void uploadFiles(files, props.brand, "category", props.category.code)
                      .then((urls) => setDraft((current) => [...current, ...urls.map((url) => ({ url, caption: "" }))].slice(0, 12)))
                      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : "อัปโหลดใบเมนูไม่สำเร็จ"))
                      .finally(() => setBusy(false));
                  }}
                />
                {draft.map((poster, posterIndex) => (
                  <div key={`${poster.url}-${posterIndex}`} className="space-y-2 rounded-lg border p-2">
                    <button type="button" onClick={() => setLightbox(poster.url)}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={poster.url} alt={poster.caption || props.category?.label} className="h-24 w-full rounded object-cover" />
                    </button>
                    <input className="h-9 w-full rounded-md border px-2 text-sm" placeholder="คำบรรยายใบเมนูหมวด (เว้นว่างได้)" value={poster.caption} onChange={(event) => setDraft((current) => current.map((item, itemIndex) => itemIndex === posterIndex ? { ...item, caption: event.target.value } : item))} />
                    <div className="flex gap-1">
                      <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => setDraft((current) => { const next = [...current]; if (posterIndex === 0) return next; [next[posterIndex - 1], next[posterIndex]] = [next[posterIndex], next[posterIndex - 1]]; return next; })}>[◀]</button>
                      <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => setDraft((current) => { const next = [...current]; if (posterIndex >= next.length - 1) return next; [next[posterIndex + 1], next[posterIndex]] = [next[posterIndex], next[posterIndex + 1]]; return next; })}>[▶]</button>
                      <button type="button" className="rounded border px-2 py-1 text-xs text-red-700" onClick={() => setDraft((current) => current.filter((_, itemIndex) => itemIndex !== posterIndex))}>[✕ ลบ]</button>
                    </div>
                  </div>
                ))}
                <label className="block text-sm">
                  คำค้น LINE ของหมวดนี้ เช่น กาแฟ, กาแฟสด, โอเลี้ยง
                  <input className="mt-1 h-10 w-full rounded-md border px-3 text-sm" value={keywords} onChange={(event) => setKeywords(event.target.value)} />
                </label>
                <button
                  type="button"
                  className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white"
                  disabled={busy}
                  onClick={() => {
                    if (!props.category) return;
                    setBusy(true);
                    void saveFnbCategoryPosterAlbumAction({
                      brandCode: props.brand,
                      posCatCode: props.category.code,
                      posterImageUrls: draft.map((item) => item.url),
                      posterCaptions: draft.map((item) => item.caption),
                      lineSearchKeywords: keywords.split(/[,，]/).map((item) => item.trim()).filter(Boolean),
                    }).then((saved) => {
                      if (saved.error || !saved.data.ok) {
                        toast.error(saved.error || "บันทึกใบเมนูหมวดไม่สำเร็จ");
                        return;
                      }
                      toast.success("บันทึกใบเมนูหมวดแล้ว");
                      setOpen(false);
                      router.refresh();
                    }).finally(() => setBusy(false));
                  }}
                >
                  บันทึกใบเมนูหมวด
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                {posters.map((poster) => (
                  <button key={poster.url} type="button" className="block w-full" onClick={() => setLightbox(poster.url)}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={poster.url} alt={poster.caption || props.category?.label} className="w-full rounded-xl object-contain" />
                    {poster.caption ? <p className="mt-1 text-sm text-slate-600">{poster.caption}</p> : null}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}
      {lightbox ? <PhotoLightbox src={lightbox} label={props.category.label} onClose={() => setLightbox(null)} /> : null}
    </>
  );
}

export function BrandMenuPostersButtonAndModal(props: {
  brand: "LUCKY_CUP" | "CHATORN";
  posterUrls: string[];
  isSuperAdmin: boolean;
}) {
  const router = useRouter();
  const posters = props.posterUrls.filter((url) => url.startsWith("https://")).slice(0, 4);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(posters);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!props.isSuperAdmin && posters.length === 0) return null;

  return (
    <>
      <button
        type="button"
        className="rounded-full border border-slate-900 bg-white px-3 py-2 text-sm"
        onClick={() => {
          setDraft(props.posterUrls.filter((url) => url.startsWith("https://")).slice(0, 4));
          setOpen(true);
        }}
      >
        {props.isSuperAdmin ? `🖼️ ป้ายเมนูทั้งร้าน (${posters.length}/4)` : `🖼️ ดูป้ายเมนูทั้งร้าน (${posters.length})`}
      </button>
      {open ? (
        <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 p-3 sm:items-center" onClick={() => setOpen(false)}>
          <div className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-4" onClick={(event) => event.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <p className="font-semibold">ป้ายเมนูทั้งร้าน · {props.brand === "CHATORN" ? "ชาทรตะโหมด" : "Lucky Cup"}</p>
              <button type="button" onClick={() => setOpen(false)}>✕</button>
            </div>
            {props.isSuperAdmin ? (
              <div className="space-y-3">
                <p className="text-xs text-slate-500">อัปโหลดได้สูงสุด 4 รูป สำหรับตอบลูกค้าเมื่อพิมพ์ #เมนู บน LINE OA</p>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  disabled={busy || draft.length >= 4}
                  onChange={(event) => {
                    const files = [...(event.target.files ?? [])].slice(0, Math.max(0, 4 - draft.length));
                    event.target.value = "";
                    if (files.length === 0) return;
                    setBusy(true);
                    void uploadFiles(files, props.brand, "category", "brand-board")
                      .then((urls) => setDraft((current) => [...current, ...urls].slice(0, 4)))
                      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : "อัปโหลดป้ายเมนูไม่สำเร็จ"))
                      .finally(() => setBusy(false));
                  }}
                />
                {draft.map((url, posterIndex) => (
                  <div key={`${url}-${posterIndex}`} className="space-y-2 rounded-lg border p-2">
                    <button type="button" onClick={() => setLightbox(url)}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={url} alt={`ป้ายเมนู ${posterIndex + 1}`} className="h-28 w-full rounded object-cover" />
                    </button>
                    <div className="flex gap-1">
                      <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => setDraft((current) => { const next = [...current]; if (posterIndex === 0) return next; [next[posterIndex - 1], next[posterIndex]] = [next[posterIndex], next[posterIndex - 1]]; return next; })}>[◀]</button>
                      <button type="button" className="rounded border px-2 py-1 text-xs" onClick={() => setDraft((current) => { const next = [...current]; if (posterIndex >= next.length - 1) return next; [next[posterIndex + 1], next[posterIndex]] = [next[posterIndex], next[posterIndex + 1]]; return next; })}>[▶]</button>
                      <button type="button" className="rounded border px-2 py-1 text-xs text-red-700" onClick={() => setDraft((current) => current.filter((_, itemIndex) => itemIndex !== posterIndex))}>[✕ ลบ]</button>
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    void saveFnbBrandMenuPostersAction({ brandCode: props.brand, posterUrls: draft }).then((saved) => {
                      if (saved.error || !saved.data.ok) {
                        toast.error(saved.error || "บันทึกป้ายเมนูทั้งร้านไม่สำเร็จ");
                        return;
                      }
                      toast.success("บันทึกป้ายเมนูทั้งร้านแล้ว");
                      setOpen(false);
                      router.refresh();
                    }).finally(() => setBusy(false));
                  }}
                >
                  บันทึกป้ายเมนูทั้งร้าน
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                {posters.map((url) => (
                  <button key={url} type="button" className="block w-full" onClick={() => setLightbox(url)}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={url} alt="ป้ายเมนูทั้งร้าน" className="w-full rounded-xl object-contain" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}
      {lightbox ? <PhotoLightbox src={lightbox} label="ป้ายเมนูทั้งร้าน" onClose={() => setLightbox(null)} /> : null}
    </>
  );
}
