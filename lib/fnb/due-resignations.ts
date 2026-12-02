import { createClient } from "@/lib/supabase/server-admin";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { text } from "@/lib/fnb/rows";

export async function enforceDueResignations(): Promise<void> {
  const saved = await callFnbRpc("enforce_due_scheduled_resignations", {});
  if (saved.error || !saved.data || typeof saved.data !== "object") return;
  const body = saved.data as Record<string, unknown>;
  const ids = Array.isArray(body.user_ids_to_ban) ? body.user_ids_to_ban.map((item) => text(item)).filter(Boolean) : [];
  if (ids.length === 0) return;
  const admin = createClient();
  for (const userId of ids) {
    await admin.auth.admin.updateUserById(userId, { ban_duration: "876000h" });
  }
}

export function approverStillCoversNewWork(lastWorkDate: string | null, today: string): boolean {
  if (!lastWorkDate) return true;
  const [year, month, day] = today.slice(0, 10).split("-").map(Number);
  const limit = new Date(Date.UTC(year || 1970, (month || 1) - 1, day || 1));
  limit.setUTCDate(limit.getUTCDate() + 3);
  return lastWorkDate.slice(0, 10) >= limit.toISOString().slice(0, 10);
}
