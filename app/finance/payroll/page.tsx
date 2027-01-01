import type { Metadata } from "next";
import { PayrollCenter } from "@/app/finance/payroll/payroll-center";
import { SupthaveePayrollHolidayStrip } from "@/components/shared/calendar/supthavee-payroll-holiday-strip";

export const metadata: Metadata = {
  title: "เงินเดือน / ประกันสังคม",
  description: "ระบบพนักงาน เงินเดือน และประกันสังคม",
};

export const dynamic = "force-dynamic";

export default function PayrollPage() {
  return (
    <>
      <div className="px-6 pt-4"><SupthaveePayrollHolidayStrip /></div>
      <PayrollCenter />
    </>
  );
}
