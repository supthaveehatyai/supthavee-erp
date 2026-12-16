import { HoldingPartnersWorkspace } from "@/app/holding/partners/partners-workspace";
import { listLegalEntitiesAction } from "@/lib/actions/holding-entities";
import { listHoldingBusinessPartnersAction } from "@/lib/actions/holding-partners";
import { requireSuperAdmin } from "@/lib/holding/workspace-access";
import type { WorkspaceKey } from "@/types/holding";

export const dynamic = "force-dynamic";

const FILTERS = ["fnb", "prop", "agri"] as const;

export default async function HoldingPartnersPage({ searchParams }: { searchParams: Promise<{ workspace?: string }> }) {
  await requireSuperAdmin();
  const params = await searchParams;
  const workspace = FILTERS.includes(params.workspace as (typeof FILTERS)[number]) ? params.workspace as WorkspaceKey : undefined;
  const [partners, entities] = await Promise.all([
    listHoldingBusinessPartnersAction({ workspace, includeInactive: true }),
    listLegalEntitiesAction(),
  ]);
  return (
    <HoldingPartnersWorkspace
      initialPartners={partners.data}
      entities={entities.data}
      initialWorkspace={workspace ?? "all"}
      loadError={partners.error}
    />
  );
}
