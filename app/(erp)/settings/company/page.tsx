import { Building2 } from "lucide-react";
import Link from "next/link";
import { getSystemSettings } from "@/lib/actions/settings";
import { CompanySettingsForm } from "@/components/settings/CompanySettingsForm";
import { EnterpriseAnnualCalendar } from "@/components/shared/calendar/enterprise-annual-calendar";
import {
  PageModeTabs,
  SETTINGS_HUB_TABS,
} from "@/components/shared/page-mode-tabs";

/** บังคับไม่ให้ Next.js cache ข้อมูลตั้งค่าบริษัท */
export const dynamic = "force-dynamic";

export default async function CompanySettingsPage({ searchParams }: { searchParams?: Promise<{ tab?: string }> }) {
  const params = searchParams ? await searchParams : {};
  const activeView = params.tab === "calendar" ? "calendar" : "profile";
  const result = await getSystemSettings();

  return (
    <div className="flex flex-col gap-6 p-6">
      <PageModeTabs
        tabs={SETTINGS_HUB_TABS}
        activeKey="company"
        ariaLabel="ตั้งค่าระบบและข้อมูลหลัก"
      />
      <div className="flex flex-wrap gap-2">
        <Link href="/settings/company" className={`rounded-full px-4 py-2 text-sm font-semibold ${activeView === "profile" ? "bg-blue-700 text-white" : "bg-slate-100 text-slate-700"}`}>
          🏢 ข้อมูลบริษัท & คลังสินค้า
        </Link>
        <Link href="/settings/company?tab=calendar" className={`rounded-full px-4 py-2 text-sm font-semibold ${activeView === "calendar" ? "bg-blue-700 text-white" : "bg-slate-100 text-slate-700"}`}>
          📅 ปฏิทินวันทำการ & วันหยุดประจำปี (เชื่อมบอท LINE #เวลาทำการ)
        </Link>
      </div>
      {activeView === "calendar" ? (
        <EnterpriseAnnualCalendar scope="SUPTHAVEE" accentColor="blue" />
      ) : (
        <>
          <div className="flex flex-col gap-2">
            <h1 className="flex items-center gap-2 text-3xl font-bold tracking-tight text-slate-900">
              <Building2 className="h-8 w-8 text-blue-600" />
              ตั้งค่าข้อมูลบริษัท
            </h1>
            <p className="text-slate-500">
              จัดการชื่อ ที่อยู่ เลขภาษี อีเมล และอัตรา VAT มาตรฐาน
              ให้เป็น Single Source of Truth ของทั้งระบบ
            </p>
          </div>

          {!result.success ? (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {result.error}
            </div>
          ) : (
            <CompanySettingsForm initialData={result.data} />
          )}
        </>
      )}
    </div>
  );
}
