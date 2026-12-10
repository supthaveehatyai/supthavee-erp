"use client";

import { useState } from "react";
import { toast } from "sonner";
import { LiveWatermarkCamera } from "@/components/fnb/live-watermark-camera";
import { PhotoLightbox } from "@/components/fnb/photo-attachment-slot";
import { confirmStageSectionAction } from "@/lib/actions/fnb-stage";
import { clearSectionDraft, readSectionDraft, writeSectionDraft } from "@/lib/fnb/instant-client";
import { crewAssist, useLiveBranch } from "@/components/fnb/shift-crew-bar";
import { useSectionAuthor } from "@/components/fnb/section-author-picker";
import { bangkokClock } from "@/lib/fnb/stage-progress";
import type { FnbStageConfirmation } from "@/types/fnb";

function money(amount: number): string {
  return amount.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function CashFloatConfirm(props: {
  title: string;
  sectionKey: string;
  stage: "OPENING" | "CLOSING";
  expected: number;
  branch: string;
  workDate: string;
  actorSource: "desktop" | "liff";
  brand: string;
  staffName: string;
  saved: FnbStageConfirmation | null;
  onDone: () => void;
}) {
  const live = useLiveBranch();
  const author = useSectionAuthor();
  const [editing, setEditing] = useState(false);
  const draft = readSectionDraft(props.branch, props.workDate, props.sectionKey);
  const [counted, setCounted] = useState(props.saved?.numericAmount != null ? String(props.saved.numericAmount) : draft.counted || String(props.expected));
  const [photo, setPhoto] = useState(props.saved?.photoUrls[0] || draft.photo || "");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [zoom, setZoom] = useState("");
  const locked = Boolean(props.saved) && !editing;
  const amount = Number(counted);
  const mismatch = Number.isFinite(amount) && Math.abs(amount - props.expected) > 0.009;
  if (locked && props.saved) {
    const shot = props.saved.photoUrls[0];
    return (
      <div className="space-y-2 rounded-lg bg-emerald-50 p-3 text-sm leading-6 text-emerald-900">
        {shot ? <button type="button" data-nav="1" onClick={() => setZoom(shot)}><img src={shot} alt="" className="h-24 w-24 rounded-lg object-cover" /></button> : null}
        <p>✅ ยืนยันเงินสดในเก๊ะ {money(props.saved.numericAmount ?? props.expected)} บาท</p>
        <p>โดย: {props.saved.confirmedByName} · เวลา {bangkokClock(props.saved.confirmedAt)}</p>
        <button type="button" className="rounded-md border border-emerald-700 px-3 py-1" onClick={() => setEditing(true)}>✏️ แก้ไขพร้อมระบุสาเหตุ</button>
        {zoom ? <PhotoLightbox src={zoom} label="รูปเงินสดในเก๊ะ" onClose={() => setZoom("")} /> : null}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <p className="text-sm">วงเงินมาตรฐาน: {money(props.expected)} บาท</p>
      <label className="text-sm">ยอดเงินสดที่นับได้จริงในเก๊ะ (บาท)
        <input className="mt-1 h-10 w-32 rounded-md border px-2 text-sm" type="number" min="0" step="0.01" value={counted} onChange={(event) => setCounted(event.target.value)} />
      </label>
      {mismatch ? <label className="block text-sm">สาเหตุที่เงินทอนในเก๊ะไม่ตรง *<input className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={reason} onChange={(event) => setReason(event.target.value)} /></label> : null}
      {editing ? <label className="block text-sm">สาเหตุการแก้ไข *<input className="mt-1 h-10 w-full rounded-md border px-2 text-sm" value={reason} onChange={(event) => setReason(event.target.value)} /></label> : null}
      <LiveWatermarkCamera branchCode={props.branch} stage={props.stage} staffName={props.staffName} taskTitle={props.title} liveCameraOnly value={photo} onUploadingChange={setUploadingPhoto} onUploaded={(url) => { setPhoto(url); writeSectionDraft(props.branch, props.workDate, props.sectionKey, { photo: url, counted }); }} onRemoved={() => { setPhoto(""); writeSectionDraft(props.branch, props.workDate, props.sectionKey, { photo: "", counted }); }} />
      {uploadingPhoto ? <p className="text-sm">⏳ กำลังอัปโหลดรูป...</p> : null}
      <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white disabled:opacity-60" disabled={submitting || uploadingPhoto} onClick={() => {
        if (submitting || uploadingPhoto) return;
        if (!photo) { toast.error("ถ่ายรูปเงินในเก๊ะสดก่อนยืนยัน"); return; }
        if (mismatch && reason.trim().length < 3) { toast.error("ระบุสาเหตุที่เงินทอนในเก๊ะไม่ตรง"); return; }
        if (editing && reason.trim().length < 3) { toast.error("ระบุสาเหตุการแก้ไข"); return; }
        setSubmitting(true);
        void confirmStageSectionAction({
          branchCode: props.branch,
          workDate: props.workDate,
          stageCode: props.stage,
          sectionKey: props.sectionKey,
          sectionTitle: props.title,
          numericAmount: amount,
          expectedAmount: props.expected,
          varianceReason: mismatch ? reason : "",
          photoUrls: [photo],
          actorSource: props.actorSource,
          brandLock: props.brand,
          clientShiftSlot: live.shiftSlot,
          enteredByName: author.name,
          isEdit: editing,
          editReason: editing ? reason : "",
          assistReason: crewAssist(live).assistReason,
          shiftSlot: props.stage === "CLOSING" ? "SHIFT_2" : "SHIFT_1",
        }).then((saved) => {
          if (!saved.error && saved.data.ok) { clearSectionDraft(props.branch, props.workDate, props.sectionKey); setPhoto(""); void live.refresh(); }
          if (saved.error || !saved.data.ok) toast.error(saved.error || "ยืนยันเงินในเก๊ะไม่สำเร็จ");
          else { toast.success("ยืนยันการนับเงินในเก๊ะแล้ว"); setEditing(false); props.onDone(); }
        }).finally(() => setSubmitting(false));
      }}>{uploadingPhoto ? "⏳ กำลังอัปโหลดรูป..." : submitting ? "⏳ กำลังบันทึก..." : "✅ ยืนยันการนับเงินในเก๊ะ"}</button>
    </div>
  );
}
