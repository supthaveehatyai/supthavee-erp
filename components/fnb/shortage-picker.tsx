"use client";

import { useState } from "react";
import { toast } from "sonner";
import { reportBranchShortageAction } from "@/lib/actions/fnb-shortage";
import { FNB_SHORTAGE_REASONS } from "@/lib/fnb/shortage-labels";

export function FranchisePauseBanner({ note }: { note?: string }) {
  return <p className="rounded-md bg-amber-100 px-2 py-1 text-sm text-amber-950">⏸️ งดเตรียมชั่วคราว (ของขาดจากแฟรนไชส์){note ? ` — ${note}` : ""}</p>;
}

export function ShortageMenuBox({ menus, mismatch, stockQty, hint }: { menus: string[]; mismatch?: boolean; stockQty?: number; hint?: string }) {
  if (menus.length === 0 && !mismatch && !hint) return null;
  return (
    <div className="rounded-md bg-red-50 px-2 py-2 text-sm text-red-950">
      <p className="font-semibold">ไปกดปิดเมนูบน POS / LINE MAN / GrabFood ทันที</p>
      {menus.map((name) => <p key={name}>• {name}</p>)}
      {mismatch ? <p>⚠️ พนักงานแจ้งของหมด แต่สต็อกในระบบยังมีคงเหลือ {stockQty} หน่วย (โปรดตรวจเช็กของจริงหลังร้าน)</p> : null}
      {hint ? <p>{hint}</p> : null}
    </div>
  );
}

export function ShortagePicker(props: {
  branch: string;
  brand: string;
  workDate: string;
  actorSource: "desktop" | "liff";
  section: string;
  targetKey: string;
  itemId?: string;
  code: string;
  name: string;
  label?: string;
  onReported?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("OUT_OF_BRANCH_STOCK");
  const [note, setNote] = useState("");
  const [menus, setMenus] = useState<string[]>([]);
  const [extra, setExtra] = useState<{ mismatch: boolean; stockQty: number; hint: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-2">
      <button type="button" className="rounded-full bg-white px-3 py-1 text-sm ring-1 ring-slate-300" onClick={() => setOpen((value) => !value)}>{props.label || "🚫 วัตถุดิบหมดคลังสาขา"}</button>
      {open ? (
        <div className="grid gap-2">
          <div className="flex flex-wrap gap-2">
            {FNB_SHORTAGE_REASONS.map((item) => (
              <button key={item.code} type="button" className={`rounded-full px-3 py-1 text-xs ${reason === item.code ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setReason(item.code)}>{item.label}</button>
            ))}
          </div>
          <input className="h-10 rounded-md border px-2 text-sm" value={note} placeholder="หมายเหตุเพิ่มเติม (ไม่บังคับ)" onChange={(event) => setNote(event.target.value)} />
          <button type="button" className="rounded-md bg-red-700 px-3 py-2 text-sm text-white disabled:opacity-60" disabled={busy} onClick={() => {
            setBusy(true);
            void reportBranchShortageAction({
              branchCode: props.branch,
              brandCode: props.brand,
              workDate: props.workDate,
              sourceSection: props.section,
              targetKey: props.targetKey,
              itemId: props.itemId,
              targetCode: props.code,
              targetName: props.name,
              reason,
              note,
              actorSource: props.actorSource,
              brandLock: props.brand,
            }).then((saved) => {
              setBusy(false);
              if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกของขาดไม่สำเร็จ"); return; }
              setMenus(saved.data.menus);
              setExtra({ mismatch: saved.data.mismatch, stockQty: saved.data.stockQty, hint: saved.data.hint });
              toast.success("บันทึกของหมดคลังสาขาแล้ว");
              props.onReported?.();
            });
          }}>{busy ? "กำลังบันทึก..." : "ยืนยันของหมด"}</button>
        </div>
      ) : null}
      <ShortageMenuBox menus={menus} mismatch={extra?.mismatch} stockQty={extra?.stockQty} hint={extra?.hint} />
    </div>
  );
}
