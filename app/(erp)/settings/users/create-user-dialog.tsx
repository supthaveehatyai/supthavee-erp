"use client";

/**
 * Create User dialog — Admin sets identity, role, landing path, cost visibility, and ABAC.
 * Submit via Server Action (Zero Client-Side Fetching).
 */

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { UserPlus } from "lucide-react";
import { toast } from "sonner";
import {
  createUserWithPin,
  openSupthaveeEmployeeIdCardPreviewAction,
  previewSupthaveeUsername,
  rescanStoredSupthaveeIdCardAction,
  scanAndStageSupthaveeIdCardAction,
} from "@/lib/actions/user.actions";
import { KycDocumentViewerModal } from "@/components/shared/kyc/kyc-document-viewer-modal";
import { KycIdCardScannerBox } from "@/components/shared/kyc/kyc-id-card-scanner-box";
import type { HrKycVaultPreview, UnifiedKycIdCardOcrResult } from "@/types/iam-kyc";
import {
  suggestRoleFromPositionTitle,
  suggestSupthaveeRoleDefaults,
} from "@/lib/auth/module-access";
import { SUPTHAVEE_LANDING_PATH_OPTIONS } from "@/types/rbac";
import type {
  AppRoleOption,
  DataAccessScope,
  SupthaveeEmployeeLinkOption,
} from "@/types/user";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { UserAbacFields } from "./user-abac-fields";

export type CreateUserPreset = {
  fullName: string;
  nickname: string | null;
  linkedEmployeeId: string;
  suggestedRole: string;
};

export type CreateUserDialogProps = {
  roles: AppRoleOption[];
  employees?: SupthaveeEmployeeLinkOption[];
  preset?: CreateUserPreset | null;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
};

/** @deprecated ชื่อเดิม — ใช้ CreateUserDialog */
export type InviteUserDialogProps = CreateUserDialogProps;

