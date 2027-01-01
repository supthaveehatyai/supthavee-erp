import { Suspense } from "react";
import { AuditWorkspace } from "@/app/fnb/audit/audit-workspace";
import { FnbBrandBar } from "@/components/fnb/fnb-brand-bar";
import { listFnbBranchOptionsAction } from "@/lib/actions/fnb-operations";
import { allowedFnbBrandsOf, fnbToneClass, isFnbExecutive, resolveActiveBrand } from "@/lib/fnb/active-brand";
import { requireAnyFnbModule } from "@/lib/holding/workspace-access";

export const dynamic = "force-dynamic";

export default async function FnbAuditPage({ searchParams }: { searchParams: Promise<{ brand?: string; branch?: string }> }) {
  const ctx = await requireAnyFnbModule(["all_branch_analytics", "tax_accounting_reports"]);
  const params = await searchParams;
  const allowedBrands = allowedFnbBrandsOf(ctx);
  const brand = resolveActiveBrand(ctx.isSuperAdmin || allowedBrands.length > 1, ctx.assignedBrandCode, params.brand, allowedBrands);
  const isExec = isFnbExecutive(ctx, brand);
  const branches = await listFnbBranchOptionsAction();
  const visible = branches.data.filter((item) => item.brand_code === brand && (isExec || ctx.allowedBranchCodes.includes(item.branch_code)));
  return (
    <div className={`space-y-4 ${fnbToneClass(brand)}`}>
      <Suspense fallback={null}><FnbBrandBar isSuperAdmin={isExec} allowedBrands={allowedBrands} brand={brand} branches={visible} allowAll /></Suspense>
      <AuditWorkspace brand={brand} branches={visible} scopeBranch={params.branch || "ALL"} />
    </div>
  );
}
