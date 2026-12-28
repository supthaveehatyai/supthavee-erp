import { NextResponse } from "next/server";
import { parseReceiptOcr, type ParseReceiptOcrResult } from "@/lib/actions/receipt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

function emptyOcrError(message: string): ParseReceiptOcrResult {
  return {
    data: [],
    documentNumber: null,
    documentDate: null,
    docType: "AP_TAX",
    vatType: "NONE",
    freightCost: 0,
    subtotal: null,
    grandTotal: null,
    modelUsed: null,
    modelNotice: null,
    error: message,
  };
}

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const result = await parseReceiptOcr(formData);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "อ่านบิลด้วย OCR ไม่สำเร็จ";
    return NextResponse.json(emptyOcrError(message), { status: 200 });
  }
}
