import { inflateSync } from "node:zlib";
import sharp from "sharp";

function dictNumber(dict: string, key: string): number | null {
  const match = dict.match(new RegExp(`/${key}\\s+(\\d+)(?:\\s+(\\d+)\\s+R\\b)?`));
  if (!match || match[2] != null) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function filtersOf(dict: string): string[] {
  const bracket = dict.match(/\/Filter\s*\[([^\]]+)\]/);
  if (bracket?.[1]) return bracket[1].match(/\/[A-Za-z0-9]+/g) ?? [];
  const single = dict.match(/\/Filter\s*\/([A-Za-z0-9]+)/);
  return single?.[1] ? [`/${single[1]}`] : [];
}

function paeth(left: number, up: number, upperLeft: number): number {
  const estimate = left + up - upperLeft;
  const leftDelta = Math.abs(estimate - left);
  const upDelta = Math.abs(estimate - up);
  const upperLeftDelta = Math.abs(estimate - upperLeft);
  if (leftDelta <= upDelta && leftDelta <= upperLeftDelta) return left;
  if (upDelta <= upperLeftDelta) return up;
  return upperLeft;
}

function pngChannels(bytes: number, width: number, height: number): number | null {
  if (width <= 0 || height <= 0 || bytes <= 0) return null;
  const packed = bytes / (width * height);
  if (packed === 1 || packed === 3 || packed === 4) return packed;
  const row = (bytes / height - 1) / width;
  if (row === 1 || row === 3 || row === 4) return row;
  return null;
}

function unfilterPngRows(data: Buffer, width: number, height: number, channels: number): Buffer | null {
  const stride = width * channels;
  if (data.length < height * (stride + 1)) return null;
  const out = Buffer.alloc(height * stride);
  let offset = 0;
  let previous = Buffer.alloc(stride);
  for (let rowIndex = 0; rowIndex < height; rowIndex += 1) {
    const filter = data[offset] ?? 0;
    offset += 1;
    const row = Buffer.alloc(stride);
    for (let index = 0; index < stride; index += 1) {
      const raw = data[offset + index] ?? 0;
      const left = index >= channels ? row[index - channels] ?? 0 : 0;
      const up = previous[index] ?? 0;
      const upperLeft = index >= channels ? previous[index - channels] ?? 0 : 0;
      let value = raw;
      if (filter === 1) value = (raw + left) & 255;
      else if (filter === 2) value = (raw + up) & 255;
      else if (filter === 3) value = (raw + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) value = (raw + paeth(left, up, upperLeft)) & 255;
      row[index] = value;
    }
    offset += stride;
    row.copy(out, rowIndex * stride);
    previous = row;
  }
  return out;
}

function streamBounds(pdf: Buffer, dictEnd: number, length: number | null): { start: number; end: number } | null {
  const streamAt = pdf.indexOf("stream", dictEnd);
  if (streamAt < 0 || streamAt > dictEnd + 16) return null;
  let start = streamAt + 6;
  if (pdf[start] === 0x0d) start += 1;
  if (pdf[start] === 0x0a) start += 1;
  if (length != null && length > 0 && start + length <= pdf.length) return { start, end: start + length };
  const marker = pdf.indexOf("endstream", start);
  if (marker < 0) return null;
  let end = marker;
  if (end > start && pdf[end - 1] === 0x0a) end -= 1;
  if (end > start && pdf[end - 1] === 0x0d) end -= 1;
  return end > start ? { start, end } : null;
}

