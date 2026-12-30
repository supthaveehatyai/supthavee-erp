import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import {
  getDocumentById,
  listActiveBankAccounts,
  listActiveCustomers,
} from "@/lib/actions/document-actions";
import {
  checkIssuedSoAmendmentEligibility,
  getSoAmendmentContextAction,
} from "@/lib/actions/so-amendment-actions";
import { SALES_DOC_TYPES } from "@/lib/constants/document";
import type { DocumentType } from "@/types/document";
import SalesEditWorkspace from "./sales-edit-workspace";

type PageProps = {
  params: Promise<{ id: string }>;
};

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { id } = await params;
  return {
    title: `แก้ไขเอกสาร | Sales`,
    description: `แก้ไขเอกสารร่าง ${id}`,
  };
}

export const dynamic = "force-dynamic";

function isSalesDocType(docType: DocumentType): boolean {
  return (SALES_DOC_TYPES as readonly string[]).includes(docType);
}

/**
 * Server Component — load DRAFT by UUID, then Client edit workspace.
 * Issued SO amendments reuse the same workspace in SO_AMENDMENT mode.
 */
export default async function EditSalesDocumentPage({ params }: PageProps) {
  const { id: rawId } = await params;
  const documentId = decodeURIComponent(rawId ?? "").trim();
  if (!documentId) {
    notFound();
  }

  const [documentResult, customersResult, bankAccounts] = await Promise.all([
    getDocumentById(documentId),
    listActiveCustomers(),
    listActiveBankAccounts(),
  ]);

  if (documentResult.error || !documentResult.data) {
    notFound();
  }

  const doc = documentResult.data;
  if (!isSalesDocType(doc.doc_type)) {
    notFound();
  }

  if (doc.status === "DRAFT") {
    return (
      <SalesEditWorkspace
        mode="DRAFT"
        document={doc}
        customers={customersResult.data}
        customersError={customersResult.error}
        bankAccounts={bankAccounts.data}
      />
    );
  }

  if (doc.doc_type === "SO" && doc.status === "ISSUED") {
    const [elig, amendCtx] = await Promise.all([
      checkIssuedSoAmendmentEligibility(doc),
      getSoAmendmentContextAction(doc.id),
    ]);
    if (!elig.eligible || amendCtx.pendingRequest !== null) {
      redirect(`/sales/${encodeURIComponent(doc.doc_no)}`);
    }
    return (
      <SalesEditWorkspace
        mode="SO_AMENDMENT"
        amendmentContext={amendCtx}
        document={doc}
        customers={customersResult.data}
        customersError={customersResult.error}
        bankAccounts={bankAccounts.data}
      />
    );
  }

  redirect(`/sales/${encodeURIComponent(doc.doc_no)}`);
}
