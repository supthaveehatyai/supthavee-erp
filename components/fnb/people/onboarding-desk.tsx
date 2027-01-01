"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  approveFnbOnboardingAction,
  checkFnbIdentityAction,
  getFnbOaOnboardingStatusAction,
  listFnbOaKnownUsersAction,
  listFnbOnboardingQueueAction,
  rehireFnbEmployeeAction,
  previewStaffUsernameAction,
  scanFnbBankBookAction,
  scanFnbIdCardAction,
  sendOnboardingLinkViaLineOaAction,
} from "@/app/actions/fnb/employee-onboarding-actions";
import { openFnbEmployeeKycPreviewAction, rescanStoredFnbEmployeeIdCardAction, saveFnbEmployeeAction } from "@/lib/actions/fnb-people";
import { KycDocumentViewerModal } from "@/components/shared/kyc/kyc-document-viewer-modal";
import { blockWindowFileDrop } from "@/lib/fnb/client-webp";
import { compressToWebpBlob } from "@/lib/fnb/webp-upload";
import { sanitizeStaffUsername, staffUsernameBase, stripEnglishHonorific, thaiNationalIdChecksumOk } from "@/lib/fnb/thai-national-id";
import type { FnbEmployeeCard, FnbPeoplePayload } from "@/types/iam";
import type { FnbIdentityCheck, FnbOaChannelStatus, FnbOaKnownUser, FnbOnboardingLinkCard, FnbOnboardingMode, FnbOnboardingQueueItem } from "@/types/fnb-onboarding";
import type { HrKycVaultPreview } from "@/types/iam-kyc";
import { FNB_REHIRE_LABEL } from "@/types/fnb-onboarding";

function stopDrag(event: React.DragEvent) {
  event.preventDefault();
  event.stopPropagation();
}

async function uploadVault(blob: Blob, kind: "idcard" | "bankbook", brand: string) {
  const body = new FormData();
  body.set("file", new File([blob], `${kind}.jpg`, { type: "image/jpeg" }));
  body.set("kind", kind);
  body.set("brand", brand);
  const response = await fetch("/api/fnb/onboarding-file", { method: "POST", body });
  const json = await response.json() as { ok?: boolean; storagePath?: string; error?: string };
  if (!json.ok || !json.storagePath) throw new Error(json.error || "อัปโหลดไม่สำเร็จ");
  return json.storagePath;
}

export function VaultOverlay({ preview, onClose }: { preview: HrKycVaultPreview; onClose: () => void }) {
  return <KycDocumentViewerModal preview={preview} onClose={onClose} />;
}

export function OnboardingQueue({ brand }: { brand: string }) {
  const router = useRouter();
  const [rows, setRows] = useState<FnbOnboardingQueueItem[]>([]);
  const [rate, setRate] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");

  useEffect(() => {
    void listFnbOnboardingQueueAction(brand).then((result) => setRows(result.data));
  }, [brand]);

  if (rows.length === 0) return null;
  return (
    <section className="space-y-2 rounded-2xl border border-amber-200 bg-amber-50 p-4">
      <h2 className="font-semibold">📥 คิวตรวจอนุมัติข้อมูลจากลิงก์พนักงาน (Pending Review)</h2>
      {rows.map((row) => {
        const name = String(row.payload.full_name_th || row.payload.bank_account_name || row.claim_code);
        const branchCode = String(row.default_branch_code || row.payload.primary_branch_code || "");
        return (
          <div key={row.id} className="flex flex-wrap items-end gap-2 rounded-xl bg-white p-3 text-sm">
            <div className="min-w-48 flex-1">
              <p className="font-medium">{name}</p>
              <p className="text-xs text-slate-500">{row.link_mode} · {row.claim_code} · {row.payload.phone ? String(row.payload.phone) : "ไม่มีเบอร์"}{branchCode ? ` · สาขา ${branchCode}` : ""}</p>
            </div>
            <label className="text-xs">เรตค่าจ้าง
              <input className="mt-1 block w-28 rounded border px-2 py-1" value={rate[row.id] ?? ""} onChange={(event) => setRate((current) => ({ ...current, [row.id]: event.target.value }))} />
            </label>
            <button
              type="button"
              disabled={busy === row.id}
              className="rounded-lg bg-[var(--fnb-brand)] px-3 py-2 text-xs font-semibold text-white disabled:opacity-60"
              onClick={async () => {
                setBusy(row.id);
                const saved = await approveFnbOnboardingAction({ brand, linkId: row.id, basePayRate: Number(rate[row.id] || 0), acceptUsernameSuffix: false });
                setBusy("");
                if (!saved.ok && "needsUsernameConfirm" in saved && saved.needsUsernameConfirm) {
                  const accepted = window.confirm(`ชื่อผู้ใช้ชนกัน ใช้ ${saved.suggestedUsername} แทนหรือไม่`);
                  if (!accepted) return;
                  const retry = await approveFnbOnboardingAction({ brand, linkId: row.id, basePayRate: Number(rate[row.id] || 0), acceptUsernameSuffix: true });
                  if (!retry.ok) toast.error(retry.error);
                  else { toast.success("อนุมัติบันทึกเข้าระบบแล้ว"); router.refresh(); }
                  return;
                }
                if (!saved.ok) toast.error(saved.error);
                else { toast.success("อนุมัติบันทึกเข้าระบบแล้ว"); router.refresh(); }
              }}
            >{busy === row.id ? "กำลังบันทึก..." : "อนุมัติบันทึกเข้าระบบ"}</button>
          </div>
        );
      })}
    </section>
  );
}

