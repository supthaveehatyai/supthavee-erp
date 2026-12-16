import "server-only";

import { parseEodWasteBreakdown } from "@/lib/fnb/eod-waste";
import { callFnbRpc } from "@/lib/fnb/rpc";
import { signFnbOperationsPhotos } from "@/lib/fnb/sign-operations-photo";
import type { FnbEodWasteBreakdown } from "@/types/fnb";

async function withSignedPhotos(breakdown: FnbEodWasteBreakdown): Promise<FnbEodWasteBreakdown> {
  return {
    ...breakdown,
    lines: await Promise.all(breakdown.lines.map(async (line) => ({
      ...line,
      photoUrls: await signFnbOperationsPhotos(line.photoUrls),
    }))),
  };
}

export async function loadEodWasteBreakdown(branchCode: string, workDate: string): Promise<FnbEodWasteBreakdown | null> {
  const detailed = await callFnbRpc("get_eod_waste_detailed_breakdown", { p_branch_code: branchCode, p_work_date: workDate });
  if (!detailed.error) {
    const parsed = parseEodWasteBreakdown(detailed.data);
    return parsed ? withSignedPhotos(parsed) : null;
  }
  const fast = await callFnbRpc("get_branch_live_snapshot_fast", { p_branch_code: branchCode, p_work_date: workDate });
  if (fast.error) return null;
  const parsed = parseEodWasteBreakdown(fast.data);
  return parsed ? withSignedPhotos(parsed) : null;
}
