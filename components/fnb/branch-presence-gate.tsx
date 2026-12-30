"use client";

import { useEffect, useState } from "react";
import { LiveWatermarkCamera } from "@/components/fnb/live-watermark-camera";
import { evaluateBranchGeofence } from "@/lib/system/pure/branch-geofence";

export type BranchPresenceState = {
  ready: boolean;
  gpsLat: number | null;
  gpsLng: number | null;
  gpsAccuracyM: number | null;
  checkinPhotoUrl: string;
};

export function BranchPresenceGate(props: {
  branchCode: string;
  shiftSlot: "SHIFT_1" | "SHIFT_2";
  actorName: string;
  isSuperAdmin?: boolean;
  gpsEnabled: boolean;
  branchLat: number | null;
  branchLng: number | null;
  radiusMeters: number;
  requirePhoto: boolean;
  onStateChange: (state: BranchPresenceState) => void;
}) {
  const [gpsLat, setGpsLat] = useState<number | null>(null);
  const [gpsLng, setGpsLng] = useState<number | null>(null);
  const [gpsAccuracyM, setGpsAccuracyM] = useState<number | null>(null);
  const [gpsNote, setGpsNote] = useState("");
  const [photoUrl, setPhotoUrl] = useState("");
  const [locating, setLocating] = useState(false);

  const geo = evaluateBranchGeofence({
    gpsEnabled: props.gpsEnabled,
    branchLat: props.branchLat,
    branchLng: props.branchLng,
    radiusMeters: props.radiusMeters,
    userLat: gpsLat,
    userLng: gpsLng,
  });
  const gpsReady = !props.gpsEnabled || geo.allowed;
  const photoReady = !props.requirePhoto || photoUrl.startsWith("https://");
  const ready = props.isSuperAdmin === true || (gpsReady && photoReady);

  const onStateChange = props.onStateChange;

  useEffect(() => {
    onStateChange({
      ready,
      gpsLat,
      gpsLng,
      gpsAccuracyM,
      checkinPhotoUrl: photoUrl,
    });
  }, [ready, gpsLat, gpsLng, gpsAccuracyM, photoUrl, onStateChange]);

  function applyPosition(position: GeolocationPosition) {
    setGpsLat(position.coords.latitude);
    setGpsLng(position.coords.longitude);
    setGpsAccuracyM(Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : null);
    setGpsNote("");
    setLocating(false);
  }

  function applyLocateError() {
    setGpsLat(null);
    setGpsLng(null);
    setGpsAccuracyM(null);
    setGpsNote("กรุณาเปิดอนุญาตตำแหน่งที่ตั้ง (GPS) บนมือถือเพื่อยืนยันว่าอยู่ที่หน้าร้านก่อนกดเข้ากะ");
    setLocating(false);
  }

  function locate() {
    if (!props.gpsEnabled || props.isSuperAdmin) return;
    if (!navigator.geolocation) {
      setGpsNote("เครื่องนี้ไม่รองรับ GPS กรุณาเปิดตำแหน่งที่ตั้งบนมือถือ");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(applyPosition, applyLocateError, { enableHighAccuracy: true, maximumAge: 0, timeout: 12000 });
  }

  useEffect(() => {
    if (props.isSuperAdmin || !props.gpsEnabled) return;
    if (!navigator.geolocation) return;
    let active = true;
    navigator.geolocation.getCurrentPosition(
      (position) => { if (active) applyPosition(position); },
      () => { if (active) applyLocateError(); },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 12000 },
    );
    return () => { active = false; };
  }, [props.branchCode, props.gpsEnabled, props.isSuperAdmin]);

  if (props.isSuperAdmin === true) {
    return <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">🛡️ โหมดผู้บริหาร (Super Admin) — ยกเว้นการล็อกพิกัด GPS และรูปถ่ายหน้าร้าน</p>;
  }
  if (!props.gpsEnabled && !props.requirePhoto) return null;

  const distanceLabel = geo.distanceMeters == null ? "" : Math.round(geo.distanceMeters).toLocaleString("th-TH");
  return (
    <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
      {props.gpsEnabled ? (
        <div className="space-y-2">
          {!geo.configured ? (
            <p className="text-sm text-slate-700">ℹ️ รอผู้บริหารปักหมุดพิกัดร้าน</p>
          ) : geo.allowed && geo.distanceMeters != null ? (
            <p className="text-sm font-semibold text-emerald-800">✅ อยู่ในพื้นที่ร้าน ห่าง ~{distanceLabel} ม. / รัศมีไม่เกิน {geo.radiusMeters} ม.</p>
          ) : geo.distanceMeters != null ? (
            <p className="text-sm font-semibold text-red-800">🚫 อยู่นอกพื้นที่ร้าน ห่าง ~{distanceLabel} ม.</p>
          ) : (
            <p className="text-sm text-slate-700">{locating ? "กำลังจับพิกัด GPS..." : (gpsNote || geo.error || "กำลังรอพิกัด GPS")}</p>
          )}
          <button type="button" className="rounded-lg border bg-white px-3 py-2 text-xs font-semibold" onClick={() => locate()}>🔄 จับพิกัด GPS ใหม่</button>
        </div>
      ) : null}
      {props.requirePhoto ? (
        <div className="space-y-2">
          <p className="text-xs text-slate-600">📸 ถ่ายให้เห็นเคาน์เตอร์บาร์หรือหน้าร้านจริง · ระบบรับเฉพาะรูปถ่ายสดไม่เกิน 30 นาที และบล็อกรูปซ้ำอัตโนมัติ</p>
          <LiveWatermarkCamera
            branchCode={props.branchCode}
            stage="CHECKIN"
            taskKey={props.shiftSlot}
            staffName={props.actorName}
            taskTitle="ถ่ายรูปหน้าร้านเข้ากะ"
            liveCameraOnly
            preferRearCameraCapture
            buttonLabel="📷 ถ่ายรูปหน้าร้านเข้ากะ (สดไม่เกิน 30 นาที · ห้ามรูปซ้ำ)"
            onUploaded={setPhotoUrl}
            onRemoved={() => setPhotoUrl("")}
          />
        </div>
      ) : null}
    </div>
  );
}
