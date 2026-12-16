import "server-only";

import { schemaAdmin } from "@/lib/holding/schema-db";
import { createClient } from "@/lib/supabase/server-admin";
import { digitsOnly } from "@/lib/fnb/thai-national-id";
import type { FnbIdentityCheck, FnbIdentityMatch } from "@/types/fnb-onboarding";

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function num(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function matchOf(row: Record<string, unknown>, source: "fnb" | "public"): FnbIdentityMatch {
  return {
    id: text(row.id),
    full_name: text(row.full_name_th || row.full_name),
    nickname: text(row.nickname),
    username: text(row.username),
    brand_code: text(row.brand_code),
    employment_status: text(row.employment_status || (row.is_active === false ? "INACTIVE" : "ACTIVE")),
    rehire_eligibility: text(row.rehire_eligibility) || "ELIGIBLE",
    hire_cycle_count: num(row.hire_cycle_count),
    resignation_reason_note: text(row.resignation_reason_note || row.resignation_reason),
    source,
  };
}

export async function findFnbIdentityMatches(input: {
  brand: "LUCKY_CUP" | "CHATORN";
  nationalId: string;
  fullNameTh: string;
  excludeEmployeeId?: string | null;
}): Promise<FnbIdentityCheck> {
  const nationalId = digitsOnly(input.nationalId);
  const name = input.fullNameTh.trim();
  const [lucky, chatorn] = await Promise.all([
    schemaAdmin().schema("fnb").from("employees").select("id, full_name_th, nickname, username, national_id, citizen_id, employment_status, rehire_eligibility, hire_cycle_count, resignation_reason_note, brand_code").eq("brand_code", "LUCKY_CUP"),
    schemaAdmin().schema("fnb").from("employees").select("id, full_name_th, nickname, username, national_id, citizen_id, employment_status, rehire_eligibility, hire_cycle_count, resignation_reason_note, brand_code").eq("brand_code", "CHATORN"),
  ]);
  const rows = [...(Array.isArray(lucky.data) ? lucky.data : []), ...(Array.isArray(chatorn.data) ? chatorn.data : [])] as Record<string, unknown>[];
  const hits = rows.filter((row) => {
    if (text(row.id) === text(input.excludeEmployeeId)) return false;
    const idHit = nationalId.length === 13 && (digitsOnly(text(row.national_id)) === nationalId || digitsOnly(text(row.citizen_id)) === nationalId);
    const nameHit = name.length > 0 && text(row.full_name_th) === name;
    return idHit || nameHit;
  }).map((row) => matchOf(row, "fnb"));
  const same = hits.filter((row) => row.brand_code === input.brand);
  const cross = hits.filter((row) => row.brand_code !== input.brand);
  let publicMatch: FnbIdentityMatch | null = null;
  if (nationalId.length === 13) {
    const listed = await (createClient() as unknown as {
      from: (table: "mst_employees") => {
        select: (columns: string) => {
          eq: (column: string, value: string) => {
            limit: (count: number) => Promise<{ data: unknown; error: { message?: string } | null }>;
          };
        };
      };
    }).from("mst_employees").select("id, full_name, citizen_id, is_active").eq("citizen_id", nationalId).limit(3);
    const first = Array.isArray(listed.data) ? listed.data[0] as Record<string, unknown> | undefined : undefined;
    if (first) publicMatch = matchOf(first, "public");
  }
  return {
    checksum_ok: nationalId.length === 13,
    same_brand_active: same.find((row) => row.employment_status === "ACTIVE") ?? null,
    same_brand_former: same.find((row) => row.employment_status !== "ACTIVE") ?? null,
    cross_brand: publicMatch ? [...cross, publicMatch] : cross,
  };
}

export async function usernameTaken(username: string, excludeEmployeeId: string | null, excludeUserId: string | null = null): Promise<boolean> {
  const clean = text(username).toLowerCase();
  if (!clean) return false;
  const listed = await schemaAdmin().schema("fnb").from("employees").select("id, user_id, username").eq("username", clean).limit(8);
  const employeeHit = (Array.isArray(listed.data) ? listed.data as Record<string, unknown>[] : []).some((row) => {
    if (excludeEmployeeId && text(row.id) === text(excludeEmployeeId)) return false;
    if (excludeUserId && text(row.user_id) === text(excludeUserId)) return false;
    return true;
  });
  if (employeeHit) return true;
  const grants = await schemaAdmin().schema("holding").from("user_workspace_grants").select("user_id, username").eq("username", clean).limit(8);
  return (Array.isArray(grants.data) ? grants.data as Record<string, unknown>[] : []).some((row) => {
    if (excludeUserId && text(row.user_id) === text(excludeUserId)) return false;
    return true;
  });
}

export async function nextAvailableUsername(baseUsername: string, excludeEmployeeId: string | null, excludeUserId: string | null = null): Promise<{ taken: boolean; suggested: string }> {
  const base = text(baseUsername).toLowerCase();
  if (!base) return { taken: false, suggested: "" };
  if (!(await usernameTaken(base, excludeEmployeeId, excludeUserId))) return { taken: false, suggested: base };
  const stem = base.replace(/\d+$/, "") || base;
  for (let suffix = 2; suffix <= 99; suffix += 1) {
    const candidate = `${stem}${suffix}`.slice(0, 32);
    if (!(await usernameTaken(candidate, excludeEmployeeId, excludeUserId))) return { taken: true, suggested: candidate };
  }
  return { taken: true, suggested: `${stem}99`.slice(0, 32) };
}
