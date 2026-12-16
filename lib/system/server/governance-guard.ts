import "server-only";

import { schemaAdmin } from "@/lib/holding/schema-db";
import { bangkokTodayIso, formatSystemDateTimeTH } from "@/lib/system/pure/buddhist-date";
import type { WorkspaceKey } from "@/types/holding";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function getSystemServerTime(): { serverTimeIso: string; bangkokDateIso: string; displayDateTimeTh: string } {
  const now = new Date();
  const serverTimeIso = now.toISOString();
  return {
    serverTimeIso,
    bangkokDateIso: bangkokTodayIso(now),
    displayDateTimeTh: formatSystemDateTimeTH(serverTimeIso),
  };
}

export async function writeSystemHoldingAuditLog(input: {
  workspaceKey: WorkspaceKey;
  actionType: string;
  actorUserId: string | null;
  actorName: string;
  targetName?: string | null;
  details?: Record<string, unknown>;
}): Promise<void> {
  const actorUserId = input.actorUserId && UUID.test(input.actorUserId) ? input.actorUserId : null;
  await schemaAdmin().schema("holding").from("iam_hr_audit_logs").insert({
    workspace_key: input.workspaceKey,
    action_type: input.actionType.trim().slice(0, 50) || "HOLDING_AUDIT",
    actor_user_id: actorUserId,
    actor_name: input.actorName.trim() || "Super Admin",
    target_name: input.targetName?.trim() || null,
    details_json: input.details ?? {},
  }).catch(() => undefined);
}
