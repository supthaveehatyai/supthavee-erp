import { Suspense } from "react";
import { FnbBrandBar } from "@/components/fnb/fnb-brand-bar";
import { getFnbScheduleWorkspaceAction } from "@/app/actions/fnb/schedule-actions";
import { allowedFnbBrandsOf, fnbToneClass, isFnbExecutive, resolveActiveBrand } from "@/lib/fnb/active-brand";
import { requireWorkspacePageAccess } from "@/lib/holding/workspace-access";
import { ScheduleWorkspace } from "./schedule-workspace";

export const dynamic = "force-dynamic";

export default async function FnbSchedulePage({ searchParams }: { searchParams: Promise<{ brand?: string; branch?: string; year?: string; month?: string; tab?: string; view?: string }> }) {
  const ctx = await requireWorkspacePageAccess("fnb");
  const params = await searchParams;
  const allowedBrands = allowedFnbBrandsOf(ctx);
  const brand = resolveActiveBrand(ctx.isSuperAdmin || allowedBrands.length > 1, ctx.assignedBrandCode, params.brand, allowedBrands);
  const isExec = isFnbExecutive(ctx, brand);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
  const [todayYear, todayMonth] = today.split("-").map(Number);
  const year = Number(params.year) || todayYear || 2026;
  const month = Number(params.month) || todayMonth || 1;
  const loaded = await getFnbScheduleWorkspaceAction({ brand, year, month, branchCode: params.branch });
  if (!loaded.data) return <p className="p-6 text-sm text-red-700">{loaded.error || "อ่านตารางกะไม่สำเร็จ"}</p>;
  return (
    <div className={`space-y-4 ${fnbToneClass(brand)}`}>
      <Suspense fallback={null}><FnbBrandBar isSuperAdmin={isExec} allowedBrands={allowedBrands} brand={brand} branches={loaded.data.branches.map((item) => ({ branch_code: item.code, branch_name_th: item.name }))} /></Suspense>
      {loaded.error ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{loaded.error}</p> : null}
      <ScheduleWorkspace payload={loaded.data} initialTab={params.tab || "roster"} mine={params.view === "mine"} />
    </div>
  );
}
