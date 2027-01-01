"use client";

import { EnterpriseAnnualCalendar } from "@/components/shared/calendar/enterprise-annual-calendar";
import type { WfmScheduleWorkspace } from "@/types/fnb-wfm";

export function HolidayBoard({ payload }: { payload: WfmScheduleWorkspace }) {
  return (
    <EnterpriseAnnualCalendar
      scope={payload.brand}
      initialYear={payload.year}
      accentColor={payload.brand === "CHATORN" ? "maroon" : "red"}
    />
  );
}
