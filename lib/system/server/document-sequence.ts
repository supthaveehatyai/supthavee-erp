import "server-only";

import { schemaAdmin } from "@/lib/holding/schema-db";

type HoldingRpc = {
  schema: (name: "holding") => {
    rpc: (
      fn: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { message?: string } | null }>;
  };
};

export async function nextHoldingDocumentNo(
  workspaceKey: string,
  prefix: string,
  docDate: string,
  legalEntityId?: string | null,
): Promise<string> {
  const validWs = ["supthavee", "fnb", "agri", "prop", "holding"].includes(workspaceKey) ? workspaceKey : "holding";
  const rpc = await (schemaAdmin() as unknown as HoldingRpc).schema("holding").rpc("next_document_no", {
    p_workspace_key: validWs,
    p_doc_prefix: prefix.trim().toUpperCase(),
    p_doc_date: docDate,
    p_pad_len: 4,
    p_legal_entity_id: legalEntityId ?? null,
  });
  const value = typeof rpc.data === "string" ? rpc.data.trim() : "";
  if (!rpc.error && /^[A-Z]+-\d{4}-\d{4}$/.test(value)) return value;
  const yy = docDate.slice(2, 4) || "00";
  const mm = docDate.slice(5, 7) || "00";
  const stamp = String(Date.now()).slice(-4);
  return `${prefix.trim().toUpperCase()}-${yy}${mm}-${stamp}`;
}
