"use client";

import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  listLegacyWebpBankQrsAction,
  saveConvertedJpegBankQrAction,
  saveHoldingBankAccountAction,
  uploadHoldingBankQrAction,
} from "@/lib/actions/holding-entities";
import { isPlatformClearingWallet } from "@/types/bank-account";
import { WORKSPACE_THEMES, type HoldingBankAccountRow, type LegalEntityRow, type WorkspaceKey } from "@/types/holding";
import { Button } from "@/components/ui/button";

const WORKSPACES: WorkspaceKey[] = ["supthavee", "fnb", "agri", "prop", "holding"];

function qrUrlPath(url: string): string {
  return url.split("?")[0]?.toLowerCase() ?? "";
}

function qrFormatLabel(url: string | null | undefined): string | null {
  if (!url) return null;
  const path = qrUrlPath(url);
  if (path.endsWith(".jpg") || path.endsWith(".jpeg") || path.endsWith(".png")) return ".JPG พร้อมส่ง LINE";
  if (path.endsWith(".webp")) return ".WEBP (รอแปลงเป็น .JPG)";
  return null;
}

async function convertToLineSafeJpegFile(source: File | string, baseName: string): Promise<File> {
  const blob = typeof source === "string"
    ? await fetch(source, { mode: "cors", cache: "no-store" }).then((response) => {
        if (!response.ok) throw new Error("โหลดรูป QR เดิมไม่สำเร็จ");
        return response.blob();
      })
    : source;
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("อ่านรูป QR ไม่สำเร็จ"));
      img.src = objectUrl;
    });
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth || 1, image.naturalHeight || 1));
    const width = Math.max(1, Math.round((image.naturalWidth || 1) * scale));
    const height = Math.max(1, Math.round((image.naturalHeight || 1) * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("สร้างไฟล์ JPEG ไม่สำเร็จ");
    context.fillStyle = "#FFFFFF";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const jpegBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) resolve(result);
        else reject(new Error("แปลงรูปเป็น JPEG ไม่สำเร็จ"));
      }, "image/jpeg", 0.92);
    });
    const safeBase = baseName.replace(/[^\w.-]+/g, "_").slice(0, 80) || "qr";
    return new File([jpegBlob], `${safeBase}.jpg`, { type: "image/jpeg" });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function FieldLabel({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="block space-y-1">
      <span className="block text-xs font-semibold text-slate-700">{label}</span>
      {children}
      {hint ? <span className="block text-[11px] leading-4 text-slate-500">{hint}</span> : null}
    </label>
  );
}

function branchTitle(
  account: HoldingBankAccountRow,
  branches: { branch_code: string; branch_name: string }[],
): string | null {
  const code = account.branch_code || account.qr_label;
  if (!code) return null;
  const branch = branches.find((item) => item.branch_code === code || item.branch_code === account.branch_code);
  if (account.branch_code && branch) return `🏪 ${account.branch_code} · ${branch.branch_name}`;
  if (account.branch_code) return `🏪 ${account.branch_code}`;
  if (account.qr_label) return `🏪 ${account.qr_label}`;
  return null;
}

