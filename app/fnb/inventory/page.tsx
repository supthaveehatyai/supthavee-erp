import { Suspense } from "react";
import { FnbBrandBar } from "@/components/fnb/fnb-brand-bar";
import { listBrandCountItemsAction, listFnbStockAction } from "@/lib/actions/fnb-inventory";
import { listFnbBranchOptionsAction } from "@/lib/actions/fnb-operations";
import { allowedFnbBrandsOf, fnbToneClass, isFnbExecutive, resolveActiveBrand } from "@/lib/fnb/active-brand";
import { listedBranch } from "@/lib/fnb/brand-branch";
import { requireAnyFnbModule } from "@/lib/holding/workspace-access";
import { InventoryWorkspace } from "@/app/fnb/inventory/inventory-workspace";

export const dynamic = "force-dynamic";

export default async function FnbInventoryPage({ searchParams }: { searchParams: Promise<{ brand?: string; branch?: string }> }) {
  const params = await searchParams;
  const requestedBranch = params.branch;
  const ctx = await requireAnyFnbModule(["branch_inventory_transfer", "store_portal"]);
  const allowedBrands = allowedFnbBrandsOf(ctx);
  const brand = resolveActiveBrand(ctx.isSuperAdmin || allowedBrands.length > 1, ctx.assignedBrandCode, params.brand, allowedBrands);
  const isExec = isFnbExecutive(ctx, brand);
  const [branches, stock, items] = await Promise.all([listFnbBranchOptionsAction(), listFnbStockAction(), listBrandCountItemsAction(brand)]);
  const visible = branches.data.filter((item) => item.brand_code === brand && (isExec || ctx.allowedBranchCodes.includes(item.branch_code)));
  const peerBranches = branches.data.filter((item) => item.brand_code === brand && item.branch_status !== "INACTIVE" && item.branch_status !== "PIPELINE");
  return (
    <div className={fnbToneClass(brand)}>
      <Suspense fallback={null}><FnbBrandBar isSuperAdmin={isExec} allowedBrands={allowedBrands} brand={brand} branches={visible} /></Suspense>
      <InventoryWorkspace
        brand={brand}
        branches={visible}
        peerBranches={peerBranches}
        balances={stock.data.filter((row) => visible.some((branch) => branch.branch_code === row.branch_code))}
        items={items.data}
        initialBranch={listedBranch(visible, requestedBranch)}
        actorName={ctx.displayActorName}
        blindCount={!isExec && ctx.fnbGuardrailPermissions.enforce_blind_count}
        showCost={isExec || ctx.fnbGuardrailPermissions.can_view_cost_price}
        canAudit={isExec || ctx.workspaceRole === "FNB_BRANCH_MANAGER"}
        isSuperAdmin={isExec}
      />
    </div>
  );
}
