"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { markFnbCameraBusy, releaseFnbCameraBusy } from "@/lib/fnb/camera-guard";
import { uploadFnbWebpPhoto } from "@/lib/fnb/webp-upload";
import { confirmStageSectionAction } from "@/lib/actions/fnb-stage";
import { postFnbInstantSave } from "@/lib/fnb/instant-client";
import { hhmm } from "@/components/fnb/section-confirm-card";
import { crewAssist, useLiveBranch } from "@/components/fnb/shift-crew-bar";
import { bangkokWeekday, nicknameFromStaff } from "@/lib/fnb/stage-progress";
import type { FnbCleaningSpot, FnbLiveCleaningLog, FnbStageConfirmation } from "@/types/fnb";

function dueToday(spot: FnbCleaningSpot, workDate: string): boolean {
  if (spot.scheduleType !== "WEEKLY") return true;
  if (spot.weekdays.length === 0) return true;
  return spot.weekdays.includes(bangkokWeekday(workDate));
}

export function AtomicCleaningChecklist(props: {
  title: string;
  stage: "OPENING" | "CLOSING";
  spots: FnbCleaningSpot[];
  confirmations: FnbStageConfirmation[];
  branch: string;
  workDate: string;
  actorSource: "desktop" | "liff";
  brand: string;
  staffName: string;
  onDone: () => void;
}) {
  const live = useLiveBranch();
  const sectionKey = props.stage === "OPENING" ? "SEC_7_CLEANING" : "CLOSE_2_CLEANING";
  const legacyPrefix = props.stage === "OPENING" ? "SEC_7_SPOT_" : "SEC_2_SPOT_";
  const [status, setStatus] = useState<Record<string, "PASSED" | "ISSUE_REPORTED">>({});
  const [local, setLocal] = useState<Record<string, FnbLiveCleaningLog>>({});
  const [missingId, setMissingId] = useState("");
  const [savingId, setSavingId] = useState("");
  const [spotState, setSpotState] = useState<Record<string, "UPLOADING" | "SAVED">>({});
  const [pending, setPending] = useState(false);
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState("");
  const [askReason, setAskReason] = useState(false);
  const [expandedSpotId, setExpandedSpotId] = useState("");
  const [uploadingId, setUploadingId] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const activeSpotRef = useRef<FnbCleaningSpot | null>(null);
  const due = props.spots.filter((spot) => dueToday(spot, props.workDate));
  const logs = (live.snapshot?.cleaningSpotLogs ?? []).filter((row) => row.stageCode === props.stage);
  const savedSection = (live.snapshot?.confirmations ?? props.confirmations).find((row) => row.sectionKey === sectionKey) ?? null;
  const viewerId = live.snapshot?.viewer.userId ?? "";
  const inCrew = (live.snapshot?.rosters ?? []).some((roster) => roster.members.some((member) => member.userId === viewerId));
  const canRevise = live.snapshot?.viewer.isSuperAdmin === true || live.snapshot?.viewer.workspaceRole === "FNB_BRANCH_MANAGER" || inCrew;
  function logOf(spotId: string): FnbLiveCleaningLog | null {
    return local[spotId] ?? logs.find((row) => row.spotId === spotId) ?? null;
  }
  function photoOf(spot: FnbCleaningSpot): string {
    const shot = logOf(spot.id)?.photoUrls[0];
    if (shot) return shot;
    return props.confirmations.find((row) => row.sectionKey === `${legacyPrefix}${spot.id}`)?.photoUrls[0] ?? "";
  }
  function flagOf(spot: FnbCleaningSpot): "PASSED" | "ISSUE_REPORTED" {
    if (status[spot.id]) return status[spot.id];
    const remote = logOf(spot.id)?.statusFlag;
    return remote === "ISSUE_REPORTED" ? "ISSUE_REPORTED" : "PASSED";
  }
  const doneCount = due.filter((spot) => Boolean(photoOf(spot))).length;
  async function persist(spot: FnbCleaningSpot, flag: "PASSED" | "ISSUE_REPORTED", photoUrl: string) {
    if (!photoUrl) { setSavingId(""); return; }
    setSavingId(spot.id);
    setSpotState((current) => ({ ...current, [spot.id]: "UPLOADING" }));
    const saved = await postFnbInstantSave({
      action: "CLEANING_SPOT",
      branchCode: props.branch,
      workDate: props.workDate,
      stageCode: props.stage,
      spotId: spot.id,
      statusFlag: flag,
      photoUrl,
    });
    setSavingId("");
    if (!saved.ok) { setSpotState((current) => { const next = { ...current }; delete next[spot.id]; return next; }); toast.error(saved.error || "บันทึกจุดนี้ไม่สำเร็จ"); return; }
    setSpotState((current) => ({ ...current, [spot.id]: "SAVED" }));
    setLocal((current) => ({
      ...current,
      [spot.id]: {
        id: spot.id,
        spotId: spot.id,
        stageCode: props.stage,
        spotNameTh: spot.spotNameTh,
        statusFlag: flag,
        photoUrls: [photoUrl],
        checkedByName: saved.staffName || props.staffName,
        checkedAt: saved.checkedAt || new Date().toISOString(),
      },
    }));
    setMissingId("");
    setExpandedSpotId("");
    toast.success(`บันทึก ${spot.spotNameTh} แล้ว`);
    void live.refresh();
    props.onDone();
    const complete = due.every((item) => item.id === spot.id ? Boolean(photoUrl) : Boolean(photoOf(item)));
    if (complete && !savedSection) void confirmSection();
  }
  async function confirmSection() {
    if (pending) return;
    const missing = due.find((spot) => !photoOf(spot));
    if (missing) {
      setMissingId(missing.id);
      document.getElementById(`clean-${missing.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      toast.error(`ยังขาดรูปความสะอาดจุดที่: ${missing.spotNameTh}`);
      return;
    }
    if (due.length === 0) { toast.error("สาขานี้ยังไม่มีจุดความสะอาดที่ถึงรอบวันนี้"); return; }
    setPending(true);
    const photos = due.map((spot) => photoOf(spot)).filter(Boolean);
    const assist = crewAssist(live);
    const confirmed = await confirmStageSectionAction({
      branchCode: props.branch,
      workDate: props.workDate,
      stageCode: props.stage,
      sectionKey,
      sectionTitle: props.stage === "OPENING" ? "หมวดที่ 7: ความสะอาดเปิดร้าน" : "หมวดที่ 2: ความสะอาดและล้างอุปกรณ์ปิดร้าน",
      photoUrls: photos,
      actorSource: props.actorSource,
      brandLock: props.brand,
      shiftSlot: props.stage === "CLOSING" ? "SHIFT_2" : "SHIFT_1",
      isEdit: Boolean(savedSection) || assist.isEdit,
      editReason: savedSection ? "ยืนยันความสะอาดอีกครั้ง" : "",
      assistReason: assist.assistReason,
      payload: {
        spots: due.map((spot) => ({
          id: spot.id,
          name: spot.spotNameTh,
          status: flagOf(spot),
          photoUrl: photoOf(spot),
          checkedByName: logOf(spot.id)?.checkedByName || props.staffName,
          checkedAt: logOf(spot.id)?.checkedAt || "",
        })),
      },
    });
    setPending(false);
    if (confirmed.error || !confirmed.data.ok) { toast.error(confirmed.error || "ยืนยันหมวดความสะอาดไม่สำเร็จ"); return; }
    toast.success(props.stage === "OPENING" ? "บันทึกยืนยันหมวดที่ 7 แล้ว" : "บันทึกยืนยันความสะอาดปิดร้านแล้ว");
    setEditing(false);
    void live.refresh();
    props.onDone();
  }
  function openCamera(spot: FnbCleaningSpot) {
    activeSpotRef.current = spot;
    markFnbCameraBusy(25_000);
    inputRef.current?.click();
  }
  async function onSharedCapture(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    const spot = activeSpotRef.current;
    if (!file || !spot) { releaseFnbCameraBusy(4_000); return; }
    const assisted = document.documentElement.dataset.fnbAssisted === "1";
    if (!assisted && file.lastModified > 0 && Date.now() - file.lastModified > 300_000) {
      releaseFnbCameraBusy(4_000);
      toast.error("กรุณาถ่ายรูปสดจากกล้อง ณ ปัจจุบัน ห้ามเลือกรูปเก่าในเครื่อง");
      return;
    }
    setUploadingId(spot.id);
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    let bitmap: ImageBitmap | null = null;
    try {
      try { bitmap = await createImageBitmap(file, { resizeWidth: 960, resizeQuality: "medium" }); }
      catch { bitmap = await createImageBitmap(file); }
      const scale = Math.min(1, 960 / Math.max(bitmap.width, bitmap.height, 1));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      if (!ctx) throw new Error("เตรียมภาพไม่สำเร็จ");
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      bitmap = null;
      const stamped = new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
      ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
      ctx.fillRect(0, canvas.height - 36, canvas.width, 36);
      ctx.fillStyle = "#ffffff";
      ctx.font = "14px sans-serif";
      ctx.fillText(`${stamped} | ${props.branch} | ${props.staffName || "-"} | ${spot.spotNameTh}`.slice(0, 90), 8, canvas.height - 12);
      const jpeg = await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("บันทึกรูปไม่สำเร็จ")), "image/jpeg", 0.76));
      const uploaded = await uploadFnbWebpPhoto(jpeg, props.branch);
      await persist(spot, flagOf(spot), uploaded.publicUrl);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "อัปโหลดรูปไม่สำเร็จ");
    } finally {
      bitmap?.close();
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      canvas.width = 0;
      canvas.height = 0;
      setUploadingId("");
      releaseFnbCameraBusy(4_000);
    }
  }
  const locked = Boolean(savedSection) && !editing;
  const buttonLabel = props.stage === "OPENING"
    ? "✅ บันทึกยืนยันหมวดที่ 7 (ความสะอาดเปิดร้านครบทุกจุด)"
    : "✅ บันทึกยืนยันความสะอาดปิดร้าน";
  return (
    <article className="space-y-2">
      <h3 className="font-semibold">{props.title}</h3>
      {locked && savedSection ? <LockedCleaning row={savedSection} spots={due} logs={logs} /> : (
        <>
          {due.length === 0 ? <p className="text-sm text-slate-500">สาขานี้ยังไม่มีจุดความสะอาดที่ถึงรอบวันนี้ — เพิ่มได้ที่ตั้งค่า SOP</p> : null}
          <p className="text-sm font-medium">ถ่ายแล้ว {doneCount} / {due.length} จุด</p>
          <input ref={inputRef} type="file" accept="image/*" capture="environment" className="sr-only" onChange={(event) => { void onSharedCapture(event); }} />
          {due.map((spot) => {
            const saved = logOf(spot.id);
            const photo = photoOf(spot);
            const flag = flagOf(spot);
            const open = !photo || expandedSpotId === spot.id;
            const uploading = uploadingId === spot.id;
            if (!open) {
              return (
                <div key={spot.id} id={`clean-${spot.id}`} className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500 bg-emerald-50 px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium">{flag === "ISSUE_REPORTED" ? `⚠️ ${spot.spotNameTh} · แจ้งซ่อม` : `✅ ${spot.spotNameTh}`}</p>
                    <p className="text-xs text-emerald-800">บันทึกแล้ว · {saved?.checkedByName || props.staffName} ({hhmm(saved?.checkedAt || "")})</p>
                  </div>
                  <span className="flex shrink-0 gap-1">
                    <button type="button" className="rounded-md border bg-white px-2 py-1 text-xs" onClick={() => setExpandedSpotId(spot.id)}>🖼️ ดูรูป</button>
                    <button type="button" className="rounded-md border bg-white px-2 py-1 text-xs" onClick={() => openCamera(spot)}>📸 ถ่ายใหม่</button>
                  </span>
                </div>
              );
            }
            return (
              <div key={spot.id} id={`clean-${spot.id}`} className={`rounded-lg border p-3 text-sm ${missingId === spot.id ? "border-red-600 bg-red-50 ring-2 ring-red-600" : photo ? "border-emerald-500 bg-emerald-50" : "border-transparent bg-slate-50"}`}>
                <p className="font-medium">{spot.spotNameTh}</p>
                <div className="mt-1 flex flex-wrap gap-2">
                  <button type="button" className={`rounded-full px-2 py-1 ${flag === "PASSED" ? "bg-emerald-700 text-white" : "bg-white"}`} onClick={() => { setStatus((current) => ({ ...current, [spot.id]: "PASSED" })); if (photo) void persist(spot, "PASSED", photo); }}>{props.stage === "CLOSING" ? "✓ ล้าง/ทำความสะอาดเรียบร้อย" : "✅ สะอาดพร้อมเปิด"}</button>
                  <button type="button" className={`rounded-full px-2 py-1 ${flag === "ISSUE_REPORTED" ? "bg-amber-600 text-white" : "bg-white"}`} onClick={() => { setStatus((current) => ({ ...current, [spot.id]: "ISSUE_REPORTED" })); if (photo) void persist(spot, "ISSUE_REPORTED", photo); }}>⚠️ พบจุดชำรุด/แจ้งซ่อม</button>
                </div>
                {photo && expandedSpotId === spot.id ? <img src={photo} alt="" loading="lazy" decoding="async" className="mt-2 h-24 w-24 rounded object-cover" /> : null}
                <button type="button" className="mt-2 rounded-xl bg-slate-900 px-3 py-3 text-sm font-semibold text-white disabled:opacity-60" disabled={uploading} onClick={() => openCamera(spot)}>{uploading ? "⏳ กำลังอัปโหลดและบันทึกจุดนี้..." : "📸 เปิดกล้องถ่ายรูปสด"}</button>
              </div>
            );
          })}
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-sm font-semibold">ถ่ายรูปบันทึกแล้ว {doneCount} / {due.length} จุด</p>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200">
              <div className="h-2 rounded-full bg-emerald-600" style={{ width: `${due.length ? Math.round((doneCount / due.length) * 100) : 0}%` }} />
            </div>
            {due.length > 0 && doneCount === due.length ? <p className="mt-2 rounded-lg bg-emerald-100 px-3 py-2 text-sm font-semibold text-emerald-900">🎉 บันทึกรูปความสะอาดครบ {due.length}/{due.length} จุด และยืนยันหมวดให้อัตโนมัติเรียบร้อยแล้ว!</p> : null}
            <button type="button" className="mt-3 rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm font-semibold text-white disabled:opacity-60" disabled={pending} onClick={() => void confirmSection()}>{pending ? "กำลังบันทึก..." : buttonLabel}</button>
          </div>
        </>
      )}
      {locked && canRevise ? <button type="button" className="font-semibold underline" onClick={() => setAskReason(true)}>✏️ แก้ไขพร้อมระบุเหตุผล</button> : null}
      {askReason ? (
        <div className="grid gap-2 rounded-xl border p-3">
          <input className="h-10 rounded-md border px-2 text-sm" value={reason} placeholder="เหตุผลอย่างน้อย 3 ตัวอักษร" onChange={(event) => setReason(event.target.value)} />
          <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" onClick={() => {
            if (!live.armAssist(reason)) { toast.error("ระบุเหตุผลการเข้าช่วยเหลือ/แก้ไข (อย่างน้อย 3 ตัวอักษร)"); return; }
            setEditing(true);
            setAskReason(false);
          }}>ยืนยันและแก้ไขหมวดนี้</button>
        </div>
      ) : null}
    </article>
  );
}

export const CleaningSpots = AtomicCleaningChecklist;

function LockedCleaning(props: { row: FnbStageConfirmation; spots: FnbCleaningSpot[]; logs: FnbLiveCleaningLog[] }) {
  const live = useLiveBranch();
  const [zoom, setZoom] = useState("");
  const nick = (name: string) => nicknameFromStaff(name, live.snapshot?.staffOptions ?? []);
  const raw = Array.isArray(props.row.payload.spots) ? props.row.payload.spots : [];
  const fromPayload = raw.flatMap((item) => {
    const rec = item && typeof item === "object" ? item as Record<string, unknown> : null;
    if (!rec) return [];
    const id = String(rec.id ?? rec.spotId ?? "");
    const spot = props.spots.find((row) => row.id === id);
    const log = props.logs.find((row) => row.spotId === id || row.spotNameTh === spot?.spotNameTh);
    const photo = String(rec.photoUrl ?? rec.photo_url ?? rec.photo ?? log?.photoUrls[0] ?? "");
    const name = String(rec.name ?? rec.spotNameTh ?? rec.spot_name_th ?? spot?.spotNameTh ?? log?.spotNameTh ?? "");
    return [{ name: name || spot?.spotNameTh || "จุดตรวจ", photo, by: nick(String(rec.checkedByName ?? log?.checkedByName ?? props.row.confirmedByName)) }];
  });
  const cards = fromPayload.length > 0 ? fromPayload : props.spots.map((spot) => {
    const log = props.logs.find((row) => row.spotId === spot.id);
    return { name: log?.spotNameTh || spot.spotNameTh, photo: log?.photoUrls[0] || "", by: nick(log?.checkedByName || props.row.confirmedByName) };
  });
  return (
    <div className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-950">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {cards.map((card) => (
          <button key={`${card.name}-${card.photo}`} type="button" className="rounded-lg bg-white p-2 text-left" onClick={() => card.photo && setZoom(card.photo)}>
            {card.photo ? <img src={card.photo} alt={card.name} className="h-20 w-full rounded object-cover" /> : <div className="flex h-20 items-center justify-center bg-slate-100 text-xs">ไม่มีรูป</div>}
            <p className="mt-1 text-xs font-medium">{card.name}</p>
            <p className="text-[10px] text-slate-500">{card.by}</p>
          </button>
        ))}
      </div>
      <p className="mt-2">✅ บันทึกยืนยันแล้วโดย: {nick(props.row.confirmedByName)} · {hhmm(props.row.confirmedAt)}</p>
      {zoom ? <button type="button" className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setZoom("")}><img src={zoom} alt="" className="max-h-full max-w-full rounded" /></button> : null}
    </div>
  );
}
