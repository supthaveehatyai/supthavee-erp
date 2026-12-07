"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { archiveBarSauceConfigAction, archiveEquipmentHeadAction, listBarSauceConfigsAction, listEquipmentHeadsAction, saveBarSauceConfigAction, saveEquipmentHeadAction, syncEquipmentHeadsToBrandBranchesAction } from "@/lib/actions/fnb-opening-precision";
import { setBarSauceAvailabilityAction } from "@/lib/actions/fnb-shortage";
import type { FnbEquipmentHead } from "@/types/fnb";

export function OpeningPrecisionSettings(props: { brand: string; branch: string; items: { id: string; short_code: string; name_th: string }[] }) {
  const [heads, setHeads] = useState<FnbEquipmentHead[]>([]);
  const [sauces, setSauces] = useState<{ id: string; itemId: string; code: string; nameTh: string; container: string; openedDays: number; unopenedDays: number; isActive: boolean; archiveReason: string; availabilityMode: string; shortageNote: string }[]>([]);
  const [pauseNote, setPauseNote] = useState("");
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState("");
  const [pending, start] = useTransition();
  function reload() {
    start(async () => {
      const [headRows, sauceRows] = await Promise.all([
        listEquipmentHeadsAction(props.brand, props.branch),
        listBarSauceConfigsAction(props.brand),
      ]);
      setHeads(headRows.data ?? []);
      setSauces(sauceRows.data ?? []);
    });
  }
  useEffect(() => { reload(); }, [props.brand, props.branch]);
  const activeHeads = heads.filter((head) => head.isActive);
  const archivedHeads = heads.filter((head) => head.id && !head.isActive);
  const activeSauces = sauces.filter((row) => row.isActive);
  const archivedSauces = sauces.filter((row) => !row.isActive);
  return (
    <div className="space-y-4">
      <section className="space-y-2 rounded-xl border bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="font-semibold">หัวอุปกรณ์มาตรฐาน (หมวดที่ 2)</h2>
          <button type="button" className="rounded-md border px-2 py-1 text-xs text-slate-700" disabled={pending} onClick={() => {
            if (!window.confirm("ใช้มาตรฐานหัวอุปกรณ์และเกณฑ์ช็อตกาแฟของสาขานี้กับทุกสาขาที่เปิดอยู่ในแบรนด์?")) return;
            start(async () => {
              const saved = await syncEquipmentHeadsToBrandBranchesAction({ brandCode: props.brand, sourceBranchCode: props.branch });
              if (saved.error) toast.error(saved.error);
              else toast.success(`ใช้มาตรฐานกับ ${saved.data?.branchCount ?? 0} สาขาแล้ว`);
            });
          }}>[ 🔄 ใช้มาตรฐานชุดนี้กับทุกสาขาในแบรนด์ ]</button>
        </div>
        {activeHeads.map((head) => (
          <form key={head.headCode} className="grid gap-2 border-t py-2 md:grid-cols-4" onSubmit={(event) => {
            event.preventDefault();
            const body = new FormData(event.currentTarget);
            start(async () => {
              const saved = await saveEquipmentHeadAction({
                id: head.id || undefined,
                brandCode: props.brand,
                branchCode: props.branch,
                headCode: head.headCode,
                headType: head.headType,
                label: String(body.get("label") ?? head.label),
                linkedItemCode: String(body.get("item") ?? head.linkedItemCode),
                targetDoseG: Number(body.get("dose") ?? head.targetDoseG),
                minExtractSec: Number(body.get("minSec") ?? head.minExtractSec),
                maxExtractSec: Number(body.get("maxSec") ?? head.maxExtractSec),
                minYieldG: Number(body.get("minYield") ?? head.minYieldG),
                maxYieldG: Number(body.get("maxYield") ?? head.maxYieldG),
                maxPhotos: head.maxPhotos || 4,
                syrupToleranceG: Number(body.get("tolerance") ?? head.syrupToleranceG),
              });
              if (saved.error) toast.error(saved.error);
              else { toast.success("บันทึกหัวอุปกรณ์แล้ว"); reload(); }
            });
          }}>
            <label className="block text-xs text-slate-500">ชื่อหัวอุปกรณ์
              <input name="label" className="mt-1 h-9 w-full rounded-md border px-2 text-sm text-slate-900" defaultValue={head.label} />
            </label>
            <label className="block text-xs text-slate-500">รหัสวัตถุดิบ
              <input name="item" className="mt-1 h-9 w-full rounded-md border px-2 text-sm text-slate-900" defaultValue={head.linkedItemCode} />
            </label>
            {head.headType === "COFFEE" ? <>
              <label className="block text-xs text-slate-500">โดสเป้าหมาย (g)
                <input name="dose" type="number" className="mt-1 h-9 w-full rounded-md border px-2 text-sm text-slate-900" defaultValue={head.targetDoseG} />
              </label>
              <label className="block text-xs text-slate-500">เวลาสกัดต่ำสุด (วิ)
                <input name="minSec" type="number" className="mt-1 h-9 w-full rounded-md border px-2 text-sm text-slate-900" defaultValue={head.minExtractSec} />
              </label>
              <label className="block text-xs text-slate-500">เวลาสกัดสูงสุด (วิ)
                <input name="maxSec" type="number" className="mt-1 h-9 w-full rounded-md border px-2 text-sm text-slate-900" defaultValue={head.maxExtractSec} />
              </label>
              <label className="block text-xs text-slate-500">น้ำกาแฟต่ำสุด (g)
                <input name="minYield" type="number" className="mt-1 h-9 w-full rounded-md border px-2 text-sm text-slate-900" defaultValue={head.minYieldG} />
              </label>
              <label className="block text-xs text-slate-500">น้ำกาแฟสูงสุด (g)
                <input name="maxYield" type="number" className="mt-1 h-9 w-full rounded-md border px-2 text-sm text-slate-900" defaultValue={head.maxYieldG} />
              </label>
            </> : <label className="block text-xs text-slate-500">ค่าคลาดเคลื่อนยอมรับได้ (±g)
              <input name="tolerance" type="number" step="0.1" className="mt-1 h-9 w-full rounded-md border px-2 text-sm text-slate-900" defaultValue={head.syrupToleranceG} />
            </label>}
            <button className="rounded-md bg-slate-900 px-3 text-sm text-white" disabled={pending}>บันทึก</button>
            {head.id ? <button type="button" className="text-sm underline" onClick={() => {
              if (!window.confirm(`ยืนยันระงับหัวอุปกรณ์ ${head.label}?`)) return;
              setTarget(`head:${head.id}`);
            }}>ระงับ</button> : null}
          </form>
        ))}
        <form className="grid gap-2 border-t pt-3 md:grid-cols-4" onSubmit={(event) => {
          event.preventDefault();
          const body = new FormData(event.currentTarget);
          start(async () => {
            const saved = await saveEquipmentHeadAction({
              brandCode: props.brand,
              branchCode: props.branch,
              headCode: String(body.get("code") ?? ""),
              headType: String(body.get("type") ?? "COFFEE") === "SYRUP" ? "SYRUP" : "COFFEE",
              label: String(body.get("label") ?? ""),
              linkedItemCode: String(body.get("item") ?? ""),
              targetDoseG: 20,
              minExtractSec: 22,
              maxExtractSec: 28,
              minYieldG: 38,
              maxYieldG: 40,
              maxPhotos: 4,
              syrupToleranceG: 1,
            });
            if (saved.error) toast.error(saved.error);
            else { toast.success("เพิ่มหัวอุปกรณ์แล้ว"); reload(); }
          });
        }}>
          <input name="code" className="h-9 rounded-md border px-2 text-sm" placeholder="รหัสหัว เช่น COFFEE_L" required />
          <input name="label" className="h-9 rounded-md border px-2 text-sm" placeholder="ชื่อหัว" required />
          <select name="type" className="h-9 rounded-md border px-2 text-sm"><option value="COFFEE">เครื่องชงกาแฟ</option><option value="SYRUP">เครื่องจ่ายน้ำเชื่อม</option></select>
          <input name="item" className="h-9 rounded-md border px-2 text-sm" placeholder="รหัสวัตถุดิบ CF / / / G" />
          <button className="rounded-md border px-3 text-sm" disabled={pending}>เพิ่มหัวอุปกรณ์</button>
        </form>
        {archivedHeads.length > 0 ? <p className="text-xs text-slate-400">หัวอุปกรณ์ที่ระงับ ({archivedHeads.length}): {archivedHeads.map((head) => `${head.label} (สาเหตุ: ${head.archiveReason || "-"})`).join(" · ")}</p> : null}
      </section>
      <section className="space-y-2 rounded-xl border bg-white p-4">
        <h2 className="font-semibold">รายการซอสและท็อปปิ้งเปิดใช้หน้าบาร์ (หมวดที่ 3)</h2>
        <form className="grid gap-2 md:grid-cols-5" onSubmit={(event) => {
          event.preventDefault();
          const body = new FormData(event.currentTarget);
          start(async () => {
            const saved = await saveBarSauceConfigAction({
              brandCode: props.brand,
              itemId: String(body.get("item") ?? ""),
              container: String(body.get("container") ?? "ขวด"),
              openedDays: Number(body.get("opened") ?? 0),
              unopenedDays: Number(body.get("unopened") ?? 0),
              qtyBase: Number(body.get("qty") ?? 0),
            });
            if (saved.error) toast.error(saved.error);
            else { toast.success("เพิ่มซอสหน้าบาร์แล้ว"); reload(); }
          });
        }}>
          <select name="item" className="h-9 rounded-md border px-2 text-sm" required>
            <option value="">เลือกวัตถุดิบ</option>
            {props.items.filter((item) => item.short_code !== "LEM").map((item) => <option key={item.id} value={item.id}>{item.short_code} · {item.name_th}</option>)}
          </select>
          <select name="container" className="h-9 rounded-md border px-2 text-sm"><option>ขวด</option><option>กระป๋อง</option><option>ถุง</option></select>
          <input name="opened" type="number" className="h-9 rounded-md border px-2 text-sm" placeholder="อายุหลังเปิด (วัน)" required />
          <input name="unopened" type="number" className="h-9 rounded-md border px-2 text-sm" placeholder="อายุก่อนเปิด (วัน)" />
          <input name="qty" type="number" step="0.01" className="h-9 rounded-md border px-2 text-sm" placeholder="ปริมาณฐานต่อภาชนะ" />
          <button className="rounded-md bg-[var(--fnb-brand)] px-3 text-sm text-white" disabled={pending}>เพิ่ม</button>
        </form>
        {activeSauces.map((sauce) => (
          <p key={sauce.id} className="flex flex-wrap items-center gap-2 text-sm">{sauce.code} · {sauce.nameTh} · {sauce.container} · เปิดแล้ว {sauce.openedDays} วัน
            {sauce.availabilityMode === "FRANCHISE_SHORTAGE_PAUSED" ? <span className="text-amber-800">⏸️ {sauce.shortageNote}</span> : null}
            {sauce.availabilityMode === "FRANCHISE_SHORTAGE_PAUSED" ? <button type="button" className="underline" onClick={() => start(async () => { const saved = await setBarSauceAvailabilityAction({ id: sauce.id, mode: "AVAILABLE" }); if (saved.error) toast.error(saved.error); else { toast.success("เปิดกลับมาขายปกติแล้ว"); reload(); } })}>▶️ เปิดกลับมาขายปกติ</button> : <button type="button" className="underline" onClick={() => setTarget(`pause:${sauce.id}`)}>⏸️ พักชั่วคราว</button>}
            <button type="button" className="underline" onClick={() => setTarget(`sauce:${sauce.id}`)}>🚫 ระงับถาวร</button>
          </p>
        ))}
        {archivedSauces.length > 0 ? <p className="text-xs text-slate-400">ซอสที่ระงับการใช้ ({archivedSauces.length}): {archivedSauces.map((sauce) => `${sauce.code} · ${sauce.nameTh} (สาเหตุ: ${sauce.archiveReason || "-"})`).join(" · ")}</p> : null}
      </section>
      {target ? (
        <form className="grid gap-2 rounded-xl border bg-white p-4" onSubmit={(event) => {
          event.preventDefault();
          const [kind, id] = target.split(":");
          const note = kind === "pause" ? pauseNote : reason;
          if (note.trim().length < 2) { toast.error(kind === "pause" ? "ระบุหมายเหตุของขาดจากแฟรนไชส์" : "กรอกสาเหตุการระงับ"); return; }
          start(async () => {
            const saved = kind === "pause"
              ? await setBarSauceAvailabilityAction({ id, mode: "FRANCHISE_SHORTAGE_PAUSED", note: pauseNote })
              : kind === "head" ? await archiveEquipmentHeadAction({ id, reason, branchCode: props.branch }) : await archiveBarSauceConfigAction({ id, reason });
            if (saved.error) toast.error(saved.error);
            else { toast.success(kind === "pause" ? "พักชั่วคราวแล้ว" : "ระงับแล้ว"); setTarget(""); setReason(""); setPauseNote(""); reload(); }
          });
        }}>
          <label className="text-sm">{target.startsWith("pause:") ? "หมายเหตุของขาดจากแฟรนไชส์" : "สาเหตุการลบ/ระงับการใช้งาน"}
            <input className="mt-1 h-10 w-full rounded-md border px-2" value={target.startsWith("pause:") ? pauseNote : reason} required onChange={(event) => target.startsWith("pause:") ? setPauseNote(event.target.value) : setReason(event.target.value)} />
          </label>
          <button className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" disabled={pending}>{target.startsWith("pause:") ? "ยืนยันพักชั่วคราว" : "ยืนยันระงับ"}</button>
        </form>
      ) : null}
    </div>
  );
}
