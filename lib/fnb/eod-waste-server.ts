import "server-only";

import { parseEodWasteBreakdown } from "@/lib/fnb/eod-waste";
import { callFnbRpc } from "@/lib/fnb/rpc";
import type { FnbEodWasteBreakdown } from "@/types/fnb";

export async function loadEodWasteBreakdown(branchCode: string, workDate: string): Promise<FnbEodWasteBreakdown | null> {
  const detailed = await callFnbRpc("get_eod_waste_detailed_breakdown", { p_branch_code: branchCode, p_work_date: workDate });
  if (!detailed.error) {
    const parsed = parseEodWasteBreakdown(detailed.data);
    if (parsed) return parsed;
  }
  const fast = await callFnbRpc("get_branch_live_snapshot_fast", { p_branch_code: branchCode, p_work_date: workDate });
  if (fast.error) return null;
  return parseEodWasteBreakdown(fast.data);
}
