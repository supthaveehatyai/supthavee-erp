import "server-only";

import { schemaAdmin } from "@/lib/holding/schema-db";
import type { GoogleDriveArchiverConfig, GoogleDriveFnbBranchFolderMap } from "@/types/holding";

export const DEFAULT_FNB_BRANCH_FOLDERS: GoogleDriveFnbBranchFolderMap = {
  "LC-HDY": "LuckyCupHY_จัสมิน00001",
  "LC-PSU": "LuckyCupPSU_จัสมิน00002",
  "CT-KLN": "ChatornKLN_คลองแงะ",
  "CT-BNP": "ChatornBNP_บ้านพรุ",
  "CT-NMM": "ChatornNMM_นาหม่อม",
  UNSPECIFIED: "จัสมินพลัส_รอระบุสาขา",
};

export const GOOGLE_APPS_SCRIPT_SLIP_BRIDGE_CODE = `function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var body = JSON.parse(e.postData.contents);
    var secret = PropertiesService.getScriptProperties().getProperty("SLIP_SECRET");
    if (secret && body.secret !== secret) {
      return ContentService.createTextOutput(JSON.stringify({ ok: false, error: "รหัสลับไม่ตรง" })).setMimeType(ContentService.MimeType.JSON);
    }
    var baseFolder = body.targetFolderId
      ? DriveApp.getFolderById(String(body.targetFolderId).trim())
      : findOrCreate(DriveApp.getRootFolder(), body.rootFolder || "สลิปโอนจ่าย");
    var folder = baseFolder;
    var pathParts = [baseFolder.getName()];
    (body.subFolders || []).forEach(function (name) {
      if (!name) return;
      folder = findOrCreate(folder, String(name));
      pathParts.push(String(name));
    });
    var desired = body.fileName || "slip.jpg";
    var finalName = uniqueFileName(folder, desired);
    var blob = Utilities.newBlob(Utilities.base64Decode(body.base64Data), body.mimeType || "image/jpeg", finalName);
    var file = folder.createFile(blob);
    if (file.getName() !== finalName) file.setName(finalName);
    return ContentService.createTextOutput(JSON.stringify({
      ok: true,
      fileId: file.getId(),
      fileUrl: file.getUrl(),
      finalFileName: file.getName(),
      resolvedPath: pathParts.join(" / ")
    })).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({
      ok: false,
      error: String(err && err.message ? err.message : err)
    })).setMimeType(ContentService.MimeType.JSON);
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}
function uniqueFileName(folder, desiredName) {
  var dot = desiredName.lastIndexOf(".");
  var base = dot > 0 ? desiredName.substring(0, dot) : desiredName;
  var ext = dot > 0 ? desiredName.substring(dot) : "";
  var name = desiredName;
  var n = 2;
  while (folder.getFilesByName(name).hasNext()) {
    name = base + "_" + n + ext;
    n++;
  }
  return name;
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
  finalFileName: string | null;
  error: string | null;
};

export type LoadedDriveConfig = {
  webappUrl: string;
  secret: string;
  rootFolder: string;
  monthFolderFormat: GoogleDriveArchiverConfig["month_folder_format"];
  fileNamingMode: GoogleDriveArchiverConfig["file_naming_mode"];
  entityFolderIds: GoogleDriveArchiverConfig["entity_folder_ids"];
  fnbBranchFolderNames: GoogleDriveFnbBranchFolderMap;
  supthaveeMonthFolderFormat: "YYYYMM" | "YYYY_MM" | "YYYY-MM";
  supthaveePaySubfolderName: string;
  updatedAt: string | null;
};

export function extractGoogleDriveFolderId(rawUrlOrId: string): string {
  const raw = rawUrlOrId.trim();
  if (!raw) return "";
  const folder = raw.match(/\/folders\/([A-Za-z0-9_-]+)/);
  if (folder?.[1]) return folder[1];
  const query = raw.match(/[?&]id=([A-Za-z0-9_-]+)/);
  if (query?.[1]) return query[1];
  if (/^[A-Za-z0-9_-]{15,}$/.test(raw)) return raw;
  return raw;
}

function isDirectFolderRef(value: string): boolean {
  const raw = value.trim();
  if (!raw || /[\u0E00-\u0E7F\s]/.test(raw)) return false;
  return /\/folders\/|[?&]id=/.test(raw) || /^[A-Za-z0-9_-]{20,}$/.test(raw);
}

function textOf(value: unknown, fallback = ""): string {
  return String(value ?? fallback).trim();
}

function branchMapOf(value: unknown): GoogleDriveFnbBranchFolderMap {
  const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    "LC-HDY": textOf(row["LC-HDY"], DEFAULT_FNB_BRANCH_FOLDERS["LC-HDY"]),
    "LC-PSU": textOf(row["LC-PSU"], DEFAULT_FNB_BRANCH_FOLDERS["LC-PSU"]),
    "CT-KLN": textOf(row["CT-KLN"], DEFAULT_FNB_BRANCH_FOLDERS["CT-KLN"]),
    "CT-BNP": textOf(row["CT-BNP"], DEFAULT_FNB_BRANCH_FOLDERS["CT-BNP"]),
    "CT-NMM": textOf(row["CT-NMM"], DEFAULT_FNB_BRANCH_FOLDERS["CT-NMM"]),
    UNSPECIFIED: textOf(row.UNSPECIFIED, DEFAULT_FNB_BRANCH_FOLDERS.UNSPECIFIED),
  };
}

function readConfig(row: Record<string, unknown> | null): LoadedDriveConfig {
  const json = (row?.config_json && typeof row.config_json === "object" ? row.config_json : {}) as Record<string, unknown>;
  const ids = json.entity_folder_ids && typeof json.entity_folder_ids === "object" ? json.entity_folder_ids as Record<string, unknown> : {};
  const enabled = row?.is_enabled !== false;
  const month = textOf(json.month_folder_format, "YYYY_MM");
  const naming = textOf(json.file_naming_mode, "JUANG_CLEAN");
  const stvMonth = textOf(json.supthavee_month_folder_format, "YYYYMM");
  return {
    webappUrl: enabled ? textOf(json.webapp_url || process.env.GOOGLE_DRIVE_SLIP_WEBAPP_URL) : "",
    secret: textOf(json.shared_secret || process.env.GOOGLE_DRIVE_SLIP_SECRET),
    rootFolder: textOf(json.root_folder_name, "สลิปโอนจ่าย") || "สลิปโอนจ่าย",
    monthFolderFormat: month === "YYYY-MM" ? "YYYY-MM" : "YYYY_MM",
    fileNamingMode: naming === "FULL_AUDIT" ? "FULL_AUDIT" : "JUANG_CLEAN",
    entityFolderIds: {
      JASMINE_PLUS: textOf(ids.JASMINE_PLUS),
      SUPTHAVEE: textOf(ids.SUPTHAVEE),
      LIMWONWIWAT: textOf(ids.LIMWONWIWAT),
    },
    fnbBranchFolderNames: branchMapOf(json.fnb_branch_folder_names),
    supthaveeMonthFolderFormat: stvMonth === "YYYY_MM" || stvMonth === "YYYY-MM" || stvMonth === "YYYYMM" ? stvMonth : "YYYYMM",
    supthaveePaySubfolderName: textOf(json.supthavee_pay_subfolder_name, "BankSlip-Pay") || "BankSlip-Pay",
    updatedAt: row?.updated_at == null ? null : String(row.updated_at),
  };
}

export async function loadGoogleDriveSlipConfig(): Promise<LoadedDriveConfig> {
  const loaded = await schemaAdmin()
    .schema("holding")
    .from("system_integrations")
    .select("integration_key, config_json, is_enabled, updated_at")
    .eq("integration_key", "GOOGLE_DRIVE_SLIP_ARCHIVER")
    .maybeSingle();
  return readConfig((loaded.data ?? null) as Record<string, unknown> | null);
}

export function monthFolderName(transferDateIso: string, format: "YYYYMM" | "YYYY_MM" | "YYYY-MM"): string {
  const ym = transferDateIso.slice(0, 7);
  if (format === "YYYYMM") return ym.replace("-", "");
  if (format === "YYYY_MM") return ym.replace("-", "_");
  return ym;
}

export function resolveSlipDriveDestination(config: LoadedDriveConfig, input: {
  entityCode?: string | null;
  workspaceKey?: string | null;
  branchCode?: string | null;
  transferDateIso: string;
}): { targetFolderId: string | null; rootFolder: string; subFolders: string[]; folderPath: string } {
  const month = monthFolderName(input.transferDateIso, config.monthFolderFormat);
  const entity = (input.entityCode || "").trim();
  const workspace = (input.workspaceKey || "").trim();
  if (entity === "JASMINE_PLUS" || workspace === "fnb") {
    const key = (input.branchCode || "UNSPECIFIED") as keyof GoogleDriveFnbBranchFolderMap;
    const branchFolder = config.fnbBranchFolderNames[key] || config.fnbBranchFolderNames.UNSPECIFIED;
    if (isDirectFolderRef(branchFolder)) {
      return { targetFolderId: extractGoogleDriveFolderId(branchFolder), rootFolder: config.rootFolder, subFolders: [month], folderPath: `${input.branchCode || "UNSPECIFIED"} / ${month}` };
    }
    const jasmine = config.entityFolderIds.JASMINE_PLUS.trim();
    if (jasmine) {
      return { targetFolderId: extractGoogleDriveFolderId(jasmine), rootFolder: config.rootFolder, subFolders: [branchFolder, month], folderPath: `${branchFolder} / ${month}` };
    }
    return { targetFolderId: null, rootFolder: config.rootFolder, subFolders: ["บริษัท จัสมิน พลัส จำกัด", branchFolder, month], folderPath: `บริษัท จัสมิน พลัส จำกัด / ${branchFolder} / ${month}` };
  }
  if (entity === "SUPTHAVEE" || workspace === "supthavee") {
    const stvMonth = monthFolderName(input.transferDateIso, config.supthaveeMonthFolderFormat);
    const paySub = config.supthaveePaySubfolderName.trim();
    const subList = [stvMonth, paySub].filter(Boolean);
    const folder = config.entityFolderIds.SUPTHAVEE.trim();
    if (folder) return { targetFolderId: extractGoogleDriveFolderId(folder), rootFolder: config.rootFolder, subFolders: subList, folderPath: ["STVAccount", ...subList].join(" / ") };
    return { targetFolderId: null, rootFolder: config.rootFolder, subFolders: ["STVAccount", ...subList], folderPath: ["STVAccount", ...subList].join(" / ") };
  }
  if (entity === "LIMWONWIWAT" || workspace === "prop" || workspace === "agri") {
    const unit = workspace === "agri" ? "สวนยางพารา" : "บ้านเช่าและที่ดิน";
    const folder = config.entityFolderIds.LIMWONWIWAT.trim();
    if (folder) return { targetFolderId: extractGoogleDriveFolderId(folder), rootFolder: config.rootFolder, subFolders: [unit, month], folderPath: `${unit} / ${month}` };
    return { targetFolderId: null, rootFolder: config.rootFolder, subFolders: ["บริษัท ลิ่มวรวิวัฒน์ จำกัด", month], folderPath: `บริษัท ลิ่มวรวิวัฒน์ จำกัด / ${month}` };
  }
  return { targetFolderId: null, rootFolder: config.rootFolder, subFolders: [month], folderPath: month };
}

export function buildSlipDriveFileName(config: { fileNamingMode: "JUANG_CLEAN" | "FULL_AUDIT" }, input: {
  transferDateIso: string;
  transferTime?: string | null;
  labelHint: string;
  amount: number;
  transRef?: string | null;
  ext?: string;
}): string {
  const ymd = input.transferDateIso.replace(/-/g, "").slice(0, 8);
  const ext = (input.ext || "jpg").replace(/^\./, "") || "jpg";
  const cleanLabel = input.labelHint.replace(/[\\/:*?"<>|\s]+/g, "").slice(0, 80) || "รายการ";
  if (config.fileNamingMode === "FULL_AUDIT") {
    const hhmm = (input.transferTime || "0000").replace(":", "").slice(0, 4) || "0000";
    const safeRef = (input.transRef || "noref").replace(/[^\w-]/g, "").slice(0, 24) || "noref";
    return `${ymd}_${hhmm}_${cleanLabel}_${input.amount.toFixed(2)}_${safeRef}.${ext}`;
  }
  return `${ymd}_${cleanLabel}.${ext}`;
}

export async function archiveSlipToGoogleDrive(input: {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  rootFolderName?: string;
  entityFolderName?: string;
  yearMonthFolder?: string;
  entityCode?: string | null;
  workspaceKey?: string | null;
  branchCode?: string | null;
  transferDateIso?: string | null;
  targetFolderId?: string | null;
  subFolders?: string[] | null;
}): Promise<DriveArchiveResult> {
  const config = await loadGoogleDriveSlipConfig();
  let targetFolderId = input.targetFolderId?.trim() || "";
  let subFolders = input.subFolders?.filter(Boolean) ?? null;
  let folderPath = "";
  if (!targetFolderId && !subFolders && input.transferDateIso && (input.entityCode || input.workspaceKey)) {
    const dest = resolveSlipDriveDestination(config, {
      entityCode: input.entityCode,
      workspaceKey: input.workspaceKey,
      branchCode: input.branchCode,
      transferDateIso: input.transferDateIso,
    });
    targetFolderId = dest.targetFolderId || "";
    subFolders = dest.subFolders;
    folderPath = dest.folderPath;
  } else if (subFolders) {
    folderPath = subFolders.join(" / ");
  } else {
    const root = input.rootFolderName?.trim() || config.rootFolder;
    subFolders = [input.entityFolderName || "", input.yearMonthFolder || ""].filter(Boolean);
    folderPath = [root, ...subFolders].join(" / ");
    targetFolderId = "";
  }
  if (!config.webappUrl) {
    return { status: "PENDING_CONFIG", fileId: null, fileUrl: null, folderPath, finalFileName: input.fileName, error: null };
  }
  try {
    const response = await fetch(config.webappUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({
        secret: config.secret,
        rootFolder: input.rootFolderName?.trim() || config.rootFolder,
        targetFolderId: targetFolderId || undefined,
        subFolders,
        fileName: input.fileName,
        mimeType: input.mimeType,
        base64Data: input.buffer.toString("base64"),
      }),
    });
    const body = (await response.json().catch(() => ({}))) as { ok?: boolean; fileId?: string; fileUrl?: string; error?: string; finalFileName?: string; resolvedPath?: string };
    if (!response.ok || body.ok !== true || !body.fileId) {
      return { status: "FAILED", fileId: null, fileUrl: null, folderPath: body.resolvedPath || folderPath, finalFileName: input.fileName, error: body.error || `Google Drive ตอบ ${response.status}` };
    }
    return {
      status: "SYNCED",
      fileId: body.fileId,
      fileUrl: body.fileUrl || null,
      folderPath: body.resolvedPath || folderPath,
      finalFileName: body.finalFileName || input.fileName,
      error: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "ส่งสลิปเข้า Google Drive ไม่สำเร็จ";
    return { status: "FAILED", fileId: null, fileUrl: null, folderPath, finalFileName: input.fileName, error: message };
  }
}
