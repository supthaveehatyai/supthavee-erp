import type { Metadata } from "next";
import Link from "next/link";
import { Shield, Users } from "lucide-react";
import { getRolePermissions } from "@/lib/actions/role-permissions";
import {
  getAppRoles,
  getUsers,
  listSupthaveeEmployeesForIamAction,
  listSupthaveeGrantMeta,
} from "@/lib/actions/user.actions";
import type { ManagedUser, SupthaveeUserGrantMeta } from "@/types/user";
import {
  DATA_ACCESS_SCOPE_LABELS,
  USER_PROFILE_SEARCH_PARAM,
} from "@/types/user";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  PageModeTabs,
  SETTINGS_HUB_TABS,
} from "@/components/shared/page-mode-tabs";
import { CreateUserDialog, UnlinkedEmployeeLoginBar } from "./create-user-dialog";
import { RolePermissionsPanel } from "./role-permissions-panel";
import { SupthaveeIdCardStatusCell, UserProfileFormSheet } from "./user-profile-form-sheet";
import { UserRowActions } from "./user-row-actions";

export const dynamic = "force-dynamic";

interface PageProps {
  searchParams: Promise<{
    [key: string]: string | string[] | undefined;
  }>;
}

function readSearchParam(
  params: Record<string, string | string[] | undefined>,
  key: string,
): string | undefined {
  const value = params[key];
  if (Array.isArray(value)) return value[0]?.trim() || undefined;
  return value?.trim() || undefined;
}

export const metadata: Metadata = {
  title: "จัดการผู้ใช้งาน | User Management",
  description:
    "สร้างและจัดการผู้ใช้งาน ERP ด้วย PIN + ABAC Data Access Scope / Approval Limit (Admin only)",
};

function StatusBadge({ active }: { active: boolean }) {
  if (active) {
    return (
      <Badge className="border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-50">
        Active
      </Badge>
    );
  }
  return (
    <Badge className="border-red-200 bg-red-50 text-red-700 hover:bg-red-50">
      Inactive
    </Badge>
  );
}

function isLocked(meta: SupthaveeUserGrantMeta | undefined): boolean {
  if (!meta) return false;
  if (meta.lockedUntil && Date.parse(meta.lockedUntil) > Date.now()) return true;
  return false;
}

function formatThaiDateTime(value: string | null | undefined): string {
  if (!value) return "ยังไม่เคยเข้าใช้";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "ยังไม่เคยเข้าใช้";
  return new Intl.DateTimeFormat("th-TH", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Bangkok",
  }).format(date);
}

function scopeClass(scope: ManagedUser["data_access_scope"]): string {
  if (scope === "ALL") return "border-blue-200 bg-blue-50 text-blue-800";
  if (scope === "TEAM") return "border-sky-200 bg-sky-50 text-sky-800";
  return "border-slate-200 bg-slate-50 text-slate-700";
}

