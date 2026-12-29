export type CertifiedCopyPlacementPreset =
  | "SIGNATORY_SEAL_BOX"
  | "DIAGONAL_CROSS"
  | "COMBINED_CROSS_AND_SEAL"
  | "MARGIN_STAMP";

export type CertifiedCopyInkColor = "NAVY" | "CRIMSON" | "SLATE";

export type CertifiedCopyFontScale = "SM" | "MD" | "LG";

export type VaultBranchOption = {
  branch_code: string;
  branch_name_th: string;
  brand_code: string;
  legal_entity_id: string;
};

export type VaultCertifiedCopyLogItem = {
  id: string;
  created_at: string;
  actor_name: string;
  purpose_text: string;
  placement_preset: string;
  page_summary: string;
  output_action: string;
};

export type CertifiedCopyOverlayOptions = {
  purposeText: string;
  preset: CertifiedCopyPlacementPreset;
  inkColor: CertifiedCopyInkColor;
  fontScale: CertifiedCopyFontScale;
  opacityPct: number;
  posXPct: number;
  posYPct: number;
  showCertifiedTrueCopyHeading: boolean;
  showSignatureLine: boolean;
  showDateLine: boolean;
  dateLabel: string;
  marginPosition: "TOP_RIGHT" | "BOTTOM_CENTER";
  showPreviewSealGuide: boolean;
};

export const PURPOSE_QUICK_TEMPLATES: { label: string; text: string }[] = [
  { label: "ประกันภัยร้านค้า", text: "ใช้เพื่อทำประกันภัยร้านค้าเท่านั้น" },
  { label: "สัญญาเช่า/สาธารณูปโภค", text: "ใช้เพื่อทำสัญญาเช่าพื้นที่และขอติดตั้งสาธารณูปโภคเท่านั้น" },
  { label: "ติดต่อธนาคาร", text: "ใช้เพื่อติดต่อและทำธุรกรรมกับธนาคารเท่านั้น" },
  { label: "ประมูลงานรัฐ (e-GP)", text: "ใช้เพื่อยื่นข้อเสนอจัดซื้อจัดจ้างภาครัฐ (e-GP) เท่านั้น" },
  { label: "ขออนุญาตส่วนราชการ", text: "ใช้เพื่อยื่นขออนุญาตต่อหน่วยงานราชการเท่านั้น" },
  { label: "สมัครแพลตฟอร์ม/ชำระเงิน", text: "ใช้เพื่อสมัครบริการร้านค้าและระบบรับชำระเงินเท่านั้น" },
];

const FONT_STACK = '"Sarabun", "TH Sarabun New", "Leelawadee UI", Tahoma, sans-serif';

export function applyBranchScopeToPurpose(purposeText: string, branchLabel: string | null): string {
  const stripped = String(purposeText ?? "")
    .replace(/\s*\(สาขา[^)]*\)(?=\s*เท่านั้น)/g, "")
    .replace(/\s*\(สาขา[^)]*\)\s*$/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
  const label = String(branchLabel ?? "").trim();
  if (!label) return stripped;
  if (stripped.includes("เท่านั้น")) {
    return stripped.replace("เท่านั้น", `(${label}) เท่านั้น`);
  }
  return stripped ? `${stripped} (${label})` : `(${label})`;
}

