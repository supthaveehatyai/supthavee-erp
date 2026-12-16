import { formatSystemDateTimeTH } from "@/lib/system/pure/buddhist-date";

export async function exportSystemMultiSheetExcel(input: {
  fileName: string;
  reportTitleTh: string;
  legalEntityNameTh?: string;
  taxId?: string | null;
  scopeLabelTh?: string;
  generatedAtIso?: string;
  sheets: { sheetName: string; rows: Record<string, unknown>[] }[];
}): Promise<void> {
  const XLSX = await import("xlsx");
  const book = XLSX.utils.book_new();
  const cover = [
    { รายการ: "รายงาน", ค่า: input.reportTitleTh },
    { รายการ: "นิติบุคคล", ค่า: input.legalEntityNameTh || "—" },
    { รายการ: "เลขผู้เสียภาษี", ค่า: input.taxId || "—" },
    { รายการ: "ขอบเขต", ค่า: input.scopeLabelTh || "ทั้งเครือ" },
    { รายการ: "เวลาออกรายงาน", ค่า: formatSystemDateTimeTH(input.generatedAtIso || new Date().toISOString()) },
  ];
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(cover), "ข้อมูลรายงาน");
  const used = new Set(["ข้อมูลรายงาน"]);
  for (const sheet of input.sheets) {
    const base = (sheet.sheetName || "ข้อมูล").replace(/[\\/?*[\]]/g, "").slice(0, 31) || "ข้อมูล";
    let name = base;
    let n = 2;
    while (used.has(name)) {
      const suffix = ` ${n}`;
      name = `${base.slice(0, 31 - suffix.length)}${suffix}`;
      n += 1;
    }
    used.add(name);
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(sheet.rows.length ? sheet.rows : [{ ว่าง: "" }]), name);
  }
  const bytes = XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  const blob = new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = input.fileName.toLowerCase().endsWith(".xlsx") ? input.fileName : `${input.fileName}.xlsx`;
  link.click();
  URL.revokeObjectURL(url);
}
