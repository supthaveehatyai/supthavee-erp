const JASMINE_TAX_ID = "0905569002377";

function digits(value: string | null | undefined): string {
  return String(value ?? "").replace(/\D/g, "");
}

export function formatJasmineBranchTaxHeader(input: {
  entityNameTh?: string | null;
  taxId?: string | null;
  branchCode: string;
  branchNameTh: string;
  vatBranchCode?: string | null;
  vatBranchStatus?: string | null;
  address?: string | null;
}): { isConfirmed: boolean; badgeLabel: string; copyableTaxBlock: string; singleLineSummary: string } {
  const code = digits(input.vatBranchCode);
  const confirmed = input.vatBranchStatus !== "PENDING_REGISTRATION" && code.length === 5 && code !== "00000";
  const entity = (input.entityNameTh || "บริษัท จัสมิน พลัส จำกัด").trim();
  const taxId = digits(input.taxId) || JASMINE_TAX_ID;
  const address = (input.address || "").trim();
  if (!confirmed) {
    const warning = [
      `สาขา ${input.branchNameTh || input.branchCode} อยู่ระหว่างรอเซ็นสัญญากำหนดเลขสาขาภาษี`,
      "ยังห้ามส่งเลขสาขา 00003 / 00004 / 00005 ให้ซัพพลายเออร์จนกว่าจะยืนยันในระบบ",
      address,
    ].filter(Boolean).join("\n");
    return {
      isConfirmed: false,
      badgeLabel: "⏳ รอเซ็นสัญญา/กำหนดเลขสาขา 00003–00005",
      copyableTaxBlock: warning,
      singleLineSummary: `บจก. จัสมิน พลัส จำกัด · สาขา รอระบุ 00003–00005 · ${address || input.branchNameTh || input.branchCode}`,
    };
  }
  const copyableTaxBlock = [
    `${entity} (สาขาที่ ${code})`,
    `เลขประจำตัวผู้เสียภาษี ${taxId}`,
    address,
  ].filter(Boolean).join("\n");
  return {
    isConfirmed: true,
    badgeLabel: `✅ ยืนยันเลขสาขาภาษี ${code}`,
    copyableTaxBlock,
    singleLineSummary: `บจก. จัสมิน พลัส จำกัด · สาขา ${code} · ${address || input.branchNameTh || input.branchCode}`,
  };
}
