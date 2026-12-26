"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { formatThaiDateTime } from "@/lib/utils/date-formatter";
import {
  diagnoseAndSyncLineWebhookAction,
  listLineKnownGroupsAction,
  loadContactLineTargetAction,
  registerAndVerifyLineWebhookUrlAction,
  saveContactLineOaChatUrlAction,
  sendVendorPaymentSlipLineAction,
} from "@/app/actions/finance/line-oa";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  H3_LINE_GROUP_ID,
  LINE_OA_ACCOUNT_UID,
  doesLineGroupMatchContact,
  extractLineTargetId,
  isH3Contact,
  isInternalOrFnbLineGroup,
  lineBizChatUrl,
  partitionAndSortLineGroups,
  type LineKnownGroupOption,
} from "@/lib/line/line-target";

type KnownGroup = LineKnownGroupOption;

type LineDiagnosis = Awaited<ReturnType<typeof diagnoseAndSyncLineWebhookAction>>;

function preferredGroupChoice(
  groups: KnownGroup[],
  contactId: string,
  savedId: string | null,
  contactName: string,
  contactNickname: string | null,
): { groupId: string; nameSuggested: boolean } {
  const linked = groups.find((group) => group.linkedContactId === contactId);
  if (linked) return { groupId: linked.group_id, nameSuggested: false };
  if (savedId && groups.some((group) => group.group_id === savedId)) {
    return { groupId: savedId, nameSuggested: false };
  }
  const partitioned = partitionAndSortLineGroups(groups, {
    contactId,
    contactName,
    contactNickname,
    query: "",
  });
  const uniqueNameMatches = partitioned.recommended.filter((group) => {
    if (isInternalOrFnbLineGroup(group)) return false;
    if (group.linkedContactId && group.linkedContactId !== contactId) return false;
    return doesLineGroupMatchContact(group, contactId, contactName, contactNickname) === "NAME_MATCH";
  });
  if (uniqueNameMatches.length === 1) {
    return { groupId: uniqueNameMatches[0]?.group_id ?? "", nameSuggested: true };
  }
  return { groupId: "", nameSuggested: false };
}

function apiGroupId(value: string): string {
  const raw = value.trim();
  if (!raw || /chat\.line\.biz/i.test(raw) || raw.includes("/")) return "";
  if (!/^C[A-Za-z0-9]{10,}$/.test(raw)) return "";
  return raw;
}

async function handleCopySlipImageToClipboard(rawSlipUrl: string) {
  try {
    let directUrl = rawSlipUrl;
    if (directUrl.includes("/api/line/slip-image?url=")) {
      const parsed = new URL(directUrl, window.location.origin);
      directUrl = decodeURIComponent(parsed.searchParams.get("url") || "");
    }
    const sep = directUrl.includes("?") ? "&" : "?";
    const fetchUrl = `${directUrl}${sep}cors_cb=${Date.now()}`;

    const response = await fetch(fetchUrl, { mode: "cors", cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      const objectUrl = URL.createObjectURL(blob);
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          reject(new Error("Canvas context error"));
          return;
        }
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0);
        URL.revokeObjectURL(objectUrl);
        canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("toBlob failed"))), "image/png");
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error("Image load error"));
      };
      img.src = objectUrl;
    });

    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
    toast.success("คัดลอกรูปสลิปลง Clipboard เรียบร้อยแล้ว! กด Ctrl+V วางในแชท LINE ได้เลย");
  } catch (err) {
    console.error("Copy slip error:", err);
    toast.error("คัดลอกรูปสลิปไม่สำเร็จ");
  }
}

export type LinePaymentSlipDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contactId: string;
  contactName: string;
  billingNoteNo?: string | null;
  paymentDocNo?: string | null;
  messageText: string;
  slipUrl?: string | null;
  lastNotifiedAt?: string | null;
  onSent?: () => void;
};

