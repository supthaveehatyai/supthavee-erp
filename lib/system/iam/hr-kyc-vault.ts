import "server-only";

import { randomUUID } from "crypto";
import { schemaAdmin } from "@/lib/holding/schema-db";
import type { WorkspaceKey } from "@/types/holding";
import type { HrKycDocKind } from "@/types/iam-kyc";

const PRIVATE_BUCKETS = ["hr_private_docs", "corporate_vault", "document_attachments"] as const;
type KnownBucket = (typeof PRIVATE_BUCKETS)[number];

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function asciiToken(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48);
  return cleaned || "owner";
}

function isKnownBucket(value: string): value is KnownBucket {
  return (PRIVATE_BUCKETS as readonly string[]).includes(value);
}

export async function logUnifiedIamHrAudit(input: {
  workspace: WorkspaceKey;
  actionType: string;
  actorUserId: string | null;
  actorName: string;
  targetName: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    await schemaAdmin().schema("holding").from("iam_hr_audit_logs").insert({
      workspace_key: input.workspace,
      action_type: input.actionType,
      actor_user_id: input.actorUserId,
      actor_name: input.actorName || "system",
      target_name: input.targetName || null,
      details_json: input.details ?? {},
    });
  } catch {
    // Fail-safe: audit must never interrupt the main HR/KYC flow.
  }
}

export function parseJpegOrImageBase64(dataUrlOrBase64: string): {
  buffer: Buffer;
  mimeType: string;
  ext: "jpg" | "png" | "webp";
} {
  const payload = String(dataUrlOrBase64 ?? "")
    .replace(/^data:[^;]+;base64,/i, "")
    .replace(/\s/g, "");
  const buffer = Buffer.from(payload, "base64");
  if (buffer.length < 12) throw new Error("ไฟล์รูปไม่ถูกต้อง");
  if (buffer.length > 8 * 1024 * 1024) throw new Error("ไฟล์รูปใหญ่เกิน 8 MB");
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { buffer, mimeType: "image/jpeg", ext: "jpg" };
  }
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { buffer, mimeType: "image/png", ext: "png" };
  }
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return { buffer, mimeType: "image/webp", ext: "webp" };
  }
  throw new Error("รองรับเฉพาะไฟล์ JPEG, PNG หรือ WEBP");
}

export async function uploadUnifiedHrKycDoc(input: {
  workspace: WorkspaceKey;
  ownerToken: string;
  kind: HrKycDocKind;
  buffer: Buffer;
  mimeType: string;
  ext?: string;
  actorUserId?: string | null;
  actorName?: string;
  targetName?: string;
}): Promise<{ storagePath: string | null; vaultUri: string | null; error: string | null }> {
  const ext = (input.ext || "jpg").replace(/[^a-z0-9]/gi, "").toLowerCase() || "jpg";
  const storagePath = `${input.workspace}/kyc/${asciiToken(input.ownerToken)}/${input.kind}_${Date.now()}_${randomUUID().slice(0, 8)}.${ext}`;
  const uploaded = await schemaAdmin().storage.from("hr_private_docs").upload(storagePath, input.buffer, {
    contentType: input.mimeType || "image/jpeg",
    upsert: false,
  });
  if (uploaded.error) {
    return { storagePath: null, vaultUri: null, error: uploaded.error.message ?? "อัปโหลดคลังนิรภัยไม่สำเร็จ" };
  }
  await logUnifiedIamHrAudit({
    workspace: input.workspace,
    actionType: input.kind === "idcard" ? "UPLOAD_ID_CARD" : "UPLOAD_BANK_BOOK",
    actorUserId: input.actorUserId ?? null,
    actorName: input.actorName || "system",
    targetName: input.targetName || input.ownerToken,
    details: { storagePath, kind: input.kind },
  });
  return {
    storagePath,
    vaultUri: `vault://hr_private_docs/${storagePath}`,
    error: null,
  };
}

function parseVaultUri(value: string): { bucket: KnownBucket; path: string } | null {
  const match = value.match(/^vault:\/\/([^/]+)\/(.+)$/i);
  if (!match) return null;
  const bucket = match[1];
  const path = decodeURIComponent(match[2] || "").replace(/^\/+/, "");
  if (!isKnownBucket(bucket) || !path) return null;
  return { bucket, path };
}