export function CreateUserDialog({
  roles,
  employees = [],
  preset = null,
  open: openProp,
  onOpenChange,
  hideTrigger = false,
}: CreateUserDialogProps) {
  const router = useRouter();
  const defaultRole = roles.find((role) => role.role_code === "sales")?.role_code ?? roles[0]?.role_code ?? "sales";
  const defaults = suggestSupthaveeRoleDefaults(defaultRole);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = openProp ?? uncontrolledOpen;
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [nickname, setNickname] = useState("");
  const [firstEn, setFirstEn] = useState("");
  const [lastEn, setLastEn] = useState("");
  const [username, setUsername] = useState("");
  const [roleCode, setRoleCode] = useState(defaultRole);
  const [landingPath, setLandingPath] = useState(defaults.defaultLandingPath);
  const [canViewCost, setCanViewCost] = useState(defaults.canViewCostPrice);
  const [linkedEmployeeId, setLinkedEmployeeId] = useState("");
  const [dataAccessScope, setDataAccessScope] = useState<DataAccessScope>(defaults.dataAccessScope);
  const [approvalLimit, setApprovalLimit] = useState("0");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [stagedPath, setStagedPath] = useState("");
  const [thumbnail, setThumbnail] = useState<string | null>(null);
  const [citizenId, setCitizenId] = useState("");
  const [phone, setPhone] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [lifetimeCard, setLifetimeCard] = useState(false);
  const [address, setAddress] = useState("");
  const [titleTh, setTitleTh] = useState("");
  const [willCreateEmp, setWillCreateEmp] = useState(false);
  const [preview, setPreview] = useState<HrKycVaultPreview | null>(null);

  const unlinkedEmployees = useMemo(
    () => employees.filter((row) => row.is_active && !row.linked_user_id),
    [employees],
  );

  useEffect(() => {
    if (open && preset) applyPreset(preset);
    // Apply once when the dialog opens from an employee chip.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, preset]);

  function applyRole(nextRole: string) {
    const next = suggestSupthaveeRoleDefaults(nextRole);
    setRoleCode(nextRole);
    setDataAccessScope(next.dataAccessScope);
    setCanViewCost(next.canViewCostPrice);
    setLandingPath(next.defaultLandingPath);
  }

  function applyPreset(next: CreateUserPreset | null) {
    if (!next) return;
    setFullName(next.fullName);
    setNickname(next.nickname ?? "");
    setLinkedEmployeeId(next.linkedEmployeeId);
    applyRole(next.suggestedRole || defaultRole);
  }

  function resetForm() {
    setEmail("");
    setFullName("");
    setNickname("");
    setFirstEn("");
    setLastEn("");
    setUsername("");
    setLinkedEmployeeId("");
    applyRole(defaultRole);
    setApprovalLimit("0");
    setStagedPath("");
    setThumbnail(null);
    setCitizenId("");
    setPhone("");
    setBirthDate("");
    setExpiryDate("");
    setLifetimeCard(false);
    setAddress("");
    setTitleTh("");
    setWillCreateEmp(false);
    setPreview(null);
  }

  function applyOcr(ocr: UnifiedKycIdCardOcrResult, matchedEmployeeId?: string | null) {
    if (ocr.full_name_th) setFullName(ocr.full_name_th);
    if (ocr.first_name_en) setFirstEn(ocr.first_name_en);
    if (ocr.last_name_en) setLastEn(ocr.last_name_en);
    if (ocr.suggested_username) setUsername(ocr.suggested_username);
    if (ocr.national_id) setCitizenId(ocr.national_id);
    if (ocr.birth_date) setBirthDate(ocr.birth_date);
    setLifetimeCard(ocr.is_lifetime_id_card);
    setExpiryDate(ocr.is_lifetime_id_card ? "" : ocr.id_card_expiry_date);
    if (ocr.registered_address) setAddress(ocr.registered_address);
    if (ocr.title_th) setTitleTh(ocr.title_th);
    if (matchedEmployeeId) {
      const employee = employees.find((row) => row.id === matchedEmployeeId && !row.linked_user_id);
      if (employee) {
        setLinkedEmployeeId(employee.id);
        setWillCreateEmp(false);
        return;
      }
    }
    setWillCreateEmp(!linkedEmployeeId);
  }

  async function handleJpeg(jpegDataUrl: string) {
    setScanning(true);
    try {
      const scanned = await scanAndStageSupthaveeIdCardAction(jpegDataUrl, linkedEmployeeId || "staged");
      if (!scanned.success || !scanned.ocr) {
        toast.error(scanned.error ?? "สแกนบัตรประชาชนไม่สำเร็จ");
        return;
      }
      setThumbnail(jpegDataUrl);
      setStagedPath(scanned.storagePath ?? "");
      applyOcr(scanned.ocr, scanned.matchedEmployeeId);
      if (scanned.ocr.first_name_en && scanned.ocr.last_name_en) {
        const nextUsername = await previewSupthaveeUsername(scanned.ocr.first_name_en, scanned.ocr.last_name_en);
        if (nextUsername) setUsername(nextUsername);
      }
    } finally {
      setScanning(false);
    }
  }

  function setOpen(next: boolean) {
    onOpenChange?.(next);
    if (openProp === undefined) setUncontrolledOpen(next);
    if (next && preset) applyPreset(preset);
    if (!next) resetForm();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;

    const parsedLimit = Number(approvalLimit);
    if (!Number.isFinite(parsedLimit) || parsedLimit < 0) {
      toast.error("วงเงินอนุมัติต้องเป็นตัวเลขที่ไม่ติดลบ");
      return;
    }
    setIsSubmitting(true);
    try {
      const result = await createUserWithPin(
        email,
        "555555",
        roleCode,
        fullName,
        {
          data_access_scope: dataAccessScope,
          approval_limit: parsedLimit,
        },
        {
          firstNameEn: firstEn,
          lastNameEn: lastEn,
          nickname: nickname.trim() || null,
          canViewCostPrice: canViewCost,
          defaultLandingPath: landingPath,
          linkedEmployeeId: linkedEmployeeId || null,
          citizenId: citizenId || null,
          titleTh: titleTh || null,
          birthDate: birthDate || null,
          idCardExpiryDate: lifetimeCard ? null : expiryDate || null,
          isLifetimeIdCard: lifetimeCard,
          address: address || null,
          phone: phone || null,
          stagedIdCardStoragePath: stagedPath || null,
          autoCreateEmployeeIfUnlinked: true,
        },
      );
      if (!result.success) {
        toast.error(result.error ?? "สร้างผู้ใช้งานไม่สำเร็จ");
        return;
      }
      toast.success(`สร้างผู้ใช้ ${fullName.trim()} สำเร็จ`);
      resetForm();
      setOpen(false);
      router.refresh();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "สร้างผู้ใช้งานไม่สำเร็จ",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (isSubmitting) return;
        setOpen(next);
      }}
    >
      {hideTrigger ? null : (
        <DialogTrigger asChild>
          <Button type="button" className="gap-2" disabled={isSubmitting}>
            <UserPlus className="size-4" />
            สร้างผู้ใช้งานใหม่
          </Button>
        </DialogTrigger>
      )}

      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>สร้างผู้ใช้งานใหม่</DialogTitle>
          <DialogDescription>
            ผูกทะเบียนพนักงาน ตั้งบทบาท หน้าแรกหลังล็อกอิน และสิทธิ์ดูราคาทุน
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <KycIdCardScannerBox
            hasStoredImage={Boolean(linkedEmployeeId && employees.find((row) => row.id === linkedEmployeeId)?.has_id_card_image && !stagedPath)}
            scanning={scanning}
            thumbnailDataUrl={thumbnail}
            disabled={isSubmitting}
            onJpegReady={handleJpeg}
            onOpenPreview={linkedEmployeeId ? async () => {
              const opened = await openSupthaveeEmployeeIdCardPreviewAction({ employeeId: linkedEmployeeId });
              if (!opened.success || !opened.preview) toast.error(opened.error ?? "เปิดรูปบัตรไม่สำเร็จ");
              else setPreview(opened.preview);
            } : undefined}
            onRescanStored={linkedEmployeeId ? async () => {
              setScanning(true);
              try {
                const rescanned = await rescanStoredSupthaveeIdCardAction({ employeeId: linkedEmployeeId });
                if (!rescanned.success || !rescanned.ocr) toast.error(rescanned.error ?? "อ่านค่าจากรูปบัตรเดิมไม่สำเร็จ");
                else applyOcr(rescanned.ocr, linkedEmployeeId);
              } finally {
                setScanning(false);
              }
            } : undefined}
          />
          {willCreateEmp && !linkedEmployeeId ? (
            <p className="rounded-lg bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-800">
              🆕 จะสร้างทะเบียนพนักงาน EMP-XXX และเก็บรูปบัตรในคลังนิรภัยให้อัตโนมัติ
            </p>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="create-employee">ดึงข้อมูลจากทะเบียนพนักงานทรัพย์ทวี (mst_employees — ไม่บังคับ)</Label>
            <Select
              id="create-employee"
              value={linkedEmployeeId}
              disabled={isSubmitting}
              onChange={(event) => {
                const id = event.target.value;
                setLinkedEmployeeId(id);
                const employee = employees.find((row) => row.id === id);
                if (!employee) return;
                setFullName(employee.full_name);
                setNickname(employee.nickname ?? "");
                applyRole(suggestRoleFromPositionTitle(employee.position_title));
              }}
            >
              <option value="">กรอกใหม่เอง / ไม่ผูกทะเบียน</option>
              {unlinkedEmployees.map((employee) => (
                <option key={employee.id} value={employee.id}>
                  {employee.emp_code} · {employee.full_name} · {employee.position_title}
                </option>
              ))}
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="create-full-name">ชื่อ-นามสกุล *</Label>
            <Input
              id="create-full-name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="เช่น สมชาย ใจดี"
              disabled={isSubmitting}
              required
              autoComplete="name"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="create-nickname">ชื่อเล่นพนักงาน (เช่น พี่ไก่, พี่นา)</Label>
            <Input
              id="create-nickname"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              disabled={isSubmitting}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="create-first-en">ชื่อภาษาอังกฤษ *</Label>
              <Input id="create-first-en" value={firstEn} disabled={isSubmitting} onChange={(event) => {
                const value = event.target.value;
                setFirstEn(value);
                void previewSupthaveeUsername(value, lastEn).then(setUsername);
              }} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="create-last-en">นามสกุลภาษาอังกฤษ *</Label>
              <Input id="create-last-en" value={lastEn} disabled={isSubmitting} onChange={(event) => {
                const value = event.target.value;
                setLastEn(value);
                void previewSupthaveeUsername(firstEn, value).then(setUsername);
              }} />
            </div>
          </div>
          <p className="text-sm text-slate-600">Username อัตโนมัติ: <span className="font-semibold text-slate-900">{username || "firstname.las"}</span></p>
          <div className="space-y-1.5">
            <Label htmlFor="create-email">อีเมลส่วนตัว (ไม่บังคับ)</Label>
            <Input id="create-email" type="text" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="เว้นว่างได้ ระบบจะใช้อีเมลภายใน" disabled={isSubmitting} />
          </div>
          <p className="text-xs text-slate-500">รหัสเริ่มต้นคือ 555555 และต้องเปลี่ยนเมื่อเข้าสู่ระบบครั้งแรก</p>

          <div className="space-y-1.5">
            <Label htmlFor="create-role">บทบาท (Role) *</Label>
            <Select
              id="create-role"
              value={roleCode}
              onChange={(e) => applyRole(e.target.value)}
              disabled={isSubmitting || roles.length === 0}
              required
            >
              {roles.length === 0 ? (
                <option value="">ไม่พบรายการสิทธิ์</option>
              ) : (
                roles.map((role) => (
                  <option key={role.role_code} value={role.role_code}>
                    {role.role_name_th} ({role.role_code})
                  </option>
                ))
              )}
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="create-landing">หน้าแรกหลังล็อกอิน (Default Landing Screen)</Label>
            <Select
              id="create-landing"
              value={landingPath}
              disabled={isSubmitting}
              onChange={(event) => setLandingPath(event.target.value)}
            >
              {SUPTHAVEE_LANDING_PATH_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2.5">
            <Label htmlFor="create-cost" className="text-sm font-medium text-slate-800">
              อนุญาตให้เห็นราคาทุนซื้อ (TAS 2) และกำไร
            </Label>
            <Switch
              id="create-cost"
              checked={canViewCost}
              disabled={isSubmitting}
              onCheckedChange={setCanViewCost}
            />
          </div>

          <details className="rounded-xl border border-slate-200 bg-white px-3 py-2">
            <summary className="cursor-pointer text-sm font-semibold text-slate-800">ตรวจทานข้อมูลบัตรประชาชน</summary>
            <div className="mt-3 grid gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="create-citizen">เลขบัตรประชาชน 13 หลัก</Label>
                <Input id="create-citizen" value={citizenId} disabled={isSubmitting} onChange={(event) => setCitizenId(event.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="create-phone">เบอร์โทรศัพท์</Label>
                <Input id="create-phone" value={phone} disabled={isSubmitting} onChange={(event) => setPhone(event.target.value)} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="create-birth">วันเกิด</Label>
                  <Input id="create-birth" type="date" value={birthDate} disabled={isSubmitting} onChange={(event) => setBirthDate(event.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="create-expiry">วันหมดอายุบัตร</Label>
                  <Input id="create-expiry" type="date" value={expiryDate} disabled={isSubmitting || lifetimeCard} onChange={(event) => setExpiryDate(event.target.value)} />
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={lifetimeCard} disabled={isSubmitting} onChange={(event) => setLifetimeCard(event.target.checked)} />
                บัตรตลอดชีพ
              </label>
              <div className="space-y-1.5">
                <Label htmlFor="create-address">ที่อยู่ตามบัตรประชาชน</Label>
                <Input id="create-address" value={address} disabled={isSubmitting} onChange={(event) => setAddress(event.target.value)} />
              </div>
            </div>
          </details>

          <UserAbacFields
            idPrefix="create-abac"
            dataAccessScope={dataAccessScope}
            approvalLimit={approvalLimit}
            disabled={isSubmitting}
            onDataAccessScopeChange={setDataAccessScope}
            onApprovalLimitChange={setApprovalLimit}
          />

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              disabled={isSubmitting}
              onClick={() => setOpen(false)}
            >
              ยกเลิก
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting || roles.length === 0}
              aria-busy={isSubmitting}
            >
              {isSubmitting ? "กำลังสร้างผู้ใช้..." : "สร้างผู้ใช้งาน"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
      <KycDocumentViewerModal preview={preview} onClose={() => setPreview(null)} />
    </Dialog>
  );
}

export function UnlinkedEmployeeLoginBar({
  employees,
  roles,
}: {
  employees: SupthaveeEmployeeLinkOption[];
  roles: AppRoleOption[];
}) {
  const pending = employees.filter((row) => row.is_active && !row.linked_user_id);
  const [preset, setPreset] = useState<CreateUserPreset | null>(null);
  const [open, setOpen] = useState(false);
  if (pending.length === 0) return null;

  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3">
      <p className="text-sm font-semibold text-amber-950">
        ⚡ พนักงานในทะเบียนทรัพย์ทวี (mst_employees) ที่ยังไม่มีรหัสล็อกอินระบบ
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {pending.map((employee) => (
          <div
            key={employee.id}
            className="flex items-center gap-2 rounded-xl border border-amber-200 bg-white px-3 py-2 text-xs text-slate-700"
          >
            <span>
              {employee.emp_code} {employee.full_name}
              {employee.nickname ? ` (${employee.nickname})` : ""} · {employee.position_title}
            </span>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setPreset({
                  fullName: employee.full_name,
                  nickname: employee.nickname,
                  linkedEmployeeId: employee.id,
                  suggestedRole: suggestRoleFromPositionTitle(employee.position_title),
                });
                setOpen(true);
              }}
            >
              + เปิดรหัสล็อกอิน
            </Button>
          </div>
        ))}
      </div>
      <CreateUserDialog
        roles={roles}
        employees={employees}
        preset={preset}
        open={open}
        hideTrigger
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setPreset(null);
        }}
      />
    </div>
  );
}

/** @deprecated ใช้ CreateUserDialog */
export const InviteUserDialog = CreateUserDialog;
