import { fnbToneClass, resolveActiveBrand } from "@/lib/fnb/active-brand";
import { requireWorkspacePageAccess } from "@/lib/holding/workspace-access";
import { FnbApprovalsWorkspace } from "./fnb-approvals-workspace";

export const dynamic = "force-dynamic";

export default async function FnbApprovalsPage({ searchParams }: { searchParams: Promise<{ brand?: string }> }) {
  const ctx = await requireWorkspacePageAccess("fnb");
  const params = await searchParams;
  const brand = resolveActiveBrand(ctx.isSuperAdmin, ctx.assignedBrandCode, params.brand);
  return (
    <div className={`space-y-4 ${fnbToneClass(brand)}`}>
      <FnbApprovalsWorkspace brand={brand} isSuperAdmin={ctx.isSuperAdmin} />
    </div>
  );
}
