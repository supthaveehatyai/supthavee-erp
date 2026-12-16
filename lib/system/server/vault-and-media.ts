import "server-only";

import { randomUUID } from "node:crypto";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { signStoragePaths } from "@/lib/system/server/signed-storage-cache";
import type { WorkspaceKey } from "@/types/holding";

function asciiToken(value: string, fallback: string): string {
  const cleaned = value.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || fallback;
}

export function buildSystemAsciiStoragePath(input: {
  workspace: WorkspaceKey;
  folder: string;
  originalName?: string;
  defaultExt?: string;
}): string {
  const now = new Date();
  const yyyymm = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const extSource = (input.originalName || "").split(".").pop() || input.defaultExt || "bin";
  const ext = asciiToken(extSource.toLowerCase(), "bin").slice(0, 8);
  const folder = input.folder.split("/").map((part) => asciiToken(part, "folder")).join("/");
  return `${asciiToken(input.workspace, "holding")}/${folder}/${yyyymm}/${randomUUID()}.${ext}`;
}

export async function uploadToCorporateVault(input: {
  buffer: Buffer;
  mimeType: string;
  workspace: WorkspaceKey;
  folder: string;
  originalName?: string;
}): Promise<{ storagePath: string | null; error: string | null }> {
  const storagePath = buildSystemAsciiStoragePath({
    workspace: input.workspace,
    folder: input.folder,
    originalName: input.originalName,
    defaultExt: input.mimeType.includes("png") ? "png" : input.mimeType.includes("webp") ? "webp" : "jpg",
  });
  const uploaded = await schemaAdmin().storage.from("corporate_vault").upload(storagePath, input.buffer, {
    contentType: input.mimeType || "application/octet-stream",
    upsert: false,
  });
  if (uploaded.error) return { storagePath: null, error: uploaded.error.message || "อัปโหลดคลังเอกสารไม่สำเร็จ" };
  return { storagePath, error: null };
}

export async function signCorporateVaultUrl(storagePath: string): Promise<string | null> {
  const signed = await signStoragePaths("corporate_vault", [storagePath]);
  return signed[storagePath] ?? null;
}
