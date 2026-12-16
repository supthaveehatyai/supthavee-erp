import "server-only";

import { schemaAdmin } from "@/lib/holding/schema-db";

const TTL_MS = 45 * 60 * 1000;
const cache = new Map<string, { url: string; exp: number }>();

function keyOf(bucket: string, path: string): string {
  return `${bucket}::${path}`;
}

export async function signStoragePaths(bucket: string, paths: string[]): Promise<Record<string, string>> {
  const now = Date.now();
  const unique = [...new Set(paths.map((path) => path.trim()).filter(Boolean))];
  const result: Record<string, string> = {};
  const missing: string[] = [];
  for (const path of unique) {
    const hit = cache.get(keyOf(bucket, path));
    if (hit && hit.exp > now) result[path] = hit.url;
    else missing.push(path);
  }
  if (missing.length === 0) return result;
  const signed = await schemaAdmin().storage.from(bucket).createSignedUrls(missing, 45 * 60);
  for (const row of signed.data ?? []) {
    const path = row.path?.trim();
    const url = row.signedUrl?.trim();
    if (!path || !url) continue;
    cache.set(keyOf(bucket, path), { url, exp: now + TTL_MS });
    result[path] = url;
  }
  return result;
}
