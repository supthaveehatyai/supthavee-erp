"use client";

/**
 * User Profile Form — URL-driven slide-over (`?profile_user_id=`).
 * Mutations go through Server Actions only (Zero Client-Side Fetching).
 */

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Shield } from "lucide-react";
import { toast } from "sonner";
import {
  getSupthaveeUserKycDetailAction,
  openSupthaveeEmployeeIdCardPreviewAction,
  rescanStoredSupthaveeIdCardAction,
  resetSupthaveePin,
  scanAndStageSupthaveeIdCardAction,
  unlockSupthaveeUserPinLockAction,
  updateUserProfile,
} from "@/lib/actions/user.actions";
import { KycDocumentViewerModal } from "@/components/shared/kyc/kyc-document-viewer-modal";
import { KycIdCardScannerBox } from "@/components/shared/kyc/kyc-id-card-scanner-box";
import type { HrKycVaultPreview, UnifiedKycIdCardOcrResult } from "@/types/iam-kyc";
import { SUPTHAVEE_LANDING_PATH_OPTIONS } from "@/types/rbac";
import type {
  AppRoleOption,
  DataAccessScope,
  ManagedUser,
  SupthaveeEmployeeLinkOption,
  SupthaveeUserGrantMeta,
} from "@/types/user";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { UserAbacFields } from "./user-abac-fields";

export type UserProfileFormSheetProps = {
  user: ManagedUser | null;
  error: string | null;
  closeHref: string;
  roles: AppRoleOption[];
  meta?: SupthaveeUserGrantMeta | null;
  employees?: SupthaveeEmployeeLinkOption[];
};

function isLocked(meta: SupthaveeUserGrantMeta | null | undefined): boolean {
  if (!meta) return false;
  if (meta.failedLoginCount > 0) return true;
  if (!meta.lockedUntil) return false;
  return Date.parse(meta.lockedUntil) > Date.now();
}

