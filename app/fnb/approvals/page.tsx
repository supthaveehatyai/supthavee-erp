import { Suspense } from "react";
import { FnbBrandBar } from "@/components/fnb/fnb-brand-bar";
import { listFnbBranchOptionsAction } from "@/lib/actions/fnb-operations";
import { fnbToneClass, resolveActiveBrand } from "@/lib/fnb/active-brand";
import { requireWorkspacePageAccess } from "@/lib/holding/workspace-access";
import { FnbApprovalsWorkspace } from "./fnb-approvals-workspace";

export const dynamic = "force-dynamic";

export default async function FnbApprovalsPage({ searchParams }: { searchParams: Promise<{ brand?: string; branch?: string }> }) {
  const ctx = await requireWorkspacePageAccess("fnb");
  const params = await searchParams;
  const assigned = resolveActiveBrand(ctx.isSuperAdmin, ctx.assignedBrandCode, params.brand);
  const brandScope = ctx.isSuperAdmin
    ? (params.brand === "ALL" || params.brand === "LUCKY_CUP" || params.brand === "CHATORN" ? params.brand : "ALL")
    : assigned;
  const themeBrand = brandScope === "CHATORN" ? "CHATORN" : "LUCKY_CUP";
  const branches = await listFnbBranchOptionsAction();
  const visible = branches.data.filter((item) => (brandScope === "ALL" || item.brand_code === brandScope) && (ctx.isSuperAdmin || ctx.allowedBranchCodes.includes(item.branch_code)));
  return (
    <div className={`space-y-4 ${fnbToneClass(themeBrand)}`}>
      <Suspense fallback={null}><FnbBrandBar isSuperAdmin={ctx.isSuperAdmin} brand={themeBrand} brandScope={brandScope} includeAllBrand branches={visible} allowAll /></Suspense>
      <FnbApprovalsWorkspace brand={themeBrand} brandFilter={brandScope} scopeBranch={params.branch || "ALL"} isSuperAdmin={ctx.isSuperAdmin} />
    </div>
  );
}
