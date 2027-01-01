import { Suspense } from "react";
import { FnbBrandBar } from "@/components/fnb/fnb-brand-bar";
import { listExpiryWorkspaceAction, listProcurementQueueAction, listReceiveItemsAction } from "@/lib/actions/fnb-procurement";
import { listFnbBranchOptionsAction } from "@/lib/actions/fnb-operations";
import { allowedFnbBrandsOf, fnbToneClass, isFnbExecutive, resolveActiveBrand } from "@/lib/fnb/active-brand";
import { requireFnbProcurementOffice } from "@/lib/holding/workspace-access";
import { ProcurementWorkspace } from "@/app/fnb/procurement/procurement-workspace";
import { getLinePaymentSlipDraftByIdAction } from "@/lib/actions/holding-line-commands";
import { schemaAdmin } from "@/lib/holding/schema-db";

export const dynamic = "force-dynamic";

export default async function FnbProcurementPage({ searchParams }: { searchParams: Promise<{ brand?: string; branch?: string; slip_draft?: string }> }) {
  const ctx = await requireFnbProcurementOffice();
  const params = await searchParams;
  const allowedBrands = allowedFnbBrandsOf(ctx);
  const brand = resolveActiveBrand(ctx.isSuperAdmin || allowedBrands.length > 1, ctx.assignedBrandCode, params.brand, allowedBrands);
  const isExec = isFnbExecutive(ctx, brand);
  const slip = params.slip_draft ? await getLinePaymentSlipDraftByIdAction(params.slip_draft) : { data: null, error: null };
  const activeSlipDraft = slip.data?.status === "DRAFT_PENDING_BILL" && slip.data.workspace_key === "fnb" ? slip.data : null;
  const banks = await schemaAdmin().schema("holding").from("bank_accounts").select("id, branch_code, bank_name, account_no, account_name").eq("workspace_key", "fnb").eq("is_active", true).limit(40);
  const [branches, queue, items, expiry] = await Promise.all([
    listFnbBranchOptionsAction(),
    listProcurementQueueAction(),
    listReceiveItemsAction(brand),
    listExpiryWorkspaceAction(brand),
  ]);
  const visibleBranches = branches.data.filter((item) => item.brand_code === brand && (isExec || ctx.allowedBranchCodes.length === 0 || ctx.allowedBranchCodes.includes(item.branch_code)));
  const branchCodes = new Set(visibleBranches.map((item) => item.branch_code));
  return (
    <div className={`space-y-4 ${fnbToneClass(brand)}`}>
    <Suspense fallback={null}><FnbBrandBar isSuperAdmin={isExec} allowedBrands={allowedBrands} brand={brand} branches={visibleBranches} allowAll /></Suspense>
    <ProcurementWorkspace
      branches={visibleBranches}
      scopeBranch={params.branch || activeSlipDraft?.branch_code || "ALL"}
      activeSlipDraft={activeSlipDraft}
      items={items.data.filter((item) => item.brand_scope === brand)}
      pending={expiry.data.pending.filter((item) => branchCodes.has(item.branch_code))}
      lots={expiry.data.lots.filter((item) => branchCodes.has(item.branch_code))}
      payouts={queue.data.payouts.filter((item) => branchCodes.has(item.branch_code))}
      showGoods={isExec || ctx.fnbModulePermissions.goods_receipt_expiry}
      showPayout={isExec || ctx.fnbModulePermissions.hq_tax_reimburse}
      revealCost={isExec || ctx.fnbGuardrailPermissions.can_view_cost_price}
      brand={brand}
      bankAccounts={(Array.isArray(banks.data) ? banks.data : []).map((row) => {
        const item = row as { id?: string; branch_code?: string; bank_name?: string; account_no?: string; account_name?: string };
        return { id: String(item.id ?? ""), branch_code: String(item.branch_code ?? ""), bank_name: String(item.bank_name ?? ""), account_no: String(item.account_no ?? ""), account_name: String(item.account_name ?? "") };
      })}
    />
    </div>
  );
}
