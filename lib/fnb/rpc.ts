import "server-only";

import { createClient } from "@/lib/supabase/server-admin";
import { FNB_GHOST_READONLY_MESSAGE, isFnbGhostReadOnlyRequest, isReadOnlyFnbRpcName } from "@/lib/holding/schema-db";

type RpcError = { message?: string; code?: string } | null;

type FnbRpcClient = {
  schema: (name: "fnb") => {
    rpc: (
      fn: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: RpcError }>;
  };
};

export async function callFnbRpc(
  fn: string,
  args: Record<string, unknown>,
): Promise<{ data: unknown; error: RpcError }> {
  if (!isReadOnlyFnbRpcName(fn) && (await isFnbGhostReadOnlyRequest())) {
    return { data: { ok: false, error: FNB_GHOST_READONLY_MESSAGE }, error: { code: "FNB_GHOST_READONLY", message: FNB_GHOST_READONLY_MESSAGE } };
  }
  const client = createClient() as unknown as FnbRpcClient;
  return client.schema("fnb").rpc(fn, args);
}
