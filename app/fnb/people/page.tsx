import { Suspense } from "react";
import { FnbBrandBar } from "@/components/fnb/fnb-brand-bar";
import { getFnbPeoplePayloadAction } from "@/lib/actions/fnb-people";
import { fnbToneClass, resolveActiveBrand } from "@/lib/fnb/active-brand";
import { requireFnbPeopleAccess } from "@/lib/holding/workspace-access";
import { FnbPeopleWorkspace } from "./people-workspace";

export const dynamic = "force-dynamic";

export default async function FnbPeoplePage({ searchParams }: { searchParams: Promise<{ brand?: string; branch?: string }> }) {
  const ctx = await requireFnbPeopleAccess();
  const params = await searchParams;
  const brand = resolveActiveBrand(ctx.isSuperAdmin, ctx.assignedBrandCode, params.brand);
  const payload = await getFnbPeoplePayloadAction(brand);
  if (!payload.data) return <p className="p-6 text-sm text-red-700">{payload.error}</p>;
  const branches = payload.data.branches.filter((item) => item.brand === brand).map((item) => ({ branch_code: item.code, branch_name_th: item.name, brand_code: item.brand }));
  return (
    <div className={`space-y-4 ${fnbToneClass(brand)}`}>
      <Suspense fallback={null}><FnbBrandBar isSuperAdmin={ctx.isSuperAdmin} brand={brand} branches={branches} allowAll /></Suspense>
      <FnbPeopleWorkspace payload={payload.data} activeBrand={brand} scopeBranch={params.branch || "ALL"} />
    </div>
  );
}
