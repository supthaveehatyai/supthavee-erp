import { asRows, text } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";

const CROSS_SHIFT = "ไม่อนุญาตให้บันทึกหรือแก้ไขข้อมูลข้ามกะ";

function memberIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((member) => text((member as Record<string, unknown>).user_id)).filter(Boolean);
}

export async function verifyShiftWriteAccess(input: {
  branchCode: string;
  workDate: string;
  targetShift: "SHIFT_1" | "SHIFT_2";
  userId: string;
  clientShiftSlot?: "SHIFT_1" | "SHIFT_2" | null;
  isSupervisorOverride: boolean;
}): Promise<string | null> {
  if (input.isSupervisorOverride) return null;
  const db = schemaAdmin().schema("fnb");
  const rosters = await db.from("shift_crew_rosters").select("shift_slot,crew_members_json").eq("branch_code", input.branchCode).eq("work_date", input.workDate).limit(4);
  const seated = { SHIFT_1: false, SHIFT_2: false };
  for (const row of asRows(rosters.data)) {
    const slot = text(row.shift_slot) === "SHIFT_2" ? "SHIFT_2" : "SHIFT_1";
    if (memberIds(row.crew_members_json).includes(input.userId)) seated[slot] = true;
  }
  if (input.clientShiftSlot && input.clientShiftSlot !== input.targetShift && !seated[input.targetShift]) return CROSS_SHIFT;
  if (input.targetShift === "SHIFT_1" && !seated.SHIFT_1 && seated.SHIFT_2) return CROSS_SHIFT;
  if (input.targetShift === "SHIFT_2" && !seated.SHIFT_2 && seated.SHIFT_1) return CROSS_SHIFT;
  if (input.targetShift === "SHIFT_1") {
    const morning = await db.from("shift_closings").select("handover_status").eq("branch_code", input.branchCode).eq("work_date", input.workDate).eq("shift_type", "MORNING").limit(1);
    const status = text(asRows(morning.data)[0]?.handover_status);
    if (status === "ACCEPTED_BY_AFTERNOON") return "กะบ่ายรับมอบเงินเก๊ะแล้ว จึงล็อกข้อมูลกะเช้า";
  }
  return null;
}
