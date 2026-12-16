import { schemaAdmin } from "@/lib/holding/schema-db";

const SIGNED_TTL_MS = 45 * 60 * 1000;
const signedCache = new Map<string, { url: string; expiresAt: number }>();

function cachedSignedUrl(path: string): string {
  const row = signedCache.get(path);
  if (!row) return "";
  if (row.expiresAt <= Date.now()) {
    signedCache.delete(path);
    return "";
  }
  return row.url;
}

function rememberSignedUrl(path: string, url: string) {
  if (!path || !url) return;
  if (signedCache.size >= 2000) {
    const now = Date.now();
    for (const [key, row] of signedCache) if (row.expiresAt <= now) signedCache.delete(key);
  }
  if (signedCache.size >= 2000) {
    const oldest = [...signedCache.entries()].sort((left, right) => left[1].expiresAt - right[1].expiresAt).slice(0, signedCache.size - 1500);
    for (const [key] of oldest) signedCache.delete(key);
  }
  signedCache.set(path, { url, expiresAt: Date.now() + SIGNED_TTL_MS });
}

export async function signFnbOperationsPhoto(value: string): Promise<string> {
  const raw = value.trim();
  if (!raw) return "";
  const path = fnbOperationsStoragePath(raw);
  if (!path || path.startsWith("http")) return raw;
  const cached = cachedSignedUrl(path);
  if (cached) return cached;
  const signed = await schemaAdmin().storage.from("fnb_operations").createSignedUrl(path, 60 * 60);
  if (signed.data?.signedUrl) rememberSignedUrl(path, signed.data.signedUrl);
  return signed.data?.signedUrl || raw;
}

export async function signFnbOperationsPhotos(values: string[]): Promise<string[]> {
  const rows = values.map((value) => ({ value, path: fnbOperationsStoragePath(value) }));
  const uncached = [...new Set(rows.flatMap((row) => row.path && !row.path.startsWith("http") && !cachedSignedUrl(row.path) ? [row.path] : []))];
  if (uncached.length > 0) {
    const signed = await schemaAdmin().storage.from("fnb_operations").createSignedUrls(uncached, 60 * 60);
    for (const [index, path] of uncached.entries()) {
      const url = signed.data?.[index]?.signedUrl || "";
      if (url) rememberSignedUrl(path, url);
    }
  }
  return Promise.all(rows.map(async (row) => {
    if (!row.path || row.path.startsWith("http")) return row.value;
    return cachedSignedUrl(row.path) || signFnbOperationsPhoto(row.value);
  }));
}

export function fnbOperationsStoragePath(value: string): string {
  const raw = value.trim();
  const marker = "/fnb_operations/";
  const index = raw.indexOf(marker);
  if (index < 0) return raw.startsWith("http") ? "" : raw.replace(/^\/+/, "").split("?")[0] || "";
  return decodeURIComponent(raw.slice(index + marker.length).split("?")[0] || "");
}

export async function previewUrlForStoredPhoto(publicUrl: string): Promise<string> {
  const path = fnbOperationsStoragePath(publicUrl);
  if (!path || path.includes("..")) return publicUrl;
  const signed = await schemaAdmin().storage.from("fnb_operations").createSignedUrl(path, 7200);
  return signed.data?.signedUrl || publicUrl;
}
