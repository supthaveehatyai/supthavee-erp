import "server-only";

import { deflateSync, inflateSync } from "node:zlib";

export type PdfExtractedImage = { buffer: Buffer; contentType: "image/webp" | "image/jpeg" | "image/png"; ext: "webp" | "jpg" | "png" };

type SharpPipeline = {
  rotate: () => SharpPipeline;
  resize: (options: { width: number; height: number; fit: "inside"; withoutEnlargement: boolean }) => SharpPipeline;
  webp: (options: { quality: number }) => { toBuffer: () => Promise<Buffer> };
  metadata: () => Promise<{ width?: number; height?: number }>;
  composite: (layers: { input: Buffer; top: number; left: number }[]) => { webp: (options: { quality: number }) => { toBuffer: () => Promise<Buffer> } };
};

type SharpFn = {
  (input: Buffer, options?: { failOn?: "none"; raw?: { width: number; height: number; channels: 1 | 3 | 4 } }): SharpPipeline;
  (input: { create: { width: number; height: number; channels: 3; background: string } }): SharpPipeline;
};

type BuiltPage = PdfExtractedImage & { rawGray?: Buffer; rawWidth?: number; rawHeight?: number };

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let crc = index;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
    table[index] = crc >>> 0;
  }
  return table;
})();

let sharpLoader: Promise<SharpFn | null> | null = null;

async function loadSharp(): Promise<SharpFn | null> {
  sharpLoader ??= (async () => {
    try {
      const mod = await import("sharp");
      return (mod.default ?? (mod as unknown as typeof import("sharp"))) as unknown as SharpFn;
    } catch {
      return null;
    }
  })();
  return sharpLoader;
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) crc = CRC_TABLE[(crc ^ (bytes[index] ?? 0)) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}

