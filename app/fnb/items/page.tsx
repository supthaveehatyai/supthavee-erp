import { Suspense } from "react";
import { FnbBrandBar } from "@/components/fnb/fnb-brand-bar";
import { listFnbItemsAction } from "@/lib/actions/fnb-items";
import { allowedFnbBrandsOf, fnbToneClass, isFnbExecutive, resolveActiveBrand } from "@/lib/fnb/active-brand";
import { requireAnyFnbModule } from "@/lib/holding/workspace-access";
import { ItemsWorkspace } from "@/app/fnb/items/items-workspace";

export const dynamic = "force-dynamic";

export default async function FnbItemsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; brand?: string }>;
}) {
  const ctx = await requireAnyFnbModule(["master_items_bom", "store_portal", "branch_inventory_transfer"]);
  const params = await searchParams;
  const allowedBrands = allowedFnbBrandsOf(ctx);
  const brand = resolveActiveBrand(ctx.isSuperAdmin || allowedBrands.length > 1, ctx.assignedBrandCode, params.brand, allowedBrands);
  const isExec = isFnbExecutive(ctx, brand);
  const canViewCost = isExec || ctx.fnbGuardrailPermissions.can_view_cost_price === true || ctx.canViewCostPrice === true;
  const listed = await listFnbItemsAction();
  const items = listed.data.items.filter((item) => item.brand_scope === brand);
  const itemIds = new Set(items.map((item) => item.id));
  return (
    <div className={`space-y-4 ${fnbToneClass(brand)}`}>
      <Suspense fallback={null}><FnbBrandBar isSuperAdmin={isExec} allowedBrands={allowedBrands} brand={brand} masterScope /></Suspense>
      <ItemsWorkspace items={items} packs={listed.data.packs.filter((pack) => itemIds.has(pack.item_id))} initialTab={params.tab ?? ""} brand={brand} admin={isExec} canViewCost={canViewCost} isBranchManager={ctx.workspaceRole === "FNB_BRANCH_MANAGER"} defaultBranch={ctx.allowedBranchCodes[0] || ""} />
    </div>
  );
}