export function LinkDialog({
  brand,
  mode,
  employee,
  branches,
  defaultBranch,
  onClose,
}: {
  brand: string;
  mode: FnbOnboardingMode;
  employee: FnbEmployeeCard | null;
  branches: { code: string; name: string }[];
  defaultBranch: string;
  onClose: () => void;
}) {
  const [users, setUsers] = useState<FnbOaKnownUser[]>([]);
  const [status, setStatus] = useState<FnbOaChannelStatus | null>(null);
  const [picked, setPicked] = useState(employee?.lineUserId || "");
  const [selectedBranch, setSelectedBranch] = useState(defaultBranch || branches[0]?.code || "");
  const [busy, setBusy] = useState(false);
  const [card, setCard] = useState<FnbOnboardingLinkCard | null>(null);
  const [showOaQr, setShowOaQr] = useState(false);

  function reloadNames() {
    void listFnbOaKnownUsersAction(brand).then((result) => setUsers(result.data));
    void getFnbOaOnboardingStatusAction(brand).then((result) => setStatus(result.data));
  }

  useEffect(() => { reloadNames(); }, [brand]);

  async function send(lineUserId: string, lineDisplayName: string) {
    setBusy(true);
    const saved = await sendOnboardingLinkViaLineOaAction({
      brand,
      mode,
      origin: window.location.origin,
      targetEmployeeId: employee?.id || null,
      branchCode: mode === "NEW_HIRE" ? selectedBranch : (employee?.primaryBranchCode || selectedBranch),
      lineUserId: lineUserId || null,
      lineDisplayName: lineDisplayName || null,
    });
    setBusy(false);
    if (!saved.ok) {
      toast.error(saved.error);
      return;
    }
    if (saved.warning) toast.warning(saved.warning);
    else if (lineUserId) toast.success("ยิงลิงก์เข้า LINE OA แล้ว");
    else toast.success("สร้าง QR และลิงก์กรอกประวัติแล้ว");
    setShowOaQr(false);
    setCard(saved.link);
  }

  async function copyFormLink(url: string) {
    const message = `กรุณากรอกประวัติพนักงาน\n${url}`;
    try {
      await navigator.clipboard.writeText(message);
      toast.success("คัดลอกลิงก์พร้อมข้อความแล้ว");
    } catch {
      toast.error("คัดลอกไม่สำเร็จ");
    }
  }

  const known = users.find((user) => user.line_user_id === picked);
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-2xl bg-white p-4" onClick={(event) => event.stopPropagation()}>
        <h2 className="text-lg font-semibold">📲 ส่งลิงก์ให้พนักงานกรอกเองผ่าน LINE OA</h2>
        <p className="text-sm text-slate-500">{mode === "NEW_HIRE" ? "พนักงานใหม่" : mode === "UPLOAD_BANK_LATER" ? "ส่งสมุดบัญชีตามหลัง" : "อัปเดตข้อมูล"} {employee ? `· ${employee.nickname}` : ""}</p>
        {mode === "NEW_HIRE" ? (
          <label className="block text-sm">สาขาต้นสังกัด
            <select className="mt-1 w-full rounded-lg border px-3 py-2" value={selectedBranch} onChange={(event) => setSelectedBranch(event.target.value)}>
              {branches.map((item) => <option key={item.code} value={item.code}>{item.code} {item.name}</option>)}
            </select>
          </label>
        ) : null}
        {status && !status.has_access_token ? (
          <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">บอท LINE OA ของแบรนด์นี้ยังไม่ได้ผูก Channel Access Token ในหน้า /holding/line-access จึงยังดึงชื่อคนทักอัตโนมัติไม่ได้ แต่สามารถกดสร้าง QR สแกนเปิดฟอร์มโดยตรง หรือคัดลอกลิงก์ส่งใน LINE ได้ทันที</p>
        ) : null}
        {employee?.lineUserId ? (
          <button type="button" disabled={busy} className="w-full rounded-xl bg-[var(--fnb-brand)] px-3 py-2 text-sm font-semibold text-white disabled:opacity-60" onClick={() => void send(employee.lineUserId, employee.lineDisplayName)}>
            {busy ? "กำลังส่ง..." : "📲 ยิงเข้าแชทพนักงานผ่าน LINE OA ทันที"}
          </button>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm">เลือกชื่อจาก LINE OA</p>
              <button type="button" className="rounded-lg border px-2 py-1 text-xs" onClick={reloadNames}>🔄 รีเฟรชรายชื่อ</button>
            </div>
            <select className="w-full rounded-lg border px-3 py-2 text-sm" value={picked} onChange={(event) => setPicked(event.target.value)}>
              <option value="">เลือกชื่อจาก LINE OA</option>
              {users.map((user) => <option key={user.line_user_id} value={user.line_user_id}>{user.display_name}{user.source_label ? ` · ${user.source_label}` : ""}</option>)}
            </select>
            <button type="button" disabled={busy || !picked} className="w-full rounded-xl bg-[var(--fnb-brand)] px-3 py-2 text-sm font-semibold text-white disabled:opacity-60" onClick={() => void send(picked, known?.display_name || "")}>
              {busy ? "กำลังส่ง..." : "📲 ส่งลิงก์ผ่าน LINE OA ทันที"}
            </button>
          </>
        )}
        <button type="button" disabled={busy} className="w-full rounded-xl border px-3 py-2 text-sm font-semibold" onClick={() => void send("", "")}>🔗 สร้าง QR & ลิงก์กรอกประวัติโดยตรง (สแกนเปิดฟอร์มทันที)</button>
        {card ? (
          <div className="space-y-3 rounded-xl border p-3 text-sm">
            <div className="text-center">
              <p className="font-semibold">QR สแกนเปิดฟอร์มทันที</p>
              {card.form_qr_data_url ? <img src={card.form_qr_data_url} alt="QR กรอกประวัติ" className="mx-auto mt-2 h-52 w-52" /> : null}
              <p className="mt-2 break-all text-xs text-slate-600">{card.form_url}</p>
              <div className="mt-2 flex flex-wrap justify-center gap-2">
                <button type="button" className="rounded-lg border px-3 py-2 text-xs" onClick={() => void copyFormLink(card.form_url)}>[ 📋 คัดลอกลิงก์พร้อมข้อความส่งใน LINE ]</button>
                <a className="rounded-lg border px-3 py-2 text-xs" href={card.form_url} target="_blank" rel="noreferrer">[ ↗ เปิดดูหน้าฟอร์ม ]</a>
              </div>
            </div>
            {card.oa_basic_id ? (
              <div className="border-t pt-3 text-center">
                <button type="button" className="rounded-lg border px-3 py-2 text-xs" onClick={() => setShowOaQr((current) => !current)}>{showOaQr ? "ซ่อน QR ทักแชตบอท" : `QR ทักแชตบอท #ลงทะเบียน ${card.claim_code}`}</button>
                {showOaQr ? (
                  <div className="mt-2">
                    {card.qr_data_url ? <img src={card.qr_data_url} alt="QR ทักแชตบอท" className="mx-auto h-52 w-52" /> : <p className="break-all text-xs">{card.deep_link}</p>}
                    {!card.oa_bot_ready ? <p className="mt-2 text-xs text-amber-800">บอทจะตอบกลับอัตโนมัติได้เมื่อผูก Token ใน /holding/line-access แล้วเท่านั้น</p> : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        <button type="button" className="text-sm text-slate-500" onClick={onClose}>ปิด</button>
      </div>
    </div>
  );
}

function branchesOf(payload: FnbPeoplePayload, target: "LUCKY_CUP" | "CHATORN") {
  return payload.branches.filter((item) => item.brand === target);
}

function pickDefaultBranch(payload: FnbPeoplePayload, targetBrand: "LUCKY_CUP" | "CHATORN", preferredScope?: string) {
  const list = branchesOf(payload, targetBrand);
  if (preferredScope && preferredScope !== "ALL" && list.some((item) => item.code === preferredScope)) return preferredScope;
  return list[0]?.code ?? "";
}

function roleForBrand(payload: FnbPeoplePayload, target: "LUCKY_CUP" | "CHATORN", current?: string) {
  const matches = (roleCode: string) => payload.roles.some((role) => role.isActive && role.roleCode === roleCode && (!role.brandCode || role.brandCode === target));
  if (current && matches(current)) return current;
  return payload.roles.find((role) => role.isActive && (!role.brandCode || role.brandCode === target))?.roleCode || "FNB_STORE_STAFF";
}

export function EmployeeEditor({ payload, editing, onClose, activeBrand, scopeBranch }: { payload: FnbPeoplePayload; editing: FnbEmployeeCard | null; onClose: () => void; activeBrand: "LUCKY_CUP" | "CHATORN"; scopeBranch?: string }) {
  const router = useRouter();
  const startingBrand: "LUCKY_CUP" | "CHATORN" = editing?.brandCode === "CHATORN" ? "CHATORN" : editing?.brandCode === "LUCKY_CUP" ? "LUCKY_CUP" : activeBrand;
  const startingPrimary = editing && branchesOf(payload, startingBrand).some((item) => item.code === editing.primaryBranchCode)
    ? editing.primaryBranchCode
    : pickDefaultBranch(payload, startingBrand, scopeBranch);
  const [brand, setBrand] = useState<"LUCKY_CUP" | "CHATORN">(startingBrand);
  const [primaryBranch, setPrimaryBranch] = useState(startingPrimary);
  const [allowedBranches, setAllowedBranches] = useState<string[]>(() => {
    const codes = new Set(branchesOf(payload, startingBrand).map((item) => item.code));
    const kept = (editing?.allowedBranchCodes ?? []).filter((code) => codes.has(code));
    const base = editing && kept.length > 0 ? kept : startingPrimary ? [startingPrimary] : [];
    return startingPrimary && !base.includes(startingPrimary) ? [startingPrimary, ...base] : base;
  });
  const [systemRole, setSystemRole] = useState(editing?.systemRole || roleForBrand(payload, startingBrand));
  const [execBrands, setExecBrands] = useState<Array<"LUCKY_CUP" | "CHATORN">>(() => {
    const base = editing?.execAllowedBrands?.length ? editing.execAllowedBrands : [startingBrand];
    return base.includes(startingBrand) ? base : [startingBrand, ...base];
  });
  const [pending, setPending] = useState(false);
  const [scanning, setScanning] = useState("");
  const [identity, setIdentity] = useState<FnbIdentityCheck | null>(null);
  const [checksum, setChecksum] = useState(true);
  const [bankWarn, setBankWarn] = useState("");
  const [deferBank, setDeferBank] = useState(editing?.bankBookPending ?? false);
  const [idPath, setIdPath] = useState("");
  const [bankPath, setBankPath] = useState("");
  const [lifetimeCard, setLifetimeCard] = useState(editing?.isLifetimeIdCard === true);
  const [kycPreview, setKycPreview] = useState<HrKycVaultPreview | null>(null);
  const [suffix, setSuffix] = useState("");
  const [manualUsername, setManualUsername] = useState(Boolean(editing?.username));
  const [editingUsername, setEditingUsername] = useState(false);
  const [usernameHint, setUsernameHint] = useState("");
  const [form, setForm] = useState({
    full_name_th: editing?.fullNameTh ?? "",
    nickname: editing?.nickname ?? "",
    first_name_en: editing?.firstNameEn ?? "",
    last_name_en: editing?.lastNameEn ?? "",
    username: editing?.username ?? "",
    national_id: editing?.nationalId ?? "",
    title_th: editing?.titleTh ?? "",
    birth_date: editing?.birthDate ?? "",
    id_card_expiry_date: editing?.idCardExpiryDate ?? "",
    registered_address: editing?.registeredAddress ?? "",
    phone: editing?.phone ?? "",
    email: editing?.email ?? "",
    emergency_contact_name: editing?.emergencyContactName ?? "",
    emergency_contact_phone: editing?.emergencyContactPhone ?? "",
    emergency_contact_relation: editing?.emergencyContactRelation ?? "",
    bank_code: "",
    bank_name: editing?.bankName ?? "",
    bank_account_no: editing?.bankAccountNo ?? "",
    bank_account_name: editing?.bankAccountName ?? "",
  });

  const autoUsername = staffUsernameBase(form.first_name_en, form.last_name_en);
  const effectiveUsername = manualUsername ? (sanitizeStaffUsername(form.username) || autoUsername) : autoUsername;

  useEffect(() => blockWindowFileDrop(), []);

  useEffect(() => {
    const candidate = suffix || effectiveUsername;
    if (!candidate) {
      setUsernameHint("");
      return;
    }
    if (editing?.username && sanitizeStaffUsername(editing.username) === candidate) {
      setUsernameHint("");
      return;
    }
    const timer = window.setTimeout(() => {
      void previewStaffUsernameAction(form.first_name_en, form.last_name_en, editing?.id ?? null, manualUsername ? effectiveUsername : null, editing?.userId ?? null)
        .then((result) => {
          setUsernameHint(result.collision && result.suggested && result.suggested !== result.username ? `ซ้ำในระบบ — แนะนำ ${result.suggested}` : "");
        })
        .catch(() => setUsernameHint(""));
    }, 350);
    return () => window.clearTimeout(timer);
  }, [effectiveUsername, manualUsername, form.first_name_en, form.last_name_en, editing?.id, editing?.username, editing?.userId, suffix]);

  useEffect(() => {
    if (editing) return;
    setBrand(activeBrand);
    const nextPrimary = pickDefaultBranch(payload, activeBrand, scopeBranch);
    setPrimaryBranch(nextPrimary);
    setAllowedBranches(nextPrimary ? [nextPrimary] : []);
    setSystemRole((current) => roleForBrand(payload, activeBrand, current));
    if (!form.national_id && !form.full_name_th) return;
    void checkFnbIdentityAction({ brand: activeBrand, nationalId: form.national_id, fullNameTh: form.full_name_th }).then((result) => setIdentity(result.data));
  }, [activeBrand]);

  function onBrandChange(next: "LUCKY_CUP" | "CHATORN") {
    setBrand(next);
    const nextPrimary = pickDefaultBranch(payload, next, scopeBranch);
    setPrimaryBranch(nextPrimary);
    setAllowedBranches(nextPrimary ? [nextPrimary] : []);
    setSystemRole((current) => roleForBrand(payload, next, current));
    setExecBrands((current) => current.includes(next) ? current : [next, ...current]);
    if (!form.national_id && !form.full_name_th) return;
    void checkFnbIdentityAction({ brand: next, nationalId: form.national_id, fullNameTh: form.full_name_th, excludeEmployeeId: editing?.id }).then((result) => setIdentity(result.data));
  }

  function onPrimaryBranchChange(nextCode: string) {
    setAllowedBranches((current) => {
      if (!editing && current.length <= 1) return nextCode ? [nextCode] : [];
      const next = current.filter((code) => code !== nextCode);
      if (nextCode) next.push(nextCode);
      return next;
    });
    setPrimaryBranch(nextCode);
  }

  function setField(key: keyof typeof form, value: string) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function inspect(nationalId = form.national_id, fullName = form.full_name_th) {
    if (nationalId.replace(/\D/g, "").length === 13) setChecksum(thaiNationalIdChecksumOk(nationalId));
    const result = await checkFnbIdentityAction({ brand, nationalId, fullNameTh: fullName, excludeEmployeeId: editing?.id });
    setIdentity(result.data);
  }

  async function scan(kind: "idcard" | "bankbook", file: File) {
    setScanning(kind);
    try {
      const blob = await compressToWebpBlob(file);
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("อ่านรูปไม่สำเร็จ"));
        reader.readAsDataURL(blob);
      });
      const image = { blob, base64 };
      const path = await uploadVault(image.blob, kind, brand);
      if (kind === "idcard") {
        setIdPath(path);
        const read = await scanFnbIdCardAction(image.base64);
        if (!read.data) throw new Error(read.error || "สแกนบัตรไม่สำเร็จ");
        const next = {
          ...form,
          national_id: read.data.national_id || form.national_id,
          title_th: read.data.title_th,
          full_name_th: `${read.data.first_name_th} ${read.data.last_name_th}`.trim() || form.full_name_th,
          first_name_en: stripEnglishHonorific(read.data.first_name_en || form.first_name_en),
          last_name_en: stripEnglishHonorific(read.data.last_name_en || form.last_name_en),
          username: staffUsernameBase(stripEnglishHonorific(read.data.first_name_en || form.first_name_en), stripEnglishHonorific(read.data.last_name_en || form.last_name_en)) || form.username,
          birth_date: read.data.birth_date,
          id_card_expiry_date: read.data.id_card_expiry_date,
          registered_address: read.data.registered_address || form.registered_address,
        };
        setLifetimeCard(read.data.is_lifetime_id_card);
        setForm(next);
        setSuffix("");
        if (!editing) setManualUsername(false);
        setChecksum(read.data.checksum_ok);
        await inspect(next.national_id, next.full_name_th);
      } else {
        setBankPath(path);
        const read = await scanFnbBankBookAction(image.base64, form.full_name_th);
        if (!read.data) throw new Error(read.error || "สแกนสมุดบัญชีไม่สำเร็จ");
        setForm((current) => ({
          ...current,
          bank_code: read.data?.bank_code || current.bank_code,
          bank_name: read.data?.bank_name || current.bank_name,
          bank_account_no: read.data?.account_no || current.bank_account_no,
          bank_account_name: read.data?.bank_account_name || current.bank_account_name,
        }));
        setBankWarn(read.data.warning || "");
        setDeferBank(false);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "สแกนไม่สำเร็จ");
    } finally {
      setScanning("");
    }
  }

  async function submit(acceptSuffix: boolean) {
    setPending(true);
    const body = new FormData();
    Object.entries(form).forEach(([key, value]) => body.set(key, value));
    body.set("id", editing?.id ?? "");
    body.set("user_id", editing?.userId ?? "");
    body.set("first_name_en", stripEnglishHonorific(form.first_name_en));
    body.set("last_name_en", stripEnglishHonorific(form.last_name_en));
    if (manualUsername && effectiveUsername) {
      body.set("custom_username", effectiveUsername);
      body.set("keep_username", "");
    } else if (editing?.username && manualUsername) {
      body.set("keep_username", editing.username);
    } else {
      body.set("keep_username", "");
    }
    body.set("brand_code", brand);
    body.set("primary_branch_code", primaryBranch);
    body.set("system_role", systemRole);
    if (systemRole === "FNB_EXECUTIVE") {
      for (const item of Array.from(new Set([brand, ...execBrands]))) body.append("exec_allowed_brands", item);
    }
    for (const code of allowedBranches) body.append("allowed_branch_codes", code);
    if (primaryBranch && !allowedBranches.includes(primaryBranch)) body.append("allowed_branch_codes", primaryBranch);
    body.set("id_card_vault_path", idPath);
    body.set("bank_book_vault_path", bankPath);
    body.set("is_bank_book_pending", deferBank ? "true" : "false");
    body.set("bank_name_match_status", bankWarn ? "MISMATCH" : "MATCHED");
    if (acceptSuffix) {
      body.set("accept_username_suffix", "true");
      body.set("suggested_username", suffix);
    }
    const formNode = document.getElementById("fnb-employee-form");
    if (formNode instanceof HTMLFormElement) {
      const extra = new FormData(formNode);
      ["employment_type", "hire_date", "base_pay_rate", "diligence_allowance", "position_allowance", "compensation_tier", "is_sso_enrolled", "open_login", "is_lifetime_id_card"].forEach((key) => {
        const value = extra.get(key);
        if (value) body.set(key, String(value));
      });
    }
    const saved = await saveFnbEmployeeAction(body);
    setPending(false);
    if (!saved.success && saved.needsUsernameConfirm && saved.suggestedUsername) {
      setSuffix(saved.suggestedUsername);
      return;
    }
    if (!saved.success) toast.error(saved.error ?? "บันทึกไม่สำเร็จ");
    else {
      toast.success("บันทึกพนักงานแล้ว");
      onClose();
      router.refresh();
    }
  }

  const branches = branchesOf(payload, brand);
  const activeRoles = payload.roles.filter((role) => role.isActive && (!role.brandCode || role.brandCode === brand));
  return (
    <form id="fnb-employee-form" className="grid gap-3 rounded-2xl border bg-white p-4 md:grid-cols-2" onSubmit={(event) => { event.preventDefault(); void submit(false); }}>
      <div className="grid gap-3 md:col-span-2 md:grid-cols-2">
        <label className="rounded-xl border border-dashed p-3 text-sm" onDragOver={stopDrag} onDrop={(event) => { stopDrag(event); const file = event.dataTransfer.files[0]; if (file) void scan("idcard", file); }}>
          🪪 สแกนบัตรประชาชน
          {(editing?.hasIdCard || idPath) ? (
            <span className="mt-2 block rounded-lg bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-800">✅ มีรูปบัตรประชาชนเก็บในคลังนิรภัยแล้ว</span>
          ) : (
            <span className="mt-2 block text-xs text-slate-500">⚪ ยังไม่มีรูปบัตรประชาชนในระบบ</span>
          )}
          <input type="file" accept="image/*" className="mt-2 block text-xs" onChange={(event) => { const file = event.target.files?.[0]; if (file) void scan("idcard", file); }} />
          {scanning === "idcard" ? <span className="text-xs text-slate-500">กำลังสแกน...</span> : null}
          {(editing?.hasIdCard || idPath) && editing?.id ? (
            <span className="mt-2 flex flex-wrap gap-2">
              <button type="button" className="text-xs text-blue-700" onClick={async () => {
                const opened = await openFnbEmployeeKycPreviewAction(editing.id, "idcard");
                if (!opened.success || !opened.preview) toast.error(opened.error ?? "เปิดรูปบัตรไม่สำเร็จ");
                else setKycPreview(opened.preview);
              }}>👁️ ดูรูปบัตร</button>
              <button type="button" className="text-xs text-amber-800" onClick={async () => {
                setScanning("idcard");
                try {
                  const rescanned = await rescanStoredFnbEmployeeIdCardAction(editing.id);
                  if (!rescanned.success || !rescanned.ocr) throw new Error(rescanned.error || "อ่านค่าจากรูปบัตรเดิมไม่สำเร็จ");
                  const next = {
                    ...form,
                    national_id: rescanned.ocr.national_id || form.national_id,
                    title_th: rescanned.ocr.title_th || form.title_th,
                    full_name_th: rescanned.ocr.full_name_th || form.full_name_th,
                    first_name_en: stripEnglishHonorific(rescanned.ocr.first_name_en || form.first_name_en),
                    last_name_en: stripEnglishHonorific(rescanned.ocr.last_name_en || form.last_name_en),
                    birth_date: rescanned.ocr.birth_date || form.birth_date,
                    id_card_expiry_date: rescanned.ocr.id_card_expiry_date || form.id_card_expiry_date,
                    registered_address: rescanned.ocr.registered_address || form.registered_address,
                  };
                  setForm(next);
                  setLifetimeCard(rescanned.ocr.is_lifetime_id_card);
                  setChecksum(rescanned.ocr.checksum_ok);
                  await inspect(next.national_id, next.full_name_th);
                } catch (error) {
                  toast.error(error instanceof Error ? error.message : "อ่านค่าจากรูปบัตรเดิมไม่สำเร็จ");
                } finally {
                  setScanning("");
                }
              }}>✨ อ่านค่าจากรูปบัตรเดิมที่เก็บไว้</button>
            </span>
          ) : null}
        </label>
        <label className="rounded-xl border border-dashed p-3 text-sm" onDragOver={stopDrag} onDrop={(event) => { stopDrag(event); const file = event.dataTransfer.files[0]; if (file) void scan("bankbook", file); }}>
          🏦 สแกนสมุดบัญชี
          {(editing?.hasBankBook || bankPath) ? (
            <span className="mt-2 block rounded-lg bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-800">✅ มีรูปสมุดบัญชีเก็บในคลังนิรภัยแล้ว</span>
          ) : null}
          <input type="file" accept="image/*" className="mt-2 block text-xs" disabled={deferBank} onChange={(event) => { const file = event.target.files?.[0]; if (file) void scan("bankbook", file); }} />
          {(editing?.hasBankBook || bankPath) && editing?.id ? (
            <button type="button" className="mt-2 text-xs text-blue-700" onClick={async () => {
              const opened = await openFnbEmployeeKycPreviewAction(editing.id, "bankbook");
              if (!opened.success || !opened.preview) toast.error(opened.error ?? "เปิดสมุดบัญชีไม่สำเร็จ");
              else setKycPreview(opened.preview);
            }}>👁️ ดูสมุดบัญชี</button>
          ) : null}
          <span className="mt-2 flex items-center gap-2 text-xs"><input type="checkbox" checked={deferBank} onChange={(event) => setDeferBank(event.target.checked)} />ส่งสมุดบัญชีตามทีหลัง</span>
          {bankWarn ? <span className="mt-1 block text-xs text-amber-700">{bankWarn}</span> : null}
        </label>
      </div>
      {!checksum ? <p className="text-sm text-orange-600 md:col-span-2">เลขบัตรประชาชนไม่ผ่านสูตรตรวจสอบ 13 หลัก</p> : null}
      {identity?.same_brand_active ? <p className="rounded-lg bg-red-50 p-2 text-sm text-red-700 md:col-span-2">มีพนักงานที่ยังทำงานอยู่แล้ว: {identity.same_brand_active.full_name} ({identity.same_brand_active.username})</p> : null}
      {identity?.same_brand_former ? (
        <div className="rounded-lg bg-slate-50 p-3 text-sm md:col-span-2">
          <p className="font-semibold">🔄 เปิดกลับเข้าทำงานใหม่ (Rehire) · {identity.same_brand_former.username}</p>
          <p>รอบก่อน {identity.same_brand_former.hire_cycle_count} · {identity.same_brand_former.rehire_eligibility === "BLACKLISTED" ? FNB_REHIRE_LABEL.BLACKLISTED : identity.same_brand_former.rehire_eligibility === "CONDITIONAL" ? FNB_REHIRE_LABEL.CONDITIONAL : FNB_REHIRE_LABEL.ELIGIBLE}</p>
          <p className="text-slate-500">{identity.same_brand_former.resignation_reason_note}</p>
          <button type="button" className="mt-2 rounded-lg bg-slate-900 px-3 py-1.5 text-xs text-white" onClick={async () => {
            const saved = await rehireFnbEmployeeAction({ brand, employeeId: identity.same_brand_former!.id, hireDate: new Date().toISOString().slice(0, 10) });
            if (!saved.ok) toast.error(saved.error);
            else { toast.success("เปิดกลับเข้าทำงานแล้ว"); onClose(); router.refresh(); }
          }}>เปิดกลับเข้าทำงานใหม่</button>
        </div>
      ) : null}
      {identity && identity.cross_brand.length > 0 ? (
        <div className="rounded-lg bg-amber-50 p-3 text-sm md:col-span-2">
          <p>พบประวัติข้ามแบรนด์หรือบริษัทในเครือ</p>
          {identity.cross_brand.map((row) => <p key={`${row.source}-${row.id}`}>{row.source === "public" ? "ทรัพย์ทวี" : row.brand_code} · {row.full_name} · {row.employment_status}</p>)}
          <button type="button" className="mt-2 text-xs text-blue-700" onClick={() => {
            const row = identity.cross_brand[0];
            if (row?.full_name) setField("full_name_th", row.full_name);
          }}>ดึงข้อมูลส่วนตัวมาช่วยกรอก</button>
        </div>
      ) : null}
      <label className="text-sm">ชื่อ-นามสกุล (ไทย)<input value={form.full_name_th} onChange={(event) => setField("full_name_th", event.target.value)} onBlur={() => void inspect()} className="mt-1 w-full rounded-lg border px-3 py-2" required /></label>
      <label className="text-sm">ชื่อเล่นในร้าน<input value={form.nickname} onChange={(event) => setField("nickname", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" required /></label>
      <label className="text-sm">ชื่อจริงภาษาอังกฤษ<input value={form.first_name_en} onChange={(event) => {
        setSuffix("");
        const value = event.target.value;
        setForm((current) => ({ ...current, first_name_en: value, username: manualUsername ? current.username : staffUsernameBase(value, current.last_name_en) }));
      }} onBlur={() => {
        setForm((current) => {
          const first = stripEnglishHonorific(current.first_name_en);
          return { ...current, first_name_en: first, username: manualUsername ? current.username : staffUsernameBase(first, current.last_name_en) };
        });
      }} className="mt-1 w-full rounded-lg border px-3 py-2" required /></label>
      <label className="text-sm">นามสกุลภาษาอังกฤษ<input value={form.last_name_en} onChange={(event) => {
        setSuffix("");
        const value = event.target.value;
        setForm((current) => ({ ...current, last_name_en: value, username: manualUsername ? current.username : staffUsernameBase(current.first_name_en, value) }));
      }} className="mt-1 w-full rounded-lg border px-3 py-2" required /></label>
      <div className="text-sm md:col-span-2">
        {editingUsername ? (
          <label>Username
            <input value={form.username} onChange={(event) => { setManualUsername(true); setSuffix(""); setField("username", event.target.value); }} className="mt-1 w-full rounded-lg border px-3 py-2" />
            <button type="button" className="mt-1 text-xs text-blue-700" onClick={() => setEditingUsername(false)}>เสร็จสิ้น</button>
          </label>
        ) : (
          <p>
            Username: <strong>{suffix || effectiveUsername || "firstname.las"}</strong>
            <button type="button" className="ml-2 text-xs text-blue-700" onClick={() => { setEditingUsername(true); setManualUsername(true); setSuffix(""); }}>✏️ แก้ไขเอง</button>
            {manualUsername && autoUsername && effectiveUsername !== autoUsername ? <button type="button" className="ml-2 text-xs text-blue-700" onClick={() => { setManualUsername(false); setSuffix(""); setEditingUsername(false); setForm((current) => ({ ...current, username: autoUsername })); }}>🔄 ใช้ตามชื่ออังกฤษ ({autoUsername})</button> : null}
          </p>
        )}
        {usernameHint ? <p className="text-xs text-amber-700">{usernameHint}</p> : null}
      </div>
      <label className="text-sm">เลขบัตรประชาชน<input value={form.national_id} onChange={(event) => setField("national_id", event.target.value)} onBlur={() => void inspect()} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label className="text-sm">วันเกิด<input type="date" value={form.birth_date} onChange={(event) => setField("birth_date", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label className="text-sm">วันบัตรหมดอายุ<input type="date" value={form.id_card_expiry_date} disabled={lifetimeCard} onChange={(event) => setField("id_card_expiry_date", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label className="text-sm">เบอร์ติดต่อ<input value={form.phone} onChange={(event) => setField("phone", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label className="text-sm">อีเมล<input value={form.email} onChange={(event) => setField("email", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label className="text-sm md:col-span-2">ที่อยู่ตามบัตรประชาชน<textarea value={form.registered_address} onChange={(event) => setField("registered_address", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label className="text-sm">ผู้ติดต่อฉุกเฉิน<input value={form.emergency_contact_name} onChange={(event) => setField("emergency_contact_name", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label className="text-sm">เบอร์ฉุกเฉิน<input value={form.emergency_contact_phone} onChange={(event) => setField("emergency_contact_phone", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label className="text-sm">ความสัมพันธ์<input value={form.emergency_contact_relation} onChange={(event) => setField("emergency_contact_relation", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      {payload.brands.length > 1 ? (
        <label className="text-sm">แบรนด์
          <select value={brand} onChange={(event) => onBrandChange(event.target.value === "CHATORN" ? "CHATORN" : "LUCKY_CUP")} className="mt-1 w-full rounded-lg border px-3 py-2">
            {payload.brands.map((item) => <option key={item} value={item}>{item === "LUCKY_CUP" ? "Lucky Cup" : "ชาทรตะโหมด"}</option>)}
          </select>
        </label>
      ) : null}
      <input type="hidden" name="brand_code" value={brand} />
      <label className="text-sm">สาขาหลัก
        <select name="primary_branch_code" value={primaryBranch} onChange={(event) => onPrimaryBranchChange(event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2">
          {branches.map((item) => <option key={item.code} value={item.code}>{item.code} {item.name}{item.status === "PRE_OPENING" ? " (เตรียมเปิดร้าน)" : item.status === "PIPELINE" ? " (แผนขยายสาขา)" : ""}</option>)}
        </select>
      </label>
      <div className="text-sm md:col-span-2">สาขาที่อนุญาตให้ส่งงาน
        <div className="mt-1 flex flex-wrap gap-3">
          {branches.map((item) => (
            <label key={item.code}><input type="checkbox" name="allowed_branch_codes" value={item.code} checked={allowedBranches.includes(item.code)} onChange={(event) => {
              if (item.code === primaryBranch) return;
              setAllowedBranches((current) => event.target.checked ? [...current, item.code] : current.filter((code) => code !== item.code));
            }} /> {item.code}</label>
          ))}
        </div>
      </div>
      <label className="text-sm">วันเริ่มงานจริง<input type="date" name="hire_date" defaultValue={editing?.hireDate || new Date().toISOString().slice(0, 10)} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label className="text-sm">บทบาท
        <select name="system_role" value={systemRole} onChange={(event) => setSystemRole(event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2">
          {(activeRoles.length > 0 ? activeRoles : [{ roleCode: "FNB_STORE_STAFF", roleNameTh: "พนักงานหน้าร้าน" }]).map((role) => (
            <option key={role.roleCode} value={role.roleCode}>{role.roleNameTh}</option>
          ))}
        </select>
      </label>
      {systemRole === "FNB_EXECUTIVE" ? (
        <div className="rounded-xl border border-red-200 bg-red-50/60 p-3 text-sm md:col-span-2 space-y-2">
          <p className="font-semibold">👑 ขอบเขตแบรนด์ที่อนุญาตให้บริหารดูแล (เปิดดู · แก้ไข · อนุมัติ · ปิด/ปลดล็อกงวดบัญชี เฉพาะในห้อง FnB)</p>
          {(["LUCKY_CUP", "CHATORN"] as const).map((item) => (
            <label key={item} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={item === brand || execBrands.includes(item)}
                onChange={() => {
                  if (item === brand) return;
                  if (!payload.brands.includes(item)) return;
                  setExecBrands((current) => current.includes(item) ? current.filter((brandCode) => brandCode !== item) : [...current, item]);
                }}
              />
              {item === "LUCKY_CUP" ? "🔴 Lucky Cup (ดูแลครบทุกสาขาในแบรนด์)" : "🍷 ชาทรตะโหมด (ดูแลครบทุกสาขาในแบรนด์)"}
            </label>
          ))}
          <p className="text-xs text-slate-600">💡 บัญชีนี้จะเห็นเฉพาะธุรกิจเครื่องดื่ม (FnB) ตามแบรนด์ที่ติ๊กเลือกเท่านั้น ไม่สามารถข้ามไปดูข้อมูลทรัพย์ทวี สวนยาง บ้านเช่า หรือศูนย์โฮลดิ้งได้</p>
        </div>
      ) : null}
      <label className="text-sm">ประเภทการจ้าง
        <select name="employment_type" defaultValue={editing?.employmentType || "FULL_TIME_MONTHLY"} className="mt-1 w-full rounded-lg border px-3 py-2">
          <option value="FULL_TIME_MONTHLY">ประจำรายเดือน</option>
          <option value="PART_TIME_HOURLY">พาร์ทไทม์รายชั่วโมง</option>
          <option value="DAILY_WAGE">รายวัน</option>
        </select>
      </label>
      {editing?.hidePay ? null : (
        <>
          <label className="text-sm">อัตราค่าจ้าง<input name="base_pay_rate" type="number" step="0.01" defaultValue={editing?.basePayRate ?? 0} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
          <label className="text-sm">เบี้ยขยันมาตรฐาน<input name="diligence_allowance" type="number" step="0.01" defaultValue={editing?.diligenceAllowance ?? 0} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
          <label className="text-sm">ค่าตำแหน่ง<input name="position_allowance" type="number" step="0.01" defaultValue={editing?.positionAllowance ?? 0} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
          <label className="text-sm">ธนาคาร<input value={form.bank_name} onChange={(event) => setField("bank_name", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
          <label className="text-sm">เลขบัญชี<input value={form.bank_account_no} onChange={(event) => setField("bank_account_no", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
          <label className="text-sm">ชื่อบัญชี<input value={form.bank_account_name} onChange={(event) => setField("bank_account_name", event.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
        </>
      )}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="is_sso_enrolled" value="true" defaultChecked={editing?.isSsoEnrolled !== false} />เข้าประกันสังคม ม.33</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="is_lifetime_id_card" value="true" checked={lifetimeCard} onChange={(event) => setLifetimeCard(event.target.checked)} />บัตรตลอดชีพ</label>
      {payload.canSetTier ? (
        <label className="text-sm">ชั้นความลับค่าตอบแทน
          <select name="compensation_tier" defaultValue={editing?.compensationTier || "GENERAL_STAFF"} className="mt-1 w-full rounded-lg border px-3 py-2">
            <option value="GENERAL_STAFF">พนักงานทั่วไป</option>
            <option value="EXECUTIVE_CONFIDENTIAL">ผู้บริหารปกปิดพิเศษ</option>
            <option value="INTERNAL_PRIVATE">จ่ายส่วนตัวนอกระบบบัญชี</option>
          </select>
        </label>
      ) : null}
      {!editing?.userId ? <label className="flex items-center gap-2 text-sm md:col-span-2"><input type="checkbox" name="open_login" value="true" defaultChecked />เปิดรหัสล็อกอินเข้าระบบ (PIN เริ่มต้น 555555)</label> : null}
      {suffix ? <p className="text-sm text-amber-700 md:col-span-2">ชื่อผู้ใช้ชนกับคนละคน ระบบจะใช้ {suffix} เมื่อยืนยัน</p> : null}
      <div className="flex gap-2 md:col-span-2">
        <button className="rounded-lg bg-[var(--fnb-brand)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60" type="submit" disabled={pending}>{pending ? "กำลังบันทึก..." : "บันทึก"}</button>
        {suffix ? <button className="rounded-lg border px-4 py-2 text-sm" type="button" disabled={pending} onClick={() => void submit(true)}>ยืนยันชื่อผู้ใช้ {suffix}</button> : null}
        <button className="rounded-lg border px-4 py-2 text-sm" type="button" onClick={onClose}>ปิด</button>
      </div>
      {kycPreview ? <KycDocumentViewerModal preview={kycPreview} onClose={() => setKycPreview(null)} /> : null}
    </form>
  );
}

export function ResignDialog({ employee, onClose }: { employee: FnbEmployeeCard; onClose: () => void }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [mode, setMode] = useState<"SCHEDULED" | "IMMEDIATE">(employee.scheduledLastWorkDate ? "SCHEDULED" : "SCHEDULED");
  const [lastDay, setLastDay] = useState(employee.scheduledLastWorkDate || new Date().toISOString().slice(0, 10));
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4">
      <form
        className="max-h-[90vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-2xl bg-white p-4"
        onSubmit={async (event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          setPending(true);
          const { scheduleOrExecuteResignationAction } = await import("@/lib/actions/fnb-people");
          const saved = await scheduleOrExecuteResignationAction({
            employeeId: employee.id,
            mode,
            lastWorkDate: lastDay,
            reason: String(data.get("reason") || ""),
            eligibility: String(data.get("eligibility") || "ELIGIBLE"),
            uniformReturned: data.get("exit_uniform_returned") === "true",
            handoverNote: String(data.get("handover") || ""),
          });
          setPending(false);
          if (!saved.success) toast.error(saved.error ?? "บันทึกไม่สำเร็จ");
          else {
            const reimburse = saved.pendingReimburse > 0 ? ` และแจ้งเตือนรายการค้างโอนคืน ${saved.pendingReimburse} รายการ` : "";
            toast.success(mode === "IMMEDIATE" ? "ระงับสิทธิ์ทันทีแล้ว" : `บันทึกวันทำงานสุดท้ายแล้ว · ถอดชื่อออกจากตารางกะหลังวันออกจำนวน ${saved.vacatedShifts} กะ${reimburse}`);
            onClose();
            router.refresh();
          }
        }}
      >
        <h2 className="font-semibold">📋 แจ้งลาออกล่วงหน้า / พ้นสภาพ · {employee.nickname}</h2>
        <div className="space-y-2 text-sm">
          <label className="flex items-start gap-2"><input type="radio" checked={mode === "SCHEDULED"} onChange={() => setMode("SCHEDULED")} />🗓️ แจ้งลาออกล่วงหน้า (ยังทำงานปกติจนจบวันทำงานวันสุดท้าย)</label>
          <label className="flex items-start gap-2"><input type="radio" checked={mode === "IMMEDIATE"} onChange={() => setMode("IMMEDIATE")} />🚫 ให้ออกและระงับสิทธิ์ล็อกอินทันทีเดี๋ยวนี้</label>
        </div>
        <label className="block text-sm">{mode === "SCHEDULED" ? "วันทำงานวันสุดท้าย (เช่น 15/12/2026)" : "วันที่มีผล"}
          <input type="date" value={lastDay} onChange={(event) => setLastDay(event.target.value)} required className="mt-1 w-full rounded-lg border px-3 py-2" />
        </label>
        {mode === "SCHEDULED" ? <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-950">พนักงานยังเข้ากะและใช้งานระบบได้ถึงวันที่ {lastDay.split("-").reverse().join("/")} เวลา 23:59 น. ระบบจะถอดชื่อออกจากตารางกะตั้งแต่วันถัดไปทันที และระงับสิทธิ์ล็อกอินอัตโนมัติในวันถัดไปเวลา 00:00 น.</p> : null}
        <label className="block text-sm">สถานะการรับกลับ
          <select name="eligibility" className="mt-1 w-full rounded-lg border px-3 py-2">
            <option value="ELIGIBLE">🟢 รับกลับได้ปกติ</option>
            <option value="CONDITIONAL">🟡 ออกกะทันหันไม่แจ้งล่วงหน้า</option>
            <option value="BLACKLISTED">🔴 ห้ามรับกลับ-ติด Blacklist</option>
          </select>
        </label>
        <div className="space-y-2 rounded-lg border p-3">
          <p className="text-sm font-semibold">📋 เช็กลิสต์เคลียร์งานก่อนวันสุดท้าย (Exit Clearance)</p>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="exit_uniform_returned" value="true" defaultChecked={employee.exitUniformReturned} />คืนชุดยูนิฟอร์ม / ผ้ากันเปื้อน / อุปกรณ์ร้าน</label>
          <label className="block text-sm">หมายเหตุการส่งมอบงาน<textarea name="handover" defaultValue={employee.exitHandoverNote} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
        </div>
        <label className="block text-sm">สาเหตุ<textarea name="reason" required className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
        <div className="flex gap-2">
          <button type="submit" disabled={pending} className="rounded-lg bg-red-700 px-3 py-2 text-sm text-white disabled:opacity-60">{pending ? "กำลังบันทึก..." : "บันทึก"}</button>
          <button type="button" className="rounded-lg border px-3 py-2 text-sm" onClick={onClose}>ปิด</button>
        </div>
      </form>
    </div>
  );
}

export async function openVault(employeeId: string, kind: "idcard" | "bankbook", setPreview: (preview: HrKycVaultPreview) => void) {
  const opened = await openFnbEmployeeKycPreviewAction(employeeId, kind);
  if (!opened.preview) toast.error(opened.error ?? "ไม่มีไฟล์");
  else setPreview(opened.preview);
}
