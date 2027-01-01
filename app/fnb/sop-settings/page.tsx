import { Suspense } from "react";
import { FnbBrandBar } from "@/components/fnb/fnb-brand-bar";
import { listFnbItemsAction } from "@/lib/actions/fnb-items";
import { listFnbBranchOptionsAction } from "@/lib/actions/fnb-operations";
import { allowedFnbBrandsOf, fnbToneClass, isFnbExecutive, resolveActiveBrand } from "@/lib/fnb/active-brand";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { requireFnbModuleAccess } from "@/lib/holding/workspace-access";
import { SopSettingsWorkspace } from "@/app/fnb/sop-settings/sop-settings-workspace";

export const dynamic = "force-dynamic";

export default async function SopSettingsPage({ searchParams }: { searchParams: Promise<{ brand?: string; branch?: string }> }) {
  const ctx = await requireFnbModuleAccess("sop_shift_settings");
  const params = await searchParams;
  const allowedBrands = allowedFnbBrandsOf(ctx);
  const brand = resolveActiveBrand(ctx.isSuperAdmin || allowedBrands.length > 1, ctx.assignedBrandCode, params.brand, allowedBrands);
  const isExec = isFnbExecutive(ctx, brand);
  const [branches, items, banks] = await Promise.all([
    listFnbBranchOptionsAction(),
    listFnbItemsAction(),
    isExec
      ? schemaAdmin().schema("holding").from("bank_accounts").select("id, branch_code, bank_name, account_no, account_name").eq("workspace_key", "fnb").eq("is_active", true).limit(40)
      : Promise.resolve({ data: [] }),
  ]);
  const visible = branches.data.filter((item) => item.brand_code === brand && (isExec || ctx.allowedBranchCodes.includes(item.branch_code)));
  return (
    <div className={`space-y-4 ${fnbToneClass(brand)}`}>
    <Suspense fallback={null}><FnbBrandBar isSuperAdmin={isExec} allowedBrands={allowedBrands} brand={brand} branches={visible} /></Suspense>
    <SopSettingsWorkspace
      branches={visible}
      initialBranch={params.branch || ""}
      items={items.data.items.filter((item) => item.is_active && (item.brand_scope === brand || item.brand_scope === "ALL")).map((item) => ({
        id: item.id,
        short_code: item.short_code,
        name_th: item.name_th,
        item_category: item.item_category,
        count_uom: item.count_uom,
        allow_decimal_count_qty: item.allow_decimal_count_qty,
        display_shelf_life_days: item.display_shelf_life_days,
      }))}
      schemaMessage={branches.error || items.error}
      brand={brand}
      isSuperAdmin={isExec}
      bankAccounts={(Array.isArray(banks.data) ? banks.data : []).map((row) => {
        const item = row as { id?: string; branch_code?: string; bank_name?: string; account_no?: string; account_name?: string };
        return { id: String(item.id ?? ""), branch_code: String(item.branch_code ?? ""), bank_name: String(item.bank_name ?? ""), account_no: String(item.account_no ?? ""), account_name: String(item.account_name ?? "") };
      })}
    />
    </div>
  );
}
