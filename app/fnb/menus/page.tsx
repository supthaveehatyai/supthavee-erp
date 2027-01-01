import { Suspense } from "react";
import { FnbBrandBar } from "@/components/fnb/fnb-brand-bar";
import { listFnbBranchOptionsAction } from "@/lib/actions/fnb-operations";
import { listFnbMenusAction } from "@/lib/actions/fnb-menus";
import { allowedFnbBrandsOf, fnbToneClass, isFnbExecutive, resolveActiveBrand } from "@/lib/fnb/active-brand";
import { requireAnyFnbModule } from "@/lib/holding/workspace-access";
import { MenusWorkspace } from "@/app/fnb/menus/menus-workspace";

export const dynamic = "force-dynamic";

export default async function FnbMenusPage({ searchParams }: { searchParams: Promise<{ brand?: string }> }) {
  const ctx = await requireAnyFnbModule(["master_items_bom", "store_portal", "own_branch_menu_sales"]);
  const allowedBrands = allowedFnbBrandsOf(ctx);
  const brand = resolveActiveBrand(ctx.isSuperAdmin || allowedBrands.length > 1, ctx.assignedBrandCode, (await searchParams).brand, allowedBrands);
  const isExec = isFnbExecutive(ctx, brand);
  const [listed, branches] = await Promise.all([listFnbMenusAction(), listFnbBranchOptionsAction()]);
  const menus = listed.data.menus.filter((item) => item.brand_code === brand);
  const menuIds = new Set(menus.map((item) => item.id));
  const bases = listed.data.bases.filter((item) => item.brand_code === brand);
  return (
    <div className={`space-y-4 ${fnbToneClass(brand)}`}>
      <Suspense fallback={null}><FnbBrandBar isSuperAdmin={isExec} allowedBrands={allowedBrands} brand={brand} masterScope /></Suspense>
      <MenusWorkspace bases={bases} menus={menus} lines={listed.data.lines.filter((line) => menuIds.has(line.menu_id))} catalog={listed.data.catalog} prepCosts={listed.data.prepCosts} posCategories={listed.data.posCategories.filter((item) => item.brandCode === brand)} branches={branches.data.filter((item) => item.brand_code === brand)} brand={brand} isSuperAdmin={isExec} canViewCost={isExec || ctx.fnbGuardrailPermissions.can_view_cost_price} brandMenuPosterUrls={listed.data.brandMenuPosterUrlsByBrand[brand] ?? []} />
    </div>
  );
}
