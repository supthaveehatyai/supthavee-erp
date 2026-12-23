import { NextResponse } from "next/server";
import { createClient as createSupabaseJsClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server-admin";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages";
import {
  fetchLineGroupSummary,
  lineSignatureValid,
  loadLineChannelAccessToken,
  loadLineChannelSecret,
} from "@/lib/line/line-oa";
import {
  handleLineCatalogBotEvent,
  parseLineCatalogCommand,
  type LineBotReplyResult,
} from "@/lib/line/catalog-sales-bot";
import { tryReplyCompanyInfoLineCommand } from "@/lib/line/company-info-reply";
import { tryAutoTranslateLineGroupMessage } from "@/lib/system/server/line-chat-translator";
import { handleSystemLineCommand } from "@/lib/system/server/line-command-router";
import { bufferIncomingLineMediaIfAuthorized } from "@/lib/system/server/line-slip-to-draft";

export const dynamic = "force-dynamic";

type LineSource = {
  type?: string;
  groupId?: string;
  roomId?: string;
  userId?: string;
};

type LineWebhookEvent = {
  type?: string;
  replyToken?: string;
  webhookEventId?: string;
  deliveryContext?: { isRedelivery?: boolean };
  source?: LineSource;
  message?: { type?: string; text?: string; id?: string; fileName?: string; quotedMessageId?: string; quoteToken?: string; mention?: { mentionees?: Array<{ index?: number; length?: number; isSelf?: boolean }> }; imageSet?: { id?: string; index?: number; total?: number } };
  timestamp?: number;
};

type QueryError = { error: { message?: string } | null };

type InsertBuilder = Promise<QueryError> & {
  select: (columns: string) => Promise<{
    data: { id: string }[] | null;
    error: { message?: string } | null;
  }>;
};

type EqBuilder = Promise<QueryError> & {
  is: (column: string, value: null) => Promise<QueryError>;
};

type LineDb = {
  from: (table: string) => {
    insert: (rows: Record<string, unknown> | Record<string, unknown>[]) => InsertBuilder;
    upsert: (
      row: Record<string, unknown>,
      options: { onConflict: string },
    ) => Promise<QueryError>;
    update: (values: Record<string, unknown>) => {
      eq: (column: string, value: string) => EqBuilder;
    };
    select: (columns: string) => {
      eq: (column: string, value: boolean) => {
        range: (
          from: number,
          to: number,
        ) => Promise<{
          data: { id?: string; company_name?: string | null }[] | null;
          error: { message: string } | null;
        }>;
      };
    };
  };
};

function ok() {
  return NextResponse.json({ status: "ok" }, { status: 200 });
}

export function GET() {
  return ok();
}

export function HEAD() {
  return ok();
}

export function OPTIONS() {
  return ok();
}

export async function POST(request: Request) {
  try {
    const raw = await request.text();
    const secret = await loadLineChannelSecret();
    const signature = request.headers.get("x-line-signature");
    const trusted = Boolean(secret && lineSignatureValid(raw, signature, secret));
    if (!trusted) {
      console.error("[line-webhook] ลายเซ็นไม่ผ่านหรือยังไม่มี Channel Secret — ยังประมวลผลและตอบ 200");
    }
    if (raw) {
      const body = JSON.parse(raw) as { events?: LineWebhookEvent[] };
      const events = Array.isArray(body.events) ? body.events : [];
      const logIds = await recordLineWebhook(body, events);
      if (trusted || !secret) {
        const token = await loadLineChannelAccessToken();
        for (let index = 0; index < events.length; index += 1) {
          const outcome = await replyCatalogIfCommand(events[index], token, events, index);
          const logId = logIds[index];
          if (logId) await stampBotReply(logId, outcome.status, outcome.error);
        }
      } else {
        for (let index = 0; index < events.length; index += 1) {
          const logId = logIds[index];
          if (logId) await stampBotReply(logId, "SKIPPED", "ลายเซ็น webhook ไม่ผ่าน");
        }
      }
    }
  } catch (error) {
    console.error("[line-webhook]", error);
  }
  return ok();
}

function lineAdmin(): LineDb | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (url && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      return createClient() as unknown as LineDb;
    } catch (error) {
      console.error("[line-webhook] service role", error);
    }
  }
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;
  return createSupabaseJsClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }) as unknown as LineDb;
}

