"use client";

import { cn } from "@/lib/utils";
import {
  UNIT_PRICE_ROUNDING_RULES,
  unitPriceRoundingRuleLabel,
  type UnitPriceRoundingRule,
} from "@/lib/utils/pricing";
import {
  vendorCalcModeLabel,
  type VendorCalcMode,
  type VendorCalcQuote,
  type VendorUnitRuleQuote,
} from "@/lib/utils/vendor-calc-mode";

function formatBaht(value: number): string {
  return value.toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function VendorCalcModeBar({
  mode,
  quotes,
  disabled = false,
  onChange,
  unitRoundingRule,
  unitRuleQuotes,
  onUnitRoundingRuleChange,
}: {
  mode: VendorCalcMode;
  quotes: VendorCalcQuote[];
  disabled?: boolean;
  onChange: (mode: VendorCalcMode) => void;
  unitRoundingRule?: UnitPriceRoundingRule;
  unitRuleQuotes?: VendorUnitRuleQuote[];
  onUnitRoundingRuleChange?: (rule: UnitPriceRoundingRule) => void;
}) {
  const showUnitRules = Boolean(onUnitRoundingRuleChange && unitRoundingRule);
  return (
    <div className="mt-3 space-y-2">
      {showUnitRules ? (
        <div className="space-y-1.5">
          <p className="text-[11px] font-semibold text-slate-600">เกณฑ์ปัดเศษราคาต่อตัวหลังหัก %</p>
          <div className="flex flex-wrap gap-1.5">
            {UNIT_PRICE_ROUNDING_RULES.map((rule) => {
              const quote = unitRuleQuotes?.find((item) => item.rule === rule);
              const active = rule === unitRoundingRule;
              return (
                <button
                  key={rule}
                  type="button"
                  disabled={disabled}
                  title={unitPriceRoundingRuleLabel(rule)}
                  onClick={() => onUnitRoundingRuleChange?.(rule)}
                  className={cn(
                    "rounded-lg border px-2.5 py-1 text-left text-[11px] font-semibold leading-snug",
                    active
                      ? "border-sky-700 bg-sky-700 text-white"
                      : "border-sky-200 bg-white text-sky-950 hover:bg-sky-50",
                    disabled && "cursor-not-allowed opacity-60",
                  )}
                >
                  {unitPriceRoundingRuleLabel(rule)}
                  {quote ? ` · ฿${formatBaht(quote.grandTotal)}` : ""}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        {quotes.map((quote) => {
          const active = quote.mode === mode;
          const label =
            quote.mode === "UNIT_4DEC"
              ? "วิธีคิด: ทศนิยม 4 ตำแหน่ง"
              : `วิธีคิด: ${vendorCalcModeLabel(quote.mode)} (฿${formatBaht(quote.grandTotal)})`;
          return (
            <button
              key={quote.mode}
              type="button"
              disabled={disabled}
              title={
                quote.mode === "UNIT_4DEC"
                  ? `ยอดตามโหมดนี้ ฿${formatBaht(quote.grandTotal)}`
                  : label
              }
              onClick={() => onChange(quote.mode)}
              className={cn(
                "rounded-lg border px-2.5 py-1 text-left text-[11px] font-semibold leading-snug",
                active
                  ? "border-violet-600 bg-violet-600 text-white"
                  : "border-violet-200 bg-white text-violet-900 hover:bg-violet-50",
                disabled && "cursor-not-allowed opacity-60",
              )}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