export function formatThaiBuddhistDateLabel(date?: Date): string {
  return (date ?? new Date()).toLocaleDateString("th-TH", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export function defaultCoordsForPreset(
  preset: CertifiedCopyPlacementPreset,
  marginPosition: "TOP_RIGHT" | "BOTTOM_CENTER" = "TOP_RIGHT",
): { posXPct: number; posYPct: number } {
  if (preset === "DIAGONAL_CROSS") return { posXPct: 50, posYPct: 50 };
  if (preset === "MARGIN_STAMP") {
    return marginPosition === "TOP_RIGHT" ? { posXPct: 74, posYPct: 8 } : { posXPct: 50, posYPct: 94 };
  }
  return { posXPct: 73, posYPct: 83 };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function inkRgb(color: CertifiedCopyInkColor): [number, number, number] {
  if (color === "CRIMSON") return [185, 28, 28];
  if (color === "SLATE") return [15, 23, 42];
  return [30, 58, 138];
}

function fontScaleOf(scale: CertifiedCopyFontScale): number {
  if (scale === "SM") return 0.85;
  if (scale === "LG") return 1.18;
  return 1;
}

function inkCss(color: CertifiedCopyInkColor, alpha: number): string {
  const [r, g, b] = inkRgb(color);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function wrapThaiTextForCanvas(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidthPx: number,
): string[] {
  const paragraphs = String(text ?? "").split("\n");
  const lines: string[] = [];
  const maxWidth = Math.max(8, maxWidthPx);

  const tokenize = (line: string): string[] => {
    if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
      return Array.from(new Intl.Segmenter("th", { granularity: "word" }).segment(line), (part) => part.segment);
    }
    return Array.from(line);
  };

  const breakOversized = (token: string): string[] => {
    if (ctx.measureText(token).width <= maxWidth) return [token];
    const chars = Array.from(token);
    const chunks: string[] = [];
    let current = "";
    for (const char of chars) {
      const next = current + char;
      if (current && ctx.measureText(next).width > maxWidth) {
        chunks.push(current);
        current = char;
      } else {
        current = next;
      }
    }
    if (current) chunks.push(current);
    return chunks.length > 0 ? chunks : [token];
  };

  for (const paragraph of paragraphs) {
    const tokens = tokenize(paragraph).flatMap((token) => breakOversized(token));
    if (tokens.length === 0) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const token of tokens) {
      const next = current + token;
      if (current && ctx.measureText(next).width > maxWidth) {
        lines.push(current.trimEnd());
        current = token.trimStart();
      } else {
        current = next;
      }
    }
    if (current) lines.push(current.trimEnd());
  }
  return lines.length > 0 ? lines : [""];
}

function drawCenteredLines(
  ctx: CanvasRenderingContext2D,
  lines: string[],
  centerX: number,
  startY: number,
  lineHeight: number,
): number {
  let y = startY;
  for (const line of lines) {
    ctx.fillText(line, centerX, y);
    y += lineHeight;
  }
  return y;
}

function drawDiagonalCross(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  options: CertifiedCopyOverlayOptions,
  alpha: number,
  fontPx: number,
): void {
  const originX =
    options.preset === "DIAGONAL_CROSS" ? (width * options.posXPct) / 100 : width * 0.5;
  const originY =
    options.preset === "DIAGONAL_CROSS" ? (height * options.posYPct) / 100 : height * 0.5;
  ctx.save();
  ctx.translate(originX, originY);
  ctx.rotate((-22 * Math.PI) / 180);
  ctx.globalAlpha = 1;
  ctx.fillStyle = inkCss(options.inkColor, alpha);
  ctx.strokeStyle = inkCss(options.inkColor, alpha);
  ctx.lineWidth = Math.max(2, width / 420);
  ctx.font = `700 ${fontPx}px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const purposeLines = wrapThaiTextForCanvas(ctx, options.purposeText.trim() || " ", width * 0.72);
  const extraDate =
    options.preset === "DIAGONAL_CROSS" && options.showDateLine && options.dateLabel.trim()
      ? [`วันที่ ${options.dateLabel.trim()}`]
      : [];
  const lines = [...purposeLines, ...extraDate];
  const lineHeight = fontPx * 1.28;
  const textBlock = Math.max(lineHeight, lines.length * lineHeight);
  const gap = textBlock / 2 + fontPx * 0.55;
  const span = width * 0.82;

  ctx.beginPath();
  ctx.moveTo(-span / 2, -gap);
  ctx.lineTo(span / 2, -gap);
  ctx.moveTo(-span / 2, gap);
  ctx.lineTo(span / 2, gap);
  ctx.stroke();

  let y = -((lines.length - 1) * lineHeight) / 2;
  for (const line of lines) {
    ctx.fillText(line, 0, y);
    y += lineHeight;
  }
  ctx.restore();
}

function drawSignatorySealBox(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  options: CertifiedCopyOverlayOptions,
  alpha: number,
  fontPx: number,
): void {
  const marginX = width * 0.035;
  const marginY = height * 0.035;
  const blockW = Math.min(width * 0.4, width - marginX * 2);
  const headingPx = fontPx * 1.12;
  const bodyPx = fontPx;
  const lineHeight = bodyPx * 1.28;
  ctx.save();
  ctx.font = `700 ${bodyPx}px ${FONT_STACK}`;
  const purposeLines = wrapThaiTextForCanvas(ctx, options.purposeText.trim() || " ", blockW * 0.92);
  const headingH = options.showCertifiedTrueCopyHeading ? headingPx * 1.35 : 0;
  const purposeH = purposeLines.length * lineHeight;
  const sealH = height * 0.095;
  const signH = options.showSignatureLine ? lineHeight * 1.15 : 0;
  const dateH = options.showDateLine ? lineHeight * 1.15 : 0;
  const blockH = headingH + purposeH + sealH + signH + dateH + bodyPx * 0.6;
  const centerX = clamp((width * options.posXPct) / 100, marginX + blockW / 2, width - marginX - blockW / 2);
  const centerY = clamp((height * options.posYPct) / 100, marginY + blockH / 2, height - marginY - blockH / 2);
  const left = centerX - blockW / 2;
  let y = centerY - blockH / 2 + headingPx;

  ctx.globalAlpha = 1;
  ctx.fillStyle = inkCss(options.inkColor, Math.min(0.96, alpha + 0.12));
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";

  if (options.showCertifiedTrueCopyHeading) {
    ctx.font = `700 ${headingPx}px ${FONT_STACK}`;
    ctx.fillText("สำเนาถูกต้อง", centerX, y);
    y += headingH;
  }

  ctx.font = `700 ${bodyPx}px ${FONT_STACK}`;
  y = drawCenteredLines(ctx, purposeLines, centerX, y, lineHeight);
  y += bodyPx * 0.2;

  if (options.showPreviewSealGuide) {
    const guideTop = y;
    ctx.save();
    ctx.strokeStyle = "rgba(2, 132, 199, 0.45)";
    ctx.lineWidth = Math.max(1.2, width / 900);
    ctx.setLineDash([Math.max(4, width / 180), Math.max(3, width / 240)]);
    const radius = Math.max(6, width / 140);
    ctx.beginPath();
    ctx.moveTo(left + radius, guideTop);
    ctx.arcTo(left + blockW, guideTop, left + blockW, guideTop + sealH, radius);
    ctx.arcTo(left + blockW, guideTop + sealH, left, guideTop + sealH, radius);
    ctx.arcTo(left, guideTop + sealH, left, guideTop, radius);
    ctx.arcTo(left, guideTop, left + blockW, guideTop, radius);
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "rgba(2, 132, 199, 0.72)";
    ctx.font = `500 ${Math.max(9, bodyPx * 0.52)}px ${FONT_STACK}`;
    ctx.fillText("พื้นที่เว้นว่างสำหรับเซ็นและประทับตราบริษัท (ไม่พิมพ์กรอบเส้นประนี้)", centerX, guideTop + sealH / 2);
    ctx.restore();
  }

  y += sealH;
  ctx.fillStyle = inkCss(options.inkColor, Math.min(0.96, alpha + 0.12));
  ctx.font = `600 ${bodyPx * 0.92}px ${FONT_STACK}`;
  if (options.showSignatureLine) {
    ctx.fillText("ลงชื่อ ........................................................", centerX, y + lineHeight * 0.7);
    y += signH;
  }
  if (options.showDateLine) {
    const dateText = options.dateLabel.trim()
      ? `วันที่ ${options.dateLabel.trim()}`
      : "วันที่ ........................................................";
    ctx.fillText(dateText, centerX, y + lineHeight * 0.7);
  }
  ctx.restore();
}

function drawMarginStamp(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  options: CertifiedCopyOverlayOptions,
  alpha: number,
  fontPx: number,
): void {
  const marginX = width * 0.03;
  const marginY = height * 0.03;
  ctx.save();
  ctx.font = `700 ${fontPx}px ${FONT_STACK}`;
  const maxBoxW = Math.min(width * 0.42, width - marginX * 2);
  const purposeLines = wrapThaiTextForCanvas(ctx, options.purposeText.trim() || " ", maxBoxW * 0.88);
  const heading = options.showCertifiedTrueCopyHeading ? ["สำเนาถูกต้อง"] : [];
  const dateLine =
    options.showDateLine && options.dateLabel.trim() ? [`วันที่ ${options.dateLabel.trim()}`] : [];
  const lines = [...heading, ...purposeLines, ...dateLine];
  const lineHeight = fontPx * 1.28;
  const padX = fontPx * 0.7;
  const padY = fontPx * 0.55;
  const textW = Math.max(...lines.map((line) => ctx.measureText(line).width), fontPx * 6);
  const boxW = Math.min(maxBoxW, textW + padX * 2);
  const boxH = lines.length * lineHeight + padY * 2;
  const centerX = clamp((width * options.posXPct) / 100, marginX + boxW / 2, width - marginX - boxW / 2);
  const centerY = clamp((height * options.posYPct) / 100, marginY + boxH / 2, height - marginY - boxH / 2);
  const left = centerX - boxW / 2;
  const top = centerY - boxH / 2;

  ctx.globalAlpha = 1;
  ctx.strokeStyle = inkCss(options.inkColor, alpha);
  ctx.fillStyle = inkCss(options.inkColor, Math.min(0.96, alpha + 0.1));
  ctx.lineWidth = Math.max(1.5, width / 750);
  ctx.strokeRect(left, top, boxW, boxH);
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  let y = top + padY + fontPx;
  for (const line of lines) {
    ctx.fillText(line, centerX, y);
    y += lineHeight;
  }
  ctx.restore();
}

export function drawCertifiedCopyOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  options: CertifiedCopyOverlayOptions,
): void {
  const alpha = Math.min(0.85, Math.max(0.18, options.opacityPct / 100));
  const fontPx = Math.max(13, width / 46) * fontScaleOf(options.fontScale);
  ctx.save();
  if (options.preset === "DIAGONAL_CROSS" || options.preset === "COMBINED_CROSS_AND_SEAL") {
    drawDiagonalCross(ctx, width, height, options, alpha, fontPx);
  }
  if (options.preset === "SIGNATORY_SEAL_BOX" || options.preset === "COMBINED_CROSS_AND_SEAL") {
    drawSignatorySealBox(ctx, width, height, options, alpha, fontPx);
  }
  if (options.preset === "MARGIN_STAMP") {
    drawMarginStamp(ctx, width, height, options, alpha, fontPx);
  }
  ctx.restore();
}
