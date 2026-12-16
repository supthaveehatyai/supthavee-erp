import "server-only";

import { schemaAdmin } from "@/lib/holding/schema-db";
import { replyLineMessages } from "@/lib/line/line-oa";
import { replyHoldingBankQr } from "@/lib/line/bank-qr-reply";
import { catalogUsageGuideText } from "@/lib/line/catalog-sales-bot";
import {
  bufferIncomingLineMediaIfAuthorized,
  executeSlipToDraftCommand,
  isAuthorizedInternalLineSource,
  parseSlipCommand,
  type SystemLineOutcome,
} from "@/lib/system/server/line-slip-to-draft";
import type { WorkspaceKey } from "@/types/holding";

const CATALOG_VERBS = /^(รูป|สต็อก|สต๊อก|พร้อมส่ง|เช็ค|เช็ก|แคตตาล็อก|แคตตาล๊อก|catalog|ไซส์|ตารางไซส์|ตารางขนาด|size)$/i;
const GUIDE_VERBS = /^(คู่มือ|คำสั่ง|help)$/i;
const BANK_VERBS = /^(qr|เลขบัญชี|บัญชี)$/i;

type CommandRow = {
  command_key?: string;
  title_th?: string;
  reply_mode?: string;
  visibility?: string;
  reply_text?: string | null;
  image_url?: string | null;
  flex_url?: string | null;
  is_active?: boolean;
};

function commandOf(text: string): { verb: string; rest: string } | null {
  const match = text.trim().match(/^#(\S+)(?:\s+([\s\S]*))?$/);
  if (!match) return null;
  return { verb: match[1], rest: (match[2] ?? "").trim() };
}

async function loadCommands(channelCode: string): Promise<CommandRow[]> {
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("line_oa_commands")
    .select("command_key, title_th, reply_mode, visibility, reply_text, image_url, flex_url, is_active, sort_order")
    .eq("channel_code", channelCode)
    .order("sort_order", { ascending: true })
    .limit(80);
  return (Array.isArray(loaded.data) ? loaded.data : []) as CommandRow[];
}

function visible(row: CommandRow, internal: boolean): boolean {
  if (row.is_active === false) return false;
  return internal || String(row.visibility ?? "PUBLIC") !== "INTERNAL_ONLY";
}

async function replyText(token: string, replyToken: string, text: string): Promise<SystemLineOutcome> {
  const sent = await replyLineMessages(token, replyToken, [{ type: "text", text: text.slice(0, 4800) }]);
  return sent.ok ? { status: "REPLIED_OK", error: null } : { status: "FAILED", error: sent.errorMessage || "ตอบ LINE ไม่สำเร็จ" };
}

export async function handleSystemLineCommand(input: {
  channelCode: string;
  token: string;
  replyToken: string;
  text: string;
  userId: string | null;
  groupId: string | null;
  workspaceKey: string;
  catalogGuide?: string | null;
}): Promise<SystemLineOutcome> {
  const parsed = commandOf(input.text);
  if (!parsed) return { status: "SKIPPED", error: null };
  if (input.channelCode === "SUPTHAVEE_MAIN" && (CATALOG_VERBS.test(parsed.verb) || BANK_VERBS.test(parsed.verb))) {
    return { status: "SKIPPED", error: null };
  }
  if (parseSlipCommand(input.text)) return executeSlipToDraftCommand(input);
  const auth = await isAuthorizedInternalLineSource({
    groupId: input.groupId,
    userId: input.userId,
    channelCode: input.channelCode,
  });
  const commands = await loadCommands(input.channelCode).catch(() => [] as CommandRow[]);
  if (GUIDE_VERBS.test(parsed.verb)) {
    if (input.channelCode === "SUPTHAVEE_MAIN" && !auth.ok) return { status: "SKIPPED", error: null };
    const lines = [
      input.catalogGuide || (input.channelCode === "SUPTHAVEE_MAIN" ? catalogUsageGuideText() : "คำสั่งที่ใช้ได้:"),
      "",
      auth.ok ? "#โอนจ่าย <คู่ค้า> แล้วส่งรูปสลิป (ภายในเท่านั้น)" : "",
      ...commands.filter((row) => visible(row, auth.ok)).map((row) => `#${row.command_key} ${row.title_th || ""}`.trim()),
    ].filter((line, index, all) => line || all[index - 1]);
    return replyText(input.token, input.replyToken, lines.join("\n").trim());
  }
  if (BANK_VERBS.test(parsed.verb)) {
    const workspace = (["supthavee", "fnb", "agri", "prop", "holding"].includes(input.workspaceKey)
      ? input.workspaceKey
      : "holding") as WorkspaceKey;
    const sent = await replyHoldingBankQr({
      token: input.token,
      replyToken: input.replyToken,
      workspaceKey: workspace,
      query: parsed.rest,
      bankAccountId: null,
    });
    return { status: sent.status === "SKIPPED" ? "SKIPPED" : sent.status === "FAILED" ? "FAILED" : "REPLIED_OK", error: sent.error };
  }
  const custom = commands.find((row) => String(row.command_key ?? "").toLowerCase() === parsed.verb.toLowerCase() && row.is_active !== false);
  if (!custom) return { status: "SKIPPED", error: null };
  if (String(custom.visibility ?? "") === "INTERNAL_ONLY" && !auth.ok) return { status: "SKIPPED", error: null };
  if (custom.reply_mode === "SLIP_TO_DRAFT") return executeSlipToDraftCommand({ ...input, text: `#โอนจ่าย ${parsed.rest}`.trim() });
  const messages: Array<Record<string, unknown>> = [];
  if (custom.reply_mode === "IMAGE_TEXT" && custom.image_url) {
    messages.push({ type: "image", originalContentUrl: custom.image_url, previewImageUrl: custom.image_url });
  }
  if (custom.reply_mode === "FLEX_LINK" && custom.flex_url) {
    messages.push({ type: "text", text: `${custom.reply_text || custom.title_th || parsed.verb}\n${custom.flex_url}`.slice(0, 4800) });
  } else if (custom.reply_text) {
    messages.push({ type: "text", text: custom.reply_text.slice(0, 4800) });
  }
  if (messages.length === 0) return { status: "SKIPPED", error: null };
  const sent = await replyLineMessages(input.token, input.replyToken, messages);
  return sent.ok ? { status: "REPLIED_OK", error: null } : { status: "FAILED", error: sent.errorMessage || "ตอบ LINE ไม่สำเร็จ" };
}

export { bufferIncomingLineMediaIfAuthorized };
