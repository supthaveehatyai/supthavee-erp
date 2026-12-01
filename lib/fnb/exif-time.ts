function readAscii(tiff: Buffer, entry: number, type: number, count: number, little: boolean): string {
  if (type !== 2 || count <= 0 || count > 64) return "";
  const u32 = little ? tiff.readUInt32LE(entry + 8) : tiff.readUInt32BE(entry + 8);
  const start = count <= 4 ? entry + 8 : u32;
  if (start < 0 || start + count > tiff.length) return "";
  return tiff.toString("ascii", start, start + count).replace(/\0+$/g, "").trim();
}

function parseExifDate(raw: string, offset: string): Date | null {
  const match = raw.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!match) return null;
  const zone = /^[+-]\d{2}:\d{2}$/.test(offset) ? offset : "+07:00";
  const date = new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}${zone}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function readTiffDate(tiff: Buffer): Date | null {
  if (tiff.length < 8) return null;
  const order = tiff.toString("ascii", 0, 2);
  const little = order === "II";
  if (!little && order !== "MM") return null;
  const u16 = (offset: number) => (offset + 2 <= tiff.length ? (little ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset)) : 0);
  const u32 = (offset: number) => (offset + 4 <= tiff.length ? (little ? tiff.readUInt32LE(offset) : tiff.readUInt32BE(offset)) : 0);
  if (u16(2) !== 42) return null;
  const found = { original: "", digitized: "", date: "", offset: "" };
  const walk = (ifd: number, root: boolean, depth: number) => {
    if (depth > 4 || ifd <= 0 || ifd + 2 > tiff.length) return;
    const count = u16(ifd);
    if (count > 256) return;
    for (let index = 0; index < count; index += 1) {
      const entry = ifd + 2 + index * 12;
      if (entry + 12 > tiff.length) return;
      const tag = u16(entry);
      const type = u16(entry + 2);
      const countValue = u32(entry + 4);
      const ascii = readAscii(tiff, entry, type, countValue, little);
      if (tag === 0x0132 && ascii) found.date = ascii;
      if (tag === 0x9003 && ascii) found.original = ascii;
      if (tag === 0x9004 && ascii) found.digitized = ascii;
      if (tag === 0x9011 && ascii) found.offset = ascii;
      if (root && tag === 0x8769) walk(u32(entry + 8), false, depth + 1);
    }
  };
  walk(u32(4), true, 0);
  return parseExifDate(found.original || found.digitized || found.date, found.offset || "+07:00");
}

export function extractExifCaptureTime(buffer: Buffer): Date | null {
  try {
    if (buffer.length < 16 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
    let offset = 2;
    while (offset + 4 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buffer[offset + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
        offset += 2;
        continue;
      }
      const size = buffer.readUInt16BE(offset + 2);
      if (size < 2 || offset + 2 + size > buffer.length) return null;
      if (marker === 0xe1) {
        const start = offset + 4;
        if (buffer.toString("ascii", start, start + 6) === "Exif\0\0") return readTiffDate(buffer.subarray(start + 6));
      }
      if (marker === 0xda) return null;
      offset += 2 + size;
    }
    return null;
  } catch {
    return null;
  }
}
