"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { listHoldingBackupLogsAction } from "@/lib/actions/holding-backup";
import { buildStoreZip } from "@/lib/holding/store-zip";
import { formatSystemDateTimeTH } from "@/lib/system";
import type { HoldingBackupLogRow } from "@/types/holding";

type SnapshotPayload = {
  checksumSha256?: string;
  rowCounts?: Record<string, number>;
  manifest?: { bucket: string; path: string }[];
  tables?: Record<string, unknown>;
};

const SCHEMAS = ["public", "holding", "fnb", "prop", "agri"] as const;

async function sha256(data: Uint8Array): Promise<string> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hashOf(notes: string): string {
  return notes.match(/sha256:([a-f0-9]+)/i)?.[1] ?? "";
}

export function BackupCenter() {
  const [logs, setLogs] = useState<HoldingBackupLogRow[]>([]);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [entity, setEntity] = useState("SUPTHAVEE");
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [month, setMonth] = useState(String(new Date().getMonth() + 1));
  const [includeFiles, setIncludeFiles] = useState(true);

  useEffect(() => {
    void listHoldingBackupLogsAction().then((loaded) => {
      setLogs(loaded.data.logs);
      setStale(loaded.data.stale);
      if (loaded.error && !loaded.error.includes("NEXT_REDIRECT")) toast.error(loaded.error);
    });
  }, []);

  return (
    <div className="space-y-4">
      <div>
        <p className="text-xs font-semibold tracking-wide text-slate-500">HD</p>
        <h1 className="text-2xl font-bold text-slate-900">💾 สำรองข้อมูลทั้งเครือ (5 Schemas Backup)</h1>
        <p className="text-sm text-slate-500">อ่านอย่างเดียวจาก public, holding, fnb, prop และ agri</p>
      </div>
      <section className="rounded-xl border bg-white p-4">
        <h2 className="font-semibold">สถานะ Cloud Auto-Backup (Supabase Pro Daily DB)</h2>
        <p className="mt-1 text-sm text-slate-600">Supabase Pro สำรองฐานข้อมูลบนคลาวด์ทุกวัน ปุ่มด้านล่างคือชุดที่ดาวน์โหลดออกนอกคลาวด์ไว้เอง</p>
        {stale ? <p className="mt-2 rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-950">ยังไม่มีการดาวน์โหลดออกนอกคลาวด์ใน 30 วันที่ผ่านมา</p> : <p className="mt-2 text-sm text-emerald-800">มีการดาวน์โหลดออกนอกคลาวด์ภายใน 30 วัน</p>}
      </section>
      <button type="button" className="rounded-md bg-slate-900 px-4 py-2 text-sm text-white" disabled={busy} onClick={() => {
        setBusy(true);
        void fetch("/api/holding/backup/snapshot").then(async (response) => {
          if (!response.ok) throw new Error("ดาวน์โหลดไม่สำเร็จ");
          const payload = await response.json() as SnapshotPayload;
          const XLSX = await import("xlsx");
          const book = XLSX.utils.book_new();
          const counts = Object.entries(payload.rowCounts ?? {}).map(([table, rows]) => ({ table, rows }));
          XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(counts), "row_counts");
          const sheet = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
          const csvText = ["bucket,path", ...(payload.manifest ?? []).map((row) => `${row.bucket},${row.path}`)].join("\n");
          const grouped: Record<string, Record<string, unknown>> = { public: {}, holding: {}, fnb: {}, prop: {}, agri: {} };
          for (const [key, rows] of Object.entries(payload.tables ?? {})) {
            const [schema, table] = key.split(".");
            if (grouped[schema]) grouped[schema][table] = rows;
          }
          const files = [
            ...SCHEMAS.map((schema) => ({ name: `schemas/${schema}.json`, data: new TextEncoder().encode(JSON.stringify(grouped[schema])) })),
            { name: "summary.xlsx", data: sheet },
            { name: "storage-manifest.csv", data: new TextEncoder().encode(csvText) },
          ];
          const hashes = await Promise.all(files.map(async (file) => ({ file: file.name, sha256: await sha256(file.data) })));
          if (payload.checksumSha256) hashes.unshift({ file: "snapshot", sha256: payload.checksumSha256 });
          const zip = buildStoreZip([
            ...files,
            { name: "manifest-sha256.json", data: new TextEncoder().encode(JSON.stringify({ files: hashes }, null, 2)) },
          ]);
          downloadBlob(zip, "holding-5-schema-snapshot.zip");
          toast.success("ดาวน์โหลดชุดสำรอง 5 สคีมาแล้ว");
          const listed = await listHoldingBackupLogsAction();
          setLogs(listed.data.logs);
          setStale(listed.data.stale);
        }).catch((error: Error) => toast.error(error.message)).finally(() => setBusy(false));
      }}>{busy ? "กำลังรวบรวม..." : "⬇️ ดาวน์โหลด 5-Schema Full Snapshot ZIP"}</button>

      <section className="space-y-3 rounded-xl border bg-white p-4">
        <h2 className="font-semibold">📦 ออกแพ็กเอกสารและรูปสลิปส่งสำนักงานบัญชีรายเดือน (Monthly Accountant Pack)</h2>
        <div className="grid gap-2 md:grid-cols-4">
          <select className="h-10 rounded border px-3 text-sm" value={entity} onChange={(event) => setEntity(event.target.value)}>
            <option value="SUPTHAVEE">บจก. ทรัพย์ทวี หาดใหญ่ จำกัด</option>
            <option value="JASMINE_PLUS">บจก. จัสมิน พลัส จำกัด (Lucky Cup & ชาทร 5 สาขา)</option>
            <option value="LIMWONWIWAT">บจก. ลิ่มวรวิวัฒน์ จำกัด</option>
          </select>
          <input className="h-10 rounded border px-3 text-sm" value={year} onChange={(event) => setYear(event.target.value)} placeholder="ปี ค.ศ." />
          <input className="h-10 rounded border px-3 text-sm" value={month} onChange={(event) => setMonth(event.target.value)} placeholder="เดือน" />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={includeFiles} onChange={(event) => setIncludeFiles(event.target.checked)} /> ดึงไฟล์รูปบิลและสลิปโอนเงินใส่โฟลเดอร์ attachments/ ใน ZIP</label>
        </div>
        <button type="button" className="rounded-md bg-amber-800 px-4 py-2 text-sm text-white" disabled={busy} onClick={() => {
          setBusy(true);
          const query = new URLSearchParams({ entity, year, month });
          void fetch(`/api/holding/backup/accountant-pack?${query.toString()}`).then(async (response) => {
            if (!response.ok) throw new Error("ออกแพ็กรายเดือนไม่สำเร็จ");
            const payload = await response.json() as { sheets?: Record<string, Record<string, unknown>[]>; files?: { name: string; url: string }[]; checksumSha256?: string };
            const XLSX = await import("xlsx");
            const book = XLSX.utils.book_new();
            for (const [name, rows] of Object.entries(payload.sheets ?? {})) {
              XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows.length ? rows : [{ empty: true }]), name.slice(0, 31));
            }
            const sheet = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
            const files: { name: string; data: Uint8Array }[] = [{ name: "accountant-pack.xlsx", data: sheet }];
            if (includeFiles) {
              for (const file of payload.files ?? []) {
                const downloaded = await fetch(file.url).then((item) => (item.ok ? item.arrayBuffer() : null)).catch(() => null);
                if (!downloaded) continue;
                files.push({ name: `attachments/${file.name}`, data: new Uint8Array(downloaded) });
              }
            }
            downloadBlob(buildStoreZip(files), `accountant-pack-${entity}-${year}-${month.padStart(2, "0")}.zip`);
            toast.success(`ออกแพ็กแล้ว ${payload.checksumSha256?.slice(0, 12) || ""}`);
            const listed = await listHoldingBackupLogsAction();
            setLogs(listed.data.logs);
          }).catch((error: Error) => toast.error(error.message)).finally(() => setBusy(false));
        }}>ดาวน์โหลดแพ็กรายเดือน</button>
      </section>

      <section className="overflow-x-auto rounded-xl border bg-white">
        <table className="min-w-full text-left text-sm">
          <thead><tr className="border-b"><th className="px-3 py-2">เวลา</th><th>ขอบเขต</th><th>ไฟล์</th><th>SHA-256</th><th>ผู้ทำ</th></tr></thead>
          <tbody>
            {logs.map((row) => {
              const checksum = row.checksumSha256 || hashOf(row.notes);
              return (
                <tr key={row.id} className="border-b">
                  <td className="px-3 py-2">{formatSystemDateTimeTH(row.createdAt)}</td>
                  <td>{row.backupScope} {row.brandCode}</td>
                  <td>{row.fileName}</td>
                  <td className="font-mono text-xs">{checksum ? checksum.slice(0, 12) : "—"}</td>
                  <td>{row.triggeredByName}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
