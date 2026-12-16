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

export async function nextHoldingDocumentNo(schemaName: string, prefix: string, docDate: string): Promise<string> {
  const rpc = await (schemaAdmin() as unknown as HoldingRpc).schema("holding").rpc("next_document_no", {
    p_schema_name: schemaName,
    p_prefix: prefix,
    p_doc_date: docDate,
  });
  const value = typeof rpc.data === "string" ? rpc.data.trim() : "";
  if (!rpc.error && /^[A-Z]+-\d{4}-\d{4}$/.test(value)) return value;
  const yy = docDate.slice(2, 4) || "00";
  const mm = docDate.slice(5, 7) || "00";
  const stamp = String(Date.now()).slice(-4);
  return `${prefix}-${yy}${mm}-${stamp}`;
}
