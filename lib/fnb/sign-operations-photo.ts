import { schemaAdmin } from "@/lib/holding/schema-db";

export async function signFnbOperationsPhoto(value: string): Promise<string> {
  const raw = value.trim();
  if (!raw) return "";
  const marker = "/fnb_operations/";
  const index = raw.indexOf(marker);
  const path = index >= 0
    ? decodeURIComponent(raw.slice(index + marker.length).split("?")[0] || "")
    : raw.startsWith("http") ? "" : raw.replace(/^\/+/, "");
  if (!path || path.startsWith("http")) return raw;
  const signed = await schemaAdmin().storage.from("fnb_operations").createSignedUrl(path, 60 * 60);
  return signed.data?.signedUrl || raw;
}

export async function signFnbOperationsPhotos(values: string[]): Promise<string[]> {
  return Promise.all(values.map((value) => signFnbOperationsPhoto(value)));
}
