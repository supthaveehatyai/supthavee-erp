"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  deleteLineOaCommandAction,
  getGoogleDriveSlipConfigAction,
  listKnownGroupsForRoutingAction,
  listLineOaCommandsAction,
  saveGoogleDriveSlipConfigAction,
  saveLineGroupRoutingAction,
  saveLineOaCommandAction,
  syncPendingSlipsToGoogleDriveAction,
  testGoogleDriveSlipUploadAction,
} from "@/lib/actions/holding-line-commands";
import type { LineGroupRoutingRow, LineOaCommandRow } from "@/types/holding";

const CHANNELS = [
  { code: "SUPTHAVEE_MAIN", label: "SUPTHAVEE_MAIN @hzr1801v" },
  { code: "FNB_LUCKY_CUP", label: "FNB_LUCKY_CUP @118gyhwh" },
  { code: "FNB_CHATORN", label: "FNB_CHATORN" },
  { code: "PROP_RENTAL", label: "PROP_RENTAL" },
  { code: "AGRI_RUBBER", label: "AGRI_RUBBER" },
];

const BUILT_IN = ["#คู่มือ", "#คำสั่ง", "#help", "#qr", "#เลขบัญชี", "#โอนจ่าย", "#จ่ายซัพ", "#สลิปจ่าย"];