async function recordLineWebhook(
  body: { events?: LineWebhookEvent[] },
  events: LineWebhookEvent[],
): Promise<string[]> {
  const supabase = lineAdmin();
  if (!supabase) return [];
  const receivedAt = new Date().toISOString();
  if (events.length === 0) {
    await supabase.from("line_webhook_events_log").insert({
      event_type: "VERIFY_PING",
      source_type: null,
      source_group_id: null,
      source_user_id: null,
      reply_token: null,
      message_text: null,
      raw_payload: body,
      received_at: receivedAt,
    });
    return [];
  }

  const inserted = await supabase
    .from("line_webhook_events_log")
    .insert(
      events.map((event) => ({
        event_type: String(event.type ?? "unknown").slice(0, 50),
        source_type: event.source?.type?.slice(0, 30) ?? null,
        source_group_id: event.source?.groupId?.slice(0, 100) ?? null,
        source_user_id: event.source?.userId?.slice(0, 100) ?? null,
        reply_token: event.replyToken?.slice(0, 200) ?? null,
        message_text: event.message?.type === "text" ? event.message.text ?? null : null,
        raw_payload: event,
        received_at: receivedAt,
      })),
    )
    .select("id");
  if (inserted.error) {
    console.error("[line-webhook] log", inserted.error.message);
    return [];
  }
  const logIds = (inserted.data ?? []).map((row) => row.id).filter(Boolean);

  const token = await loadLineChannelAccessToken();
  const now = new Date();
  for (const event of events) {
    const groupId = event.source?.groupId?.trim();
    if (!groupId) continue;
    const summary = token
      ? await fetchLineGroupSummary(groupId, token)
      : { groupName: null, pictureUrl: null };
    const groupName = (summary.groupName || groupId).slice(0, 200);
    const preview =
      event.message?.type === "text"
        ? (event.message.text ?? "").trim().slice(0, 180)
        : event.message?.type
          ? `[${event.message.type}]`
          : event.type ?? null;
    const row: Record<string, unknown> = {
      group_id: groupId,
      last_message_preview: preview,
      last_active_at: now.toISOString(),
      updated_at: now.toISOString(),
    };
    if (summary.groupName) row.group_name = summary.groupName.slice(0, 200);
    if (summary.pictureUrl) row.picture_url = summary.pictureUrl;
    if (event.replyToken) {
      row.last_reply_token = event.replyToken.slice(0, 200);
      row.reply_token_expires_at = new Date(now.getTime() + 55000).toISOString();
    }
    const saved = await supabase.from("line_known_groups").upsert(row, { onConflict: "group_id" });
    if (saved.error) console.error("[line-webhook] group", saved.error.message);
    if (!summary.groupName) {
      await supabase
        .from("line_known_groups")
        .update({ group_name: groupName, updated_at: now.toISOString() })
        .eq("group_id", groupId)
        .is("group_name", null);
    }
    if (summary.groupName) {
      const contactId = await matchContactId(supabase, summary.groupName);
      if (contactId) {
        await supabase
          .from("line_known_groups")
          .update({ linked_contact_id: contactId, updated_at: now.toISOString() })
          .eq("group_id", groupId)
          .is("linked_contact_id", null);
      }
    }
  }
  return logIds;
}

function laterImageFromSameSender(events: LineWebhookEvent[], index: number): boolean {
  const event = events[index];
  const type = event?.message?.type;
  if (type !== "image" && type !== "file") return false;
  const groupId = event.source?.groupId ?? "";
  const userId = event.source?.userId ?? "";
  return events.slice(index + 1).some((next) => {
    const nextType = next.message?.type;
    return (nextType === "image" || nextType === "file") && (next.source?.groupId ?? "") === groupId && (next.source?.userId ?? "") === userId;
  });
}

