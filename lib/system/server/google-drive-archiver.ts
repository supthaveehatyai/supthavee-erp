import "server-only";

import { schemaAdmin } from "@/lib/holding/schema-db";

export const GOOGLE_APPS_SCRIPT_SLIP_BRIDGE_CODE = `function doPost(e) {
  var body = JSON.parse(e.postData.contents);
  var secret = PropertiesService.getScriptProperties().getProperty("SLIP_SECRET");
  if (secret && body.secret !== secret) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false })).setMimeType(ContentService.MimeType.JSON);
  }
  var root = findOrCreate(DriveApp.getRootFolder(), body.rootFolder || "สลิปโอนจ่าย");
  var folder = root;
  (body.subFolders || []).forEach(function (name) {
    if (name) folder = findOrCreate(folder, String(name));
  });
  var blob = Utilities.newBlob(Utilities.base64Decode(body.base64Data), body.mimeType || "image/jpeg", body.fileName || "slip.jpg");
  var file = folder.createFile(blob);
  return ContentService.createTextOutput(JSON.stringify({
    ok: true,
    fileId: file.getId(),
    fileUrl: file.getUrl()
  })).setMimeType(ContentService.MimeType.JSON);
}
function findOrCreate(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}`;

export type DriveArchiveResult = {
  status: "SYNCED" | "PENDING_CONFIG" | "FAILED";
  fileId: string | null;
  fileUrl: string | null;
  folderPath: string;
  error: string | null;
};

type DriveConfig = { webappUrl: string; secret: string; rootFolder: string };

function readConfig(row: Record<string, unknown> | null): DriveConfig {
  const json = (row?.config_json && typeof row.config_json === "object" ? row.config_json : {}) as Record<string, unknown>;
  return {
    webappUrl: String(row?.webapp_url || json.webapp_url || process.env.GOOGLE_DRIVE_SLIP_WEBAPP_URL || "").trim(),
    secret: String(row?.shared_secret || json.shared_secret || process.env.GOOGLE_DRIVE_SLIP_SECRET || "").trim(),
    rootFolder: String(row?.root_folder_name || json.root_folder_name || "สลิปโอนจ่าย").trim() || "สลิปโอนจ่าย",
  };
}

export async function loadGoogleDriveSlipConfig(): Promise<DriveConfig> {
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("system_integrations")
    .select("integration_key, webapp_url, shared_secret, root_folder_name, config_json")
    .eq("integration_key", "GOOGLE_DRIVE_SLIP_ARCHIVER")
    .maybeSingle();
  return readConfig((loaded.data ?? null) as Record<string, unknown> | null);
}

export async function archiveSlipToGoogleDrive(input: {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  rootFolderName?: string;
  entityFolderName: string;
  yearMonthFolder: string;
}): Promise<DriveArchiveResult> {
  const config = await loadGoogleDriveSlipConfig();
  const root = input.rootFolderName?.trim() || config.rootFolder;
  const folderPath = [root, input.entityFolderName, input.yearMonthFolder].join(" / ");
  if (!config.webappUrl) {
    return { status: "PENDING_CONFIG", fileId: null, fileUrl: null, folderPath, error: null };
  }
  try {
    const response = await fetch(config.webappUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({
        secret: config.secret,
        rootFolder: root,
        subFolders: [input.entityFolderName, input.yearMonthFolder],
        fileName: input.fileName,
        mimeType: input.mimeType,
        base64Data: input.buffer.toString("base64"),
      }),
    });
    const body = (await response.json().catch(() => ({}))) as { ok?: boolean; fileId?: string; fileUrl?: string; error?: string };
    if (!response.ok || body.ok !== true || !body.fileId) {
      return { status: "FAILED", fileId: null, fileUrl: null, folderPath, error: body.error || `Google Drive ตอบ ${response.status}` };
    }
    return { status: "SYNCED", fileId: body.fileId, fileUrl: body.fileUrl || null, folderPath, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "ส่งสลิปเข้า Google Drive ไม่สำเร็จ";
    return { status: "FAILED", fileId: null, fileUrl: null, folderPath, error: message };
  }
}
