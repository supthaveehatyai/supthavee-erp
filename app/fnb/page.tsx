import { getChatornReadinessSnapshotAction, getFnbDashboardAction, listFnbBranchOptionsAction, listPendingShiftApprovalsAction } from "@/lib/actions/fnb-operations";
import { listEarlyWarningsAction } from "@/lib/actions/fnb-sop";
import { getWipCostAnalyticsAction } from "@/lib/actions/fnb-wip";
import { allowedFnbBrandsOf } from "@/lib/fnb/active-brand";
import { requireFnbModuleAccess } from "@/lib/holding/workspace-access";
import type { FnbBranchRow } from "@/types/holding";
import type { FnbBrandCode } from "@/types/fnb";
import { FnbHub } from "@/app/fnb/fnb-hub";

export const dynamic = "force-dynamic";

const FALLBACK_BRANCHES: FnbBranchRow[] = [
  { id: "LC-HDY", branch_code: "LC-HDY", branch_name: "Lucky Cup สาขาหาดใหญ่ (เพชรเกษม)", brand_code: "LUCKY_CUP", brand_name: "Lucky Cup", is_active: true, countdown_until: null },
  { id: "LC-PSU", branch_code: "LC-PSU", branch_name: "Lucky Cup สาขา PSU (ทุ่งรี-ม.อ.)", brand_code: "LUCKY_CUP", brand_name: "Lucky Cup", is_active: true, countdown_until: null },
  { id: "CT-KLN", branch_code: "CT-KLN", branch_name: "ชาทรตะโหมด สาขาคลองแงะ", brand_code: "CHATORN", brand_name: "ชาทรตะโหมด", is_active: true, countdown_until: null },
  { id: "CT-BNP", branch_code: "CT-BNP", branch_name: "ชาทรตะโหมด สาขาบ้านพรุ", brand_code: "CHATORN", brand_name: "ชาทรตะโหมด", is_active: true, countdown_until: "2026-12-26" },
  { id: "CT-NMM", branch_code: "CT-NMM", branch_name: "ชาทรตะโหมด สาขานาหม่อม", brand_code: "CHATORN", brand_name: "ชาทรตะโหมด", is_active: true, countdown_until: "2027-01-07" },
];

export default async function FnbPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const ctx = await requireFnbModuleAccess("all_branch_analytics");
  const allowedBrands = allowedFnbBrandsOf(ctx);
  const params = await searchParams;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
  const [listed, dashboard, approvals, warnings, wipCosts, readiness] = await Promise.all([
    listFnbBranchOptionsAction(),
    getFnbDashboardAction(),
    listPendingShiftApprovalsAction(),
    listEarlyWarningsAction(),
    getWipCostAnalyticsAction(today, today),
    getChatornReadinessSnapshotAction(),
  ]);
  const mapped = listed.data
    .filter((row) => allowedBrands.includes(row.brand_code as FnbBrandCode))
    .map((row) => ({
      id: row.branch_code,
      branch_code: row.branch_code,
      branch_name: row.branch_name_th,
      brand_code: row.brand_code,
      brand_name: row.brand_code === "CHATORN" ? "ชาทรตะโหมด" : "Lucky Cup",
      is_active: row.branch_status !== "INACTIVE",
      countdown_until: row.target_open_date,
    }));
  const branches = mapped.length > 0 ? mapped : FALLBACK_BRANCHES.filter((row) => allowedBrands.includes(row.brand_code as FnbBrandCode));
  return (
    <FnbHub
      branches={branches}
      kpis={dashboard.data}
      schemaMessage={listed.schemaReady && dashboard.schemaReady ? null : listed.error ?? dashboard.error}
      initialTab={params.tab ?? ""}
      approvals={approvals.data}
      parAlerts={warnings.data.par}
      expiryAlerts={warnings.data.expiry}
      wipCosts={wipCosts.data}
      chatornReadiness={readiness.data}
      isSuperAdmin={ctx.isSuperAdmin}
      allowedBrands={allowedBrands}
    />
  );
}
