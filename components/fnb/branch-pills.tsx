"use client";

import { useEffect, useRef } from "react";
import type { FnbBranchOption } from "@/types/fnb";

const BRANCH_MEMORY_PAGES = ["/fnb/operations", "/fnb/schedule", "/fnb/sop-settings", "/fnb/inventory"];
const OVERVIEW_PAGES = ["/fnb/approvals", "/fnb/audit", "/fnb/analytics", "/fnb/procurement", "/fnb/people"];

export function fnbPageRemembersBranch(pathname: string) {
  return BRANCH_MEMORY_PAGES.includes(pathname);
}

export function fnbBranchStorageKey(brand: string, _actor?: string) {
  return `fnb-active-branch:${brand}`;
}

export function readStoredFnbBranch(brand: string): string {
  if (typeof window === "undefined" || !brand) return "";
  return localStorage.getItem(fnbBranchStorageKey(brand)) || "";
}

export function writeStoredFnbBranch(brand: string, branchCode: string) {
  if (typeof window === "undefined" || !brand || !branchCode || branchCode === "ALL") return;
  localStorage.setItem(fnbBranchStorageKey(brand), branchCode);
}

export function fnbDesktopHref(href: string, brand: string, storedBranch: string) {
  const [path, existing = ""] = href.split("?");
  if (!path.startsWith("/fnb")) return href;
  const params = new URLSearchParams(existing);
  params.set("brand", brand);
  if (OVERVIEW_PAGES.includes(path)) params.delete("branch");
  else if (storedBranch && BRANCH_MEMORY_PAGES.includes(path)) params.set("branch", storedBranch);
  return `${path}?${params.toString()}`;
}

export function BranchPills({
  branches,
  active,
  onPick,
  allowAll = false,
}: {
  branches: Pick<FnbBranchOption, "branch_code" | "branch_name_th">[];
  active: string;
  onPick: (code: string) => void;
  allowAll?: boolean;
}) {
  if (!branches.length && !allowAll) return null;
  function pill(code: string, label: string) {
    const selected = active === code;
    return (
      <button
        key={code}
        type="button"
        className={`min-h-9 rounded-full px-3 py-1.5 text-left text-xs font-semibold ${selected ? "bg-[var(--fnb-brand)] text-white" : "bg-white text-slate-900 ring-1 ring-slate-300"}`}
        onClick={() => onPick(code)}
      >
        {label}
      </button>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      {allowAll ? pill("ALL", "🌐 ทุกสาขา") : null}
      {branches.map((item) => pill(item.branch_code, `📍 ${item.branch_code} · ${item.branch_name_th}`))}
    </div>
  );
}

export function useStoredBranch(
  storageKey: string,
  branches: { branch_code: string }[],
  onPick: (code: string) => void,
) {
  const once = useRef(false);
  useEffect(() => {
    if (!storageKey || once.current || branches.length === 0) return;
    once.current = true;
    if (new URLSearchParams(window.location.search).get("branch")) return;
    const saved = localStorage.getItem(storageKey);
    if (saved && saved !== "ALL" && branches.some((item) => item.branch_code === saved)) onPick(saved);
  }, [branches, onPick, storageKey]);
}
