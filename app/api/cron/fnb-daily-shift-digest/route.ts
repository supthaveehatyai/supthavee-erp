import { todayBangkok } from "@/lib/fnb/rows";
import { buildAndSendDailyStockAndExpiryDigest } from "@/lib/line/fnb-stock-expiry-digest";
import { buildAndSendDailyShiftChangeDigest } from "@/lib/line/fnb-wfm-line";

async function stockDigest(brand: "LUCKY_CUP" | "CHATORN", workDate: string) {
  try {
    return await buildAndSendDailyStockAndExpiryDigest({ brand, workDate });
  } catch (error) {
    return { ok: false, sentBranches: 0, sentMgmt: false, error: error instanceof Error ? error.message : "ส่งสรุปสต็อกไม่สำเร็จ" };
  }
}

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
  const [stockLucky, stockChatorn] = await Promise.all([
    stockDigest("LUCKY_CUP", workDate),
    stockDigest("CHATORN", workDate),
  ]);
  return Response.json({ ok: lucky.ok && chatorn.ok, workDate, lucky, chatorn, stockLucky, stockChatorn });
}
