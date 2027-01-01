import { Suspense } from "react";
import { FnbBrandBar } from "@/components/fnb/fnb-brand-bar";
import { listFnbBranchOptionsAction, listFrontBackItemsAction, listPendingShiftApprovalsAction } from "@/lib/actions/fnb-operations";
import { allowedFnbBrandsOf, fnbToneClass, isFnbExecutive, resolveActiveBrand } from "@/lib/fnb/active-brand";
import { listedBranch } from "@/lib/fnb/brand-branch";
import { requireFnbDeskAccess } from "@/lib/holding/workspace-access";
import { OperationsWorkspace } from "@/app/fnb/operations/operations-workspace";

export const dynamic = "force-dynamic";

export default async function FnbOperationsPage({ searchParams }: { searchParams: Promise<{ brand?: string; branch?: string }> }) {
  const ctx = await requireFnbDeskAccess();
  const params = await searchParams;
  const requestedBranch = params.branch;
  const allowedBrands = allowedFnbBrandsOf(ctx);
  const brand = resolveActiveBrand(ctx.isSuperAdmin || allowedBrands.length > 1, ctx.assignedBrandCode, params.brand, allowedBrands);
  const isExec = isFnbExecutive(ctx, brand);
  const [branches, shelf, approvals] = await Promise.all([
    listFnbBranchOptionsAction(),
    listFrontBackItemsAction(brand),
    isExec ? listPendingShiftApprovalsAction() : Promise.resolve({ data: [], error: null, schemaReady: true }),
  ]);
  const visible = branches.data.filter((item) => item.brand_code === brand && (isExec || ctx.allowedBranchCodes.includes(item.branch_code)));
  return (
    <div className={`space-y-4 ${fnbToneClass(brand)}`}>
      <Suspense fallback={null}><FnbBrandBar isSuperAdmin={isExec} allowedBrands={allowedBrands} brand={brand} branches={visible} /></Suspense>
      <OperationsWorkspace
        branches={visible}
        shelfItems={shelf.data.filter((item) => item.brand_scope === brand)}
        brandLock={null}
        superAdmin={isExec}
        canApproveLoans={isExec || ctx.workspaceRole === "FNB_BRANCH_MANAGER"}
        actorName={ctx.displayActorName}
        actorSource="desktop"
        initialApprovals={approvals.data}
        activeBrand={brand}
        initialBranch={listedBranch(visible, requestedBranch)}
      />
    </div>
  );
}
