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

const TONE: Record<string, string> = {
  slate: "bg-slate-100 text-slate-800",
  sky: "bg-sky-100 text-sky-900",
  emerald: "bg-emerald-100 text-emerald-900",
  amber: "bg-amber-100 text-amber-950",
  rose: "bg-rose-100 text-rose-900",
};

export function SystemLineCommandGuide() {
  const [channel, setChannel] = useState(CHANNELS[0].code);
  const [commands, setCommands] = useState<LineOaCommandRow[]>([]);
  const [groups, setGroups] = useState<LineGroupRoutingRow[]>([]);
  const [webappUrl, setWebappUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [script, setScript] = useState("");
  const [form, setForm] = useState({
    commandKey: "",
    aliases: "",
    displaySyntax: "",
    badgeLabel: "",
    badgeTone: "slate",
    audienceScope: "INTERNAL_ONLY" as "PUBLIC_SAFE" | "INTERNAL_ONLY",
    replyMode: "TEXT" as LineOaCommandRow["reply_mode"],
    replyText: "",
    replyImageUrl: "",
    replyLinkUrl: "",
    replyLinkLabel: "",
    descriptionTh: "",
    exampleChips: "",
  });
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
        {commands.map((row) => (
          <div key={row.id} className="space-y-1 rounded-lg border border-slate-100 p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="font-semibold" onClick={() => void navigator.clipboard.writeText(row.display_syntax)}>{row.display_syntax}</button>
              {row.badge_label ? <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${TONE[row.badge_tone] || TONE.slate}`}>{row.badge_label}</span> : null}
              <span className="text-xs text-slate-500">{row.audience_scope === "INTERNAL_ONLY" ? "ภายใน" : "สาธารณะ"} · {row.handler_type} · {row.is_active ? "เปิด" : "ปิด"}</span>
              <button type="button" className="text-xs text-blue-700" onClick={() => startTransition(async () => {
                const saved = await saveLineOaCommandAction(commandInput(row, !row.is_active));
                if (saved.error) toast.error(saved.error);
                else reload();
              })}>เปิด/ปิด</button>
              {row.handler_type === "CUSTOM_REPLY" ? (
                <button type="button" className="text-xs text-rose-700" onClick={() => startTransition(async () => {
                  const saved = await deleteLineOaCommandAction(row.id);
                  if (saved.error) toast.error(saved.error);
                  else reload();
                })}>ลบ</button>
              ) : null}
            </div>
            <p className="text-slate-600">{row.description_th}</p>
            <div className="flex flex-wrap gap-2">
              {row.example_chips.map((chip) => (
                <button key={chip} type="button" className="rounded-full border border-slate-200 px-3 py-1 text-xs" onClick={() => void navigator.clipboard.writeText(chip).then(() => toast.success(`คัดลอก ${chip}`))}>{chip}</button>
              ))}
            </div>
          </div>
        ))}
        <form className="grid gap-2 md:grid-cols-2" onSubmit={(event) => {
          event.preventDefault();
          startTransition(async () => {
            const saved = await saveLineOaCommandAction({
              channelCode: channel,
              commandKey: form.commandKey,
              aliases: form.aliases.split(/[,|]/).map((item) => item.trim()).filter(Boolean),
              displaySyntax: form.displaySyntax,
              badgeLabel: form.badgeLabel,
              badgeTone: form.badgeTone,
              audienceScope: form.audienceScope,
              handlerType: "CUSTOM_REPLY",
              descriptionTh: form.descriptionTh,
              exampleChips: form.exampleChips.split(/[,|]/).map((item) => item.trim()).filter(Boolean),
              replyMode: form.replyMode,
              replyText: form.replyText,
              replyImageUrl: form.replyImageUrl,
              replyLinkUrl: form.replyLinkUrl,
              replyLinkLabel: form.replyLinkLabel,
              isActive: true,
            });
            if (saved.error) toast.error(saved.error);
            else {
              toast.success("เพิ่มคำสั่งแล้ว");
              reload();
            }
          });
        }}>
          <input value={form.commandKey} onChange={(event) => setForm({ ...form, commandKey: event.target.value })} placeholder="command_key" className="h-10 rounded border border-slate-200 px-3 text-sm" />
          <input value={form.aliases} onChange={(event) => setForm({ ...form, aliases: event.target.value })} placeholder="aliases คั่นด้วยจุลภาค" className="h-10 rounded border border-slate-200 px-3 text-sm" />
          <input value={form.displaySyntax} onChange={(event) => setForm({ ...form, displaySyntax: event.target.value })} placeholder="display_syntax เช่น #โปรเดือนนี้" className="h-10 rounded border border-slate-200 px-3 text-sm" />
          <input value={form.badgeLabel} onChange={(event) => setForm({ ...form, badgeLabel: event.target.value })} placeholder="badge_label" className="h-10 rounded border border-slate-200 px-3 text-sm" />
          <select value={form.badgeTone} onChange={(event) => setForm({ ...form, badgeTone: event.target.value })} className="h-10 rounded border border-slate-200 px-3 text-sm">
            {Object.keys(TONE).map((tone) => <option key={tone} value={tone}>{tone}</option>)}
          </select>
          <select value={form.audienceScope} onChange={(event) => setForm({ ...form, audienceScope: event.target.value === "PUBLIC_SAFE" ? "PUBLIC_SAFE" : "INTERNAL_ONLY" })} className="h-10 rounded border border-slate-200 px-3 text-sm">
            <option value="INTERNAL_ONLY">INTERNAL_ONLY</option>
            <option value="PUBLIC_SAFE">PUBLIC_SAFE</option>
          </select>
          <select value={form.replyMode} onChange={(event) => setForm({ ...form, replyMode: event.target.value === "FLEX_LINK" || event.target.value === "IMAGE_TEXT" ? event.target.value : "TEXT" })} className="h-10 rounded border border-slate-200 px-3 text-sm">
            <option value="TEXT">TEXT</option>
            <option value="IMAGE_TEXT">IMAGE_TEXT</option>
            <option value="FLEX_LINK">FLEX_LINK</option>
          </select>
          <input value={form.exampleChips} onChange={(event) => setForm({ ...form, exampleChips: event.target.value })} placeholder="example_chips คั่นด้วยจุลภาค" className="h-10 rounded border border-slate-200 px-3 text-sm" />
          <textarea value={form.descriptionTh} onChange={(event) => setForm({ ...form, descriptionTh: event.target.value })} placeholder="description_th" className="min-h-16 rounded border border-slate-200 px-3 py-2 text-sm md:col-span-2" />
          <textarea value={form.replyText} onChange={(event) => setForm({ ...form, replyText: event.target.value })} placeholder="reply_text" className="min-h-16 rounded border border-slate-200 px-3 py-2 text-sm md:col-span-2" />
          <input value={form.replyImageUrl} onChange={(event) => setForm({ ...form, replyImageUrl: event.target.value })} placeholder="reply_image_url" className="h-10 rounded border border-slate-200 px-3 text-sm" />
          <input value={form.replyLinkUrl} onChange={(event) => setForm({ ...form, replyLinkUrl: event.target.value })} placeholder="reply_link_url" className="h-10 rounded border border-slate-200 px-3 text-sm" />
          <input value={form.replyLinkLabel} onChange={(event) => setForm({ ...form, replyLinkLabel: event.target.value })} placeholder="reply_link_label" className="h-10 rounded border border-slate-200 px-3 text-sm" />
          <button type="submit" disabled={pending} className="h-10 rounded-lg bg-slate-900 text-sm font-semibold text-white">เพิ่มคำสั่ง CUSTOM_REPLY</button>
        </form>
      </section>

      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="text-base font-bold">🛡️ ผูกสิทธิ์กลุ่ม LINE ภายใน & ธุรกิจเริ่มต้น (รองรับ @hzr1801v เก็บแชต 5 ปีข้ามธุรกิจ)</h2>
        {groups.map((group) => (
          <form key={`${group.channel_code}:${group.group_id}`} className="flex flex-wrap items-center gap-2 text-sm" onSubmit={(event) => {
            event.preventDefault();
            const formData = new FormData(event.currentTarget);
            startTransition(async () => {
              const saved = await saveLineGroupRoutingAction({
                groupId: group.group_id,
                groupLabel: group.group_label,
                channelCode: group.channel_code,
                isInternalAuthorized: formData.get("internal") === "on",
                defaultWorkspaceKey: String(formData.get("workspace") || "supthavee"),
                allowSlipToDraft: formData.get("slip") === "on",
              });
              if (saved.error) toast.error(saved.error);
              else toast.success("บันทึกสิทธิ์กลุ่มแล้ว");
            });
          }}>
            <span className="min-w-48 font-medium">{group.group_label || group.group_id}</span>
            <span className="text-xs text-slate-500">{group.channel_code}</span>
            <label className="flex items-center gap-1"><input name="internal" type="checkbox" defaultChecked={group.is_internal_authorized} /> กลุ่มบัญชี/จัดซื้อภายใน</label>
            <label className="flex items-center gap-1"><input name="slip" type="checkbox" defaultChecked={group.allow_slip_to_draft} /> #โอนจ่าย</label>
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

function commandInput(row: LineOaCommandRow, isActive: boolean) {
  return {
    id: row.id,
    channelCode: row.channel_code,
    commandKey: row.command_key,
    aliases: row.aliases,
    displaySyntax: row.display_syntax,
    badgeLabel: row.badge_label,
    badgeTone: row.badge_tone,
    audienceScope: row.audience_scope,
    handlerType: row.handler_type,
    systemHandlerCode: row.system_handler_code,
    descriptionTh: row.description_th,
    exampleChips: row.example_chips,
    replyMode: row.reply_mode,
    replyText: row.reply_text,
    replyImageUrl: row.reply_image_url,
    replyLinkUrl: row.reply_link_url,
    replyLinkLabel: row.reply_link_label,
    sortOrder: row.sort_order,
    isActive,
  };
}