export function SystemLineCommandGuide() {
  const [channel, setChannel] = useState(CHANNELS[0].code);
  const [commands, setCommands] = useState<LineOaCommandRow[]>([]);
  const [groups, setGroups] = useState<LineGroupRoutingRow[]>([]);
  const [webappUrl, setWebappUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [script, setScript] = useState("");
  const [commandKey, setCommandKey] = useState("");
  const [title, setTitle] = useState("");
  const [replyText, setReplyText] = useState("");
  const [visibility, setVisibility] = useState<"PUBLIC" | "INTERNAL_ONLY">("INTERNAL_ONLY");
  const [pending, startTransition] = useTransition();

  function reload(next = channel) {
    startTransition(async () => {
      const [listed, routed, drive] = await Promise.all([
        listLineOaCommandsAction(next),
        listKnownGroupsForRoutingAction(),
        getGoogleDriveSlipConfigAction(),
      ]);
      if (listed.error) toast.error(listed.error);
      setCommands(listed.data);
      setGroups(routed.data);
      setWebappUrl(drive.data.webapp_url);
      setSecret(drive.data.shared_secret);
      setScript(drive.appsScript);
    });
  }

  useEffect(() => {
    reload(channel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel]);

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="text-base font-bold">📋 โพยคำสั่ง LINE OA ทุกธุรกิจ & เพิ่มคำสั่ง # กำหนดเอง (`SYS-17`)</h2>
        <div className="flex flex-wrap gap-2">
          {CHANNELS.map((item) => (
            <button key={item.code} type="button" className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${channel === item.code ? "bg-slate-900 text-white" : "border border-slate-200"}`} onClick={() => setChannel(item.code)}>
              {item.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {BUILT_IN.map((item) => (
            <button key={item} type="button" className="rounded-full border border-slate-200 px-3 py-1 text-xs" onClick={() => void navigator.clipboard.writeText(item).then(() => toast.success(`คัดลอก ${item}`))}>
              {item}
            </button>
          ))}
        </div>
        {commands.map((row) => (
          <div key={row.id} className="flex flex-wrap items-center gap-2 text-sm">
            <button type="button" className="font-semibold" onClick={() => void navigator.clipboard.writeText(`#${row.command_key}`)}>{`#${row.command_key}`}</button>
            <span>{row.title_th}</span>
            <span className="text-xs text-slate-500">{row.visibility === "INTERNAL_ONLY" ? "ภายใน" : "สาธารณะ"} · {row.is_active ? "เปิด" : "ปิด"}</span>
            <button type="button" className="text-xs text-blue-700" onClick={() => startTransition(async () => {
              const saved = await saveLineOaCommandAction({ ...rowToInput(row), isActive: !row.is_active });
              if (saved.error) toast.error(saved.error);
              else reload();
            })}>เปิด/ปิด</button>
            <button type="button" className="text-xs text-rose-700" onClick={() => startTransition(async () => {
              const saved = await deleteLineOaCommandAction(row.id);
              if (saved.error) toast.error(saved.error);
              else reload();
            })}>ลบ</button>
          </div>
        ))}
        <form className="grid gap-2 md:grid-cols-2" onSubmit={(event) => {
          event.preventDefault();
          startTransition(async () => {
            const saved = await saveLineOaCommandAction({
              channelCode: channel,
              commandKey,
              titleTh: title,
              replyMode: "TEXT",
              visibility,
              replyText,
              isActive: true,
            });
            if (saved.error) toast.error(saved.error);
            else {
              toast.success("เพิ่มคำสั่งแล้ว");
              setCommandKey("");
              setTitle("");
              setReplyText("");
              reload();
            }
          });
        }}>
          <input value={commandKey} onChange={(event) => setCommandKey(event.target.value)} placeholder="คำสั่ง เช่น โปรเดือนนี้" className="h-10 rounded border border-slate-200 px-3 text-sm" />
          <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="ชื่อที่แสดงในโพย" className="h-10 rounded border border-slate-200 px-3 text-sm" />
          <textarea value={replyText} onChange={(event) => setReplyText(event.target.value)} placeholder="ข้อความตอบกลับ" className="min-h-20 rounded border border-slate-200 px-3 py-2 text-sm md:col-span-2" />
          <select value={visibility} onChange={(event) => setVisibility(event.target.value === "PUBLIC" ? "PUBLIC" : "INTERNAL_ONLY")} className="h-10 rounded border border-slate-200 px-3 text-sm">
            <option value="INTERNAL_ONLY">เฉพาะคนใน</option>
            <option value="PUBLIC">ตอบคนนอกได้</option>
          </select>
          <button type="submit" disabled={pending} className="h-10 rounded-lg bg-slate-900 text-sm font-semibold text-white">เพิ่มคำสั่ง #</button>
        </form>
      </section>

      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="text-base font-bold">🛡️ ผูกสิทธิ์กลุ่ม LINE ภายใน & ธุรกิจเริ่มต้น (รองรับ @hzr1801v เก็บแชต 5 ปีข้ามธุรกิจ)</h2>
        {groups.map((group) => (
          <form key={group.group_id} className="flex flex-wrap items-center gap-2 text-sm" onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            startTransition(async () => {
              const saved = await saveLineGroupRoutingAction({
                groupId: group.group_id,
                groupName: group.group_name,
                channelCode: channel,
                isInternalAuthorized: form.get("internal") === "on",
                defaultWorkspaceKey: String(form.get("workspace") || "") || null,
              });
              if (saved.error) toast.error(saved.error);
              else toast.success("บันทึกสิทธิ์กลุ่มแล้ว");
            });
          }}>
            <span className="min-w-40 font-medium">{group.group_name || group.group_id}</span>
            <label className="flex items-center gap-1"><input name="internal" type="checkbox" defaultChecked={group.is_internal_authorized} /> กลุ่มบัญชี/จัดซื้อภายใน</label>
            <select name="workspace" defaultValue={group.default_workspace_key || "supthavee"} className="h-9 rounded border border-slate-200 px-2 text-sm">
              <option value="supthavee">ทรัพย์ทวี</option>
              <option value="fnb">ร้านน้ำ</option>
              <option value="prop">บ้านเช่า</option>
              <option value="agri">สวนยาง</option>
            </select>
            <button type="submit" disabled={pending} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold">บันทึก</button>
          </form>
        ))}
      </section>

      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="text-base font-bold">☁️ เชื่อมต่อ Google Drive โฟลเดอร์ `สลิปโอนจ่าย` (`SYS-18`)</h2>
        <input value={webappUrl} onChange={(event) => setWebappUrl(event.target.value)} placeholder="Google Apps Script Web App URL" className="h-10 w-full rounded border border-slate-200 px-3 text-sm" />
        <input value={secret} onChange={(event) => setSecret(event.target.value)} placeholder="รหัสลับ SLIP_SECRET" className="h-10 w-full rounded border border-slate-200 px-3 text-sm" />
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold" onClick={() => startTransition(async () => {
            const saved = await saveGoogleDriveSlipConfigAction({ webappUrl, sharedSecret: secret });
            if (saved.error) toast.error(saved.error);
            else toast.success("บันทึก Google Drive แล้ว");
          })}>บันทึก URL</button>
          <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold" onClick={() => void navigator.clipboard.writeText(script).then(() => toast.success("คัดลอกโค้ด Apps Script แล้ว"))}>📋 คัดลอกโค้ด Apps Script สำหรับวางใน Google Drive</button>
          <button type="button" disabled={pending} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold" onClick={() => startTransition(async () => {
            const result = await testGoogleDriveSlipUploadAction();
            if (result.error) toast.error(result.error);
            else toast.success(`ทดสอบ: ${result.status}`);
          })}>🧪 ทดสอบส่งไฟล์</button>
          <button type="button" disabled={pending} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold" onClick={() => startTransition(async () => {
            const result = await syncPendingSlipsToGoogleDriveAction();
            if (result.error) toast.error(result.error);
            else toast.success(`ซิงก์แล้ว ${result.synced} ใบ`);
          })}>🔄 ซิงก์สลิปที่ค้างขึ้น Google Drive</button>
        </div>
      </section>
    </div>
  );
}

function rowToInput(row: LineOaCommandRow) {
  return {
    id: row.id,
    channelCode: row.channel_code,
    commandKey: row.command_key,
    titleTh: row.title_th,
    replyMode: row.reply_mode,
    visibility: row.visibility,
    replyText: row.reply_text,
    imageUrl: row.image_url,
    flexUrl: row.flex_url,
  };
}
