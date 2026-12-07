import { Suspense } from "react";
import { FnbBrandBar } from "@/components/fnb/fnb-brand-bar";
import { listFnbBranchOptionsAction } from "@/lib/actions/fnb-operations";
import { fnbToneClass, resolveActiveBrand } from "@/lib/fnb/active-brand";
import { requireFnbModuleAccess } from "@/lib/holding/workspace-access";
import { AnalyticsWorkspace } from "@/app/fnb/analytics/analytics-workspace";

export const dynamic = "force-dynamic";

export default async function FnbAnalyticsPage({ searchParams }: { searchParams: Promise<{ brand?: string; branch?: string }> }) {
  const ctx = await requireFnbModuleAccess("all_branch_analytics");
  const params = await searchParams;
  const brand = resolveActiveBrand(ctx.isSuperAdmin, ctx.assignedBrandCode, params.brand);
  const branches = await listFnbBranchOptionsAction();
  const visible = branches.data.filter((item) => item.brand_code === brand && (ctx.isSuperAdmin || ctx.allowedBranchCodes.includes(item.branch_code)));
  return (
    <div className={`space-y-4 ${fnbToneClass(brand)}`}>
      <Suspense fallback={null}><FnbBrandBar isSuperAdmin={ctx.isSuperAdmin} brand={brand} branches={visible} allowAll /></Suspense>
      <AnalyticsWorkspace brand={brand} scopeBranch={params.branch || "ALL"} />
    </div>
  );
}
