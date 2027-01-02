import { requireSuperAdmin } from "@/lib/holding/workspace-access";
import { getPropertyWorkspaceAction } from "@/lib/actions/property";
import { PropertyWorkspace } from "@/components/property/property-workspace";
import { SCHEMA_SETUP_MESSAGE } from "@/lib/holding/schema-db";

export const dynamic = "force-dynamic";

export default async function PropertyPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  await requireSuperAdmin();
  const params = await searchParams;
  const workspace = await getPropertyWorkspaceAction();
  const schemaMessage = !workspace.schemaReady
    ? workspace.error || SCHEMA_SETUP_MESSAGE
    : workspace.error;

  return (
    <PropertyWorkspace
      initial={workspace.data}
      initialTab={params.tab ?? "rent-roll"}
      schemaMessage={schemaMessage}
    />
  );
}