function UsersTable({
  users,
  meta,
}: {
  users: ManagedUser[];
  meta: Record<string, SupthaveeUserGrantMeta>;
}) {
  if (users.length === 0) {
    return (
      <p className="px-2 py-10 text-center text-sm text-slate-500">
        ยังไม่มีผู้ใช้งานในระบบ — กด &quot;สร้างผู้ใช้งานใหม่&quot; เพื่อเริ่มต้น
      </p>
    );
  }

  return (
    <div className="w-full overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>พนักงาน & รหัส EMP</TableHead>
            <TableHead>Username & ความปลอดภัย PIN</TableHead>
            <TableHead>บทบาท & หน้าแรก</TableHead>
            <TableHead>ขอบเขตข้อมูล & สิทธิ์ดูทุน</TableHead>
            <TableHead className="text-right">เพดานอนุมัติ (บาท)</TableHead>
            <TableHead>สถานะ</TableHead>
            <TableHead className="text-right">จัดการ</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {users.map((user) => {
            const grant = meta[user.id];
            const locked = isLocked(grant);
            return (
              <TableRow
                key={user.id}
                className={user.is_active ? undefined : "bg-slate-50/80"}
              >
                <TableCell className="align-top">
                  <Link
                    href={`/settings/users?${USER_PROFILE_SEARCH_PARAM}=${encodeURIComponent(user.id)}`}
                    className="font-medium text-slate-900 hover:text-blue-700 hover:underline"
                  >
                    {user.full_name}
                  </Link>
                  {grant?.nickname ? (
                    <p className="mt-1 text-xs text-slate-500">ชื่อเล่น {grant.nickname}</p>
                  ) : null}
                  <p className="mt-1">
                    {grant?.linkedEmpCode ? (
                      <span className="inline-flex rounded-md bg-sky-50 px-1.5 py-0.5 text-[11px] font-semibold text-sky-800">
                        {grant.linkedEmpCode}
                        {grant.positionTitle ? ` · ${grant.positionTitle}` : ""}
                      </span>
                    ) : (
                      <span className="text-[11px] text-slate-400">ยังไม่ผูกทะเบียนพนักงาน</span>
                    )}
                  </p>
                  <SupthaveeIdCardStatusCell
                    userId={user.id}
                    hasIdCardImage={grant?.hasIdCardImage === true}
                    citizenIdMasked={grant?.citizenIdMasked ?? null}
                  />
                </TableCell>
                <TableCell className="align-top text-xs text-slate-700">
                  <p className="font-semibold text-slate-900">{grant?.username || "—"}</p>
                  {locked ? (
                    <p className="font-semibold text-red-700">🔒 ถูกล็อกชั่วคราว</p>
                  ) : (
                    <p className={grant?.mustChangePin ? "text-amber-700" : "text-emerald-700"}>
                      {grant?.mustChangePin ? "รอเปลี่ยนจาก 555555" : "ตั้งรหัสส่วนตัวแล้ว"}
                    </p>
                  )}
                  <p className="mt-1 text-[11px] text-slate-500">
                    เข้าใช้ล่าสุด {formatThaiDateTime(grant?.lastLoginAt)}
                  </p>
                </TableCell>
                <TableCell className="align-top">
                  <p className="text-sm font-medium text-slate-800">{user.role_name_th}</p>
                  <p className="font-mono text-[11px] text-slate-400">{user.role_code}</p>
                  <p className="mt-1 text-[11px] text-slate-600">
                    หน้าแรก: {grant?.defaultLandingPath || "ตามบทบาท"}
                  </p>
                </TableCell>
                <TableCell className="align-top">
                  <span className={`inline-flex rounded-md border px-1.5 py-0.5 text-[11px] font-semibold ${scopeClass(user.data_access_scope)}`}>
                    {DATA_ACCESS_SCOPE_LABELS[user.data_access_scope]}
                  </span>
                  <p className="mt-1 text-[11px] text-slate-600">
                    {grant?.canViewCostPrice ? "👁️ เห็นทุน TAS 2" : "🙈 ซ่อนราคาทุน"}
                  </p>
                </TableCell>
                <TableCell className="text-right font-mono text-sm tabular-nums text-slate-800">
                  {new Intl.NumberFormat("th-TH", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  }).format(user.approval_limit)}
                </TableCell>
                <TableCell className="align-middle">
                  <StatusBadge active={user.is_active} />
                </TableCell>
                <TableCell className="text-right align-middle">
                  <div className="flex justify-end">
                    <UserRowActions user={user} locked={locked || (grant?.failedLoginCount ?? 0) > 0} />
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

export default async function UsersSettingsPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const profileUserId = readSearchParam(params, USER_PROFILE_SEARCH_PARAM) ?? "";
  const requestedTab = readSearchParam(params, "tab");
  const tab = requestedTab === "roles" ? "roles" : "users";

  const [usersResult, rolesResult, permissionsResult, grantMeta, employees] = await Promise.all([
    getUsers(),
    getAppRoles(),
    getRolePermissions(),
    listSupthaveeGrantMeta(),
    listSupthaveeEmployeesForIamAction(),
  ]);
  const supthaveeRoles = rolesResult.data.filter((role) => !role.role_code.startsWith("fnb_"));
  const supthaveePermissions = permissionsResult.data.filter((role) => !role.role_code.startsWith("fnb_"));
  const supthaveeUsers = usersResult.data.filter((user) => {
    const grant = grantMeta[user.id];
    if (user.role_code.startsWith("fnb_")) return false;
    if (!grant) return true;
    return grant.workspaces.includes("supthavee");
  });

  const profileUser = profileUserId
    ? (supthaveeUsers.find((row) => row.id === profileUserId) ?? null)
    : null;
  const profileError =
    profileUserId && !profileUser
      ? "ไม่พบผู้ใช้ที่ต้องการแก้ไขโปรไฟล์"
      : null;

  const activeUsers = supthaveeUsers.filter((user) => user.is_active).length;
  const builtinRoles = supthaveePermissions.filter((role) => role.is_system_builtin !== false).length;
  const pendingPin = supthaveeUsers.filter((user) => grantMeta[user.id]?.mustChangePin).length;
  const unlinkedEmployees = employees.filter((row) => row.is_active && !row.linked_user_id).length;

  return (
    <div className="flex flex-col gap-6 p-6">
      <PageModeTabs
        tabs={SETTINGS_HUB_TABS}
        activeKey="users"
        ariaLabel="ตั้งค่าระบบและข้อมูลหลัก"
      />
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-2">
          <h1 className="flex items-center gap-2 text-3xl font-bold tracking-tight text-slate-900">
            <Users className="h-8 w-8 text-blue-600" />
            จัดการผู้ใช้งาน
          </h1>
          <p className="text-slate-500">
            ผู้ใช้งาน ทะเบียนพนักงาน และตารางสิทธิ์ 2 มิติของทรัพย์ทวี — เฉพาะ Admin
          </p>
        </div>
        {tab === "users" ? (
          <CreateUserDialog roles={supthaveeRoles} employees={employees} />
        ) : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Card className="border-slate-200 shadow-sm">
          <CardHeader className="pb-2">
            <CardDescription>ผู้ใช้ Active</CardDescription>
            <CardTitle className="text-2xl">{activeUsers}</CardTitle>
          </CardHeader>
        </Card>
        <Card className="border-slate-200 shadow-sm">
          <CardHeader className="pb-2">
            <CardDescription>บทบาทมาตรฐาน</CardDescription>
            <CardTitle className="text-2xl">{builtinRoles || supthaveePermissions.length}</CardTitle>
          </CardHeader>
        </Card>
        <Card className="border-slate-200 shadow-sm">
          <CardHeader className="pb-2">
            <CardDescription>รอตั้ง PIN ใหม่</CardDescription>
            <CardTitle className="text-2xl">{pendingPin}</CardTitle>
          </CardHeader>
        </Card>
        <Card className="border-slate-200 shadow-sm">
          <CardHeader className="pb-2">
            <CardDescription>พนักงานยังไม่มีรหัสล็อกอิน</CardDescription>
            <CardTitle className="text-2xl">{unlinkedEmployees}</CardTitle>
          </CardHeader>
        </Card>
      </div>

      <div className="flex flex-wrap gap-2">
        <Link
          href="/settings/users"
          className={`inline-flex h-10 items-center rounded-xl px-4 text-sm font-semibold transition ${
            tab === "users"
              ? "bg-blue-600 text-white shadow-sm"
              : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          ผู้ใช้งาน
        </Link>
        <Link
          href="/settings/users?tab=roles"
          className={`inline-flex h-10 items-center gap-2 rounded-xl px-4 text-sm font-semibold transition ${
            tab === "roles"
              ? "bg-blue-600 text-white shadow-sm"
              : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          <Shield className="size-4" />
          จัดการสิทธิ์ระดับบทบาท (Role Permissions)
        </Link>
      </div>

      {tab === "users" ? (
        <>
          {!usersResult.success ? (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {usersResult.error}
            </div>
          ) : null}

          {!rolesResult.success ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              โหลดรายการสิทธิ์ไม่สำเร็จ: {rolesResult.error}
            </div>
          ) : null}

          <UnlinkedEmployeeLoginBar employees={employees} roles={supthaveeRoles} />

          <Card className="border-slate-200 shadow-sm">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">รายชื่อผู้ใช้งาน</CardTitle>
              <CardDescription>
                {supthaveeUsers.length} คน · Inactive = ระงับสิทธิ์
                (ไม่ลบประวัติ)
              </CardDescription>
            </CardHeader>
            <CardContent className="px-0 sm:px-6">
              <UsersTable users={supthaveeUsers} meta={grantMeta} />
            </CardContent>
          </Card>
        </>
      ) : (
        <>
          {!permissionsResult.success ? (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {permissionsResult.error}
            </div>
          ) : null}

          <Card className="border-slate-200 shadow-sm">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                ตารางจัดการสิทธิ์ 2 มิติ (Sub-Module Access + Guardrails)
              </CardTitle>
              <CardDescription>
                เปิด/ปิด 16 หน้าจอย่อย และ 7 กฎเหล็กต่อบทบาทในตาราง app_roles
              </CardDescription>
            </CardHeader>
            <CardContent>
              <RolePermissionsPanel roles={supthaveePermissions} />
            </CardContent>
          </Card>
        </>
      )}

      <UserProfileFormSheet
        user={profileUser}
        error={profileError}
        closeHref="/settings/users"
        roles={supthaveeRoles}
        meta={profileUser ? grantMeta[profileUser.id] ?? null : null}
        employees={employees}
      />
    </div>
  );
}
