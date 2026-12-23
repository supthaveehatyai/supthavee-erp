import { NextResponse } from "next/server";
import { lineSignatureValid } from "@/lib/line/line-oa";
import { replyHoldingBankQr } from "@/lib/line/bank-qr-reply";
import { tryReplyCompanyInfoLineCommand } from "@/lib/line/company-info-reply";
import { tryAutoTranslateLineGroupMessage } from "@/lib/system/server/line-chat-translator";
import { handleSystemLineCommand } from "@/lib/system/server/line-command-router";
import { bufferIncomingLineMediaIfAuthorized } from "@/lib/system/server/line-slip-to-draft";
import { captureFnbOaEvent, captureFnbOaGroup, fnbChannelBrand, loadFnbOaChannelMeta } from "@/lib/line/fnb-onboarding-oa";
import { isSchemaUnavailable, schemaAdmin } from "@/lib/holding/schema-db";
import type { WorkspaceKey } from "@/types/holding";

export const dynamic = "force-dynamic";

const BANK_COMMAND = /^#(เลขบัญชี|บัญชี|qr)\s*(.*)$/i;
const WORKSPACES = new Set<WorkspaceKey>(["supthavee", "fnb", "agri", "prop", "holding"]);

type ChannelRow = {
  workspace_key?: string | null;
  channel_secret?: string | null;
  channel_access_token?: string | null;
  default_bank_account_id?: string | null;
  is_active?: boolean | null;
};

type LineEvent = {
  type?: string;
  replyToken?: string;
  webhookEventId?: string;
  deliveryContext?: { isRedelivery?: boolean };
  source?: { type?: string; userId?: string; groupId?: string; roomId?: string };
  message?: { type?: string; text?: string; id?: string; fileName?: string; quotedMessageId?: string; quoteToken?: string; mention?: { mentionees?: Array<{ index?: number; length?: number; isSelf?: boolean }> }; imageSet?: { id?: string; index?: number; total?: number } };
};

function ok() {
  return NextResponse.json({ status: "ok" }, { status: 200 });
}

export function GET() {
  return ok();
}

