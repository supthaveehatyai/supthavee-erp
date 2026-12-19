import { getMediaStudioWorkspaceAction } from "@/lib/actions/media-studio";
import { requireSuperAdmin } from "@/lib/holding/workspace-access";
import { MediaStudioWorkspaceView } from "./media-studio-workspace";

export const dynamic = "force-dynamic";

export default async function MediaStudioPage() {
  await requireSuperAdmin();
  const initial = await getMediaStudioWorkspaceAction();
  return <MediaStudioWorkspaceView initial={initial} />;
}
