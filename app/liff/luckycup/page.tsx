import { redirect } from "next/navigation";
import { listFnbBranchOptionsAction, listFrontBackItemsAction } from "@/lib/actions/fnb-operations";
import { listExpiryWorkspaceAction, listReceiveItemsAction } from "@/lib/actions/fnb-procurement";
import { isFnbExecutive } from "@/lib/fnb/active-brand";
import { listedBranch } from "@/lib/fnb/brand-branch";
import { requireWorkspacePageAccess } from "@/lib/holding/workspace-access";
import { BrandStore } from "@/app/liff/brand-store";

export const dynamic = "force-dynamic";

const BRAND = "LUCKY_CUP" as const;

export default async function LuckyCupLiffPage({ searchParams }: { searchParams: Promise<{ branch?: string; sim?: string; simRole?: string; simStage?: string; simSafe?: string }> }) {
  const params = await searchParams;
  const requestedBranch = params.branch;
  const ctx = await requireWorkspacePageAccess("fnb");
  if (!isFnbExecutive(ctx, BRAND) && ctx.assignedBrandCode !== BRAND) {
    redirect(ctx.assignedBrandCode === "CHATORN" ? "/liff/chatorn" : "/forbidden");
  }
  const [branches, shelf, items, expiry] = await Promise.all([
    listFnbBranchOptionsAction("LUCKY_CUP"),
    listFrontBackItemsAction("LUCKY_CUP"),
    listReceiveItemsAction("LUCKY_CUP"),
    listExpiryWorkspaceAction("LUCKY_CUP"),
  ]);
  const execObserver = isFnbExecutive(ctx, BRAND);
  const simulating = execObserver && params.sim !== "0";
  const isEmbeddedIframe = params.sim === "1";
  const simRole = params.simRole === "FNB_BRANCH_MANAGER" ? "FNB_BRANCH_MANAGER" : "FNB_STORE_STAFF";
  const simStage = params.simStage === "SHIFT_1" || params.simStage === "SHIFT_2" ? params.simStage : "GATE";
  const visible = isFnbExecutive(ctx, BRAND)
    ? branches.data
    : branches.data.filter((item) => ctx.allowedBranchCodes.includes(item.branch_code));
  const peerBranches = branches.data.filter((item) => item.brand_code === "LUCKY_CUP" && item.branch_status !== "INACTIVE" && item.branch_status !== "PIPELINE");
  const branchLabel = visible.length === 1
    ? `สาขา ${visible[0]?.branch_code}`
    : visible.map((item) => item.branch_code).join(" · ");
  return (
    <BrandStore
      brand="LUCKY_CUP"
      title="Lucky Cup"
      branches={visible}
      peerBranches={peerBranches}
      shelfItems={shelf.data}
      items={items.data}
      pendingLots={expiry.data.pending}
      lots={expiry.data.lots}
      schemaMessage={visible.length === 0 ? "บัญชียังไม่ถูกกำหนดสาขา" : branches.error || shelf.error || items.error || expiry.error}
      actorName={ctx.displayActorName}
      userId={ctx.userId}
      branchLabel={branchLabel}
      initialBranch={listedBranch(visible, requestedBranch)}
      showGoodsReceipt={simulating ? true : ctx.isSuperAdmin || ctx.fnbModulePermissions.goods_receipt_expiry}
      showMenuSales={simulating ? simRole === "FNB_BRANCH_MANAGER" : ctx.isSuperAdmin || ctx.fnbModulePermissions.own_branch_menu_sales}
      isBranchManager={simulating ? simRole === "FNB_BRANCH_MANAGER" : ctx.isSuperAdmin || ctx.workspaceRole === "FNB_BRANCH_MANAGER"}
      isEmbeddedSimulator={isEmbeddedIframe}
      simulation={simulating ? { role: simRole, stage: simStage, safeReadOnly: params.simSafe !== "0" } : undefined}
    />
  );
}
