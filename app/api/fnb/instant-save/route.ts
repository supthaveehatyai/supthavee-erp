import { callFnbRpc } from "@/lib/fnb/rpc";
import { lookupFnbStaffNickname } from "@/lib/fnb/actor";
import { verifyShiftWriteAccess } from "@/lib/fnb/shift-guard";
import { getCurrentAuthUser } from "@/lib/auth/current-user";
import { getUserAccessContext } from "@/lib/holding/workspace-access";

export const dynamic = "force-dynamic";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
}

export async function POST(request: Request) {
  let action = "";
  try {
  const user = await getCurrentAuthUser();
  if (!user) return Response.json({ ok: false, error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return Response.json({ ok: false, error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  const staffName = (await lookupFnbStaffNickname(user.userId)) || user.displayName || user.email || "พนักงาน";
  action = text(body.action);
  const branchCode = text(body.branchCode);
  const workDate = text(body.workDate);
  if (!branchCode || !workDate) return Response.json({ ok: false, error: "ไม่พบสาขาหรือวันที่" }, { status: 400 });
  const access = await getUserAccessContext(user.userId);
  const override = Boolean(access?.isSuperAdmin && text(body.assistReason).length >= 3);
  const clientSlot = text(body.clientShiftSlot);
  const targetShift = action === "SINGLE_WASTE_ITEM" || text(body.stageCode) === "CLOSING" || text(body.shiftType) === "AFTERNOON" ? "SHIFT_2" : "SHIFT_1";
  const blocked = await verifyShiftWriteAccess({
    branchCode,
    workDate,
    targetShift,
    userId: user.userId,
    clientShiftSlot: clientSlot === "SHIFT_1" || clientSlot === "SHIFT_2" ? clientSlot : null,
    isSupervisorOverride: override,
  });
  if (blocked) return Response.json({ ok: false, error: blocked }, { status: 403 });
  const common = { p_branch_code: branchCode, p_work_date: workDate, p_staff_name: staffName, p_user_id: user.userId };
  const saved = action === "CLEANING_SPOT"
    ? await callFnbRpc("upsert_cleaning_spot_log", {
      ...common,
      p_stage_code: text(body.stageCode),
      p_spot_id: text(body.spotId),
      p_status_flag: text(body.statusFlag) || "PASSED",
      p_photo_url: text(body.photoUrl),
      p_issue_note: text(body.issueNote) || null,
    })
    : action === "DISPLAY_ITEM_COUNT"
      ? await callFnbRpc("save_single_display_count_instant", {
        p_branch_code: branchCode,
        p_work_date: workDate,
        p_staff_name: staffName,
        p_user_id: user.userId,
        p_stage_code: text(body.stageCode) || "OPENING",
        p_section_key: text(body.sectionKey) || null,
        p_item_id: text(body.itemId),
        p_location_code: text(body.locationCode) || null,
        p_counted_qty: Number.isFinite(Number(body.countedQty)) ? Number(body.countedQty) : 0,
      })
      : action === "SINGLE_WASTE_ITEM"
        ? await (async () => {
          const rawQty = Number(body.qty);
          if (!Number.isFinite(rawQty) || rawQty < 0 || !text(body.photoUrl)) {
            return { data: { ok: false, error: "กรอกปริมาณที่เททิ้งหรือกดขายหมดเกลี้ยง และแนบรูปก่อนบันทึก" }, error: null };
          }
          return callFnbRpc("upsert_single_daily_waste_item", {
            ...common,
            p_item_code: text(body.itemCode),
            p_qty: rawQty,
            p_uom: text(body.uom) || "ml",
            p_photo_url: text(body.photoUrl),
          });
        })()
        : action === "SHIFT_CLOSING_DRAFT"
          ? await callFnbRpc("save_shift_closing_draft_instant", {
            ...common,
            p_shift_type: text(body.shiftType),
            p_draft_json: body.draft && typeof body.draft === "object" ? body.draft : {},
          })
          : null;
  if (!saved) return Response.json({ ok: false, error: "ไม่รู้จักรายการที่บันทึก" }, { status: 400 });
  if (saved.error) {
    const message = saved.error.message || "บันทึกไม่สำเร็จ";
    return action === "DISPLAY_ITEM_COUNT" ? Response.json({ ok: false, error: message }) : Response.json({ ok: false, error: message }, { status: 500 });
  }
  const payload = saved.data && typeof saved.data === "object" ? saved.data as Record<string, unknown> : {};
  if (payload.ok === false) {
    const message = text(payload.error) || "บันทึกไม่สำเร็จ";
    return action === "DISPLAY_ITEM_COUNT" ? Response.json({ ok: false, error: message }) : Response.json({ ok: false, error: message }, { status: 400 });
  }
  return Response.json({ ok: true, staffName, checkedAt: new Date().toISOString(), serverTimeISO: new Date().toISOString() });
  } catch (error) {
    const message = error instanceof Error ? error.message : "บันทึกไม่สำเร็จ";
    return action === "DISPLAY_ITEM_COUNT" ? Response.json({ ok: false, error: message }) : Response.json({ ok: false, error: message }, { status: 500 });
  }
}
