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
  const [monthFormat, setMonthFormat] = useState<"YYYY_MM" | "YYYY-MM">("YYYY_MM");
  const [stvMonthFormat, setStvMonthFormat] = useState<"YYYYMM" | "YYYY_MM" | "YYYY-MM">("YYYYMM");
  const [stvPayFolder, setStvPayFolder] = useState("BankSlip-Pay");
  const [namingMode, setNamingMode] = useState<"JUANG_CLEAN" | "FULL_AUDIT">("JUANG_CLEAN");
  const [entityFolders, setEntityFolders] = useState({ JASMINE_PLUS: "", SUPTHAVEE: "", LIMWONWIWAT: "" });
  const [branchFolders, setBranchFolders] = useState({
    "LC-HDY": "LuckyCupHY_จัสมิน00001",
    "LC-PSU": "LuckyCupPSU_จัสมิน00002",
    "CT-KLN": "ChatornKLN_คลองแงะ",
    "CT-BNP": "ChatornBNP_บ้านพรุ",
    "CT-NMM": "ChatornNMM_นาหม่อม",
    UNSPECIFIED: "จัสมินพลัส_รอระบุสาขา",
  });
  const [testResult, setTestResult] = useState<{ status: string; folderPath: string; fileUrl: string | null } | null>(null);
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
  const [guideOpen, setGuideOpen] = useState(true);
  const [customFormOpen, setCustomFormOpen] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(true);
  const [otherGroupsOpen, setOtherGroupsOpen] = useState(false);
  const [groupQuery, setGroupQuery] = useState("");
  const [groupChannel, setGroupChannel] = useState("ALL");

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
      setMonthFormat(drive.data.month_folder_format || "YYYY_MM");
      setStvMonthFormat(drive.data.supthavee_month_folder_format || "YYYYMM");
      setStvPayFolder(drive.data.supthavee_pay_subfolder_name || "BankSlip-Pay");
      setNamingMode(drive.data.file_naming_mode || "JUANG_CLEAN");
      setEntityFolders(drive.data.entity_folder_ids);
      setBranchFolders(drive.data.fnb_branch_folder_names);
      setScript(drive.appsScript);
    });
  }

  useEffect(() => {
    reload(channel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel]);

  const authorizedGroups = groups.filter(
    (group) => group.is_internal_authorized === true || group.allow_chat_translate === true,
  );
  const otherGroups = groups.filter(
    (group) => group.is_internal_authorized !== true && group.allow_chat_translate !== true,
  );
  const groupNeedle = groupQuery.trim().toLowerCase();
  const visibleOtherGroups = otherGroups.filter((group) => {
    if (groupChannel !== "ALL" && group.channel_code !== groupChannel) return false;
    if (!groupNeedle) return true;
    return `${group.group_label} ${group.group_id}`.toLowerCase().includes(groupNeedle);
  });

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-start justify-between gap-2">
          <h2 className="text-base font-bold">📋 โพยคำสั่ง LINE OA ทุกธุรกิจ & เพิ่มคำสั่ง # กำหนดเอง (`SYS-17`)</h2>
          <button type="button" className="shrink-0 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold" onClick={() => setGuideOpen((open) => !open)}>{guideOpen ? "พับเก็บ" : "กาง"}</button>
        </div>
        {guideOpen ? (
        <>
        <div className="rounded-lg border border-sky-100 bg-sky-50 p-3 text-sm">
          <p className="font-semibold">ข้อมูลบริษัทและสาขา — ใช้ได้ทุกช่อง OA</p>
          <p className="mt-1 text-slate-600">#ออกใบกำกับภาษี คัดลอกไปเปิดบิล · #ที่อยู่ ส่งซัพพลายเออร์ · #แผนที่ เปิดนำทางและรูปแผนที่ร้าน · #เวลาทำการ ดูสถานะเปิด–ปิดสดและลิงก์เดลิเวอรี</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {["#ออกใบกำกับภาษี", "#ออกใบกำกับภาษี LC-HDY", "#ออกใบกำกับภาษี CT-KLN", "#ที่อยู่", "#ที่อยู่ CT-BNP", "#แผนที่", "#แผนที่ มอ", "#เวลาทำการ", "#เวลาทำการ LC-HDY", "#เวลาทำการ LC-PSU", "#เวลาทำการ ทรัพย์ทวี"].map((chip) => (
              <button key={chip} type="button" className="rounded-full border border-sky-200 bg-white px-3 py-1 text-xs" onClick={() => void navigator.clipboard.writeText(chip).then(() => toast.success(`คัดลอก ${chip}`))}>{chip}</button>
            ))}
          </div>
        </div>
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
        <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold" onClick={() => setCustomFormOpen((open) => !open)}>{customFormOpen ? "พับฟอร์ม" : "กางฟอร์ม"} ➕ เพิ่มคำสั่ง # กำหนดเอง (CUSTOM_REPLY)</button>
        {customFormOpen ? <form className="grid gap-2 md:grid-cols-2" onSubmit={(event) => {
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
        </form> : null}
        </>
        ) : null}
      </section>

      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-bold">🛡️ ผูกสิทธิ์กลุ่ม LINE ภายใน & ธุรกิจเริ่มต้น (รองรับ @hzr1801v เก็บแชต 5 ปีข้ามธุรกิจ)</h2>
            <p className="text-xs text-slate-600">เปิดสิทธิ์ภายในแล้ว {authorizedGroups.length} กลุ่ม · กลุ่มอื่นๆ {otherGroups.length} กลุ่ม</p>
          </div>
          <button type="button" className="shrink-0 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold" onClick={() => setGroupsOpen((open) => !open)}>{groupsOpen ? "พับเก็บ" : "กาง"}</button>
        </div>
        {groupsOpen ? (
          <>
            <p className="text-sm font-semibold text-emerald-900">🟢 กลุ่มภายในที่เปิดสิทธิ์แล้ว ({authorizedGroups.length})</p>
            {authorizedGroups.length === 0 ? <p className="text-sm text-slate-600">ยังไม่มีกลุ่มภายใน — กดปุ่มด้านล่างเพื่อค้นหาและติ๊กเปิดกลุ่มภายใน</p> : authorizedGroups.map((group) => (
              <GroupRoutingRow key={`${group.channel_code}:${group.group_id}`} group={group} pending={pending} onSave={(input) => {
                startTransition(async () => {
                  const saved = await saveLineGroupRoutingAction(input);
                  if (saved.error) toast.error(saved.error);
                  else {
                    toast.success(
                      input.allowChatTranslate
                        ? input.autoTranslateEnabled
                          ? "บันทึกสิทธิ์กลุ่มแล้ว · เปิดสิทธิ์แปลภาษา TH-ZH · เปิดแปลอัตโนมัติ"
                          : "บันทึกสิทธิ์กลุ่มแล้ว · เปิดสิทธิ์แปลภาษา TH-ZH"
                        : "บันทึกสิทธิ์กลุ่มแล้ว",
                    );
                    reload();
                  }
                });
              }} />
            ))}
            <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold" onClick={() => setOtherGroupsOpen((open) => !open)}>[ ➕ ค้นหา / เลือกผูกสิทธิ์จากกลุ่ม LINE อื่นๆ ({otherGroups.length} กลุ่ม) {otherGroupsOpen ? "▲" : "▼"} ]</button>
            {otherGroupsOpen ? (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  <input value={groupQuery} onChange={(event) => setGroupQuery(event.target.value)} placeholder="🔍 ค้นหาชื่อกลุ่ม หรือ Group ID..." className="h-10 min-w-64 flex-1 rounded border border-slate-200 px-3 text-sm" />
                  <select value={groupChannel} onChange={(event) => setGroupChannel(event.target.value)} className="h-10 rounded border border-slate-200 px-2 text-sm">
                    <option value="ALL">ALL</option>
                    <option value="SUPTHAVEE_MAIN">SUPTHAVEE_MAIN</option>
                    <option value="FNB_LUCKY_CUP">FNB_LUCKY_CUP</option>
                    <option value="FNB_CHATORN">FNB_CHATORN</option>
                  </select>
                </div>
                <div className="max-h-96 space-y-2 overflow-y-auto">
                  {visibleOtherGroups.map((group) => (
                    <GroupRoutingRow key={`${group.channel_code}:${group.group_id}`} group={group} pending={pending} onSave={(input) => {
                      startTransition(async () => {
                        const saved = await saveLineGroupRoutingAction(input);
                        if (saved.error) toast.error(saved.error);
                        else {
                          toast.success(
                            input.allowChatTranslate
                              ? input.autoTranslateEnabled
                                ? "บันทึกสิทธิ์กลุ่มแล้ว · เปิดสิทธิ์แปลภาษา TH-ZH · เปิดแปลอัตโนมัติ"
                                : "บันทึกสิทธิ์กลุ่มแล้ว · เปิดสิทธิ์แปลภาษา TH-ZH"
                              : "บันทึกสิทธิ์กลุ่มแล้ว",
                          );
                          reload();
                        }
                      });
                    }} />
                  ))}
                </div>
              </div>
            ) : null}
          </>
        ) : null}
      </section>

      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="text-base font-bold">☁️ เชื่อมต่อ Google Drive โฟลเดอร์ สลิปโอนจ่าย (SYS-18)</h2>
        <input value={webappUrl} onChange={(event) => setWebappUrl(event.target.value)} placeholder="Google Apps Script Web App URL" className="h-10 w-full rounded border border-slate-200 px-3 text-sm" />
        <input value={secret} onChange={(event) => setSecret(event.target.value)} placeholder="รหัสลับ SLIP_SECRET" className="h-10 w-full rounded border border-slate-200 px-3 text-sm" />
        <div className="space-y-2">
          <p className="text-sm font-semibold">📂 ลิงก์หรือรหัสโฟลเดอร์ปลายทางแยกตามบริษัท (วางลิงก์ Copy link จาก Google Drive ได้เลย ระบบดึง ID ให้อัตโนมัติ)</p>
          <label className="block text-xs text-slate-600">บจก. จัสมิน พลัส จำกัด (โฟลเดอร์ เอกสารค่าใช้จ่าย ของคุณจวง)
            <input value={entityFolders.JASMINE_PLUS} onChange={(event) => setEntityFolders({ ...entityFolders, JASMINE_PLUS: event.target.value })} className="mt-1 h-10 w-full rounded border border-slate-200 px-3 text-sm" />
          </label>
          <button type="button" className="rounded border border-slate-300 px-2 py-1 text-xs" onClick={() => setEntityFolders({ ...entityFolders, JASMINE_PLUS: "1CNMpY-U2Z1SDLLHVaBiCBahZFQUcCXTA" })}>[ เติมรหัสโฟลเดอร์ เอกสารค่าใช้จ่าย (1CNMpY...CXTA) ]</button>
          <label className="block text-xs text-slate-600">บจก. ทรัพย์ทวี หาดใหญ่ จำกัด (เว้นว่างเพื่อใช้โฟลเดอร์เริ่มต้น หรือวางลิงก์โฟลเดอร์จริง)
            <input value={entityFolders.SUPTHAVEE} onChange={(event) => setEntityFolders({ ...entityFolders, SUPTHAVEE: event.target.value })} className="mt-1 h-10 w-full rounded border border-slate-200 px-3 text-sm" />
          </label>
          <p className="text-xs text-slate-500">โครงสร้างจัดเก็บอัตโนมัติของทรัพย์ทวี: STVAccount / YYYYMM (เช่น 202612) / BankSlip-Pay</p>
          <div className="grid gap-2 md:grid-cols-2">
            <label className="text-xs text-slate-600">รูปแบบโฟลเดอร์เดือนของทรัพย์ทวี
              <select value={stvMonthFormat} onChange={(event) => setStvMonthFormat(event.target.value === "YYYY_MM" ? "YYYY_MM" : event.target.value === "YYYY-MM" ? "YYYY-MM" : "YYYYMM")} className="mt-1 h-10 w-full rounded border border-slate-200 px-3 text-sm">
                <option value="YYYYMM">202612 (YYYYMM ติดกัน)</option>
                <option value="YYYY_MM">2026_12</option>
                <option value="YYYY-MM">2026-12</option>
              </select>
            </label>
            <label className="text-xs text-slate-600">โฟลเดอร์ย่อยสลิปจ่ายทรัพย์ทวี
              <input value={stvPayFolder} onChange={(event) => setStvPayFolder(event.target.value)} className="mt-1 h-10 w-full rounded border border-slate-200 px-3 text-sm" />
            </label>
          </div>
          <label className="block text-xs text-slate-600">บจก. ลิ่มวรวิวัฒน์ จำกัด (บ้านเช่า & สวนยาง)
            <input value={entityFolders.LIMWONWIWAT} onChange={(event) => setEntityFolders({ ...entityFolders, LIMWONWIWAT: event.target.value })} className="mt-1 h-10 w-full rounded border border-slate-200 px-3 text-sm" />
          </label>
        </div>
        <details className="rounded border border-slate-200 p-3">
          <summary className="cursor-pointer text-sm font-semibold">🏪 ชื่อโฟลเดอร์ย่อยรายสาขาร้านน้ำ (ใต้โฟลเดอร์ เอกสารค่าใช้จ่าย)</summary>
          <div className="mt-2 grid gap-2 md:grid-cols-2">
            {(["LC-HDY", "LC-PSU", "CT-KLN", "CT-BNP", "CT-NMM"] as const).map((code) => (
              <label key={code} className="text-xs text-slate-600">{code}
                <input value={branchFolders[code]} onChange={(event) => setBranchFolders({ ...branchFolders, [code]: event.target.value })} className="mt-1 h-10 w-full rounded border border-slate-200 px-3 text-sm" />
              </label>
            ))}
          </div>
        </details>
        <div className="grid gap-2 md:grid-cols-2">
          <select value={monthFormat} onChange={(event) => setMonthFormat(event.target.value === "YYYY-MM" ? "YYYY-MM" : "YYYY_MM")} className="h-10 rounded border border-slate-200 px-3 text-sm">
            <option value="YYYY_MM">2026_12 (ขีดล่างแบบคุณจวง)</option>
            <option value="YYYY-MM">2026-12</option>
          </select>
          <select value={namingMode} onChange={(event) => setNamingMode(event.target.value === "FULL_AUDIT" ? "FULL_AUDIT" : "JUANG_CLEAN")} className="h-10 rounded border border-slate-200 px-3 text-sm">
            <option value="JUANG_CLEAN">20261208_ชื่อรายการ.jpg (แบบคุณจวง)</option>
            <option value="FULL_AUDIT">20261208_1052_ชื่อรายการ_ยอดเงิน_เลขอ้างอิง.jpg</option>
          </select>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold" onClick={() => startTransition(async () => {
            const saved = await saveGoogleDriveSlipConfigAction({
              webappUrl,
              sharedSecret: secret,
              monthFolderFormat: monthFormat,
              fileNamingMode: namingMode,
              entityFolderIds: entityFolders,
              fnbBranchFolderNames: branchFolders,
              supthaveeMonthFolderFormat: stvMonthFormat,
              supthaveePaySubfolderName: stvPayFolder,
            });
            if (saved.error) toast.error(saved.error);
            else toast.success("บันทึกการตั้งค่าทั้งหมดแล้ว");
          })}>บันทึกการตั้งค่าทั้งหมด</button>
          <button type="button" className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold" onClick={() => void navigator.clipboard.writeText(script).then(() => toast.success("คัดลอกโค้ด Apps Script แล้ว"))}>📋 คัดลอกโค้ด Apps Script รุ่นรองรับ Folder ID</button>
          <button type="button" disabled={pending} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold" onClick={() => startTransition(async () => {
            const result = await testGoogleDriveSlipUploadAction("JASMINE_LC_HDY");
            setTestResult(result);
            if (result.error) toast.error(result.error);
            else toast.success(`ทดสอบ: ${result.status}`);
          })}>🧪 ทดสอบส่งเข้า LuckyCupHY_จัสมิน00001</button>
          <button type="button" disabled={pending} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold" onClick={() => startTransition(async () => {
            const result = await testGoogleDriveSlipUploadAction("SUPTHAVEE");
            setTestResult(result);
            if (result.error) toast.error(result.error);
            else toast.success(`ทดสอบ: ${result.status}`);
          })}>🧪 ทดสอบส่งเข้า STVAccount (BankSlip-Pay)</button>
          <button type="button" disabled={pending} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold" onClick={() => startTransition(async () => {
            const result = await testGoogleDriveSlipUploadAction("DEFAULT");
            setTestResult(result);
            if (result.error) toast.error(result.error);
            else toast.success(`ทดสอบ: ${result.status}`);
          })}>🧪 ทดสอบส่งไฟล์ทั่วไป</button>
          <button type="button" disabled={pending} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold" onClick={() => startTransition(async () => {
            const result = await syncPendingSlipsToGoogleDriveAction();
            if (result.error) toast.error(result.error);
            else toast.success(`ซิงก์แล้ว ${result.synced} ใบ`);
          })}>🔄 ซิงก์สลิปที่ค้างขึ้น Google Drive</button>
        </div>
        {testResult ? <p className="text-sm text-slate-700">ผลทดสอบ {testResult.status}: {testResult.folderPath} {testResult.fileUrl ? <a className="text-blue-700 underline" href={testResult.fileUrl} target="_blank" rel="noreferrer">เปิดไฟล์</a> : null}</p> : null}
      </section>
    </div>
  );
}

