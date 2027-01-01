import type { FnbBrandCode } from "@/types/fnb";

export type FnbExecScopeLike = { isSuperAdmin: boolean; workspaceRole?: string | null; assignedBrandCode?: string | null; hrAllowedBrandCodes?: readonly string[] | null };

export function allowedFnbBrandsOf(ctx: FnbExecScopeLike): FnbBrandCode[] {
  if (ctx.isSuperAdmin) return ["LUCKY_CUP", "CHATORN"];
  const seen = new Set<FnbBrandCode>();
  for (const brand of [...(ctx.hrAllowedBrandCodes ?? []), ctx.assignedBrandCode]) {
    if (brand === "LUCKY_CUP" || brand === "CHATORN") seen.add(brand);
  }
  const list = [...seen];
  return list.length > 0 ? list : ["LUCKY_CUP"];
}

export function isFnbExecutive(ctx: FnbExecScopeLike, brand?: string | null): boolean {
  if (ctx.isSuperAdmin) return true;
  if (ctx.workspaceRole !== "FNB_EXECUTIVE") return false;
  const brands = allowedFnbBrandsOf(ctx);
  if (!brand || brand === "ALL") return brands.length > 0;
  return brand === "CHATORN" || brand === "LUCKY_CUP" ? brands.includes(brand) : false;
}

export function resolveActiveBrand(canSwitchOrSuperAdmin: boolean, assignedBrand: string | null | undefined, requested: string | null | undefined, allowedBrands?: readonly FnbBrandCode[]): FnbBrandCode {
  if (allowedBrands && allowedBrands.length > 0) {
    if ((requested === "LUCKY_CUP" || requested === "CHATORN") && allowedBrands.includes(requested)) return requested;
    if ((assignedBrand === "LUCKY_CUP" || assignedBrand === "CHATORN") && allowedBrands.includes(assignedBrand)) return assignedBrand;
    return allowedBrands[0] || "LUCKY_CUP";
  }
  if (!canSwitchOrSuperAdmin) return assignedBrand === "CHATORN" ? "CHATORN" : "LUCKY_CUP";
  return requested === "CHATORN" ? "CHATORN" : "LUCKY_CUP";
}

export function fnbToneClass(brand: FnbBrandCode): string {
  return brand === "CHATORN" ? "fnb-chatorn" : "fnb-lucky";
}