async function replyCatalogIfCommand(
  event: LineWebhookEvent,
  token: string | null,
  events: LineWebhookEvent[] = [],
  index = 0,
): Promise<LineBotReplyResult> {
  const text = event.message?.text ?? "";
  const messageType = event.message?.type;
  if (
    event.type === "message" &&
    token &&
    (messageType === "image" || messageType === "file")
  ) {
    return bufferIncomingLineMediaIfAuthorized({
      channelCode: "SUPTHAVEE_MAIN",
      token,
      replyToken: event.replyToken ?? null,
      messageId: event.message?.id ?? null,
      messageType: messageType ?? null,
      fileName: event.message?.fileName ?? null,
      userId: event.source?.userId ?? null,
      groupId: event.source?.groupId ?? null,
      workspaceKey: "supthavee",
      imageSet: event.message?.imageSet ?? null,
      deferWaitingCommandClaim: laterImageFromSameSender(events, index),
    });
  }
  if (event.type !== "message" || messageType !== "text") {
    return { status: "SKIPPED", error: null };
  }
  if (token && event.replyToken && text.trim().startsWith("#")) {
    const company = await tryReplyCompanyInfoLineCommand({
      channelCode: "SUPTHAVEE_MAIN",
      workspaceKey: "supthavee",
      token,
      replyToken: event.replyToken,
      text,
      groupId: event.source?.groupId ?? null,
    });
    if (company.status !== "SKIPPED") return company;
    const system = await handleSystemLineCommand({
      channelCode: "SUPTHAVEE_MAIN",
      token,
      replyToken: event.replyToken,
      text,
      userId: event.source?.userId ?? null,
      groupId: event.source?.groupId ?? null,
      roomId: event.source?.roomId ?? null,
      workspaceKey: "supthavee",
      quotedMessageId: event.message?.quotedMessageId ?? null,
      quoteToken: event.message?.quoteToken ?? null,
    });
    if (system.status !== "SKIPPED") return system;
  }
  if (parseLineCatalogCommand(text) === null) {
    if (
      token &&
      event.replyToken &&
      text.trim() &&
      !text.trim().startsWith("#") &&
      (event.source?.groupId || event.source?.roomId)
    ) {
      return tryAutoTranslateLineGroupMessage({
        channelCode: "SUPTHAVEE_MAIN",
        workspaceKey: "supthavee",
        token,
        replyToken: event.replyToken,
        text,
        groupId: event.source?.groupId ?? null,
        roomId: event.source?.roomId ?? null,
        userId: event.source?.userId ?? null,
        messageId: event.message?.id ?? null,
        webhookEventId: event.webhookEventId ?? null,
        isRedelivery: event.deliveryContext?.isRedelivery === true,
        quoteToken: event.message?.quoteToken ?? null,
        mentionees: event.message?.mention?.mentionees ?? null,
      });
    }
    return { status: "SKIPPED", error: null };
  }
  if (!event.replyToken || !token) {
    return {
      status: "FAILED",
      error: token ? "ไม่มี reply token" : "ไม่พบ LINE Channel Access Token",
    };
  }
  try {
    return await handleLineCatalogBotEvent({
      replyToken: event.replyToken,
      text,
      token,
    });
  } catch (error) {
    console.error("[line-catalog-bot]", error);
    return {
      status: "FAILED",
      error: error instanceof Error ? error.message : "บอทตอบกลับไม่สำเร็จ",
    };
  }
}

async function stampBotReply(id: string, status: string, error: string | null) {
  const supabase = lineAdmin();
  if (!supabase) return;
  const saved = await supabase
    .from("line_webhook_events_log")
    .update({
      bot_reply_status: status.slice(0, 40),
      bot_reply_error: error ? error.slice(0, 2000) : null,
    })
    .eq("id", id);
  if (saved.error) console.error("[line-webhook] bot status", saved.error.message);
}

function compactName(value: string): string {
  return value.toLocaleLowerCase("th").replace(/[\s._\-–—]+/g, "").trim();
}

async function matchContactId(supabase: LineDb, groupName: string): Promise<string | null> {
  const groupKey = compactName(groupName);
  if (groupKey.length < 4) return null;
  const page = await fetchAllPages((from, to) =>
    supabase.from("contacts").select("id, company_name").eq("is_active", true).range(from, to),
  );
  if (page.error || !page.data) return null;
  let best: { id: string; length: number } | null = null;
  for (const contact of page.data) {
    const name = compactName(String(contact.company_name ?? ""));
    const id = String(contact.id ?? "");
    if (!id || name.length < 4) continue;
    const matched = groupKey.includes(name) || name.includes(groupKey);
    if (!matched) continue;
    if (!best || name.length > best.length) best = { id, length: name.length };
  }
  return best?.id ?? null;
}
