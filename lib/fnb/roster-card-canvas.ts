export type RosterCardCell = { text: string; bg: string; color: string };
export type RosterCardRow = { label: string; cells: RosterCardCell[] };

function fontStack(): string {
  return getComputedStyle(document.body).fontFamily || "Sarabun, sans-serif";
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let current = "";
  for (const char of text) {
    const next = current + char;
    if (ctx.measureText(next).width > maxWidth && current) {
      lines.push(current);
      current = char;
    } else current = next;
  }
  if (current) lines.push(current);
  return lines.slice(0, 5);
}

export async function drawRosterPng(input: {
  banner: string;
  bannerColor: string;
  title: string;
  headers: string[];
  rows: RosterCardRow[];
  footer: string;
}): Promise<Blob> {
  await document.fonts.ready;
  const columns = Math.max(1, input.headers.length);
  const cellWidth = 132;
  const labelWidth = 118;
  const rowHeight = 92;
  const width = labelWidth + columns * cellWidth + 32;
  const height = 150 + input.rows.length * rowHeight + 56;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("สร้างภาพตารางไม่สำเร็จ");
  const font = fontStack();
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = input.bannerColor;
  ctx.fillRect(0, 0, width, 58);
  ctx.fillStyle = "#FFFFFF";
  ctx.font = `700 20px ${font}`;
  ctx.fillText(input.banner, 16, 36);
  ctx.fillStyle = "#0F172A";
  ctx.font = `700 24px ${font}`;
  ctx.fillText(input.title, 16, 96);
  ctx.font = `600 13px ${font}`;
  input.headers.forEach((header, index) => {
    ctx.fillStyle = "#334155";
    ctx.fillText(header, labelWidth + index * cellWidth + 8, 128);
  });
  input.rows.forEach((row, rowIndex) => {
    const top = 142 + rowIndex * rowHeight;
    ctx.fillStyle = "#F8FAFC";
    ctx.fillRect(12, top, labelWidth - 8, rowHeight - 8);
    ctx.fillStyle = "#0F172A";
    ctx.font = `700 14px ${font}`;
    wrap(ctx, row.label, labelWidth - 16).forEach((line, lineIndex) => ctx.fillText(line, 18, top + 24 + lineIndex * 16));
    row.cells.forEach((cell, index) => {
      const left = labelWidth + index * cellWidth;
      ctx.fillStyle = cell.bg || "#FFFFFF";
      ctx.strokeStyle = "#CBD5E1";
      ctx.fillRect(left, top, cellWidth - 8, rowHeight - 8);
      ctx.strokeRect(left, top, cellWidth - 8, rowHeight - 8);
      ctx.fillStyle = cell.color || "#0F172A";
      ctx.font = `700 13px ${font}`;
      cell.text.split("\n").flatMap((part) => wrap(ctx, part, cellWidth - 18)).slice(0, 5).forEach((line, lineIndex) => ctx.fillText(line, left + 6, top + 20 + lineIndex * 16));
    });
  });
  ctx.fillStyle = "#334155";
  ctx.font = `600 16px ${font}`;
  ctx.fillText(input.footer, 16, height - 22);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) throw new Error("สร้างภาพตารางไม่สำเร็จ");
  return blob;
}