function savedSlip(group: LineGroupRoutingRow): boolean {
  return group.is_internal_authorized ? group.allow_slip_to_draft !== false : false;
}

function GroupRoutingRow(props: {
  group: LineGroupRoutingRow;
  pending: boolean;
  onSave: (input: {
    groupId: string;
    groupLabel: string;
    channelCode: string;
    isInternalAuthorized: boolean;
    defaultWorkspaceKey: string;
    allowSlipToDraft: boolean;
    allowChatTranslate: boolean;
    autoTranslateEnabled: boolean;
  }) => void;
}) {
  const { group } = props;
  const [isInternal, setIsInternal] = useState(group.is_internal_authorized);
  const [allowSlip, setAllowSlip] = useState(savedSlip(group));
  const [allowChatTranslate, setAllowChatTranslate] = useState(group.allow_chat_translate === true);
  const [autoTranslateEnabled, setAutoTranslateEnabled] = useState(group.auto_translate_enabled === true);
  const [workspace, setWorkspace] = useState<string>(group.default_workspace_key || "supthavee");

  useEffect(() => {
    setIsInternal(group.is_internal_authorized);
    setAllowSlip(savedSlip(group));
    setAllowChatTranslate(group.allow_chat_translate === true);
    setAutoTranslateEnabled(group.auto_translate_enabled === true);
    setWorkspace(group.default_workspace_key || "supthavee");
  }, [
    group.is_internal_authorized,
    group.allow_slip_to_draft,
    group.allow_chat_translate,
    group.auto_translate_enabled,
    group.default_workspace_key,
  ]);

  const dirty =
    isInternal !== group.is_internal_authorized ||
    allowSlip !== savedSlip(group) ||
    allowChatTranslate !== (group.allow_chat_translate === true) ||
    autoTranslateEnabled !== (group.auto_translate_enabled === true) ||
    workspace !== (group.default_workspace_key || "supthavee");
  return (
    <form className={`flex flex-wrap items-center gap-2 rounded-lg border p-2 text-sm ${group.is_internal_authorized || group.allow_chat_translate ? "border-emerald-200 bg-emerald-50/60" : "border-slate-200 bg-white"}`} onSubmit={(event) => {
      event.preventDefault();
      props.onSave({
        groupId: group.group_id,
        groupLabel: group.group_label,
        channelCode: group.channel_code,
        isInternalAuthorized: isInternal,
        defaultWorkspaceKey: workspace,
        allowSlipToDraft: isInternal && allowSlip,
        allowChatTranslate,
        autoTranslateEnabled: allowChatTranslate && autoTranslateEnabled,
      });
    }}>
      <span className="min-w-48 font-medium">{group.group_label || group.group_id}</span>
      <span className="text-xs text-slate-500">{group.channel_code}</span>
      <label className="flex items-center gap-1"><input type="checkbox" checked={isInternal} onChange={(event) => {
        const nextInternal = event.target.checked;
        setIsInternal(nextInternal);
        setAllowSlip(nextInternal);
      }} /> กลุ่มบัญชี/จัดซื้อภายใน</label>
      <label className="flex items-center gap-1"><input type="checkbox" checked={isInternal && allowSlip} disabled={!isInternal} onChange={(event) => setAllowSlip(event.target.checked)} /> #โอนจ่าย</label>
      <label className="flex items-center gap-1"><input type="checkbox" checked={allowChatTranslate} onChange={(event) => {
        const nextTranslate = event.target.checked;
        setAllowChatTranslate(nextTranslate);
        setAutoTranslateEnabled(nextTranslate);
      }} /> 🌐 แปลภาษา TH-ZH</label>
      {allowChatTranslate ? (
        <label className="flex items-center gap-1 rounded-md border border-sky-200 bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-900">
          <input type="checkbox" checked={autoTranslateEnabled} onChange={(event) => setAutoTranslateEnabled(event.target.checked)} /> เปิดแปลอัตโนมัติ
        </label>
      ) : null}
      <select value={workspace} onChange={(event) => setWorkspace(event.target.value)} className="h-9 rounded border border-slate-200 px-2 text-sm">
        <option value="supthavee">ทรัพย์ทวี</option>
        <option value="fnb">ร้านน้ำ</option>
        <option value="prop">บ้านเช่า</option>
        <option value="agri">สวนยาง</option>
      </select>
      <button type="submit" disabled={props.pending} className={dirty ? "rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white" : "rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold"}>{dirty ? "💾 บันทึก*" : "บันทึก"}</button>
    </form>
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
