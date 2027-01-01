import { todayBangkok } from "@/lib/fnb/rows";
import { evaluateAndSendBranchClosingSlaReminders, tryEvaluateAndSendJasmineDailySalesDigest } from "@/lib/line/fnb-daily-sales-digest";

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ ok: false }, { status: 401 });
  }
  const sla = await evaluateAndSendBranchClosingSlaReminders();
  const digest = await tryEvaluateAndSendJasmineDailySalesDigest({ workDate: todayBangkok(), triggerSource: "CRON_SAFETY_NET" });
  return Response.json({ ok: true, workDate: todayBangkok(), sla, digest });
}
