import { Suspense } from "react";
import { FnbBrandBar } from "@/components/fnb/fnb-brand-bar";
import { listFnbBranchOptionsAction } from "@/lib/actions/fnb-operations";
import { allowedFnbBrandsOf, fnbToneClass, isFnbExecutive, resolveActiveBrand } from "@/lib/fnb/active-brand";
import { requireWorkspacePageAccess } from "@/lib/holding/workspace-access";
import { FnbApprovalsWorkspace } from "./fnb-approvals-workspace";

export const dynamic = "force-dynamic";

export default async function FnbApprovalsPage({ searchParams }: { searchParams: Promise<{ brand?: string; branch?: string }> }) {
  const ctx = await requireWorkspacePageAccess("fnb");
  const params = await searchParams;
  const allowedBrands = allowedFnbBrandsOf(ctx);
  const assigned = resolveActiveBrand(ctx.isSuperAdmin || allowedBrands.length > 1, ctx.assignedBrandCode, params.brand, allowedBrands);
  const brandScope = ctx.isSuperAdmin
    ? (params.brand === "ALL" || params.brand === "LUCKY_CUP" || params.brand === "CHATORN" ? params.brand : "ALL")
    : allowedBrands.length === 1
      ? allowedBrands[0]
      : (params.brand === "ALL" || params.brand === "LUCKY_CUP" || params.brand === "CHATORN" ? params.brand : "ALL");
  const themeBrand = brandScope === "CHATORN" ? "CHATORN" : "LUCKY_CUP";
  const isExec = isFnbExecutive(ctx, brandScope === "ALL" ? assigned : brandScope);
  const branches = await listFnbBranchOptionsAction();
  const visible = branches.data.filter((item) => (brandScope === "ALL" || item.brand_code === brandScope) && (isExec || ctx.allowedBranchCodes.includes(item.branch_code)));
  return (
    <div className={`space-y-4 ${fnbToneClass(themeBrand)}`}>
      <Suspense fallback={null}><FnbBrandBar isSuperAdmin={isExec} allowedBrands={allowedBrands} brand={themeBrand} brandScope={brandScope} includeAllBrand branches={visible} allowAll /></Suspense>
      <FnbApprovalsWorkspace brand={themeBrand} brandFilter={brandScope} scopeBranch={params.branch || "ALL"} isSuperAdmin={isExec} />
    </div>
  );
}
