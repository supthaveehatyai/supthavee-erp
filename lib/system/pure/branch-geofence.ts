export type BranchCheckinSecurityConfig = {
  branchCode: string;
  brandCode: string;
  rosterFreeCheckinEnabled: boolean;
  gpsCheckinEnabled: boolean;
  gpsLatitude: number | null;
  gpsLongitude: number | null;
  gpsRadiusMeters: number;
  requireCheckinPhoto: boolean;
  shift1Start: string | null;
  shift1End: string | null;
  shift2Start: string | null;
  shift2End: string | null;
};

export function haversineDistanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const earthRadius = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const meters = 2 * earthRadius * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(meters * 100) / 100;
}

function validCoordPair(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && !(lat === 0 && lng === 0);
}

function roundedPair(lat: number, lng: number, source: string): { lat: number; lng: number; source: string } | null {
  if (!validCoordPair(lat, lng)) return null;
  return { lat: Math.round(lat * 1e7) / 1e7, lng: Math.round(lng * 1e7) / 1e7, source };
}

export function parseCoordinatesFromMapInput(raw: string): { lat: number; lng: number; source: string } | null {
  const text = String(raw ?? "");
  if (!text.trim()) return null;

  const pinMatches = [...text.matchAll(/!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/g)];
  const lastPin = pinMatches[pinMatches.length - 1];
  if (lastPin) {
    const parsed = roundedPair(Number(lastPin[1]), Number(lastPin[2]), "google_place_pin");
    if (parsed) return parsed;
  }

  const queryMatch = text.match(/(?:[?&](?:q|query|ll|destination|center|daddr)=)(-?\d{1,2}\.\d+)\s*(?:,|%2C)\s*(-?\d{1,3}\.\d+)/i);
  if (queryMatch) {
    const parsed = roundedPair(Number(queryMatch[1]), Number(queryMatch[2]), "google_query");
    if (parsed) return parsed;
  }

  const atMatch = text.match(/@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/);
  if (atMatch) {
    const parsed = roundedPair(Number(atMatch[1]), Number(atMatch[2]), "google_at");
    if (parsed) return parsed;
  }

  const plainMatch = text.match(/^\s*(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*$/);
  if (plainMatch) {
    const parsed = roundedPair(Number(plainMatch[1]), Number(plainMatch[2]), "plain_pair");
    if (parsed) return parsed;
  }

  return null;
}

export function evaluateBranchGeofence(params: {
  gpsEnabled: boolean;
  branchLat: number | null;
  branchLng: number | null;
  radiusMeters: number;
  userLat: number | null | undefined;
  userLng: number | null | undefined;
}): { allowed: boolean; configured: boolean; distanceMeters: number | null; radiusMeters: number; error: string | null } {
  const radius = Math.max(20, Math.min(5000, Math.round(Number(params.radiusMeters) || 100)));
  if (!params.gpsEnabled) {
    return {
      allowed: true,
      configured: params.branchLat != null && params.branchLng != null,
      distanceMeters: null,
      radiusMeters: radius,
      error: null,
    };
  }
  if (params.branchLat == null || params.branchLng == null || !Number.isFinite(params.branchLat) || !Number.isFinite(params.branchLng)) {
    return { allowed: true, configured: false, distanceMeters: null, radiusMeters: radius, error: null };
  }
  if (params.userLat == null || params.userLng == null || !Number.isFinite(params.userLat) || !Number.isFinite(params.userLng)) {
    return {
      allowed: false,
      configured: true,
      distanceMeters: null,
      radiusMeters: radius,
      error: "กรุณาเปิดอนุญาตตำแหน่งที่ตั้ง (GPS) บนมือถือเพื่อยืนยันว่าอยู่ที่หน้าร้านก่อนกดเข้ากะ",
    };
  }
  const dist = haversineDistanceMeters(params.branchLat, params.branchLng, params.userLat, params.userLng);
  if (dist > radius) {
    return {
      allowed: false,
      configured: true,
      distanceMeters: dist,
      radiusMeters: radius,
      error: `คุณอยู่ห่างจากพิกัดร้านประมาณ ${Math.round(dist).toLocaleString("th-TH")} เมตร (เกินรัศมี ${radius} เมตรที่กำหนด) ไม่สามารถกดเข้างานจากนอกร้านได้`,
    };
  }
  return { allowed: true, configured: true, distanceMeters: dist, radiusMeters: radius, error: null };
}

export function detectGpsTelemetryAnomaly(params: {
  userLat: number | null | undefined;
  userLng: number | null | undefined;
  accuracyMeters: number | null | undefined;
  priorSameExactCoordCount?: number;
}): string | null {
  if (params.userLat == null || params.userLng == null) return null;
  if (params.accuracyMeters != null && Number.isFinite(params.accuracyMeters) && params.accuracyMeters >= 0 && params.accuracyMeters <= 1.2) {
    return "SUSPECT_ZERO_ACCURACY";
  }
  if ((params.priorSameExactCoordCount ?? 0) >= 1) return "SUSPECT_STATIC_COORDS";
  return null;
}

export function suggestRosterFreeShiftSlot(params: {
  viewerUserId: string;
  shift1Members: { userId: string }[];
  shift2Members: { userId: string }[];
  shift2MaxSeats: number;
}): "SHIFT_1" | "SHIFT_2" {
  if (params.viewerUserId && params.shift2Members.some((member) => member.userId === params.viewerUserId)) return "SHIFT_2";
  if (params.viewerUserId && params.shift1Members.some((member) => member.userId === params.viewerUserId)) return "SHIFT_1";
  if (params.shift1Members.length === 0) return "SHIFT_1";
  if (params.shift2Members.length < Math.max(1, params.shift2MaxSeats)) return "SHIFT_2";
  return "SHIFT_1";
}

export function hammingDistance64Hex(a: string, b: string): number {
  const left = String(a ?? "").trim().toLowerCase();
  const right = String(b ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{16}$/i.test(left) || !/^[0-9a-f]{16}$/i.test(right)) return 64;
  let xor = BigInt(`0x${left}`) ^ BigInt(`0x${right}`);
  let count = 0;
  while (xor > BigInt(0)) {
    xor &= xor - BigInt(1);
    count += 1;
  }
  return count;
}
