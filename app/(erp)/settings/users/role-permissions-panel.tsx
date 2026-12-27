"use client";

/**
 * Role Permission Matrix — 2-layer Sub-Module Access + Guardrails.
 * Persist via Server Action only (Zero Client-Side Fetching).
 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Shield } from "lucide-react";
import { toast } from "sonner";
import {
  updateRoleAccessibleModules,
  upsertSupthaveeRolePermissionAction,
} from "@/lib/actions/role-permissions";
import { isAdminRoleCode, normalizeAccessibleModules } from "@/lib/auth/module-access";
import {
  SUPTHAVEE_GUARDRAIL_KEYS,
  SUPTHAVEE_GUARDRAIL_LABELS,
  SUPTHAVEE_LANDING_PATH_OPTIONS,
  SUPTHAVEE_SUB_MODULE_GROUPS,
  SUPTHAVEE_SUB_MODULE_KEYS,
  SUPTHAVEE_SUB_MODULE_LABELS,
  type AccessibleModules,
  type RolePermissionRow,
  type SupthaveeGuardrailKey,
  type SupthaveeSubModuleKey,
} from "@/types/rbac";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export type RolePermissionsPanelProps = {
  roles: RolePermissionRow[];
};

function grantedSubCount(modules: AccessibleModules): number {
  return SUPTHAVEE_SUB_MODULE_KEYS.filter((key) => modules.sub_modules?.[key]).length;
}

function grantedGuardCount(modules: AccessibleModules): number {
  return SUPTHAVEE_GUARDRAIL_KEYS.filter((key) => modules.guardrails?.[key]).length;
}

export function RolePermissionsPanel({ roles }: RolePermissionsPanelProps) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [roleName, setRoleName] = useState("");
  const [roleCode, setRoleCode] = useState("");
  const [savingCreate, setSavingCreate] = useState(false);

  async function createRole() {
    const name = roleName.trim();
    const code = roleCode.trim().toLowerCase();
    if (!name || !code) {
      toast.error("กรอกชื่อบทบาทและรหัสบทบาท");
      return;
    }
    setSavingCreate(true);
    try {
      const saved = await upsertSupthaveeRolePermissionAction({
        roleCode: code,
        roleNameTh: name,
        description: name,
        defaultLandingPath: "/dashboard",
        modules: normalizeAccessibleModules({ sales: true }, code),
      });
      if (!saved.success) {
        toast.error(saved.error ?? "สร้างบทบาทไม่สำเร็จ");
        return;
      }
      toast.success(`สร้างบทบาท ${name} แล้ว`);
      setCreating(false);
      setRoleName("");
      setRoleCode("");
      router.refresh();
    } finally {
      setSavingCreate(false);
    }
  }

  if (roles.length === 0) {
    return (
      <p className="px-2 py-10 text-center text-sm text-slate-500">
        ยังไม่มีบทบาทในตาราง app_roles
      </p>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-end">
        <Button type="button" onClick={() => setCreating(true)}>
          + สร้างบทบาทใหม่ (Custom Role)
        </Button>
      </div>

      <Table wrapperClassName="overflow-x-auto rounded-xl border border-slate-200">
        <TableHeader>
          <TableRow>
            <TableHead>บทบาท</TableHead>
            <TableHead>หน้าแรกหลังล็อกอิน</TableHead>
            <TableHead>เมนูย่อย</TableHead>
            <TableHead>กฎเหล็ก</TableHead>
            <TableHead>ป้ายสถานะ</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {roles.map((role) => (
            <TableRow key={role.role_code}>
              <TableCell className="font-medium text-slate-900">
                {role.role_name_th}
                <p className="font-mono text-[11px] font-normal text-slate-400">
                  {role.role_code}
                </p>
              </TableCell>
              <TableCell className="font-mono text-xs text-slate-600">
                {role.default_landing_path || role.accessible_modules.default_landing_path || "—"}
              </TableCell>
              <TableCell>{grantedSubCount(role.accessible_modules)}/16 หน้าจอ</TableCell>
              <TableCell>{grantedGuardCount(role.accessible_modules)}/7 ข้อ</TableCell>
              <TableCell>
                <div className="flex flex-wrap gap-1">
                  {role.accessible_modules.sub_modules?.sales_reconcile ? (
                    <Badge className="border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-50">ชนยอด KTB</Badge>
                  ) : null}
                  {role.accessible_modules.sub_modules?.sales_mobile_pos ? (
                    <Badge className="border-violet-200 bg-violet-50 text-violet-800 hover:bg-violet-50">ขายมือถือ POS</Badge>
                  ) : null}
                  {role.accessible_modules.guardrails?.can_view_cost_price ? (
                    <Badge className="border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-50">เห็นทุน/กำไร</Badge>
                  ) : null}
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <Accordion type="multiple" className="divide-y divide-slate-100 rounded-xl border border-slate-200">
        {roles.map((role) => (
          <RolePermissionItem key={role.role_code} role={role} />
        ))}
      </Accordion>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>สร้างบทบาทใหม่ของทรัพย์ทวี</DialogTitle>
            <DialogDescription>รหัสภาษาอังกฤษตัวพิมพ์เล็ก เช่น warehouse_lead</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="new-role-name">ชื่อบทบาทภาษาไทย</Label>
              <Input id="new-role-name" value={roleName} onChange={(event) => setRoleName(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-role-code">รหัสบทบาท</Label>
              <Input id="new-role-code" value={roleCode} onChange={(event) => setRoleCode(event.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setCreating(false)}>ยกเลิก</Button>
            <Button type="button" disabled={savingCreate} onClick={() => void createRole()}>
              {savingCreate ? "กำลังสร้าง..." : "สร้างบทบาท"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function RolePermissionItem({ role }: { role: RolePermissionRow }) {
  const router = useRouter();
  const isAdmin = isAdminRoleCode(role.role_code);
  const lockedFnbRole = role.role_code.startsWith("fnb_");
  const [roleName, setRoleName] = useState(role.role_name_th);
  const [description, setDescription] = useState(role.description ?? "");
  const [landing, setLanding] = useState(
    role.default_landing_path || role.accessible_modules.default_landing_path || "/dashboard",
  );
  const [modules, setModules] = useState<AccessibleModules>(
    normalizeAccessibleModules(role.accessible_modules, role.role_code),
  );
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    setRoleName(role.role_name_th);
    setDescription(role.description ?? "");
    setLanding(role.default_landing_path || role.accessible_modules.default_landing_path || "/dashboard");
    setModules(normalizeAccessibleModules(role.accessible_modules, role.role_code));
  }, [role]);

  function toggleSub(key: SupthaveeSubModuleKey, checked: boolean) {
    if (isAdmin || lockedFnbRole) return;
    setModules((prev) =>
      normalizeAccessibleModules(
        {
          ...prev,
          sub_modules: { ...(prev.sub_modules as Record<SupthaveeSubModuleKey, boolean>), [key]: checked },
        },
        role.role_code,
      ),
    );
  }

  function toggleGuard(key: SupthaveeGuardrailKey, checked: boolean) {
    if (isAdmin || lockedFnbRole) return;
    setModules((prev) => ({
      ...prev,
      guardrails: { ...(prev.guardrails as Record<SupthaveeGuardrailKey, boolean>), [key]: checked },
    }));
  }

  async function handleSave() {
    if (isSubmitting || isAdmin || lockedFnbRole) return;
    setIsSubmitting(true);
    try {
      const next = { ...modules, default_landing_path: landing };
      const saved = await upsertSupthaveeRolePermissionAction({
        roleCode: role.role_code,
        roleNameTh: roleName,
        description,
        defaultLandingPath: landing,
        modules: next,
      });
      if (!saved.success) {
        const fallback = await updateRoleAccessibleModules(role.role_code, next);
        if (!fallback.success) {
          toast.error(saved.error ?? fallback.error ?? "บันทึกสิทธิ์บทบาทไม่สำเร็จ");
          return;
        }
      }
      toast.success(`อัปเดตสิทธิ์ของ ${roleName} แล้ว`);
      router.refresh();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "บันทึกสิทธิ์บทบาทไม่สำเร็จ",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <AccordionItem value={role.role_code} className="px-4">
      <AccordionTrigger>
        <span className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
          <span className="truncate font-semibold text-slate-900">
            {role.role_name_th}
          </span>
          <span className="font-mono text-[11px] font-normal text-slate-400">
            {role.role_code}
          </span>
          <Badge className="w-fit border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-50">
            {grantedSubCount(modules)}/16 หน้าจอ · {grantedGuardCount(modules)}/7 ข้อ
          </Badge>
        </span>
      </AccordionTrigger>
      <AccordionContent>
        {isAdmin ? (
          <p className="mb-3 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-xs text-blue-800">
            บทบาท Admin มีสิทธิ์ทุกหน้าจอและกฎเหล็กเสมอ — ไม่สามารถปิดได้
          </p>
        ) : null}

        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`role-name-${role.role_code}`}>ชื่อบทบาทภาษาไทย</Label>
            <Input
              id={`role-name-${role.role_code}`}
              value={roleName}
              disabled={isSubmitting || isAdmin || lockedFnbRole}
              onChange={(event) => setRoleName(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`role-landing-${role.role_code}`}>หน้าแรกเริ่มต้นหลังล็อกอิน (Default Landing Screen)</Label>
            <Select
              id={`role-landing-${role.role_code}`}
              value={landing}
              disabled={isSubmitting || isAdmin || lockedFnbRole}
              onChange={(event) => setLanding(event.target.value)}
            >
              {SUPTHAVEE_LANDING_PATH_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor={`role-desc-${role.role_code}`}>คำอธิบายบทบาท</Label>
            <Input
              id={`role-desc-${role.role_code}`}
              value={description}
              disabled={isSubmitting || isAdmin || lockedFnbRole}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
        </div>

        <p className="mb-2 text-sm font-semibold text-slate-800">
          ส่วนที่ 1: สิทธิ์เข้าถึงเมนูและหน้าจอย่อย (16 หน้าจอ แยกตาม 6 หมวด)
        </p>
        <div className="space-y-4">
          {SUPTHAVEE_SUB_MODULE_GROUPS.map((group) => (
            <div key={group.title} className="rounded-xl border border-slate-100 bg-slate-50 p-3">
              <p className="mb-2 text-xs font-semibold text-slate-600">{group.title}</p>
              <ul className="space-y-2">
                {group.keys.map((key) => (
                  <li key={key} className="flex items-center justify-between gap-3 rounded-lg bg-white px-3 py-2">
                    <label htmlFor={`role-${role.role_code}-${key}`} className="text-sm text-slate-800">
                      {SUPTHAVEE_SUB_MODULE_LABELS[key]}
                    </label>
                    <Switch
                      id={`role-${role.role_code}-${key}`}
                      checked={modules.sub_modules?.[key] === true}
                      disabled={isSubmitting || isAdmin || lockedFnbRole}
                      onCheckedChange={(checked) => toggleSub(key, checked)}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <p className="mb-2 mt-4 text-sm font-semibold text-slate-800">
          ส่วนที่ 2: กฎเหล็กควบคุมความลับและธุรกรรม (7 Guardrails)
        </p>
        <ul className="space-y-2 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
          {SUPTHAVEE_GUARDRAIL_KEYS.map((key) => (
            <li key={key} className="flex items-center justify-between gap-3 rounded-lg bg-white px-3 py-2">
              <label htmlFor={`role-${role.role_code}-${key}`} className="text-sm text-slate-800">
                {SUPTHAVEE_GUARDRAIL_LABELS[key]}
              </label>
              <Switch
                id={`role-${role.role_code}-${key}`}
                checked={modules.guardrails?.[key] === true}
                disabled={isSubmitting || isAdmin || lockedFnbRole}
                onCheckedChange={(checked) => toggleGuard(key, checked)}
              />
            </li>
          ))}
        </ul>

        {!isAdmin && !lockedFnbRole ? (
          <div className="mt-4 flex justify-end">
            <Button
              type="button"
              disabled={isSubmitting}
              aria-busy={isSubmitting}
              onClick={handleSave}
              className="gap-2"
            >
              <Shield className="size-4" />
              {isSubmitting ? "กำลังบันทึก..." : "บันทึกสิทธิ์บทบาท"}
            </Button>
          </div>
        ) : null}
      </AccordionContent>
    </AccordionItem>
  );
}