export function UserProfileFormSheet({
  user,
  error,
  closeHref,
  roles,
  meta = null,
  employees = [],
}: UserProfileFormSheetProps) {
  const router = useRouter();
  const open = user !== null || error !== null;
  const [fullName, setFullName] = useState(user?.full_name ?? "");
  const [nickname, setNickname] = useState(meta?.nickname ?? "");
  const [firstEn, setFirstEn] = useState(meta?.firstNameEn ?? "");
  const [lastEn, setLastEn] = useState(meta?.lastNameEn ?? "");
  const [linkedEmployeeId, setLinkedEmployeeId] = useState(meta?.linkedEmployeeId ?? "");
  const [roleCode, setRoleCode] = useState(user?.role_code ?? "");
  const [landingPath, setLandingPath] = useState(meta?.defaultLandingPath ?? "");
  const [canViewCost, setCanViewCost] = useState(meta?.canViewCostPrice === true);
  const [dataAccessScope, setDataAccessScope] = useState<DataAccessScope>(
    user?.data_access_scope ?? "OWN",
  );
  const [approvalLimit, setApprovalLimit] = useState(
    String(user?.approval_limit ?? 0),
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [citizenId, setCitizenId] = useState("");
  const [phone, setPhone] = useState(meta?.phone ?? "");
  const [birthDate, setBirthDate] = useState(meta?.birthDate ?? "");
  const [expiryDate, setExpiryDate] = useState(meta?.idCardExpiryDate ?? "");
  const [lifetimeCard, setLifetimeCard] = useState(meta?.isLifetimeIdCard === true);
  const [address, setAddress] = useState(meta?.address ?? "");
  const [titleTh, setTitleTh] = useState("");
  const [hasIdCardImage, setHasIdCardImage] = useState(meta?.hasIdCardImage === true);
  const [stagedPath, setStagedPath] = useState("");
  const [thumbnail, setThumbnail] = useState<string | null>(null);
  const [preview, setPreview] = useState<HrKycVaultPreview | null>(null);

  useEffect(() => {
    if (!user) return;
    setFullName(user.full_name);
    setNickname(meta?.nickname ?? "");
    setFirstEn(meta?.firstNameEn ?? "");
    setLastEn(meta?.lastNameEn ?? "");
    setLinkedEmployeeId(meta?.linkedEmployeeId ?? "");
    setRoleCode(user.role_code);
    setLandingPath(meta?.defaultLandingPath ?? "");
    setCanViewCost(meta?.canViewCostPrice === true);
    setDataAccessScope(user.data_access_scope);
    setApprovalLimit(String(user.approval_limit ?? 0));
    setPhone(meta?.phone ?? "");
    setBirthDate(meta?.birthDate ?? "");
    setExpiryDate(meta?.idCardExpiryDate ?? "");
    setLifetimeCard(meta?.isLifetimeIdCard === true);
    setAddress(meta?.address ?? "");
    setHasIdCardImage(meta?.hasIdCardImage === true);
    setStagedPath("");
    setThumbnail(null);
    void getSupthaveeUserKycDetailAction(user.id).then((result) => {
      if (!result.success || !result.data) return;
      setCitizenId(result.data.citizenId);
      setTitleTh(result.data.titleTh);
      setBirthDate(result.data.birthDate);
      setExpiryDate(result.data.idCardExpiryDate);
      setLifetimeCard(result.data.isLifetimeIdCard);
      setAddress(result.data.address);
      setPhone(result.data.phone);
      setHasIdCardImage(result.data.hasIdCardImage);
      if (result.data.employeeId) setLinkedEmployeeId(result.data.employeeId);
    });
  }, [user, meta]);

  function applyOcr(ocr: UnifiedKycIdCardOcrResult) {
    if (ocr.full_name_th) setFullName(ocr.full_name_th);
    if (ocr.first_name_en) setFirstEn(ocr.first_name_en);
    if (ocr.last_name_en) setLastEn(ocr.last_name_en);
    if (ocr.national_id) setCitizenId(ocr.national_id);
    if (ocr.birth_date) setBirthDate(ocr.birth_date);
    setLifetimeCard(ocr.is_lifetime_id_card);
    setExpiryDate(ocr.is_lifetime_id_card ? "" : ocr.id_card_expiry_date);
    if (ocr.registered_address) setAddress(ocr.registered_address);
    if (ocr.title_th) setTitleTh(ocr.title_th);
  }

  function closeSheet() {
    if (isSubmitting) return;
    router.push(closeHref);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || isSubmitting) return;

    const parsedLimit = Number(approvalLimit);
    if (!Number.isFinite(parsedLimit) || parsedLimit < 0) {
      toast.error("วงเงินอนุมัติต้องเป็นตัวเลขที่ไม่ติดลบ");
      return;
    }
    if (!roleCode.trim()) {
      toast.error("กรุณาเลือกสิทธิ์ (Role)");
      return;
    }
    if (!fullName.trim()) {
      toast.error("กรุณาระบุชื่อ-นามสกุล");
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await updateUserProfile(user.id, {
        full_name: fullName.trim(),
        nickname: nickname.trim() || null,
        first_name_en: firstEn.trim() || null,
        last_name_en: lastEn.trim() || null,
        can_view_cost_price: canViewCost,
        default_landing_path: landingPath.trim() || null,
        linked_employee_id: linkedEmployeeId || null,
        citizen_id: citizenId || null,
        title_th: titleTh || null,
        birth_date: birthDate || null,
        id_card_expiry_date: lifetimeCard ? null : expiryDate || null,
        is_lifetime_id_card: lifetimeCard,
        address: address || null,
        phone: phone || null,
        staged_id_card_storage_path: stagedPath || null,
        auto_create_employee_if_unlinked: true,
        role_code: roleCode,
        data_access_scope: dataAccessScope,
        approval_limit: parsedLimit,
      });
      if (!result.success) {
        toast.error(result.error ?? "บันทึกโปรไฟล์ไม่สำเร็จ");
        return;
      }
      toast.success(`อัปเดตโปรไฟล์ของ ${fullName.trim()} แล้ว`);
      router.push(closeHref);
      router.refresh();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "บันทึกโปรไฟล์ไม่สำเร็จ",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) closeSheet();
      }}
    >
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <Shield className="size-4 text-blue-600" />
            แก้ไขโปรไฟล์ผู้ใช้งาน
          </SheetTitle>
          <SheetDescription>
            แก้ชื่อ บทบาท หน้าแรก ราคาทุน ขอบเขตข้อมูล และเครื่องมือ PIN ในแผ่นเดียว
          </SheetDescription>
        </SheetHeader>

        {error ? (
          <div className="mx-6 mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        ) : null}

        {user ? (
          <form onSubmit={handleSubmit} className="flex flex-col" noValidate>
            <div className="space-y-4 px-6 py-4">
              <div className="rounded-xl border border-slate-100 bg-slate-50 px-4 py-3">
                <p className="text-sm font-semibold text-slate-900">
                  {user.full_name}
                </p>
                <p className="break-all text-xs text-slate-500">{user.email}</p>
                <p className="mt-1 text-xs text-slate-600">
                  สถานะ: {user.is_active ? "Active" : "Inactive"}
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`profile-name-${user.id}`}>ชื่อ-นามสกุล</Label>
                <Input
                  id={`profile-name-${user.id}`}
                  value={fullName}
                  disabled={isSubmitting}
                  onChange={(event) => setFullName(event.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`profile-nick-${user.id}`}>ชื่อเล่นพนักงาน (Nickname)</Label>
                <Input
                  id={`profile-nick-${user.id}`}
                  value={nickname}
                  disabled={isSubmitting}
                  onChange={(event) => setNickname(event.target.value)}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor={`profile-first-${user.id}`}>ชื่อภาษาอังกฤษ</Label>
                  <Input
                    id={`profile-first-${user.id}`}
                    value={firstEn}
                    disabled={isSubmitting}
                    onChange={(event) => setFirstEn(event.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`profile-last-${user.id}`}>นามสกุลภาษาอังกฤษ</Label>
                  <Input
                    id={`profile-last-${user.id}`}
                    value={lastEn}
                    disabled={isSubmitting}
                    onChange={(event) => setLastEn(event.target.value)}
                  />
                </div>
              </div>

              <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <p className="text-sm font-semibold text-slate-900">🪪 ข้อมูลบัตรประชาชน & เอกสารยืนยันตัวตน (คลังนิรภัย PDPA)</p>
                <KycIdCardScannerBox
                  hasStoredImage={hasIdCardImage && !stagedPath}
                  scanning={scanning}
                  thumbnailDataUrl={thumbnail}
                  disabled={isSubmitting}
                  onJpegReady={async (jpegDataUrl) => {
                    setScanning(true);
                    try {
                      const scanned = await scanAndStageSupthaveeIdCardAction(jpegDataUrl, linkedEmployeeId || user.id);
                      if (!scanned.success || !scanned.ocr) {
                        toast.error(scanned.error ?? "สแกนบัตรประชาชนไม่สำเร็จ");
                        return;
                      }
                      setThumbnail(jpegDataUrl);
                      setStagedPath(scanned.storagePath ?? "");
                      applyOcr(scanned.ocr);
                    } finally {
                      setScanning(false);
                    }
                  }}
                  onOpenPreview={async () => {
                    const opened = await openSupthaveeEmployeeIdCardPreviewAction({
                      userId: user.id,
                      employeeId: linkedEmployeeId || undefined,
                    });
                    if (!opened.success || !opened.preview) toast.error(opened.error ?? "เปิดรูปบัตรไม่สำเร็จ");
                    else setPreview(opened.preview);
                  }}
                  onRescanStored={async () => {
                    setScanning(true);
                    try {
                      const rescanned = await rescanStoredSupthaveeIdCardAction({
                        userId: user.id,
                        employeeId: linkedEmployeeId || undefined,
                      });
                      if (!rescanned.success || !rescanned.ocr) toast.error(rescanned.error ?? "อ่านค่าจากรูปบัตรเดิมไม่สำเร็จ");
                      else applyOcr(rescanned.ocr);
                    } finally {
                      setScanning(false);
                    }
                  }}
                />
                <div className="space-y-1.5">
                  <Label htmlFor={`profile-citizen-${user.id}`}>เลขบัตรประชาชน 13 หลัก</Label>
                  <Input id={`profile-citizen-${user.id}`} value={citizenId} disabled={isSubmitting} onChange={(event) => setCitizenId(event.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`profile-phone-${user.id}`}>เบอร์โทรศัพท์</Label>
                  <Input id={`profile-phone-${user.id}`} value={phone} disabled={isSubmitting} onChange={(event) => setPhone(event.target.value)} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor={`profile-birth-${user.id}`}>วันเกิด</Label>
                    <Input id={`profile-birth-${user.id}`} type="date" value={birthDate} disabled={isSubmitting} onChange={(event) => setBirthDate(event.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={`profile-expiry-${user.id}`}>วันหมดอายุบัตร</Label>
                    <Input id={`profile-expiry-${user.id}`} type="date" value={expiryDate} disabled={isSubmitting || lifetimeCard} onChange={(event) => setExpiryDate(event.target.value)} />
                  </div>
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={lifetimeCard} disabled={isSubmitting} onChange={(event) => setLifetimeCard(event.target.checked)} />
                  บัตรตลอดชีพ
                </label>
                <div className="space-y-1.5">
                  <Label htmlFor={`profile-address-${user.id}`}>ที่อยู่ตามบัตรประชาชน</Label>
                  <Input id={`profile-address-${user.id}`} value={address} disabled={isSubmitting} onChange={(event) => setAddress(event.target.value)} />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`profile-emp-${user.id}`}>ผูกรหัสทะเบียนพนักงาน</Label>
                <Select
                  id={`profile-emp-${user.id}`}
                  value={linkedEmployeeId}
                  disabled={isSubmitting}
                  onChange={(event) => setLinkedEmployeeId(event.target.value)}
                >
                  <option value="">ไม่ผูกทะเบียนพนักงาน</option>
                  {employees
                    .filter((row) => !row.linked_user_id || row.linked_user_id === user.id)
                    .map((employee) => (
                      <option key={employee.id} value={employee.id}>
                        {employee.emp_code} · {employee.full_name} · {employee.position_title}
                      </option>
                    ))}
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`profile-role-${user.id}`}>บทบาท (Role)</Label>
                <Select
                  id={`profile-role-${user.id}`}
                  value={roleCode}
                  onChange={(event) => setRoleCode(event.target.value)}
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
                <Label htmlFor={`profile-landing-${user.id}`}>หน้าแรกหลังล็อกอินเฉพาะบุคคล</Label>
                <Select
                  id={`profile-landing-${user.id}`}
                  value={landingPath}
                  disabled={isSubmitting}
                  onChange={(event) => setLandingPath(event.target.value)}
                >
                  <option value="">ใช้ค่าตามบทบาท</option>
                  {SUPTHAVEE_LANDING_PATH_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2.5">
                <Label htmlFor={`profile-cost-${user.id}`} className="text-sm font-medium text-slate-800">
                  อนุญาตให้เห็นราคาทุนซื้อ (TAS 2) และกำไรเฉพาะบุคคล
                </Label>
                <Switch
                  id={`profile-cost-${user.id}`}
                  checked={canViewCost}
                  disabled={isSubmitting}
                  onCheckedChange={setCanViewCost}
                />
              </div>

              <UserAbacFields
                idPrefix={`profile-abac-${user.id}`}
                dataAccessScope={dataAccessScope}
                approvalLimit={approvalLimit}
                disabled={isSubmitting}
                onDataAccessScopeChange={setDataAccessScope}
                onApprovalLimitChange={setApprovalLimit}
              />

              <div className="space-y-2 rounded-xl border border-slate-200 bg-white px-3 py-3">
                <p className="text-sm font-semibold text-slate-800">เครื่องมือความปลอดภัย PIN</p>
                <p className="text-xs text-slate-500">
                  {meta?.mustChangePin ? "รอเปลี่ยนจาก 555555" : "ตั้งรหัสส่วนตัวแล้ว"}
                  {isLocked(meta) ? " · ถูกล็อกชั่วคราว" : ""}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isSubmitting}
                    onClick={() => {
                      setIsSubmitting(true);
                      void resetSupthaveePin(user.id).then((saved) => {
                        setIsSubmitting(false);
                        if (!saved.success) toast.error(saved.error ?? "รีเซ็ต PIN ไม่สำเร็จ");
                        else {
                          toast.success("รีเซ็ต PIN เป็น 555555 แล้ว");
                          router.refresh();
                        }
                      });
                    }}
                  >
                    🔑 รีเซ็ต PIN เป็น 555555
                  </Button>
                  {isLocked(meta) ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={isSubmitting}
                      onClick={() => {
                        setIsSubmitting(true);
                        void unlockSupthaveeUserPinLockAction(user.id).then((saved) => {
                          setIsSubmitting(false);
                          if (!saved.success) toast.error(saved.error ?? "ปลดล็อกไม่สำเร็จ");
                          else {
                            toast.success("ปลดล็อกการกด PIN ผิดแล้ว");
                            router.refresh();
                          }
                        });
                      }}
                    >
                      🔓 ปลดล็อกการกด PIN ผิด
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>

            <SheetFooter>
              <Button
                type="button"
                variant="outline"
                disabled={isSubmitting}
                onClick={closeSheet}
              >
                ยกเลิก
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting || roles.length === 0}
                aria-busy={isSubmitting}
              >
                {isSubmitting ? "กำลังบันทึก..." : "บันทึกโปรไฟล์"}
              </Button>
            </SheetFooter>
          </form>
        ) : null}
      </SheetContent>
      <KycDocumentViewerModal preview={preview} onClose={() => setPreview(null)} />
    </Sheet>
  );
}

export function SupthaveeIdCardStatusCell({
  userId,
  hasIdCardImage,
  citizenIdMasked,
}: {
  userId: string;
  hasIdCardImage: boolean;
  citizenIdMasked: string | null;
}) {
  const [preview, setPreview] = useState<HrKycVaultPreview | null>(null);
  return (
    <div className="mt-1 space-y-1">
      {citizenIdMasked ? <p className="text-[11px] text-slate-500">{citizenIdMasked}</p> : null}
      {hasIdCardImage ? (
        <button
          type="button"
          className="text-[11px] font-semibold text-emerald-800"
          onClick={async () => {
            const opened = await openSupthaveeEmployeeIdCardPreviewAction({ userId });
            if (!opened.success || !opened.preview) toast.error(opened.error ?? "เปิดรูปบัตรไม่สำเร็จ");
            else setPreview(opened.preview);
          }}
        >
          🪪 มีรูปบัตรแล้ว
        </button>
      ) : (
        <p className="text-[11px] text-slate-400">⚪ รอแนบบัตร</p>
      )}
      <KycDocumentViewerModal preview={preview} onClose={() => setPreview(null)} />
    </div>
  );
}