function encodeGrayPng(gray: Buffer, width: number, height: number): Buffer {
  const filtered = Buffer.alloc(height * (width + 1));
  for (let y = 0; y < height; y += 1) {
    const dest = y * (width + 1);
    filtered[dest] = 2;
    const row = gray.subarray(y * width, (y + 1) * width);
    const previous = y > 0 ? gray.subarray((y - 1) * width, y * width) : null;
    for (let x = 0; x < width; x += 1) filtered[dest + 1 + x] = ((row[x] ?? 0) - (previous?.[x] ?? 0)) & 255;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(filtered, { level: 6 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function grayFromPixels(pixels: Buffer, width: number, height: number, channels: number): { gray: Buffer; width: number; height: number } {
  const scale = Math.min(1, 960 / width, 4200 / height);
  const targetWidth = Math.max(1, Math.floor(width * scale));
  const targetHeight = Math.max(1, Math.floor(height * scale));
  const gray = Buffer.alloc(targetWidth * targetHeight);
  for (let y = 0; y < targetHeight; y += 1) {
    const srcY = Math.min(height - 1, Math.floor((y * height) / targetHeight));
    for (let x = 0; x < targetWidth; x += 1) {
      const srcX = Math.min(width - 1, Math.floor((x * width) / targetWidth));
      const index = (srcY * width + srcX) * channels;
      let red = pixels[index] ?? 0;
      let green = channels > 1 ? pixels[index + 1] ?? 0 : red;
      let blue = channels > 2 ? pixels[index + 2] ?? 0 : red;
      if (channels === 4) {
        const alpha = pixels[index + 3] ?? 255;
        red = (red * alpha + 255 * (255 - alpha)) >> 8;
        green = (green * alpha + 255 * (255 - alpha)) >> 8;
        blue = (blue * alpha + 255 * (255 - alpha)) >> 8;
      }
      gray[y * targetWidth + x] = channels === 1 ? red : (red * 77 + green * 150 + blue * 29) >> 8;
    }
  }
  return { gray, width: targetWidth, height: targetHeight };
}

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

async function pageToWebp(sharp: SharpFn, input: Buffer, raw?: { width: number; height: number; channels: 1 | 3 | 4 }): Promise<Buffer | null> {
  try {
    const source = raw ? sharp(input, { raw, failOn: "none" }) : sharp(input, { failOn: "none" });
    return await source.rotate().resize({ width: 1150, height: 4800, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
  } catch {
    return null;
  }
}

async function collectScannedPages(pdfBuffer: Buffer): Promise<BuiltPage[]> {
  try {
    if (!pdfBuffer || pdfBuffer.length < 16 || pdfBuffer.subarray(0, 4).toString("ascii") !== "%PDF") return [];
    const sharp = await loadSharp();
    const pages: BuiltPage[] = [];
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
      let page: BuiltPage | null = null;
      if (filters.some((filter) => filter === "/DCTDecode" || filter === "/JPXDecode")) {
        if (sharp) {
          const webp = await pageToWebp(sharp, streamBytes);
          if (webp) page = { buffer: webp, contentType: "image/webp", ext: "webp" };
        } else if (filters.includes("/DCTDecode") && streamBytes.length > 2 && streamBytes[0] === 0xff && streamBytes[1] === 0xd8) {
          page = { buffer: Buffer.from(streamBytes), contentType: "image/jpeg", ext: "jpg" };
        }
      } else if (filters.some((filter) => filter === "/FlateDecode")) {
        try {
          const inflated = inflateSync(streamBytes);
          const parms = dict.match(/\/DecodeParms\s*<<([^>]*)>>/)?.[1] || dict;
          const predictor = dictNumber(parms, "Predictor") ?? 1;
          const channels = pngChannels(inflated.length, width, height);
          if (channels === 1 || channels === 3 || channels === 4) {
            const pixels = predictor >= 10 ? unfilterPngRows(inflated, width, height, channels) : inflated;
            if (pixels && pixels.length >= width * height * channels) {
              const raw = pixels.subarray(0, width * height * channels);
              if (sharp) {
                const webp = await pageToWebp(sharp, raw, { width, height, channels });
                if (webp) page = { buffer: webp, contentType: "image/webp", ext: "webp" };
              } else {
                const scaled = grayFromPixels(raw, width, height, channels);
                page = { buffer: encodeGrayPng(scaled.gray, scaled.width, scaled.height), contentType: "image/png", ext: "png", rawGray: scaled.gray, rawWidth: scaled.width, rawHeight: scaled.height };
              }
            }
          }
        } catch {
          page = null;
        }
      }
      if (page) pages.push(page);
    }
    return pages;
  } catch {
    return [];
  }
}

function published(page: BuiltPage): PdfExtractedImage {
  return { buffer: page.buffer, contentType: page.contentType, ext: page.ext };
}

function stitchGrayPages(pages: BuiltPage[]): PdfExtractedImage | null {
  const rows = pages.flatMap((page) => page.rawGray && page.rawWidth && page.rawHeight ? [{ gray: page.rawGray, width: page.rawWidth, height: page.rawHeight }] : []);
  if (rows.length !== pages.length) return pages[0] ? published(pages[0]) : null;
  const totalHeight = rows.reduce((sum, row) => sum + row.height, 0);
  if (totalHeight > 7000) return pages[0] ? published(pages[0]) : null;
  const width = Math.max(...rows.map((row) => row.width));
  const canvas = Buffer.alloc(width * totalHeight, 255);
  let top = 0;
  for (const row of rows) {
    for (let y = 0; y < row.height; y += 1) row.gray.copy(canvas, (top + y) * width, y * row.width, (y + 1) * row.width);
    top += row.height;
  }
  return { buffer: encodeGrayPng(canvas, width, totalHeight), contentType: "image/png", ext: "png" };
}

export async function extractScannedPdfPages(pdfBuffer: Buffer): Promise<PdfExtractedImage[]> {
  return (await collectScannedPages(pdfBuffer)).map(published);
}

export async function convertSingleOrStitchedPdfToImage(pdfBuffer: Buffer): Promise<PdfExtractedImage | null> {
  try {
    const pages = await collectScannedPages(pdfBuffer);
    if (pages.length === 0) return null;
    if (pages.length === 1) return published(pages[0]);
    if (pages.length > 3) return null;
    const sharp = await loadSharp();
    if (sharp) {
      const metas = await Promise.all(pages.map(async (page) => {
        const meta = await sharp(page.buffer).metadata();
        return { page, width: meta.width || 0, height: meta.height || 0 };
      }));
      const totalHeight = metas.reduce((sum, meta) => sum + meta.height, 0);
      const width = Math.max(...metas.map((meta) => meta.width));
      if (totalHeight > 0 && totalHeight <= 9000 && width > 0) {
        let top = 0;
        const layers = metas.map((meta) => {
          const layer = { input: meta.page.buffer, top, left: 0 };
          top += meta.height;
          return layer;
        });
        const buffer = await sharp({ create: { width, height: totalHeight, channels: 3, background: "#ffffff" } }).composite(layers).webp({ quality: 82 }).toBuffer();
        return { buffer, contentType: "image/webp", ext: "webp" };
      }
    }
    return stitchGrayPages(pages);
  } catch {
    return null;
  }
}

export async function extractScannedPdfPagesToWebp(pdfBuffer: Buffer): Promise<Buffer[]> {
  return (await extractScannedPdfPages(pdfBuffer)).map((page) => page.buffer);
}

export async function convertSingleOrStitchedPdfToWebp(pdfBuffer: Buffer): Promise<Buffer | null> {
  const image = await convertSingleOrStitchedPdfToImage(pdfBuffer);
  return image?.buffer ?? null;
}