async function pageToWebp(input: Buffer, raw?: { width: number; height: number; channels: 1 | 3 | 4 }): Promise<Buffer | null> {
  try {
    const source = raw ? sharp(input, { raw, failOn: "none" }) : sharp(input, { failOn: "none" });
    return await source.rotate().resize({ width: 1150, height: 4800, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
  } catch {
    return null;
  }
}

export async function extractScannedPdfPagesToWebp(pdfBuffer: Buffer): Promise<Buffer[]> {
  try {
    if (!pdfBuffer || pdfBuffer.length < 16 || pdfBuffer.subarray(0, 4).toString("ascii") !== "%PDF") return [];
    const pages: Buffer[] = [];
    let cursor = 0;
    while (pages.length < 4 && cursor < pdfBuffer.length) {
      const at = pdfBuffer.indexOf("/Subtype", cursor);
      if (at < 0) break;
      const head = pdfBuffer.subarray(at, Math.min(pdfBuffer.length, at + 32)).toString("latin1");
      if (!/^\/Subtype\s*\/Image\b/.test(head)) {
        cursor = at + 8;
        continue;
      }
      const dictStart = pdfBuffer.lastIndexOf("<<", at);
      const dictMarker = pdfBuffer.indexOf(">>", at);
      if (dictStart < 0 || dictMarker < 0 || at - dictStart > 2500 || dictMarker - dictStart > 8000) {
        cursor = at + 8;
        continue;
      }
      const dict = pdfBuffer.subarray(dictStart, dictMarker + 2).toString("latin1");
      const width = dictNumber(dict, "Width") ?? 0;
      const height = dictNumber(dict, "Height") ?? 0;
      const bits = dictNumber(dict, "BitsPerComponent") ?? 8;
      const bounds = streamBounds(pdfBuffer, dictMarker + 2, dictNumber(dict, "Length"));
      cursor = bounds ? bounds.end : at + 8;
      if (!bounds || width < 200 || height < 200 || bits === 1 || /\/ImageMask\s+true/.test(dict)) continue;
      const filters = filtersOf(dict);
      const streamBytes = pdfBuffer.subarray(bounds.start, bounds.end);
      let webp: Buffer | null = null;
      if (filters.some((filter) => filter === "/DCTDecode" || filter === "/JPXDecode")) {
        webp = await pageToWebp(streamBytes);
      } else if (filters.some((filter) => filter === "/FlateDecode")) {
        try {
          const inflated = inflateSync(streamBytes);
          const parms = dict.match(/\/DecodeParms\s*<<([^>]*)>>/)?.[1] || dict;
          const predictor = dictNumber(parms, "Predictor") ?? 1;
          const channels = pngChannels(inflated.length, width, height);
          if (channels === 1 || channels === 3 || channels === 4) {
            const pixels = predictor >= 10 ? unfilterPngRows(inflated, width, height, channels) : inflated;
            if (pixels && pixels.length >= width * height * channels) {
              webp = await pageToWebp(pixels.subarray(0, width * height * channels), { width, height, channels });
            }
          }
        } catch {
          webp = null;
        }
      }
      if (webp) pages.push(webp);
    }
    return pages;
  } catch {
    return [];
  }
}

export async function convertSingleOrStitchedPdfToWebp(pdfBuffer: Buffer): Promise<Buffer | null> {
  try {
    const pages = await extractScannedPdfPagesToWebp(pdfBuffer);
    if (pages.length === 1) return pages[0] ?? null;
    if (pages.length < 2 || pages.length > 3) return null;
    const metas = await Promise.all(pages.map(async (page) => {
      const meta = await sharp(page).metadata();
      return { page, width: meta.width || 0, height: meta.height || 0 };
    }));
    const totalHeight = metas.reduce((sum, meta) => sum + meta.height, 0);
    if (totalHeight <= 0 || totalHeight > 9000) return null;
    const width = Math.max(...metas.map((meta) => meta.width));
    if (width <= 0) return null;
    let top = 0;
    const layers = metas.map((meta) => {
      const layer = { input: meta.page, top, left: 0 };
      top += meta.height;
      return layer;
    });
    return await sharp({ create: { width, height: totalHeight, channels: 3, background: "#ffffff" } }).composite(layers).webp({ quality: 82 }).toBuffer();
  } catch {
    return null;
  }
}