export function HoldingBankWorkspace({
  accounts,
  entities,
  schemaMessage,
  initialWorkspace,
  fnbBranches = [],
}: {
  accounts: HoldingBankAccountRow[];
  entities: LegalEntityRow[];
  schemaMessage: string | null;
  initialWorkspace: string;
  fnbBranches?: { branch_code: string; branch_name: string }[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [draftWorkspace, setDraftWorkspace] = useState(initialWorkspace || "holding");
  const [workspaceFilter, setWorkspaceFilter] = useState(initialWorkspace || "all");
  const [search, setSearch] = useState("");
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
  const [createOpen, setCreateOpen] = useState(false);
  const [legacyCount, setLegacyCount] = useState(0);
  const [healing, setHealing] = useState(false);
  const [healFailed, setHealFailed] = useState(false);
  const healStarted = useRef(false);

  useEffect(() => {
    const block = (event: DragEvent) => event.preventDefault();
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);

  async function healLegacyWebpQrs() {
    setHealing(true);
    setHealFailed(false);
    const listed = await listLegacyWebpBankQrsAction();
    const items = listed.data ?? [];
    setLegacyCount(items.length);
    if (listed.error && items.length === 0) {
      setHealing(false);
      setHealFailed(true);
      toast.error(listed.error);
      return;
    }
    if (items.length === 0) {
      setHealing(false);
      return;
    }
    let failed = 0;
    for (const item of items) {
      try {
        const file = await convertToLineSafeJpegFile(item.qrImageUrl, item.id);
        const formData = new FormData();
        formData.set("target_table", item.targetTable);
        formData.set("bank_account_id", item.id);
        formData.set("workspace_key", item.workspaceKey);
        formData.set("file", file);
        const saved = await saveConvertedJpegBankQrAction(formData);
        if (saved.error) failed += 1;
      } catch {
        failed += 1;
      }
    }
    setHealing(false);
    if (failed === 0) {
      setLegacyCount(0);
      toast.success("อัปเกรดรูป QR เป็นไฟล์ .jpg มาตรฐาน LINE ครบทุกบัญชีแล้ว");
      router.refresh();
      return;
    }
    setLegacyCount(failed);
    setHealFailed(true);
    toast.error(`แปลงรูป QR ค้าง ${failed} บัญชี กดแปลงซ้ำได้`);
  }

  useEffect(() => {
    if (healStarted.current) return;
    healStarted.current = true;
    void healLegacyWebpQrs();
    // Run once when the bank workspace opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return accounts.filter((account) => {
      if (workspaceFilter !== "all" && account.workspace_key !== workspaceFilter) return false;
      if (!query) return true;
      const hay = [
        account.bank_name,
        account.account_no,
        account.account_name,
        account.branch_code,
        account.qr_label,
        account.business_unit_code,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(query);
    });
  }, [accounts, search, workspaceFilter]);

  function save(formData: FormData) {
    startTransition(async () => {
      const result = await saveHoldingBankAccountAction(formData);
      if (result.error) toast.error(result.error);
      else {
        toast.success("บันทึกข้อมูลบัญชีและตั้งค่า #qr แล้ว");
        router.refresh();
      }
    });
  }

  function toggleId(id: string) {
    setOpenIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="space-y-4">
      {schemaMessage ? <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{schemaMessage}</div> : null}
      {legacyCount > 0 || healing ? (
        <div className="flex flex-col gap-2 rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900 md:flex-row md:items-center md:justify-between">
          <p>🔄 พบรูป QR รูปแบบเก่า (.webp) จำนวน {legacyCount} บัญชี — กำลังแปลงเป็นไฟล์ .jpg มาตรฐาน LINE อัตโนมัติ...</p>
          {healFailed ? (
            <Button type="button" variant="outline" disabled={healing} onClick={() => void healLegacyWebpQrs()}>
              แปลงซ้ำ
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setWorkspaceFilter("all")}
            className={`rounded-full px-3 py-1 text-xs font-semibold ${workspaceFilter === "all" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"}`}
          >
            ทั้งหมด ({accounts.length})
          </button>
          {WORKSPACES.map((key) => {
            const count = accounts.filter((account) => account.workspace_key === key).length;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setWorkspaceFilter(key)}
                className={`rounded-full px-3 py-1 text-xs font-semibold ${workspaceFilter === key ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"}`}
              >
                {WORKSPACE_THEMES[key].label} ({count})
              </button>
            );
          })}
        </div>
        <div className="flex flex-col gap-2 md:flex-row md:items-center">
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="ค้นหาธนาคาร เลขบัญชี ชื่อบัญชี รหัสสาขา หรือคำค้น #qr"
            className="h-10 flex-1 rounded border border-slate-200 px-3 text-sm"
          />
          <Button type="button" variant="outline" onClick={() => setOpenIds(new Set(filtered.map((account) => account.id)))}>
            ▾ กางทั้งหมด
          </Button>
          <Button type="button" variant="outline" onClick={() => setOpenIds(new Set())}>
            ▴ หุบทั้งหมด
          </Button>
          <Button type="button" onClick={() => setCreateOpen((current) => !current)}>
            ➕ เพิ่มบัญชีธนาคารใหม่
          </Button>
        </div>
      </div>

      {createOpen ? (
        <form action={save} className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
          <input type="hidden" name="include_qr_settings" value="true" />
          <h2 className="text-sm font-bold text-slate-900">เพิ่มบัญชีธนาคารใหม่</h2>
          <BankAccountFields
            workspace={draftWorkspace}
            onWorkspaceChange={setDraftWorkspace}
            entities={entities}
            fnbBranches={fnbBranches}
          />
          <QrSettingsFields />
          <Button type="submit" disabled={pending} className="bg-blue-800 text-white hover:bg-blue-900">
            💾 บันทึกข้อมูลบัญชีและตั้งค่า #qr
          </Button>
        </form>
      ) : null}

      <div className="space-y-3">
        {filtered.map((account) => {
          const open = openIds.has(account.id);
          const platformWallet = isPlatformClearingWallet({
            accountNo: account.account_no,
            bankName: account.bank_name,
            accountName: account.account_name,
            qrLabel: account.qr_label,
          });
          const missingFnbBranch = account.workspace_key === "fnb" && !account.branch_code;
          return (
            <div key={account.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <button
                type="button"
                onClick={() => toggleId(account.id)}
                className="flex w-full flex-col gap-2 px-4 py-3 text-left hover:bg-slate-50 md:flex-row md:items-center md:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                      {WORKSPACE_THEMES[account.workspace_key].label}
                    </span>
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">#{account.sort_order}</span>
                    {branchTitle(account, fnbBranches) ? (
                      <span className="rounded bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-800">
                        {branchTitle(account, fnbBranches)}
                      </span>
                    ) : null}
                    {missingFnbBranch ? (
                      <span className="rounded bg-orange-100 px-2 py-0.5 text-[11px] font-semibold text-orange-800">
                        ⚠️ ยังไม่ผูกสาขาเจ้าของบัญชี
                      </span>
                    ) : null}
                  </div>
                  <p className="truncate text-sm font-semibold text-slate-900">
                    {account.bank_name} · {account.account_no} · {account.account_name}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {account.qr_image_url ? (
                    <>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={account.qr_image_url} alt="QR" className="h-10 w-10 rounded border object-contain" />
                      {qrFormatLabel(account.qr_image_url) ? (
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">{qrFormatLabel(account.qr_image_url)}</span>
                      ) : null}
                    </>
                  ) : (
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500">ไม่มีรูป QR</span>
                  )}
                  <span className={`rounded px-2 py-0.5 text-[11px] font-semibold ${platformWallet ? "bg-slate-200 text-slate-600" : account.is_qr_customer_visible ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>
                    {platformWallet
                      ? "🔒 กระเป๋าแพลตฟอร์ม"
                      : account.is_qr_customer_visible
                        ? `🟢 แสดงใน #qr${account.qr_label ? `: ${account.qr_label}` : ""}`
                        : "⚪ ซ่อนจาก #qr"}
                  </span>
                  {account.is_default_receiving ? (
                    <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">⭐ บัญชีหลัก</span>
                  ) : null}
                  {!account.is_active ? (
                    <span className="rounded bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-600">ปิดใช้งาน</span>
                  ) : null}
                  <span className="text-xs font-semibold text-blue-800">{open ? "▴ หุบเก็บ" : "▾ กางแก้ไข"}</span>
                </div>
              </button>
              {open ? (
                <form action={save} className="space-y-4 border-t border-slate-100 p-4">
                  <input type="hidden" name="id" value={account.id} />
                  <input type="hidden" name="include_qr_settings" value="true" />
                  <BankAccountFields
                    account={account}
                    workspace={account.workspace_key}
                    entities={entities}
                    fnbBranches={fnbBranches}
                  />
                  <QrSettingsFields account={account} platformWallet={platformWallet} />
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" disabled={pending} className="bg-blue-800 text-white hover:bg-blue-900">
                      💾 บันทึกข้อมูลบัญชีและตั้งค่า #qr
                    </Button>
                    <Button type="button" variant="outline" onClick={() => toggleId(account.id)}>
                      ▴ หุบเก็บการ์ดนี้
                    </Button>
                  </div>
                </form>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function BankAccountFields({
  account,
  workspace,
  onWorkspaceChange,
  entities,
  fnbBranches,
}: {
  account?: HoldingBankAccountRow;
  workspace: string;
  onWorkspaceChange?: (value: string) => void;
  entities: LegalEntityRow[];
  fnbBranches: { branch_code: string; branch_name: string }[];
}) {
  const [currentWorkspace, setCurrentWorkspace] = useState(account?.workspace_key ?? workspace);
  const activeWorkspace = onWorkspaceChange ? workspace : currentWorkspace;
  return (
    <div className="space-y-3">
      <p className="text-xs font-bold text-slate-800">ส่วนที่ 1: ข้อมูลสมุดบัญชีธนาคาร</p>
      <div className="grid gap-3 md:grid-cols-3">
        <FieldLabel label="สายธุรกิจ (Workspace)">
          <select
            name="workspace_key"
            value={activeWorkspace}
            onChange={(event) => {
              setCurrentWorkspace(event.target.value);
              onWorkspaceChange?.(event.target.value);
            }}
            className="h-10 w-full rounded border border-slate-200 px-3 text-sm"
          >
            {WORKSPACES.map((key) => (
              <option key={key} value={key}>{WORKSPACE_THEMES[key].label}</option>
            ))}
          </select>
        </FieldLabel>
        <FieldLabel label="นิติบุคคลเจ้าของบัญชี (Legal Entity)">
          <select name="legal_entity_id" defaultValue={account?.legal_entity_id ?? ""} className="h-10 w-full rounded border border-slate-200 px-3 text-sm">
            <option value="">ไม่ระบุนิติบุคคล</option>
            {entities.map((entity) => (
              <option key={entity.id} value={entity.id}>{entity.entity_name_th}</option>
            ))}
          </select>
        </FieldLabel>
        {activeWorkspace === "fnb" ? (
          <FnbOwnerFields
            branches={fnbBranches}
            branchCode={account?.branch_code ?? ""}
            businessUnit={account?.business_unit_code ?? ""}
          />
        ) : (
          <>
            <FieldLabel label="รหัสหน่วยธุรกิจ (Business Unit)">
              <input name="business_unit_code" defaultValue={account?.business_unit_code ?? ""} className="h-10 w-full rounded border border-slate-200 px-3 text-sm" />
            </FieldLabel>
            <FieldLabel label="รหัสสาขา (Branch Code)">
              <input name="branch_code" defaultValue={account?.branch_code ?? ""} className="h-10 w-full rounded border border-slate-200 px-3 text-sm" />
            </FieldLabel>
          </>
        )}
        <FieldLabel label="ชื่อธนาคาร *">
          <input name="bank_name" required defaultValue={account?.bank_name ?? ""} placeholder="เช่น ธนาคารกสิกรไทย, ธนาคารกรุงไทย" className="h-10 w-full rounded border border-slate-200 px-3 text-sm" />
        </FieldLabel>
        <FieldLabel label="รหัสย่อธนาคาร (Bank Code)">
          <input name="bank_code" defaultValue={account?.bank_code ?? ""} placeholder="เช่น KBANK, KTB, SCB, UOB" className="h-10 w-full rounded border border-slate-200 px-3 text-sm" />
        </FieldLabel>
        <FieldLabel label="สาขาธนาคารที่เปิดบัญชี">
          <input name="branch_name" defaultValue={account?.branch_name ?? ""} placeholder="เช่น สาขาหาดใหญ่ — เว้นว่างได้" className="h-10 w-full rounded border border-slate-200 px-3 text-sm" />
        </FieldLabel>
        <FieldLabel label="เลขที่บัญชีธนาคาร *" hint="แนะนำใส่เฉพาะตัวเลขและขีด เช่น 243-8-25558-6 เพื่อให้ลูกค้าคัดลอกไปวางแอปธนาคารได้สะดวก">
          <input name="account_no" required defaultValue={account?.account_no ?? ""} className="h-10 w-full rounded border border-slate-200 px-3 text-sm" />
        </FieldLabel>
        <FieldLabel label="ชื่อบัญชีธนาคาร *">
          <input name="account_name" required defaultValue={account?.account_name ?? ""} placeholder="เช่น บจก. จัสมิน พลัส จำกัด" className="h-10 w-full rounded border border-slate-200 px-3 text-sm" />
        </FieldLabel>
        <FieldLabel label="หมายเลขพร้อมเพย์ (PromptPay ID)">
          <input name="promptpay_id" defaultValue={account?.promptpay_id ?? ""} placeholder="เบอร์โทรหรือเลขผู้เสียภาษี 13 หลัก ถ้ามี" className="h-10 w-full rounded border border-slate-200 px-3 text-sm" />
        </FieldLabel>
        <FieldLabel label="ลำดับการแสดงผล (เลขน้อยขึ้นก่อน)">
          <input name="sort_order" type="number" defaultValue={account?.sort_order ?? 10} className="h-10 w-full rounded border border-slate-200 px-3 text-sm" />
        </FieldLabel>
        <FieldLabel label="สถานะบัญชี">
          <select name="is_active" defaultValue={account?.is_active === false ? "false" : "true"} className="h-10 w-full rounded border border-slate-200 px-3 text-sm">
            <option value="true">ใช้งานปกติ</option>
            <option value="false">ปิดใช้งาน</option>
          </select>
        </FieldLabel>
        <FieldLabel label="ตั้งเป็นบัญชีรับเงินหลัก">
          <span className="flex h-10 items-center gap-2 text-sm">
            <input type="checkbox" name="is_default_receiving" value="true" defaultChecked={account?.is_default_receiving} />
            ใช้เป็นบัญชีเริ่มต้นเมื่อเรียก #qr ในช่องธุรกิจ/สาขานี้
          </span>
        </FieldLabel>
      </div>
    </div>
  );
}

function QrSettingsFields({
  account,
  platformWallet = false,
}: {
  account?: HoldingBankAccountRow;
  platformWallet?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [uploading, setUploading] = useState(false);
  const [qrLabel, setQrLabel] = useState(account?.qr_label ?? "");
  const [paymentInstruction, setPaymentInstruction] = useState(account?.payment_instruction ?? "");
  const [customerVisible, setCustomerVisible] = useState(account ? account.is_qr_customer_visible : true);

  useEffect(() => {
    setQrLabel(account?.qr_label ?? "");
    setPaymentInstruction(account?.payment_instruction ?? "");
    setCustomerVisible(account ? account.is_qr_customer_visible : true);
  }, [account?.id]);

  async function upload(file: File) {
    if (!account) {
      toast.error("บันทึกบัญชีก่อน แล้วจึงอัปโหลดรูป QR");
      return;
    }
    setUploading(true);
    try {
      const image = await convertToLineSafeJpegFile(file, account.branch_code || account.qr_label || account.id);
      const formData = new FormData();
      formData.set("bank_account_id", account.id);
      formData.set("workspace_key", account.workspace_key);
      formData.set("qr_label", qrLabel);
      formData.set("payment_instruction", paymentInstruction);
      formData.set("is_qr_customer_visible", customerVisible ? "true" : "false");
      formData.set("file", image);
      startTransition(async () => {
        const result = await uploadHoldingBankQrAction(formData);
        setUploading(false);
        if (result.error) toast.error(result.error);
        else {
          toast.success("อัปโหลด QR แล้ว");
          router.refresh();
        }
      });
    } catch (error) {
      setUploading(false);
      toast.error(error instanceof Error ? error.message : "แปลงรูป QR เป็น JPEG ไม่สำเร็จ");
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-sky-200 bg-sky-50/60 p-3">
      <p className="text-xs font-bold text-slate-800">ส่วนที่ 2: ตั้งค่าคำสั่ง LINE OA (#qr / #เลขบัญชี) และรูปป้าย QR รับเงิน</p>
      {platformWallet ? null : (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="is_qr_customer_visible"
            value="true"
            checked={customerVisible}
            onChange={(event) => setCustomerVisible(event.target.checked)}
          />
          อนุญาตให้บอทส่งบัญชีนี้เมื่อพิมพ์คำสั่ง #qr หรือ #เลขบัญชี
        </label>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <FieldLabel label="คำค้น / ชื่อเรียกสั้นใน LINE (#qr <คำค้น>)">
          <input name="qr_label" value={qrLabel} onChange={(event) => setQrLabel(event.target.value)} placeholder="เช่น CT-BNP, LC-HDY, บริษัท, UOB" className="h-10 w-full rounded border border-slate-200 px-3 text-sm" />
        </FieldLabel>
        <FieldLabel label="ข้อความหมายเหตุใต้เลขบัญชีเวลาบอทตอบ LINE">
          <input name="payment_instruction" value={paymentInstruction} onChange={(event) => setPaymentInstruction(event.target.value)} placeholder="เช่น บัญชีรับ-จ่ายประจำสาขา ชาทรตะโหมด สาขาบ้านพรุ" className="h-10 w-full rounded border border-slate-200 px-3 text-sm" />
        </FieldLabel>
      </div>
      <FieldLabel label="รูปป้าย QR Code รับเงิน (อัปโหลดหรือลากไฟล์รูปมาวาง)">
        <div
          className="space-y-2"
          onDragOver={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onDrop={(event) => {
            event.preventDefault();
            event.stopPropagation();
            const file = event.dataTransfer.files?.[0];
            if (file) void upload(file);
          }}
        >
          {account?.qr_image_url ? (
            <div className="flex items-center gap-2">
              <a href={account.qr_image_url} target="_blank" rel="noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={account.qr_image_url} alt="QR" className="h-24 w-24 rounded border bg-white object-contain" />
              </a>
              {qrFormatLabel(account.qr_image_url) ? (
                <span className="rounded bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700">{qrFormatLabel(account.qr_image_url)}</span>
              ) : null}
            </div>
          ) : (
            <p className="text-xs text-slate-500">ยังไม่มีรูป QR</p>
          )}
          <input
            type="file"
            accept="image/*"
            className="block text-xs"
            disabled={!account || pending || uploading}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void upload(file);
            }}
          />
          {uploading || pending ? <p className="text-xs text-slate-500">กำลังอัปโหลดรูป QR...</p> : null}
        </div>
      </FieldLabel>
    </div>
  );
}

function FnbOwnerFields({
  branches,
  branchCode,
  businessUnit,
}: {
  branches: { branch_code: string; branch_name: string }[];
  branchCode: string;
  businessUnit: string;
}) {
  const [code, setCode] = useState(branchCode);
  const unit = code.startsWith("CT-") ? "BU_CHATORN" : code.startsWith("LC-") ? "BU_LUCKY_CUP" : businessUnit;
  return (
    <FieldLabel label="สาขาร้านเจ้าของบัญชี (ผูกคำสั่ง #qr สาขา)">
      <select name="branch_code" value={code} onChange={(event) => setCode(event.target.value)} className="h-10 w-full rounded border border-slate-200 px-3 text-sm">
        <option value="">เลือกสาขาเจ้าของบัญชี</option>
        {branches.map((branch) => (
          <option key={branch.branch_code} value={branch.branch_code}>{branch.branch_code} · {branch.branch_name}</option>
        ))}
      </select>
      <input type="hidden" name="business_unit_code" value={unit} />
    </FieldLabel>
  );
}
