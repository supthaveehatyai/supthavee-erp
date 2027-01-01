export type EnterpriseCalendarScope = "SUPTHAVEE" | "LUCKY_CUP" | "CHATORN";

export type EnterpriseOperatingMode = "STORE_CLOSED" | "CUSTOM_HOURS" | "OPEN_HOLIDAY_RATE";

export type EnterpriseCompensationPolicy = "EXTRA_PAY" | "COMP_OFF_ONLY" | "EXTRA_PAY_OR_COMP_OFF";

export type EnterpriseCalendarDay = {
  id: string;
  scopeCode: EnterpriseCalendarScope;
  calendarDate: string;
  titleTh: string;
  operatingMode: EnterpriseOperatingMode;
  branchCodes: string[];
  customOpenTime: string | null;
  customCloseTime: string | null;
  dailyWagePaidWhenClosed: boolean;
  compensationPolicy: EnterpriseCompensationPolicy;
  ftExtraPayMultiplier: number;
  ptPayMultiplier: number;
  ptFlatBonusThb: number;
  notes: string;
  isActive: boolean;
};

export type EnterpriseCalendarBranchOption = { code: string; name: string };
