"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import type { FnbBranchRow } from "@/types/holding";
import type { ChatornReadinessSnapshot, FnbBranchKpi, FnbChangeRequestRow, FnbExpiryAlert, FnbParLevelRow, FnbWipCostRow } from "@/types/fnb";
import { ApprovalQueue } from "@/app/fnb/approval-queue";
import { formatFnbDateTH } from "@/lib/utils/fnb-format";

const CT_BNP_OPENING = "2026-12-26";

function daysUntil(iso: string): number {
  const target = new Date(`${iso.slice(0, 10)}T00:00:00+07:00`);
  return Math.ceil((target.getTime() - Date.now()) / 86400000);
}

function baht(amount: number): string {
  return `฿${amount.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function FnbHub({
  branches,
  kpis,
  schemaMessage,
  approvals,
  parAlerts,
  expiryAlerts,
  wipCosts,
  chatornReadiness,
}: {
  branches: FnbBranchRow[];
  kpis: FnbBranchKpi[];
  schemaMessage: string | null;
  initialTab: string;
  approvals: FnbChangeRequestRow[];
  parAlerts: FnbParLevelRow[];
  expiryAlerts: FnbExpiryAlert[];
  wipCosts: FnbWipCostRow[];
  chatornReadiness: ChatornReadinessSnapshot;
}) {
  const totals = useMemo(() => {
    const codes = new Set(branches.map((branch) => branch.branch_code));
    return kpis.filter((row) => codes.has(row.branch_code)).reduce(
      (sum, row) => ({
        todaySales: sum.todaySales + row.todaySales,
        monthSales: sum.monthSales + row.monthSales,
        cash: sum.cash + row.cash,
        qr: sum.qr + row.qr,
        lineman: sum.lineman + row.lineman,
        grab: sum.grab + row.grab,
        wasteCost: sum.wasteCost + row.wasteCost,
        pendingReimburse: sum.pendingReimburse + row.pendingReimburse,
      }),
      { todaySales: 0, monthSales: 0, cash: 0, qr: 0, lineman: 0, grab: 0, wasteCost: 0, pendingReimburse: 0 },
    );
  }, [kpis, branches]);

  return (
    <div className="space-y-5">
      <div>
        <p className="text-xs font-semibold text-red-700">FB</p>
        <h1 className="text-2xl font-bold text-slate-900">ภาพรวม & ยอดขาย 5 สาขา</h1>
        <p className="text-sm text-slate-500">Lucky Cup และชาทรตะโหมด รวม {branches.length} สาขา</p>
      </div>
      {schemaMessage ? <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{schemaMessage}</div> : null}
      <ChatornReadinessBoard snapshot={chatornReadiness} />
      <ApprovalQueue requests={approvals} />
      {parAlerts.length > 0 ? (
        <article className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-900">
          <h2 className="font-semibold">🚨 วัตถุดิบและของใช้ต่ำกว่าจุดสั่งซื้อ (ต้องสั่งเพิ่มด่วน)</h2>
          {parAlerts.map((row) => <p key={`${row.branch_code}-${row.item_id}`}>{row.branch_code} · {row.name_th || row.short_code} คงเหลือ {row.last_observed_count_qty ?? 0} จุดต่ำสุด {row.min_par_count_qty}</p>)}
        </article>
      ) : null}
      {expiryAlerts.length > 0 ? (
        <article className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <h2 className="font-semibold">⏰ แจ้งเตือนล็อตวัตถุดิบใกล้หมดอายุ (ล่วงหน้า 14 วัน / 7 วัน / หมดอายุ)</h2>
          {expiryAlerts.map((row, index) => <p key={`${row.branch_code}-${row.expiry_date}-${index}`}>{row.branch_code} · {row.name_th} หมดอายุ {formatFnbDateTH(row.expiry_date)} {row.days_left < 0 ? "หมดอายุแล้ว" : row.days_left <= 7 ? `อีก ${row.days_left} วัน` : `อีก ${row.days_left} วัน`}</p>)}
        </article>
      ) : null}
      {wipCosts.length > 0 ? (
        <article className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
          <h2 className="font-semibold">วิเคราะห์ต้นทุนเบิกทำเบส vs ความสูญเสียวันนี้</h2>
          {wipCosts.map((row) => <p key={row.branch_code}>{row.branch_code}: เบิก {baht(row.issued_cost)} · ขาย {baht(row.sold_cogs)} · ทิ้งปิดร้าน {baht(row.eod_waste)} · ตัดเต็มถุงครึ่งสูตร {baht(row.franchise_rule_cost)} · ของเสียหลายวัน {baht(row.multi_day_waste)} · ส่วนต่างบาร์ {baht(row.unexplained)}</p>)}
        </article>
      ) : null}
      <div className="grid gap-3 md:grid-cols-4">
        <Kpi label="ยอดขายวันนี้" value={baht(totals.todaySales)} />
        <Kpi label="ยอดขายเดือนนี้" value={baht(totals.monthSales)} />
        <Kpi label="สด / QR / LineMan / Grab" value={`${baht(totals.cash)} · ${baht(totals.qr)} · ${baht(totals.lineman)} · ${baht(totals.grab)}`} />
        <Kpi label="ทุนของทิ้งเดือนนี้" value={baht(totals.wasteCost)} />
        <Kpi label="รอคุณจวงโอนคืน" value={baht(totals.pendingReimburse)} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <BrandColumn title="🔴 Lucky Cup" frame="border-[#DC2626]" tint="bg-red-50" branches={branches.filter((branch) => branch.brand_code === "LUCKY_CUP")} />
        <BrandColumn title="🍷 ชาทรตะโหมด" frame="border-[#6B0F1A]" tint="bg-[#FDF2F4]" branches={branches.filter((branch) => branch.brand_code === "CHATORN")} />
      </div>
    </div>
  );
}

function ChatornReadinessBoard({ snapshot }: { snapshot: ChatornReadinessSnapshot }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="rounded-2xl border-2 border-[#6B0F1A] bg-[#FDF2F4] p-4">
      <button type="button" className="flex w-full items-center justify-between text-left" onClick={() => setOpen((value) => !value)}>
        <h2 className="text-lg font-bold">🍷 แผงเช็กลิสต์ความพร้อมเปิดร้าน ชาทรตะโหมด (บจก. จัสมิน พลัส จำกัด)</h2>
        <span className="text-sm">{open ? "พับ" : "กาง"}</span>
      </button>
      {open ? (
        <div className="mt-3 space-y-3">
          <div className="grid gap-2 md:grid-cols-2">
            <Link className="rounded-lg bg-white p-3 text-sm" href="/fnb/items?brand=CHATORN">วัตถุดิบ {snapshot.activeItemsCount} รายการ {snapshot.activeItemsCount <= 3 ? <span className="ml-2 rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">รอคัดลอกของใช้/บรรจุภัณฑ์</span> : null}</Link>
            <Link className="rounded-lg bg-white p-3 text-sm" href="/fnb/menus?brand=CHATORN">น้ำเบสเตรียมขาย {snapshot.activePrepBasesCount} รายการ</Link>
            <Link className="rounded-lg bg-white p-3 text-sm" href="/fnb/menus?brand=CHATORN">หมวด POS Wongnai {snapshot.posCategoriesCount} หมวด · เมนูขาย {snapshot.activeMenusCount} เมนู {snapshot.activeMenusCount === 0 ? <span className="ml-2 rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">รอเพิ่มเมนูขาย</span> : null}</Link>
            <Link className="rounded-lg bg-white p-3 text-sm" href="/holding/partners?workspace=fnb">คู่ค้า/ซัพพลายเออร์ {snapshot.fnbPartnersCount} ราย</Link>
          </div>
          <div className="grid gap-3 lg:grid-cols-3">
            {snapshot.branches.map((branch) => {
              const opening = branch.targetOpenDate || (branch.branchCode === "CT-BNP" ? "2026-12-26" : "");
              const days = opening ? daysUntil(opening) : null;
              const title = branch.branchCode === "CT-BNP" ? "CT-BNP บ้านพรุ · เปิด 26/12/2569" : `${branch.branchCode} ${branch.branchNameTh}`;
              const taxReady = branch.vatBranchStatus === "CONFIRMED" && branch.vatBranchCode && branch.vatBranchCode !== "00000";
              return (
                <article key={branch.branchCode} className="space-y-1 rounded-xl border bg-white p-3 text-sm">
                  <h3 className="font-semibold">{title}</h3>
                  <p>สถานะ {branch.branchStatus}{opening ? ` · เปิด ${formatFnbDateTH(opening)}` : ""}{days != null ? ` · อีก ${Math.max(days, 0)} วัน` : ""}</p>
                  <p><Link href={`/fnb/people?brand=CHATORN&branch=${branch.branchCode}`}>พนักงานผูกสาขา {branch.assignedStaffCount} คน</Link></p>
                  <p><Link href={`/fnb/schedule?brand=CHATORN&branch=${branch.branchCode}`}>ตารางกะเดือนนี้ {branch.rosterSlotsThisMonth} กะ</Link></p>
                  <p><Link href="/holding/bank-accounts?workspace=fnb">{branch.bankIsReal ? "✅ ผูกเลขบัญชีจริงแล้ว" : "⏳ รอใส่เลขบัญชีจริง"}{branch.qrVisible ? " · #qr เปิดแล้ว" : ""}</Link></p>
                  <p><Link href={`/fnb/sop-settings?brand=CHATORN&branch=${branch.branchCode}`}>{taxReady ? `✅ สาขา ${branch.vatBranchCode}` : "⏳ รอเซ็นสัญญา 00003–00005"}</Link></p>
                </article>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function BrandColumn({ title, frame, tint, branches }: { title: string; frame: string; tint: string; branches: FnbBranchRow[] }) {
  return (
    <section className={`space-y-3 rounded-2xl border-2 ${frame} ${tint} p-4`}>
      <h2 className="text-lg font-bold">{title}</h2>
      {branches.map((branch) => {
        const opening = branch.branch_code === "CT-BNP" ? branch.countdown_until ?? CT_BNP_OPENING : branch.countdown_until;
        const days = opening ? daysUntil(opening) : null;
        return (
          <article key={branch.id || branch.branch_code} className={`rounded-xl border bg-white p-4 ${frame}`}>
            <p className="text-xs font-semibold">{branch.branch_code}</p>
            <h3 className="font-semibold">{branch.branch_name}</h3>
            {branch.branch_code === "CT-BNP" && days != null ? <p className="mt-2 text-sm">นับถอยหลังเปิดสาขา 26 ธ.ค. 2569 อีก {Math.max(days, 0)} วัน</p> : null}
          </article>
        );
      })}
    </section>
  );
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <article className="rounded-xl border border-red-100 bg-white p-4">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 text-sm font-semibold text-slate-900">{value}</p>
    </article>
  );
}

