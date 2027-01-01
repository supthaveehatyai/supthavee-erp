"use client";

import { useEffect, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { BranchPills, fnbPageRemembersBranch, readStoredFnbBranch, writeStoredFnbBranch } from "@/components/fnb/branch-pills";
import { LiffMobileSimulatorModal } from "@/components/fnb/liff-mobile-simulator-modal";
import { FNB_BRAND_THEME, type FnbBrandCode } from "@/types/fnb";

type ScopeBranch = { branch_code: string; branch_name_th: string; brand_code?: string };

export function FnbBrandBar({
  isSuperAdmin,
  brand,
  branches,
  allowAll = false,
  masterScope = false,
  includeAllBrand = false,
  brandScope,
  allowedBrands,
}: {
  isSuperAdmin: boolean;
  brand: FnbBrandCode;
  branches?: ScopeBranch[];
  allowAll?: boolean;
  masterScope?: boolean;
  includeAllBrand?: boolean;
  brandScope?: "ALL" | FnbBrandCode;
  allowedBrands?: FnbBrandCode[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const visibleBranches = useMemo(
    () => (branches ?? []).filter((item) => !item.brand_code || !brandScope || brandScope === "ALL" || item.brand_code === brandScope),
    [branches, brandScope],
  );
  const activeBranch = params.get("branch") || (allowAll ? "ALL" : "");
  const activeBrand = brandScope ?? brand;
  const branchParam = params.get("branch") || "";
  const branchCodes = visibleBranches.map((item) => item.branch_code).join("|");

  useEffect(() => {
    if (masterScope || !branchCodes || branchParam || !fnbPageRemembersBranch(pathname)) return;
    const saved = readStoredFnbBranch(brand);
    const known = visibleBranches.some((item) => item.branch_code === saved);
    const next = known ? saved : (allowAll ? "ALL" : visibleBranches[0]?.branch_code || "");
    if (!next) return;
    const query = new URLSearchParams(params.toString());
    if (!query.get("brand")) query.set("brand", activeBrand === "ALL" ? brand : String(activeBrand));
    query.set("branch", next);
    router.replace(`${pathname}?${query.toString()}`);
  }, [activeBrand, allowAll, branchCodes, branchParam, brand, masterScope, pathname, router, params, visibleBranches]);

  function chooseBrand(next: FnbBrandCode | "ALL") {
    const query = new URLSearchParams(params.toString());
    query.set("brand", next);
    query.delete("branch");
    router.replace(`${pathname}?${query.toString()}`);
  }

  function pickBranch(code: string) {
    const row = visibleBranches.find((item) => item.branch_code === code);
    if (code !== "ALL") writeStoredFnbBranch(row?.brand_code || brand, code);
    const query = new URLSearchParams(params.toString());
    if (!query.get("brand")) query.set("brand", activeBrand === "ALL" ? brand : activeBrand);
    query.set("branch", code);
    router.replace(`${pathname}?${query.toString()}`);
  }

  const effectiveBrands: FnbBrandCode[] = allowedBrands && allowedBrands.length > 0 ? allowedBrands : isSuperAdmin ? ["LUCKY_CUP", "CHATORN"] : [brand];
  const showBrand = isSuperAdmin || effectiveBrands.length > 1;
  const showBranches = !masterScope && visibleBranches.length > 0;
  if (!showBrand && !showBranches && !masterScope && !isSuperAdmin) return null;

  return (
    <div className="flex flex-wrap items-center gap-3">
      {showBrand ? (
        <div className="flex flex-wrap gap-2">
          {includeAllBrand && effectiveBrands.length > 1 ? (
            <button type="button" onClick={() => chooseBrand("ALL")} className={`rounded-full px-4 py-2 text-sm font-semibold ${activeBrand === "ALL" ? "bg-slate-900 text-white" : "border border-slate-300 bg-white text-slate-800"}`}>ทั้งหมด</button>
          ) : null}
          {effectiveBrands.includes("LUCKY_CUP") ? (
            <button type="button" onClick={() => chooseBrand("LUCKY_CUP")} className={`rounded-full px-4 py-2 text-sm font-semibold ${activeBrand === "LUCKY_CUP" ? "bg-[#DC2626] text-white" : "border border-[#DC2626] bg-white text-[#DC2626]"}`}>{FNB_BRAND_THEME.LUCKY_CUP.badge}</button>
          ) : null}
          {effectiveBrands.includes("CHATORN") ? (
            <button type="button" onClick={() => chooseBrand("CHATORN")} className={`rounded-full px-4 py-2 text-sm font-semibold ${activeBrand === "CHATORN" ? "bg-[#6B0F1A] text-white hover:bg-[#520B13]" : "border border-[#6B0F1A] bg-white text-[#6B0F1A]"}`}>{FNB_BRAND_THEME.CHATORN.badge}</button>
          ) : null}
        </div>
      ) : null}
      {showBranches ? (
        <div className={showBrand ? "border-l border-slate-200 pl-3" : ""}>
          <BranchPills branches={visibleBranches} active={activeBranch} onPick={pickBranch} allowAll={allowAll} />
        </div>
      ) : null}
      {masterScope ? <p className={`${showBrand ? "border-l border-slate-200 pl-3" : ""} text-xs font-semibold text-slate-600`}>📌 มาตรฐานกลางใช้ร่วมทุกสาขาในแบรนด์</p> : null}
      {isSuperAdmin ? <div className="ml-auto"><LiffMobileSimulatorModal initialBrand={activeBrand === "CHATORN" ? "CHATORN" : "LUCKY_CUP"} initialBranch={activeBranch !== "ALL" ? activeBranch : undefined} allowedBrands={effectiveBrands} /></div> : null}
    </div>
  );
}
