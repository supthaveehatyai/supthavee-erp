"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { dismissOverdueBackfillTasksAction, enterOverdueShiftBackfillSeatAction, getPendingOverdueShiftsBundleAction, toggleBrandOverdueBackfillPauseAction } from "@/lib/actions/fnb-late-backfill";
import { isFnbGhostReadOnlyClient } from "@/lib/fnb/instant-client";
import type { FnbBrandCode, FnbOverdueShiftTask } from "@/types/fnb";

function thaiDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!match) return iso;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function slotLabel(task: FnbOverdueShiftTask): string {
  if (task.targetStage === "CLOSING") return "ปิดร้าน";
  return task.shiftSlot === "SHIFT_2" ? "กะบ่าย" : "กะเช้า";
}

export function OverdueShiftBackfillBanner(props: {
  brand: FnbBrandCode;
  branchFilter?: string;
  activeBackfillDate?: string;
  onSelectTask: (task: FnbOverdueShiftTask) => void | Promise<void>;
}) {
  const [tasks, setTasks] = useState<FnbOverdueShiftTask[]>([]);
  const [paused, setPaused] = useState(false);
  const [isExecutive, setIsExecutive] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [busyKey, setBusyKey] = useState("");
  const [desktop, setDesktop] = useState(false);
  const ghost = isFnbGhostReadOnlyClient();

  async function reload() {
    const loaded = await getPendingOverdueShiftsBundleAction({ brand: props.brand, branchFilter: props.branchFilter });
    if (loaded.error) toast.error(loaded.error);
    setTasks(loaded.data.tasks);
    setPaused(loaded.data.paused);
    setIsExecutive(loaded.data.isExecutive);
  }

  useEffect(() => {
    setDesktop(!window.location.pathname.includes("/liff"));
  }, []);

  useEffect(() => {
    let active = true;
    void getPendingOverdueShiftsBundleAction({ brand: props.brand, branchFilter: props.branchFilter }).then((loaded) => {
      if (!active) return;
      if (loaded.error) toast.error(loaded.error);
      setTasks(loaded.data.tasks);
      setPaused(loaded.data.paused);
      setIsExecutive(loaded.data.isExecutive);
    });
    return () => { active = false; };
  }, [props.brand, props.branchFilter, props.activeBackfillDate]);

  if (paused) {
    if (!isExecutive || ghost || !desktop) return null;
    return (
      <section className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-100 px-3 py-2 text-xs text-slate-600">
        <span>⏸️ พักการแจ้งเตือนงานปิดกะค้างส่งย้อนหลังของแบรนด์นี้อยู่ชั่วคราว (ช่วงทดลองระบบ)</span>
        <button type="button" data-nav="1" className="rounded-lg bg-white px-2.5 py-1 font-semibold text-slate-800 ring-1 ring-slate-300" onClick={() => {
          void toggleBrandOverdueBackfillPauseAction({ brand: props.brand, paused: false }).then(async (saved) => {
            if (saved.error || !saved.data.ok) toast.error(saved.error || "เปิดแจ้งเตือนไม่สำเร็จ");
            else { toast.success("เปิดแจ้งเตือนงานค้างแล้ว"); await reload(); }
          });
        }}>▶️ เปิดใช้งานแจ้งเตือน</button>
      </section>
    );
  }

  if (tasks.length === 0) return null;

  return (
    <section className="rounded-2xl border-2 border-orange-500 bg-orange-50 p-3.5 text-sm text-orange-950 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" data-nav="1" className="text-left font-bold" onClick={() => setExpanded((value) => !value)}>
          🚨 พบงานปิดกะค้างส่งย้อนหลัง ({tasks.length} รายการ) · {expanded ? "พับเก็บ ⌃" : "กดกางดูรายการ ⌄"}
        </button>
        {isExecutive && !ghost ? (
          <div className="flex flex-wrap gap-2">
            <button type="button" data-nav="1" className="rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-orange-950 ring-1 ring-orange-300" onClick={() => {
              if (!window.confirm("ยืนยันล้างรายการแจ้งเตือนงานค้างย้อนหลังชุดนี้ทั้งหมด (เช่น วันทดลองระบบ) ใช่หรือไม่?")) return;
              void dismissOverdueBackfillTasksAction({ brand: props.brand, items: tasks.map((task) => ({ key: task.key, branchCode: task.branchCode, workDate: task.workDate })) }).then(async (saved) => {
                if (saved.error || !saved.data.ok) toast.error(saved.error || "ล้างรายการค้างไม่สำเร็จ");
                else { toast.success("ล้างรายการแจ้งเตือนงานค้างแล้ว"); await reload(); }
              });
            }}>[ 🧹 ล้างงานค้างทั้งหมด ({tasks.length}) ]</button>
            <button type="button" data-nav="1" className="rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-orange-950 ring-1 ring-orange-300" onClick={() => {
              void toggleBrandOverdueBackfillPauseAction({ brand: props.brand, paused: true }).then(async (saved) => {
                if (saved.error || !saved.data.ok) toast.error(saved.error || "พักแจ้งเตือนไม่สำเร็จ");
                else { toast.success("พักแจ้งเตือนงานค้างแล้ว"); await reload(); }
              });
            }}>[ ⏸️ พักแจ้งเตือนชั่วคราว ]</button>
          </div>
        ) : null}
      </div>
      {expanded ? (
        <div className="mt-2.5 space-y-2 border-t border-orange-200 pt-2.5">
          {tasks.map((task) => (
            <div key={task.key} className="rounded-xl bg-white/80 px-3 py-2">
              <div className="flex items-start justify-between gap-2">
                <p className="font-semibold">{task.branchCode} · {thaiDate(task.workDate)} · {task.shiftSlot === "SHIFT_2" ? "กะบ่าย" : "กะเช้า"}{task.crewNames.length > 0 ? ` · ${task.crewNames.join(", ")}` : ""}</p>
                {isExecutive && !ghost ? (
                  <button type="button" data-nav="1" className="shrink-0 text-xs font-semibold text-orange-800 underline" onClick={() => {
                    void dismissOverdueBackfillTasksAction({ brand: props.brand, items: [{ key: task.key, branchCode: task.branchCode, workDate: task.workDate }] }).then(async (saved) => {
                      if (saved.error || !saved.data.ok) toast.error(saved.error || "ยกเลิกรายการนี้ไม่สำเร็จ");
                      else { toast.success("ยกเลิกรายการค้างนี้แล้ว"); await reload(); }
                    });
                  }}>[ ✕ ยกเลิกรายการนี้ ]</button>
                ) : null}
              </div>
              <p className="text-xs">{task.summaryTh}</p>
              <button
                type="button"
                data-sim-allow="1"
                className="mt-2 w-full rounded-lg bg-orange-600 px-3 py-2 text-left text-sm font-bold text-white disabled:opacity-60"
                disabled={busyKey === task.key}
                onClick={() => {
                  void (async () => {
                    setBusyKey(task.key);
                    if (isFnbGhostReadOnlyClient()) {
                      setBusyKey("");
                      await props.onSelectTask(task);
                      return;
                    }
                    const saved = await enterOverdueShiftBackfillSeatAction({ branchCode: task.branchCode, workDate: task.workDate, shiftSlot: task.shiftSlot });
                    setBusyKey("");
                    if (saved.error || !saved.data.ok) {
                      toast.error(saved.error || "เข้าโหมดลงข้อมูลย้อนหลังไม่สำเร็จ");
                      return;
                    }
                    await props.onSelectTask(task);
                  })();
                }}
              >
                {busyKey === task.key ? "กำลังเปิดโหมดย้อนหลัง..." : `[ 📝 กดเข้าลงข้อมูลย้อนหลัง: ${task.branchCode} · ${thaiDate(task.workDate)} (${slotLabel(task)}) ]`}
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
