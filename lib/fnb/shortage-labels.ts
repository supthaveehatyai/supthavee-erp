export const FNB_SHORTAGE_REASONS = [
  { code: "OUT_OF_BRANCH_STOCK", label: "หมดคลังสาขา (รอของเข้า)" },
  { code: "WAITING_BRANCH_TRANSFER", label: "รอโอนย้ายจากอีกสาขา" },
  { code: "QUALITY_SPOILED", label: "วัตถุดิบเสีย/ไม่ได้คุณภาพ" },
] as const;

export function shortageReasonLabel(code: string): string {
  return FNB_SHORTAGE_REASONS.find((row) => row.code === code)?.label || code;
}