function parseSupabaseStorageUrl(value: string): { bucket: KnownBucket; path: string; isPublic: boolean } | null {
  try {
    const url = new URL(value);
    const match = url.pathname.match(/\/storage\/v1\/object\/(public|sign|authenticated)\/([^/]+)\/(.+)$/);
    if (!match) return null;
    const bucket = match[2];
    const path = decodeURIComponent(match[3] || "").replace(/^\/+/, "");
    if (!isKnownBucket(bucket) || !path) return null;
    return { bucket, path, isPublic: match[1] === "public" };
  } catch {
    return null;
  }
}

async function trySignedUrl(
  bucket: KnownBucket,
  path: string,
  expiresInSec: number,
): Promise<string | null> {
  const signed = await schemaAdmin().storage.from(bucket).createSignedUrl(path, expiresInSec);
  return signed.data?.signedUrl || null;
}

export async function resolveUnifiedHrKycDocSignedUrl(
  candidates: Array<{
    preferredBucket?: "hr_private_docs" | "corporate_vault" | "document_attachments";
    pathOrUrl?: string | null;
  }>,
  expiresInSec = 180,
): Promise<{ signedUrl: string | null; bucket: string | null; path: string | null; error: string | null }> {
  for (const candidate of candidates) {
    const raw = text(candidate.pathOrUrl);
    if (!raw) continue;

    const vault = parseVaultUri(raw);
    if (vault) {
      const signedUrl = await trySignedUrl(vault.bucket, vault.path, expiresInSec);
      if (signedUrl) return { signedUrl, bucket: vault.bucket, path: vault.path, error: null };
      continue;
    }

    if (/^https?:\/\//i.test(raw)) {
      const parsed = parseSupabaseStorageUrl(raw);
      if (parsed) {
        const signedUrl = await trySignedUrl(parsed.bucket, parsed.path, expiresInSec);
        if (signedUrl) return { signedUrl, bucket: parsed.bucket, path: parsed.path, error: null };
        if (parsed.isPublic) return { signedUrl: raw, bucket: parsed.bucket, path: parsed.path, error: null };
      }
      continue;
    }

    const preferred = candidate.preferredBucket && isKnownBucket(candidate.preferredBucket)
      ? candidate.preferredBucket
      : "hr_private_docs";
    const fallbacks: KnownBucket[] = [preferred, "corporate_vault", "hr_private_docs", "document_attachments"];
    const tried = new Set<string>();
    for (const bucket of fallbacks) {
      if (tried.has(bucket)) continue;
      tried.add(bucket);
      const signedUrl = await trySignedUrl(bucket, raw.replace(/^\/+/, ""), expiresInSec);
      if (signedUrl) return { signedUrl, bucket, path: raw.replace(/^\/+/, ""), error: null };
    }
  }
  return { signedUrl: null, bucket: null, path: null, error: "ยังไม่มีไฟล์นี้ในคลังนิรภัย" };
}

export async function downloadUnifiedHrKycDocBuffer(
  candidates: Array<{
    preferredBucket?: "hr_private_docs" | "corporate_vault" | "document_attachments";
    pathOrUrl?: string | null;
  }>,
): Promise<{ buffer: Buffer | null; mimeType: string; error: string | null }> {
  const resolved = await resolveUnifiedHrKycDocSignedUrl(candidates, 120);
  if (!resolved.signedUrl) {
    return { buffer: null, mimeType: "image/jpeg", error: resolved.error ?? "ดาวน์โหลดไฟล์ไม่สำเร็จ" };
  }
  try {
    const response = await fetch(resolved.signedUrl);
    if (!response.ok) {
      return { buffer: null, mimeType: "image/jpeg", error: "ดาวน์โหลดไฟล์จากคลังนิรภัยไม่สำเร็จ" };
    }
    const mimeType = response.headers.get("content-type") || "image/jpeg";
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 12) {
      return { buffer: null, mimeType, error: "ไฟล์ในคลังนิรภัยว่างเปล่า" };
    }
    return { buffer, mimeType, error: null };
  } catch (err) {
    return {
      buffer: null,
      mimeType: "image/jpeg",
      error: err instanceof Error ? err.message : "ดาวน์โหลดไฟล์ไม่สำเร็จ",
    };
  }
}