export function LinePaymentSlipDialog({
  open,
  onOpenChange,
  contactId,
  contactName,
  billingNoteNo,
  paymentDocNo,
  messageText,
  slipUrl,
  lastNotifiedAt,
  onSent,
}: LinePaymentSlipDialogProps) {
  const [groups, setGroups] = useState<KnownGroup[]>([]);
  const [oaUid, setOaUid] = useState(LINE_OA_ACCOUNT_UID);
  const [targetId, setTargetId] = useState("");
  const [chatInput, setChatInput] = useState("");
  const [draft, setDraft] = useState(messageText);
  const [manualGroupId, setManualGroupId] = useState("");
  const [sending, setSending] = useState(false);
  const [copyingSlip, setCopyingSlip] = useState(false);
  const [diagnosing, setDiagnosing] = useState(false);
  const [diagnosis, setDiagnosis] = useState<LineDiagnosis | null>(null);
  const [registering, setRegistering] = useState(false);
  const [registerNote, setRegisterNote] = useState<string | null>(null);
  const [registerOk, setRegisterOk] = useState(false);
  const [contactNickname, setContactNickname] = useState<string | null>(null);
  const [groupSearch, setGroupSearch] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [showInternalGroups, setShowInternalGroups] = useState(false);
  const [rememberRoom, setRememberRoom] = useState(true);
  const [nameSuggested, setNameSuggested] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft(messageText);
    setGroupSearch("");
    setShowInternalGroups(false);
    setRememberRoom(true);
    let cancelled = false;
    void Promise.all([
      listLineKnownGroupsAction(),
      loadContactLineTargetAction(contactId, contactName),
    ]).then(([listed, saved]) => {
      if (cancelled) return;
      setGroups(listed.groups);
      setContactNickname(saved.contactNickname);
      const accountUid = listed.oaAccountUid || LINE_OA_ACCOUNT_UID;
      if (listed.oaAccountUid) setOaUid(listed.oaAccountUid);
      const preferred = preferredGroupChoice(
        listed.groups,
        contactId,
        saved.lineTargetId,
        contactName,
        saved.contactNickname,
      );
      setTargetId(preferred.groupId);
      setNameSuggested(preferred.nameSuggested);
      setPickerOpen(!preferred.groupId);
      const selected = listed.groups.find((group) => group.group_id === preferred.groupId);
      setRememberRoom(!selected || !isInternalOrFnbLineGroup(selected));
      const savedChat = saved.lineOaChatUrl?.trim() || "";
      setChatInput(
        savedChat || (isH3Contact(contactName) ? lineBizChatUrl(accountUid, H3_LINE_GROUP_ID) : ""),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [open, contactId, contactName, messageText]);

  function selectKnownGroup(group: KnownGroup) {
    setTargetId(group.group_id);
    setPickerOpen(false);
    setManualGroupId("");
    setRememberRoom(!isInternalOrFnbLineGroup(group));
    setNameSuggested(
      doesLineGroupMatchContact(group, contactId, contactName, contactNickname) === "NAME_MATCH",
    );
  }

  const webhookGroupId = groups.some((group) => group.group_id === targetId) ? targetId : "";
  const manualTrimmed = manualGroupId.trim();
  const pastedGroupId = apiGroupId(manualGroupId);
  const sendGroupId = webhookGroupId || pastedGroupId;
  const activeGroup = groups.find((group) => group.group_id === sendGroupId);
  const partitionedGroups = useMemo(
    () =>
      partitionAndSortLineGroups(groups, {
        contactId,
        contactName,
        contactNickname,
        query: groupSearch,
      }),
    [groups, contactId, contactName, contactNickname, groupSearch],
  );
  const visibleGroupCount =
    partitionedGroups.recommended.length +
    partitionedGroups.standard.length +
    partitionedGroups.internal.length;
  const searchingGroups = groupSearch.trim().length > 0;
  const showInternalList = searchingGroups || showInternalGroups;
  const activeMatch = activeGroup
    ? doesLineGroupMatchContact(activeGroup, contactId, contactName, contactNickname)
    : null;
  const activeIsInternal = activeGroup ? isInternalOrFnbLineGroup(activeGroup) : false;
  const activeLinkedOther =
    Boolean(activeGroup?.linkedContactId) && activeGroup?.linkedContactId !== contactId;

  async function sendNow() {
    if (!webhookGroupId && manualTrimmed && !pastedGroupId) {
      toast.error("API Group ID ต้องขึ้นต้นด้วย C และห้ามวางลิงก์ chat.line.biz ในช่องนี้");
      return;
    }
    if (!sendGroupId) {
      toast.error("เลือกห้อง LINE จากรายการค้นหาก่อน — รหัสในลิงก์ chat.line.biz ใช้ส่ง Push ไม่ได้");
      return;
    }
    setSending(true);
    const result = await sendVendorPaymentSlipLineAction({
      contactId,
      contactName,
      lineTargetId: sendGroupId,
      messageText: draft,
      slipPublicUrl: slipUrl,
      billingNoteNo,
      paymentDocNo,
      rememberForContact: rememberRoom,
    });
    setSending(false);
    if (!result.success) {
      toast.error(result.error ?? "ส่งเข้า LINE ไม่สำเร็จ");
      return;
    }
    const via = result.channel === "reply" ? "Reply API (ไม่เสียโควตา)" : "Push API";
    if (slipUrl?.startsWith("https://") && !result.imageSent) {
      toast.success(`ส่งข้อความผ่าน ${via} แล้ว — LINE รับรูปไม่ได้ ระบบส่งเฉพาะข้อความให้แล้ว`);
    } else {
      toast.success(`ส่งข้อความและรูปสลิปผ่าน ${via} แล้ว`);
    }
    onSent?.();
    onOpenChange(false);
  }

  async function registerWebhook() {
    setRegistering(true);
    const result = await registerAndVerifyLineWebhookUrlAction(`${window.location.origin}/api/line/webhook`);
    setRegistering(false);
    setGroups(result.groups);
    setTargetId((current) =>
      result.groups.some((group) => group.group_id === current)
        ? current
        : preferredGroupChoice(result.groups, contactId, current, contactName, contactNickname).groupId,
    );
    const connected = result.statusCode === 200 && result.active === true;
    setRegisterOk(connected);
    const refreshLine = `รีเฟรชรายชื่อกลุ่มใน Dropdown แล้ว ${result.groups.length} กลุ่ม`;
    const note = connected
      ? `✅ เชื่อมต่อ LINE Webhook สำเร็จ! (ให้ส่งสติกเกอร์หรือพิมพ์ 1 ข้อความในกลุ่มคู่ค้าเพื่อดึงชื่อกลุ่มเข้ามาในรายการ) ${refreshLine}`
      : `${result.error ?? "ยังเชื่อมต่อ LINE Webhook ไม่สำเร็จ"} ${refreshLine}`;
    setRegisterNote(note);
    if (connected) toast.success("เชื่อมต่อ LINE Webhook สำเร็จ");
    else toast.error(result.error ?? "ยังเชื่อมต่อ LINE Webhook ไม่สำเร็จ");
  }

  async function diagnoseWebhook() {
    setDiagnosing(true);
    const result = await diagnoseAndSyncLineWebhookAction(window.location.origin);
    setDiagnosing(false);
    setDiagnosis(result);
    setGroups(result.groups);
    if (result.error) toast.error(result.error);
    else toast.success("ตรวจสอบสัญญาณ Webhook และรีเฟรชรายชื่อกลุ่มแล้ว");
  }

  async function copyAndOpenChat() {
    const typed = chatInput.trim();
    const extracted = extractLineTargetId(typed);
    const openUrl = typed.startsWith("http")
      ? typed
      : extracted
        ? lineBizChatUrl(oaUid, extracted)
        : isH3Contact(contactName)
          ? lineBizChatUrl(oaUid, H3_LINE_GROUP_ID)
          : "";
    if (!openUrl.includes("chat.line.biz")) {
      toast.error("กรุณาวางลิงก์ห้องแชทจากหน้า chat.line.biz");
      return;
    }
    if (contactId) {
      try {
        await saveContactLineOaChatUrlAction(contactId, openUrl);
      } catch (err) {
        console.error(err);
      }
    }
    try {
      await navigator.clipboard.writeText(draft);
      toast.success("✅ คัดลอกข้อความแล้ว! กด Ctrl+V วางในช่องแชท LINE OA และส่งรูปสลิปได้เลย");
    } catch {
      toast.error("คัดลอกข้อความไม่สำเร็จ");
    }
    window.open(openUrl, "_blank", "noopener,noreferrer");
  }

  async function copySlipImage() {
    if (!slipUrl?.startsWith("https://")) return;
    setCopyingSlip(true);
    try {
      await handleCopySlipImageToClipboard(slipUrl);
    } finally {
      setCopyingSlip(false);
    }
  }

  function downloadSlip() {
    if (!slipUrl?.startsWith("https://")) return;
    const link = document.createElement("a");
    link.href = `/api/line/slip-image?url=${encodeURIComponent(slipUrl)}&download=1`;
    link.download = "payment-slip.jpg";
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>ส่งสลิปโอนเงินแจ้งคู่ค้าผ่าน LINE OA (@hzr1801v)</DialogTitle>
        </DialogHeader>
        {lastNotifiedAt ? (
          <p className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800">
            ส่งสำเร็จล่าสุด: {formatThaiDateTime(lastNotifiedAt)} — กดส่งอีกครั้งจะเป็นการส่งซ้ำเข้ากลุ่มคู่ค้า
          </p>
        ) : null}
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="line-chat-url">ลิงก์ห้องแชท LINE OA (จากหน้า chat.line.biz)</Label>
            <Input
              id="line-chat-url"
              value={chatInput}
              onChange={(event) => setChatInput(event.target.value)}
              placeholder="https://chat.line.biz/.../chat/C..."
            />
          </div>
          <div className="flex flex-col gap-2">
            <Button
              type="button"
              className="bg-emerald-600 hover:bg-emerald-700"
              onClick={() => void copyAndOpenChat()}
            >
              💬 คัดลอกข้อความแจ้งโอน + เปิดห้องแชท LINE OA (chat.line.biz) ทันที
            </Button>
            {groups.length > 0 ? (
              <Button
                type="button"
                className="bg-blue-600 text-white hover:bg-blue-700"
                disabled={sending || !sendGroupId}
                onClick={() => void sendNow()}
              >
                {sending ? "กำลังส่ง..." : "🚀 ยิงข้อความ + รูปสลิปเข้ากลุ่มผ่าน LINE OA API ทันที"}
              </Button>
            ) : null}
          </div>
          <div className="space-y-1">
            <Label htmlFor="line-message">ข้อความแจ้งโอนเงิน</Label>
            <textarea
              id="line-message"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              rows={8}
              className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
          {slipUrl?.startsWith("https://") ? (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-slate-700">รูปสลิปโอนเงิน</p>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    className="h-8 px-2.5 text-xs"
                    disabled={copyingSlip}
                    onClick={() => void copySlipImage()}
                  >
                    {copyingSlip ? "กำลังคัดลอกรูป..." : "🖼️ คัดลอกรูปสลิปลง Clipboard"}
                  </Button>
                  <Button type="button" variant="outline" className="h-8 px-2.5 text-xs" onClick={downloadSlip}>
                    ⬇️ ดาวน์โหลดรูปสลิป
                  </Button>
                </div>
              </div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={slipUrl} alt="สลิปโอนเงิน" className="max-h-48 rounded-lg border object-contain" />
            </div>
          ) : (
            <p className="text-xs text-slate-500">ไม่มีรูปสลิปแบบลิงก์สาธารณะ จะส่งเฉพาะข้อความ</p>
          )}
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs leading-5 text-slate-600">
              ส่งผ่าน LINE Push API ใช้ได้เมื่อได้ API Group ID จาก Webhook แล้วเท่านั้น
              รหัสหลัง /chat/ ของ chat.line.biz เป็นคนละรหัสกับ groupId จึงใช้ยิง Push ไม่ได้
            </p>
            <div className="space-y-2">
              <div className="rounded-md border border-slate-200 bg-white p-3">
                {activeGroup ? (
                  <div className="space-y-1.5">
                    <p className="text-sm font-semibold text-slate-900">
                      {activeGroup.group_name || activeGroup.group_id}
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {activeMatch === "LINKED" ? (
                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                          ⭐ ห้องประจำคู่ค้า
                        </span>
                      ) : null}
                      {activeMatch === "NAME_MATCH" || nameSuggested ? (
                        <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[11px] font-semibold text-sky-800">
                          {nameSuggested ? "✨ แนะนำตามชื่อคู่ค้า" : "✨ ชื่อตรงคู่ค้า"}
                        </span>
                      ) : null}
                      {activeGroup.replyReady ? (
                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                          🟢 Reply พร้อม (ไม่เสียโควตา)
                        </span>
                      ) : null}
                      {activeIsInternal ? (
                        <span className="rounded bg-orange-100 px-1.5 py-0.5 text-[11px] font-semibold text-orange-800">
                          ⚠️ กลุ่มภายใน/FnB
                        </span>
                      ) : null}
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-slate-600">ยังไม่ได้เลือกห้อง LINE สำหรับส่งสลิป</p>
                )}
                <Button
                  type="button"
                  variant="outline"
                  className="mt-2 h-8 px-2.5 text-xs"
                  onClick={() => setPickerOpen((current) => !current)}
                >
                  🔍 ค้นหา / เปลี่ยนห้อง LINE
                </Button>
              </div>
              {pickerOpen ? (
                <div className="space-y-2 rounded-md border border-slate-200 bg-white p-2">
                  <div className="flex items-center gap-2">
                    <Input
                      value={groupSearch}
                      onChange={(event) => setGroupSearch(event.target.value)}
                      placeholder="พิมพ์ค้นหาชื่อห้อง LINE (เช่น วิวัฒน์, อัพออน, esteem)..."
                      className="h-9"
                    />
                    {groupSearch ? (
                      <Button
                        type="button"
                        variant="outline"
                        className="h-9 px-2 text-xs"
                        onClick={() => setGroupSearch("")}
                      >
                        ✕
                      </Button>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-slate-500">
                    แสดง {visibleGroupCount.toLocaleString("th-TH")} ห้อง · เรียง ก–ฮ / A–Z
                  </p>
                  <div className="max-h-64 overflow-y-auto overscroll-contain rounded-md border border-slate-200 bg-white">
                    {partitionedGroups.recommended.length > 0 ? (
                      <div className="border-b border-emerald-100 bg-emerald-50/70">
                        <p className="px-3 py-1.5 text-[11px] font-semibold text-emerald-800">
                          ⭐ ห้องของคู่ค้ารายนี้ / แนะนำตามชื่อ
                        </p>
                        {partitionedGroups.recommended.map((group) => (
                          <LineGroupPickerRow
                            key={group.group_id}
                            group={group}
                            contactId={contactId}
                            contactName={contactName}
                            contactNickname={contactNickname}
                            onSelect={selectKnownGroup}
                          />
                        ))}
                      </div>
                    ) : null}
                    <div>
                      <p className="bg-slate-50 px-3 py-1.5 text-[11px] font-semibold text-slate-600">
                        🏢 ห้องคู่ค้าและกลุ่มทั่วไป (เรียงตามตัวอักษร ก–ฮ, A–Z)
                      </p>
                      {partitionedGroups.standard.length === 0 ? (
                        <p className="px-3 py-2 text-xs text-slate-400">ไม่พบห้องในหมวดนี้</p>
                      ) : (
                        partitionedGroups.standard.map((group) => (
                          <LineGroupPickerRow
                            key={group.group_id}
                            group={group}
                            contactId={contactId}
                            contactName={contactName}
                            contactNickname={contactNickname}
                            onSelect={selectKnownGroup}
                          />
                        ))
                      )}
                    </div>
                    {partitionedGroups.internal.length > 0 ? (
                      <div className="border-t border-orange-100">
                        {showInternalList ? (
                          <>
                            <p className="bg-orange-50 px-3 py-1.5 text-[11px] font-semibold text-orange-800">
                              🔒 กลุ่มปฏิบัติการภายใน / ร้านเครื่องดื่ม FnB
                            </p>
                            {partitionedGroups.internal.map((group) => (
                              <LineGroupPickerRow
                                key={group.group_id}
                                group={group}
                                contactId={contactId}
                                contactName={contactName}
                                contactNickname={contactNickname}
                                onSelect={selectKnownGroup}
                              />
                            ))}
                          </>
                        ) : (
                          <button
                            type="button"
                            className="w-full px-3 py-2 text-left text-[11px] font-semibold text-orange-800 hover:bg-orange-50"
                            onClick={() => setShowInternalGroups(true)}
                          >
                            ▾ แสดงกลุ่มปฏิบัติการภายใน / ร้านน้ำ FnB ({partitionedGroups.internal.length} กลุ่ม)
                          </button>
                        )}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
              <Input
                id="line-group-manual"
                value={manualGroupId}
                onChange={(event) => setManualGroupId(event.target.value)}
                placeholder="หรือวาง API Group ID (C...)"
              />
              {activeIsInternal ? (
                <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
                  ⚠️ ห้องที่เลือกเป็นกลุ่มปฏิบัติการภายใน / ร้านเครื่องดื่ม FnB — โปรดตรวจสอบอีกครั้งก่อนกดส่งสลิปโอนเงินคู่ค้า
                </p>
              ) : activeLinkedOther ? (
                <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
                  ⚠️ ห้องนี้เคยผูกไว้กับคู่ค้ารายอื่น ({activeGroup?.linkedContactName || "คู่ค้าอื่น"}) — โปรดตรวจสอบก่อนกดส่ง
                </p>
              ) : null}
              {contactId && sendGroupId ? (
                <label className="flex items-start gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={rememberRoom}
                    onChange={(event) => setRememberRoom(event.target.checked)}
                  />
                  <span>📌 จำห้อง LINE นี้ไว้เป็นห้องประจำของ {contactName} สำหรับการส่งครั้งถัดไป</span>
                </label>
              ) : null}
            </div>
            <p className="text-xs text-slate-500">
              {activeGroup?.replyReady
                ? "กลุ่มนี้มี reply token ที่ยังไม่หมดอายุ ระบบจะส่งผ่าน Reply API ก่อน (ฟรี) แล้วจึง Push หากส่งไม่ได้"
                : "ถ้าไม่มี reply token ที่ยังไม่หมดอายุ ระบบจะส่งผ่าน Push API"}
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={sending || !sendGroupId}
              onClick={() => void sendNow()}
            >
              {sending
                ? "กำลังส่ง..."
                : activeGroup?.replyReady
                  ? "ส่งผ่าน Reply API ก่อน (ฟรี) แล้วสำรอง Push"
                  : "ส่งข้อความ 4 บรรทัด + รูปสลิปผ่าน LINE OA Push API"}
            </Button>
          </div>
          <div className="space-y-2 rounded-lg border border-sky-200 bg-sky-50 p-3">
            <p className="text-sm font-medium text-slate-800">📡 สถานะการเชื่อมต่อ LINE OA Push API & Webhook</p>
            <Button
              type="button"
              className="h-8 bg-amber-500 px-2.5 text-xs text-white hover:bg-amber-600"
              disabled={registering}
              onClick={() => void registerWebhook()}
            >
              {registering ? "กำลังซิงก์..." : "🔄 ซิงก์ Webhook & รีเฟรชรายชื่อกลุ่ม LINE"}
            </Button>
            {registerNote ? (
              <p className={registerOk ? "text-sm font-medium text-emerald-700" : "text-xs text-amber-800"}>{registerNote}</p>
            ) : null}
            <Button type="button" variant="outline" className="h-8 bg-white px-2.5 text-xs" disabled={diagnosing} onClick={() => void diagnoseWebhook()}>
              {diagnosing ? "กำลังตรวจสอบ..." : "🔍 ตรวจสอบ/ทดสอบสัญญาณ Webhook & รีเฟรชรายชื่อกลุ่ม"}
            </Button>
            {diagnosis ? <LineWebhookStatus diagnosis={diagnosis} /> : (
              <p className="text-xs text-slate-500">ยังไม่ได้ตรวจสอบในรอบนี้</p>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function LineGroupPickerRow({
  group,
  contactId,
  contactName,
  contactNickname,
  onSelect,
}: {
  group: KnownGroup;
  contactId: string;
  contactName: string;
  contactNickname: string | null;
  onSelect: (group: KnownGroup) => void;
}) {
  const match = doesLineGroupMatchContact(group, contactId, contactName, contactNickname);
  const linkedOther = Boolean(group.linkedContactId) && group.linkedContactId !== contactId;
  return (
    <button
      type="button"
      className="flex w-full flex-col gap-0.5 border-t border-slate-100 px-3 py-2 text-left hover:bg-slate-50"
      onClick={() => onSelect(group)}
    >
      <span className="text-sm font-medium text-slate-800">{group.group_name || group.group_id}</span>
      <span className="flex flex-wrap gap-1">
        {match === "LINKED" ? (
          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
            ⭐ ห้องประจำคู่ค้า
          </span>
        ) : null}
        {match === "NAME_MATCH" ? (
          <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800">
            ✨ ชื่อตรงคู่ค้า
          </span>
        ) : null}
        {group.replyReady ? (
          <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
            🟢 Reply พร้อม
          </span>
        ) : null}
        {isInternalOrFnbLineGroup(group) ? (
          <span className="rounded bg-orange-100 px-1.5 py-0.5 text-[10px] font-semibold text-orange-800">
            ภายใน/FnB
          </span>
        ) : null}
        {linkedOther ? (
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
            ผูกกับ: {group.linkedContactName || "คู่ค้าอื่น"}
          </span>
        ) : null}
      </span>
    </button>
  );
}

function LineWebhookStatus({ diagnosis }: { diagnosis: LineDiagnosis }) {
  const active = diagnosis.webhook.active;
  const statusCode = diagnosis.test.statusCode;
  const testLocked = statusCode === 401 || statusCode === 403;
  const testOk = diagnosis.test.success === true || statusCode === 200;
  const used = diagnosis.quota.used;
  const limit = diagnosis.quota.limit;
  const quotaText =
    used == null
      ? diagnosis.quota.error ?? "ยังอ่านโควตาไม่ได้"
      : `ใช้ไป ${used.toLocaleString("th-TH")} / ${limit == null ? "ไม่จำกัด" : limit.toLocaleString("th-TH")} ข้อความ`;

  return (
    <div className="space-y-1 text-xs leading-5 text-slate-700">
      <p>
        <span className="font-medium">สวิตช์ Webhook บน LINE OA: </span>
        {active === true
          ? "🟢 เปิดใช้งานแล้ว"
          : active === false
            ? "🔴 ปิดอยู่ (กรุณาไปที่หน้า LINE OA -> ตั้งค่าการตอบกลับ -> เปิดสวิตช์ Webhook)"
            : diagnosis.webhook.error ?? "ยังอ่านสถานะสวิตช์ไม่ได้"}
      </p>
      <p>
        <span className="font-medium">ผลการยิงทดสอบจาก LINE Server: </span>
        {testOk
          ? "🟢 เชื่อมต่อสำเร็จ (HTTP 200)"
          : testLocked
            ? `🟠 ติดล็อก Vercel Preview (HTTP ${statusCode}) — แนะนำให้ปิด Vercel Authentication ในหน้า Settings -> Deployment Protection ของ Vercel`
            : (diagnosis.test.error ??
              ([diagnosis.test.reason, diagnosis.test.detail].filter(Boolean).join(" — ") ||
                "ยังไม่มีผลทดสอบ"))}
      </p>
      <p>
        <span className="font-medium">โควตาข้อความ Push API เดือนนี้: </span>
        {quotaText}
      </p>
      {diagnosis.webhook.endpoint ? (
        <p className="text-slate-500">
          Endpoint ที่ LINE ยิง: {diagnosis.webhook.endpoint}
          {diagnosis.currentOrigin && !diagnosis.webhook.endpoint.startsWith(diagnosis.currentOrigin)
            ? ` (หน้านี้คือ ${diagnosis.currentOrigin})`
            : ""}
        </p>
      ) : null}
      {diagnosis.recentEvents.length > 0 ? (
        <ul className="list-disc pl-4 text-slate-500">
          {diagnosis.recentEvents.map((event, index) => (
            <li key={`${event.received_at}-${index}`}>
              {event.event_type}
              {event.source_group_id ? ` · ${event.source_group_id}` : ""}
              {event.message_text ? ` · ${event.message_text}` : ""}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-slate-500">ยังไม่มีเหตุการณ์ใน line_webhook_events_log</p>
      )}
    </div>
  );
}
