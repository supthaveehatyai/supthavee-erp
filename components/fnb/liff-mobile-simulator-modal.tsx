"use client";

import { useEffect, useMemo, useState } from "react";
import { listFnbBranchOptionsAction } from "@/lib/actions/fnb-operations";
import type { FnbBrandCode, FnbBranchOption } from "@/types/fnb";

const VIEWPORTS = {
  IPHONE: { width: 390, height: 844, label: "390×844 (iPhone)" },
  ANDROID: { width: 360, height: 800, label: "360×800 (Android)" },
  LARGE: { width: 430, height: 932, label: "430×932 (จอใหญ่)" },
} as const;

type SimRole = "FNB_STORE_STAFF" | "FNB_BRANCH_MANAGER";
type SimStage = "GATE" | "SHIFT_1" | "SHIFT_2";
type ViewportKey = keyof typeof VIEWPORTS;

export function LiffMobileSimulatorModal(props: {
  initialBrand: FnbBrandCode;
  initialBranch?: string;
  allowedBrands: FnbBrandCode[];
}) {
  const allowed = props.allowedBrands.length > 0 ? props.allowedBrands : (["LUCKY_CUP", "CHATORN"] as FnbBrandCode[]);
  const [open, setOpen] = useState(false);
  const [simBrand, setSimBrand] = useState<FnbBrandCode>(allowed.includes(props.initialBrand) ? props.initialBrand : allowed[0] || "LUCKY_CUP");
  const [simBranch, setSimBranch] = useState(props.initialBranch || "");
  const [simRole, setSimRole] = useState<SimRole>("FNB_STORE_STAFF");
  const [simStage, setSimStage] = useState<SimStage>("GATE");
  const [viewport, setViewport] = useState<ViewportKey>("IPHONE");
  const [reloadKey, setReloadKey] = useState(0);
  const [branches, setBranches] = useState<FnbBranchOption[]>([]);

  useEffect(() => {
    if (!open) return;
    void listFnbBranchOptionsAction().then((loaded) => setBranches(loaded.data));
  }, [open]);

  const brandBranches = useMemo(
    () => branches.filter((item) => item.brand_code === simBrand && item.branch_status !== "INACTIVE"),
    [branches, simBrand],
  );

  useEffect(() => {
    if (!open) return;
    if (simBranch && brandBranches.some((item) => item.branch_code === simBranch)) return;
    const preferred = props.initialBranch && brandBranches.some((item) => item.branch_code === props.initialBranch) ? props.initialBranch : "";
    setSimBranch(preferred || brandBranches[0]?.branch_code || "");
  }, [brandBranches, open, props.initialBranch, simBranch]);

  const vp = VIEWPORTS[viewport];
  const src = `/liff/${simBrand === "CHATORN" ? "chatorn" : "luckycup"}?branch=${encodeURIComponent(simBranch)}&sim=1&simRole=${simRole}&simStage=${simStage}&simSafe=1`;

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="rounded-full border border-slate-900 bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs hover:bg-slate-800">📱 จำลองหน้าจอมือถือพนักงาน LIFF</button>
      {open ? (
        <div className="fixed inset-0 z-[80] flex flex-col bg-slate-950/80 p-3">
          <div className="mb-3 flex flex-wrap items-end gap-3 rounded-2xl bg-white p-3 text-sm">
            <label className="space-y-1">
              <span className="block text-xs font-semibold text-slate-600">แบรนด์</span>
              <select className="min-w-36 rounded-lg border bg-white px-2 py-1.5 text-slate-900" value={simBrand} onChange={(event) => setSimBrand(event.target.value === "CHATORN" ? "CHATORN" : "LUCKY_CUP")}>
                {allowed.includes("LUCKY_CUP") ? <option value="LUCKY_CUP">Lucky Cup</option> : null}
                {allowed.includes("CHATORN") ? <option value="CHATORN">ชาทรตะโหมด</option> : null}
              </select>
            </label>
            <label className="space-y-1">
              <span className="block text-xs font-semibold text-slate-600">สาขา</span>
              <select className="min-w-52 rounded-lg border bg-white px-2 py-1.5 text-slate-900" value={simBranch} onChange={(event) => setSimBranch(event.target.value)}>
                {brandBranches.length === 0 ? <option value="">กำลังโหลดสาขา...</option> : brandBranches.map((item) => <option key={item.branch_code} value={item.branch_code}>{item.branch_code} {item.branch_name_th}</option>)}
              </select>
            </label>
            <label className="space-y-1">
              <span className="block text-xs font-semibold text-slate-600">มุมมองบทบาท</span>
              <select className="rounded-lg border px-2 py-1.5" value={simRole} onChange={(event) => setSimRole(event.target.value === "FNB_BRANCH_MANAGER" ? "FNB_BRANCH_MANAGER" : "FNB_STORE_STAFF")}>
                <option value="FNB_STORE_STAFF">🧑‍🍳 พนักงานหน้าร้าน / บาริสต้า</option>
                <option value="FNB_BRANCH_MANAGER">🛡️ หัวหน้ากะ / ผู้จัดการสาขา</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="block text-xs font-semibold text-slate-600">ช่วงกะที่จำลอง</span>
              <select className="rounded-lg border px-2 py-1.5" value={simStage} onChange={(event) => setSimStage(event.target.value === "SHIFT_1" || event.target.value === "SHIFT_2" ? event.target.value : "GATE")}>
                <option value="GATE">🚪 หน้าแรกก่อนเข้ากะ</option>
                <option value="SHIFT_1">☀️ ในกะเช้า — เปิดร้าน/ส่งกะแรก</option>
                <option value="SHIFT_2">🌤️ ในกะบ่าย — รับเก๊ะ/ปิดร้าน</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="block text-xs font-semibold text-slate-600">ขนาดหน้าจอ</span>
              <select className="rounded-lg border px-2 py-1.5" value={viewport} onChange={(event) => setViewport(event.target.value === "ANDROID" || event.target.value === "LARGE" ? event.target.value : "IPHONE")}>
                <option value="IPHONE">{VIEWPORTS.IPHONE.label}</option>
                <option value="ANDROID">{VIEWPORTS.ANDROID.label}</option>
                <option value="LARGE">{VIEWPORTS.LARGE.label}</option>
              </select>
            </label>
            <span className="rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900">🛡️ โหมดสำรวจปลอดภัย (ไม่แย่งที่นั่งกะ · บล็อกบันทึกทับข้อมูลจริง)</span>
            <button type="button" className="rounded-lg border px-3 py-1.5 text-xs font-semibold" onClick={() => setReloadKey((value) => value + 1)}>🔄 รีโหลด</button>
            <button type="button" className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white" onClick={() => setOpen(false)}>✕ ปิด</button>
          </div>
          <div className="flex min-h-0 flex-1 items-start justify-center overflow-auto">
            <div className="rounded-[2.2rem] border-[10px] border-slate-900 bg-white shadow-2xl overflow-hidden">
              <iframe key={reloadKey} src={src} style={{ width: vp.width, height: vp.height }} className="max-w-full border-0 bg-white" title="จำลองหน้าจอมือถือพนักงาน LIFF" />
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
