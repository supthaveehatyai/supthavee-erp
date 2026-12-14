import { todayBangkok } from "@/lib/fnb/rows";
import { buildAndSendDailyShiftChangeDigest } from "@/lib/line/fnb-wfm-line";

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ ok: false }, { status: 401 });
  }
  const workDate = todayBangkok();
  const [lucky, chatorn] = await Promise.all([
    buildAndSendDailyShiftChangeDigest({ brand: "LUCKY_CUP", workDate }),
    buildAndSendDailyShiftChangeDigest({ brand: "CHATORN", workDate }),
  ]);
  return Response.json({ ok: lucky.ok && chatorn.ok, workDate, lucky, chatorn });
}