export async function POST(
  request: Request,
  context: { params: Promise<{ channel_code: string }> },
) {
  const { channel_code } = await context.params;
  const rawBody = await request.text();
  const admin = schemaAdmin();
  const channel = await admin
    .schema("holding")
    .from("line_channels")
    .select("workspace_key, channel_secret, channel_access_token, default_bank_account_id, is_active")
    .eq("channel_code", channel_code)
    .maybeSingle();

  if (channel.error && isSchemaUnavailable(channel.error)) return ok();
  const row = (channel.data ?? null) as ChannelRow | null;
  if (!row || row.is_active === false) return ok();

  const brand = fnbChannelBrand(channel_code);
  let accessToken = String(row.channel_access_token ?? "").trim();
  let channelSecret = String(row.channel_secret ?? "").trim();
  if (brand && (!accessToken || !channelSecret)) {
    const meta = await loadFnbOaChannelMeta(brand);
    if (!accessToken) accessToken = meta.token;
    if (!channelSecret) channelSecret = meta.secret;
  }

  if (channelSecret) {
    const valid = lineSignatureValid(rawBody, request.headers.get("x-line-signature"), channelSecret);
    if (!valid) return NextResponse.json({ status: "invalid-signature" }, { status: 401 });
    await admin.schema("holding").from("line_channels").update({ webhook_last_verified_at: new Date().toISOString() }).eq("channel_code", channel_code);
  }

  let events: LineEvent[] = [];
  try {
    const body = JSON.parse(rawBody) as { events?: LineEvent[] };
    events = Array.isArray(body.events) ? body.events : [];
  } catch {
    events = [];
  }

  const workspace = WORKSPACES.has(row.workspace_key as WorkspaceKey)
    ? (row.workspace_key as WorkspaceKey)
    : "holding";

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    const text = String(event.message?.text ?? "").trim();
    const bankCommand = text.match(BANK_COMMAND);
    let replyStatus = "SKIPPED";
    let replyError: string | null = null;
    if (fnbChannelBrand(channel_code) && accessToken && event.source?.groupId && (event.type === "join" || event.source.type === "group" || event.type === "message")) {
      await captureFnbOaGroup({
        channelCode: channel_code,
        token: accessToken,
        groupId: event.source.groupId,
        eventType: event.type || "message",
        messageText: text,
      });
    }
    if (fnbChannelBrand(channel_code) && accessToken && (event.type === "follow" || event.type === "message")) {
      const captured = await captureFnbOaEvent({
        channelCode: channel_code,
        token: accessToken,
        eventType: event.type,
        lineUserId: event.source?.userId ?? "",
        messageText: text,
        replyToken: event.type === "message" && text.startsWith("#") ? null : (event.replyToken ?? null),
        origin: new URL(request.url).origin,
      });
      if (captured.replied) replyStatus = "REPLIED_ONBOARD";
      replyError = captured.error;
    }
    if (replyStatus === "SKIPPED" && event.type === "message" && accessToken && (event.message?.type === "image" || event.message?.type === "file")) {
      const buffered = await bufferIncomingLineMediaIfAuthorized({
        channelCode: channel_code,
        token: accessToken,
        replyToken: event.replyToken ?? null,
        messageId: event.message?.id ?? null,
        messageType: event.message?.type ?? null,
        fileName: event.message?.fileName ?? null,
        userId: event.source?.userId ?? null,
        groupId: event.source?.groupId ?? null,
        workspaceKey: workspace,
        imageSet: event.message?.imageSet ?? null,
        deferWaitingCommandClaim: events.slice(index + 1).some((next) => {
          const nextType = next.message?.type;
          return (nextType === "image" || nextType === "file")
            && (next.source?.groupId ?? "") === (event.source?.groupId ?? "")
            && (next.source?.userId ?? "") === (event.source?.userId ?? "");
        }),
      });
      replyStatus = buffered.status;
      replyError = buffered.error;
    }
    if (replyStatus === "SKIPPED" && event.type === "message" && event.replyToken && accessToken && text.startsWith("#")) {
      const company = await tryReplyCompanyInfoLineCommand({
        channelCode: channel_code,
        workspaceKey: workspace,
        token: accessToken,
        replyToken: event.replyToken,
        text,
        groupId: event.source?.groupId ?? null,
      });
      if (company.status !== "SKIPPED") {
        replyStatus = company.status;
        replyError = company.error;
      }
    }
    if (replyStatus === "SKIPPED" && event.type === "message" && event.replyToken && accessToken && text.startsWith("#")) {
      const system = await handleSystemLineCommand({
        channelCode: channel_code,
        token: accessToken,
        replyToken: event.replyToken,
        text,
        userId: event.source?.userId ?? null,
        groupId: event.source?.groupId ?? null,
        roomId: event.source?.roomId ?? null,
        workspaceKey: workspace,
        quotedMessageId: event.message?.quotedMessageId ?? null,
        quoteToken: event.message?.quoteToken ?? null,
      });
      replyStatus = system.status;
      replyError = system.error;
    }
    if (replyStatus === "SKIPPED" && event.type === "message" && event.replyToken && accessToken && bankCommand) {
      let preferredBranchCode: string | null = null;
      if (event.source?.groupId) {
        const route = await admin.schema("holding").from("line_group_routings").select("default_branch_code").eq("channel_code", channel_code).eq("group_id", event.source.groupId).limit(1);
        const routed = Array.isArray(route.data) ? route.data[0] as { default_branch_code?: string } : null;
        preferredBranchCode = routed?.default_branch_code?.trim() || null;
      }
      const reply = await replyHoldingBankQr({
        token: accessToken,
        replyToken: event.replyToken,
        workspaceKey: workspace,
        query: (bankCommand[2] ?? "").trim(),
        bankAccountId: row.default_bank_account_id,
        channelCode: channel_code,
        preferredBranchCode,
      });
      replyStatus = reply.status;
      replyError = reply.error;
    }
    if (
      replyStatus === "SKIPPED" &&
      event.type === "message" &&
      event.message?.type === "text" &&
      event.replyToken &&
      accessToken &&
      text &&
      !text.startsWith("#") &&
      (event.source?.groupId || event.source?.roomId)
    ) {
      const translated = await tryAutoTranslateLineGroupMessage({
        channelCode: channel_code,
        workspaceKey: workspace,
        token: accessToken,
        replyToken: event.replyToken,
        text: event.message.text ?? text,
        groupId: event.source?.groupId ?? null,
        roomId: event.source?.roomId ?? null,
        userId: event.source?.userId ?? null,
        messageId: event.message?.id ?? null,
        webhookEventId: event.webhookEventId ?? null,
        isRedelivery: event.deliveryContext?.isRedelivery === true,
        quoteToken: event.message?.quoteToken ?? null,
        mentionees: event.message?.mention?.mentionees ?? null,
      });
      replyStatus = translated.status;
      replyError = translated.error;
    }
    await admin.schema("holding").from("line_webhook_logs").insert({
      channel_code,
      event_type: event.type ?? "unknown",
      source_type: event.source?.type ?? null,
      source_group_id: event.source?.groupId ?? null,
      source_user_id: event.source?.userId ?? null,
      message_text: text || null,
      raw_payload: event,
      reply_status: replyStatus,
      reply_error: replyError,
    });
  }

  return ok();
}
