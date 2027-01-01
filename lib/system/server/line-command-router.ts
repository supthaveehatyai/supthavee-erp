import "server-only";

import { schemaAdmin } from "@/lib/holding/schema-db";
import { replyLineMessages } from "@/lib/line/line-oa";
import { replyHoldingBankQr } from "@/lib/line/bank-qr-reply";
import { catalogUsageGuideText } from "@/lib/line/catalog-sales-bot";
import { parseFnbMenuLineCommand, replyFnbMenuCatalogLineCommand } from "@/lib/line/fnb-menu-catalog-reply";
import { parseFnbSalesSummaryLineCommand, replyFnbSalesSummaryLineCommand } from "@/lib/line/fnb-daily-sales-digest";
import { handleLineTranslateCommand, isTranslateLineCommand } from "@/lib/system/server/line-chat-translator";
import {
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
  aliases?: unknown;
  display_syntax?: string | null;
  audience_scope?: string | null;
  handler_type?: string | null;
  system_handler_code?: string | null;
  description_th?: string | null;
  reply_mode?: string | null;
  reply_text?: string | null;
  reply_image_url?: string | null;
  reply_link_url?: string | null;
  reply_link_label?: string | null;
  is_active?: boolean;
};

function commandOf(text: string): { verb: string; rest: string } | null {
  const match = text.trim().match(/^#(\S+)(?:\s+([\s\S]*))?$/);
  if (!match) return null;
  return { verb: match[1], rest: (match[2] ?? "").trim() };
}

function aliasesOf(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : String(value ?? "").split(/[,|]/);
  return raw.map((item) => String(item).trim().replace(/^#/, "").toLowerCase()).filter(Boolean);
}

function matches(row: CommandRow, verb: string): boolean {
  const key = String(row.command_key ?? "").replace(/^#/, "").toLowerCase();
  return key === verb.toLowerCase() || aliasesOf(row.aliases).includes(verb.toLowerCase());
}

async function loadCommands(channelCode: string): Promise<CommandRow[]> {
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("line_oa_commands")
    .select("command_key, aliases, display_syntax, audience_scope, handler_type, system_handler_code, description_th, reply_mode, reply_text, reply_image_url, reply_link_url, reply_link_label, is_active, sort_order")
    .eq("channel_code", channelCode)
    .order("sort_order", { ascending: true })
    .limit(80);
  return (Array.isArray(loaded.data) ? loaded.data : []) as CommandRow[];
}

async function replyText(token: string, replyToken: string, text: string): Promise<SystemLineOutcome> {
  const sent = await replyLineMessages(token, replyToken, [{ type: "text", text: text.slice(0, 4800) }]);
  return sent.ok ? { status: "REPLIED_OK", error: null } : { status: "FAILED", error: sent.errorMessage || "ตอบ LINE ไม่สำเร็จ" };
}

function flexLink(row: CommandRow): Record<string, unknown> | null {
  const url = String(row.reply_link_url ?? "");
  if (!url.startsWith("https://")) return null;
  const label = String(row.reply_link_label || "เปิดลิงก์").slice(0, 20);
  return {
    type: "flex",
    altText: (row.reply_text || row.display_syntax || "เปิดลิงก์").slice(0, 400),
    contents: {
      type: "bubble",
      body: {
        type: "box",
        layout: "vertical",
        contents: [{ type: "text", text: row.reply_text || row.description_th || label, wrap: true }],
      },
      footer: {
        type: "box",
        layout: "vertical",
        contents: [{ type: "button", style: "link", height: "sm", action: { type: "uri", label, uri: url } }],
      },
    },
  };
}

export async function handleSystemLineCommand(input: {
  channelCode: string;
  token: string;
  replyToken: string;
  text: string;
  userId: string | null;
  groupId: string | null;
  roomId?: string | null;
  workspaceKey: string;
  catalogGuide?: string | null;
  quotedMessageId?: string | null;
  quoteToken?: string | null;
}): Promise<SystemLineOutcome> {
  const parsed = commandOf(input.text);
  if (!parsed) return { status: "SKIPPED", error: null };
  if (isTranslateLineCommand(parsed.verb)) {
    return handleLineTranslateCommand({
      channelCode: input.channelCode,
      token: input.token,
      replyToken: input.replyToken,
      verb: parsed.verb,
      rest: parsed.rest,
      userId: input.userId,
      groupId: input.groupId,
      roomId: input.roomId ?? null,
      workspaceKey: input.workspaceKey,
      quoteToken: input.quoteToken ?? null,
    });
  }
  if (input.channelCode === "SUPTHAVEE_MAIN" && (CATALOG_VERBS.test(parsed.verb) || BANK_VERBS.test(parsed.verb))) {
    return { status: "SKIPPED", error: null };
  }
  if (parseSlipCommand(input.text)) return executeSlipToDraftCommand({ ...input, quotedMessageId: input.quotedMessageId ?? null });
  const auth = await isAuthorizedInternalLineSource({
    groupId: input.groupId,
    userId: input.userId,
    channelCode: input.channelCode,
  });
  const commands = await loadCommands(input.channelCode).catch(() => [] as CommandRow[]);
  const visible = commands.filter((row) => row.is_active !== false && (auth.ok || String(row.audience_scope ?? "") !== "INTERNAL_ONLY"));
  if (GUIDE_VERBS.test(parsed.verb)) {
    if (input.channelCode === "SUPTHAVEE_MAIN" && !auth.ok) return { status: "SKIPPED", error: null };
    const lines = [
      input.catalogGuide || (input.channelCode === "SUPTHAVEE_MAIN" ? catalogUsageGuideText() : "คำสั่งที่ใช้ได้:"),
      "",
      ...visible.map((row) => `${row.display_syntax || `#${row.command_key}`} ${row.description_th || ""}`.trim()),
    ];
    return replyText(input.token, input.replyToken, lines.join("\n").trim());
  }
  const custom = commands.find((row) => row.is_active !== false && matches(row, parsed.verb));
  const salesParsed = parseFnbSalesSummaryLineCommand(input.text);
  if (custom?.system_handler_code === "FNB_DAILY_SALES_SUMMARY" || salesParsed) {
    const salesOutcome = await replyFnbSalesSummaryLineCommand({
      channelCode: input.channelCode,
      token: input.token,
      replyToken: input.replyToken,
      query: salesParsed?.query ?? parsed.rest,
      groupId: input.groupId,
      roomId: input.roomId ?? null,
      userId: input.userId,
    });
    if (salesOutcome.status !== "SKIPPED") return salesOutcome;
  }
  const menuParsed = parseFnbMenuLineCommand(input.text);
  if (custom?.system_handler_code === "FNB_MENU_CATALOG" || menuParsed) {
    if (custom && String(custom.audience_scope ?? "") === "INTERNAL_ONLY" && !auth.ok) {
      return { status: "SKIPPED", error: null };
    }
    const outcome = await replyFnbMenuCatalogLineCommand({
      channelCode: input.channelCode,
      workspaceKey: input.workspaceKey,
      token: input.token,
      replyToken: input.replyToken,
      query: menuParsed?.query ?? parsed.rest,
      groupId: input.groupId,
      isAuthorizedInternal: auth.ok,
    });
    if (outcome.status !== "SKIPPED") return outcome;
  }
  if (custom && String(custom.audience_scope ?? "") === "INTERNAL_ONLY" && !auth.ok) return { status: "SKIPPED", error: null };
  if (custom?.system_handler_code === "SLIP_TO_DRAFT") {
    const text = parseSlipCommand(input.text)
      ? input.text
      : (/ค่าใช้จ่าย/i.test(input.text) ? `#จ่ายค่าใช้จ่าย ${parsed.rest}` : `#โอนจ่าย ${parsed.rest}`).trim();
    return executeSlipToDraftCommand({ ...input, text, quotedMessageId: input.quotedMessageId ?? null });
  }
  if (custom?.system_handler_code === "BANK_QR" || (!custom && BANK_VERBS.test(parsed.verb))) {
    const workspace = (["supthavee", "fnb", "agri", "prop", "holding"].includes(input.workspaceKey) ? input.workspaceKey : "holding") as WorkspaceKey;
    let preferredBranchCode: string | null = null;
    if (input.groupId) {
      const route = await schemaAdmin().schema("holding").from("line_group_routings").select("default_branch_code").eq("channel_code", input.channelCode).eq("group_id", input.groupId).limit(1);
      const row = Array.isArray(route.data) ? route.data[0] as { default_branch_code?: string } : null;
      preferredBranchCode = row?.default_branch_code?.trim() || null;
    }
    let bankAccountId: string | null = null;
    try {
      const channel = await schemaAdmin()
        .schema("holding")
        .from("line_channels")
        .select("default_bank_account_id")
        .eq("channel_code", input.channelCode)
        .maybeSingle();
      const channelRow = channel.data && typeof channel.data === "object"
        ? channel.data as { default_bank_account_id?: string | null }
        : null;
      bankAccountId = channelRow?.default_bank_account_id ? String(channelRow.default_bank_account_id) : null;
    } catch {
      bankAccountId = null;
    }
    const sent = await replyHoldingBankQr({
      token: input.token,
      replyToken: input.replyToken,
      workspaceKey: workspace,
      query: parsed.rest,
      bankAccountId,
      channelCode: input.channelCode,
      preferredBranchCode,
    });
    return { status: sent.status === "SKIPPED" ? "SKIPPED" : sent.status === "FAILED" ? "FAILED" : "REPLIED_OK", error: sent.error };
  }
  if (!custom || custom.handler_type === "SYSTEM_BUILTIN") return { status: "SKIPPED", error: null };
  const messages: Array<Record<string, unknown>> = [];
  if (custom.reply_mode === "IMAGE_TEXT" && custom.reply_image_url) {
    messages.push({ type: "image", originalContentUrl: custom.reply_image_url, previewImageUrl: custom.reply_image_url });
  }
  if (custom.reply_mode === "FLEX_LINK") {
    const bubble = flexLink(custom);
    if (bubble) messages.push(bubble);
  } else if (custom.reply_text) {
    messages.push({ type: "text", text: custom.reply_text.slice(0, 4800) });
  }
  if (custom.reply_mode === "IMAGE_TEXT" && custom.reply_text) messages.push({ type: "text", text: custom.reply_text.slice(0, 4800) });
  if (messages.length === 0) return { status: "SKIPPED", error: null };
  const sent = await replyLineMessages(input.token, input.replyToken, messages);
  return sent.ok ? { status: "REPLIED_OK", error: null } : { status: "FAILED", error: sent.errorMessage || "ตอบ LINE ไม่สำเร็จ" };
}
