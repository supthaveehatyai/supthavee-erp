"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { enterOverdueShiftBackfillSeatAction, listPendingOverdueShiftsAction } from "@/lib/actions/fnb-late-backfill";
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
  const [busyKey, setBusyKey] = useState("");

  useEffect(() => {
    let active = true;
    void listPendingOverdueShiftsAction({ brand: props.brand, branchFilter: props.branchFilter }).then((loaded) => {
      if (!active) return;
      if (loaded.error) toast.error(loaded.error);
      setTasks(loaded.data);
    });
    return () => { active = false; };
  }, [props.brand, props.branchFilter, props.activeBackfillDate]);

  if (tasks.length === 0) return null;

  return (
    <section className="rounded-2xl border-2 border-orange-500 bg-orange-50 p-3.5 text-sm text-orange-950 shadow-xs">
      <p className="font-bold">🚨 พบงานปิดกะค้างส่งย้อนหลัง ({tasks.length} รายการ · เปิดให้ส่งย้อนหลังได้ไม่เกิน 3 วัน และต้องส่งให้พี่มะเส็งกดรับทราบ)</p>
      <div className="mt-2 space-y-2">
        {tasks.map((task) => (
          <div key={task.key} className="rounded-xl bg-white/80 px-3 py-2">
            <p className="font-semibold">{task.branchCode} · {thaiDate(task.workDate)} · {task.shiftSlot === "SHIFT_2" ? "กะบ่าย" : "กะเช้า"}{task.crewNames.length > 0 ? ` · ${task.crewNames.join(", ")}` : ""}</p>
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
    </section>
  );
}
