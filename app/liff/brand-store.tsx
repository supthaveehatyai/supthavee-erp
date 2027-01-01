"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { MenusWorkspace } from "@/app/fnb/menus/menus-workspace";
import { setFnbGhostReadOnlyClient } from "@/lib/fnb/instant-client";
import { listFnbMenusAction } from "@/lib/actions/fnb-menus";
import { listPendingMenuProposalsAction } from "@/lib/actions/fnb-menu-proposals";
import { handleFnbClientActionError, isFnbServerActionSkew } from "@/lib/fnb/action-error-guard";
import { toast } from "sonner";
import { BranchMenuSales } from "@/app/liff/branch-menu-sales";
import { OperationsWorkspace, ReimburseBox } from "@/app/fnb/operations/operations-workspace";
import { FnbApprovalBanner } from "@/app/fnb/approvals/fnb-approvals-workspace";
import { ExpiryPanel, ManualReceive } from "@/app/fnb/procurement/procurement-workspace";
import { StoreItemProposalModal } from "@/components/fnb/store-item-proposal-modal";
import { ZoneCountDesk } from "@/components/fnb/zone-count-desk";
import { BranchLoanDesk } from "@/components/fnb/branch-loan-desk";
import { AssignedMenuCard } from "@/components/fnb/store-menu-proposal-modal";
import { PinnedLoanBanner } from "@/components/fnb/pinned-loan-banner";
import { StaffBranchStockView } from "@/components/fnb/staff-branch-stock-view";
import { StaffUomInspector } from "@/components/fnb/staff-uom-inspector";
import { MySchedulePanel } from "@/components/fnb/schedule/my-schedule-panel";
import { StaffScheduleStrip } from "@/components/fnb/schedule/staff-schedule-strip";
import { LiffShiftSession } from "@/components/fnb/shift-start-gate";
import { FnbLiffSimContext } from "@/components/fnb/shift-crew-bar";
import type { FnbBranchOption, FnbBrandCode, FnbExpiryLotRow, FnbItemRow, FnbUnpackLine } from "@/types/fnb";

export function BrandStore({
  brand,
  title,
  branches,
  peerBranches,
  shelfItems,
  items,
  pendingLots,
  lots,
  schemaMessage,
  actorName,
  userId,
  branchLabel,
  initialBranch,
  showGoodsReceipt = true,
  showMenuSales = false,
  isBranchManager = false,
  simulation,
  isEmbeddedSimulator = false,
}: {
  brand: FnbBrandCode;
  title: string;
  branches: FnbBranchOption[];
  peerBranches?: FnbBranchOption[];
  shelfItems: FnbItemRow[];
  items: (Pick<FnbItemRow, "id" | "short_code" | "name_th" | "default_purchase_uom" | "recipe_per_purchase_uom" | "recipe_per_count_uom" | "shelf_life_months" | "requires_expiry_tracking" | "allow_decimal_count_qty" | "count_uom" | "is_catch_weight_produce" | "piece_uom_label" | "avg_gross_grams_per_piece" | "prep_yield_pct" | "default_date_stamp_mode" | "shelf_life_value" | "shelf_life_unit" | "item_category"> & { allow_direct_front_receive?: boolean; has_carton_uom?: boolean; packs_per_carton?: number; carton_uom_label?: string })[];
  pendingLots: FnbUnpackLine[];
  lots: FnbExpiryLotRow[];
  schemaMessage: string | null;
  actorName: string;
  userId: string;
  branchLabel: string;
  initialBranch: string;
  showGoodsReceipt?: boolean;
  showMenuSales?: boolean;
  isBranchManager?: boolean;
  simulation?: { role: "FNB_STORE_STAFF" | "FNB_BRANCH_MANAGER"; stage: "GATE" | "SHIFT_1" | "SHIFT_2"; safeReadOnly: boolean };
  isEmbeddedSimulator?: boolean;
}) {
  const [tab, setTab] = useState<"ops" | "receive" | "lots" | "count" | "sales" | "reimburse" | "loan" | "schedule" | "menus" | "stock" | "uom">("ops");
  const [loanUrgent, setLoanUrgent] = useState(0);
  const [itemProposal, setItemProposal] = useState(false);
  const [simRole, setSimRole] = useState<"FNB_STORE_STAFF" | "FNB_BRANCH_MANAGER">(simulation?.role ?? "FNB_STORE_STAFF");
  const [simStage, setSimStage] = useState<"GATE" | "SHIFT_1" | "SHIFT_2">(simulation?.stage ?? "GATE");
  useEffect(() => {
    if (simulation?.role) setSimRole(simulation.role);
    if (simulation?.stage) setSimStage(simulation.stage);
  }, [simulation?.role, simulation?.stage]);
  if (typeof document !== "undefined") setFnbGhostReadOnlyClient(Boolean(simulation?.safeReadOnly));
  useEffect(() => {
    setFnbGhostReadOnlyClient(Boolean(simulation?.safeReadOnly));
    return () => setFnbGhostReadOnlyClient(false);
  }, [simulation?.safeReadOnly]);
  useEffect(() => {
    const onReject = (event: PromiseRejectionEvent) => {
      if (!isFnbServerActionSkew(event.reason)) return;
      event.preventDefault();
      handleFnbClientActionError(event.reason);
    };
    window.addEventListener("unhandledrejection", onReject);
    return () => window.removeEventListener("unhandledrejection", onReject);
  }, []);
  const activeSim = simulation ? { role: simRole, stage: simStage, safeReadOnly: simulation.safeReadOnly } : undefined;
  useEffect(() => {
    if (!Boolean(activeSim?.safeReadOnly)) return;
    const origFetch = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const resolved = new URL(rawUrl, window.location.href);
      const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (resolved.origin === window.location.origin && method !== "GET" && method !== "HEAD") {
        const nextHeaders = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
        nextHeaders.set("x-fnb-ghost-readonly", "1");
        return origFetch(input, { ...init, headers: nextHeaders });
      }
      return origFetch(input, init);
    }) as typeof window.fetch;
    return () => {
      window.fetch = origFetch;
    };
  }, [activeSim?.safeReadOnly]);
  const managerView = activeSim ? activeSim.role === "FNB_BRANCH_MANAGER" : isBranchManager;
  const menuSales = activeSim ? managerView : showMenuSales;
  const otherBrandHref = brand === "CHATORN" ? "/liff/luckycup" : "/liff/chatorn";
  const otherBrandLabel = brand === "CHATORN" ? "Lucky Cup" : "ชาทรตะโหมด";
  const screen = (
    <main
      className={`min-h-screen px-3 py-4 ${brand === "CHATORN" ? "fnb-chatorn bg-[#FDF2F4]" : "fnb-lucky bg-red-50"}`}
      onChangeCapture={activeSim?.safeReadOnly ? (event) => {
        const target = event.target as HTMLElement | null;
        if (target instanceof HTMLInputElement && target.type === "file") {
          target.value = "";
          event.preventDefault();
          event.stopPropagation();
          toast.info("👻 โหมดมนุษย์ล่องหน — ปิดการอัปโหลดรูป/ไฟล์จริง");
        }
      } : undefined}
      onClickCapture={activeSim?.safeReadOnly ? (event) => {
        const target = event.target as HTMLElement | null;
        const fileInput = target instanceof HTMLInputElement && target.type === "file"
          ? target
          : target?.closest("label")?.querySelector('input[type="file"]');
        if (fileInput || (target instanceof HTMLInputElement && target.type === "file")) {
          event.preventDefault();
          event.stopPropagation();
          toast.info("👻 โหมดมนุษย์ล่องหน — ปุ่มกล้อง/แนบไฟล์พร้อมใช้งาน (ปิดอัปโหลดจริงในโหมดล่องหน)");
          return;
        }
        const btn = target?.closest("button");
        if (btn && (btn.textContent || "").trim() === "ออกจากระบบ") {
          event.preventDefault();
          event.stopPropagation();
          toast.info("👻 โหมดจำลอง — กดปุ่ม '✕ ปิด' ด้านบนเพื่อปิดหน้าต่างจำลอง (ป้องกันการล็อกเอาต์บัญชีหลัก)");
        }
      } : undefined}
    >
      {activeSim ? (
        <div className="sticky top-0 z-30 mb-3 rounded-xl bg-slate-900 px-3 py-2 text-xs text-white space-y-1.5">
          <p className="font-semibold">👻 โหมดมนุษย์ล่องหน ({activeSim.role === "FNB_BRANCH_MANAGER" ? "มุมมองผู้จัดการสาขา" : "มุมมองพนักงานบาริสต้า"}) · เข้าดู UI ได้ทุกกะแม้คนเต็ม 2/2 โดยไม่บันทึกหรือกระทบข้อมูลจริง</p>
          {!isEmbeddedSimulator ? (
            <div className="flex flex-wrap gap-1.5" data-nav="1">
              <button type="button" data-nav="1" className={`rounded-full px-2 py-1 ${activeSim.role === "FNB_STORE_STAFF" ? "bg-white text-slate-900" : "bg-slate-700"}`} onClick={() => setSimRole("FNB_STORE_STAFF")}>บาริสต้า</button>
              <button type="button" data-nav="1" className={`rounded-full px-2 py-1 ${activeSim.role === "FNB_BRANCH_MANAGER" ? "bg-white text-slate-900" : "bg-slate-700"}`} onClick={() => setSimRole("FNB_BRANCH_MANAGER")}>ผู้จัดการ</button>
              <button type="button" data-nav="1" className={`rounded-full px-2 py-1 ${activeSim.stage === "GATE" ? "bg-white text-slate-900" : "bg-slate-700"}`} onClick={() => setSimStage("GATE")}>ประตูเข้ากะ</button>
              <button type="button" data-nav="1" className={`rounded-full px-2 py-1 ${activeSim.stage === "SHIFT_1" ? "bg-white text-slate-900" : "bg-slate-700"}`} onClick={() => setSimStage("SHIFT_1")}>กะเช้า</button>
              <button type="button" data-nav="1" className={`rounded-full px-2 py-1 ${activeSim.stage === "SHIFT_2" ? "bg-white text-slate-900" : "bg-slate-700"}`} onClick={() => setSimStage("SHIFT_2")}>กะบ่าย</button>
              <Link href={otherBrandHref} data-nav="1" className="rounded-full bg-slate-700 px-2 py-1">สลับไป {otherBrandLabel}</Link>
            </div>
          ) : null}
        </div>
      ) : null}
      <LineBrowserTip />
      <p className="sr-only">{title} {actorName} {branchLabel}</p>
      {schemaMessage ? <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{schemaMessage}</p> : null}
      <LiffShiftSession userId={userId} actorName={actorName} branches={branches} brand={brand} preferredBranch={initialBranch} isBranchManager={managerView} simulation={activeSim}>
        {(lock) => (
          <>
            <AssignedMenuCard brand={brand} branch={lock.branchCode} />
            <StaffScheduleStrip brand={brand} branchCode={lock.branchCode} onOpenSchedule={() => setTab("schedule")} />
            <PinnedLoanBanner brand={brand} branchCode={lock.branchCode} actorSource="liff" isManagerOrAdmin={false} onOpenLoanTab={() => setTab("loan")} onUrgentCount={setLoanUrgent} />
            <FnbApprovalBanner brand={brand} />
            <div className="mb-4 flex flex-wrap gap-2">
              <button type="button" data-nav="1" className={`rounded-full px-3 py-1.5 text-sm ${tab === "ops" || lock.isBackfillMode ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setTab("ops")}>ปฏิบัติการร้าน</button>
              <button type="button" data-nav="1" className={`rounded-full px-3 py-2 text-sm font-semibold ${tab === "stock" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-2 ring-red-400"}`} onClick={() => setTab("stock")}>📦 สต็อกคลัง & ล็อตหมดอายุ</button>
              <LiffRecipeTab brand={brand} branch={lock.branchCode} active={tab === "menus"} onOpen={() => setTab("menus")} />
              <button type="button" data-nav="1" className={`rounded-full px-3 py-1.5 text-sm ${tab === "schedule" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setTab("schedule")}>📅 ตารางงาน</button>
              {showGoodsReceipt ? <button type="button" data-nav="1" className={`rounded-full px-3 py-1.5 text-sm ${tab === "receive" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setTab("receive")}>🚛 รับของมาส่งใหม่</button> : null}
              {showGoodsReceipt ? <button type="button" data-nav="1" className={`rounded-full px-3 py-1.5 text-sm ${tab === "lots" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setTab("lots")}>แกะล็อตหมดอายุ</button> : null}
              <button type="button" data-nav="1" className={`rounded-full px-3 py-1.5 text-sm ${tab === "count" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setTab("count")}>นับสต็อก</button>
              {menuSales ? <button type="button" data-nav="1" className={`rounded-full px-3 py-1.5 text-sm ${tab === "sales" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setTab("sales")}>ยอดขายรายเมนูสาขา</button> : null}
              <button type="button" data-nav="1" className={`rounded-full px-3 py-1.5 text-sm ${tab === "reimburse" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setTab("reimburse")}>💸 ขอโอนคืน / จ่ายตรง</button>
              <button type="button" data-nav="1" className={`rounded-full px-3 py-1.5 text-sm ${tab === "loan" ? "bg-[var(--fnb-brand)] text-white" : loanUrgent > 0 ? "bg-amber-100 font-semibold text-amber-950 ring-2 ring-amber-500" : "bg-white ring-1 ring-red-200"}`} onClick={() => setTab("loan")}>{loanUrgent > 0 ? `🤝 ยืม–โอนสาขา (งานด่วน ${loanUrgent})` : "🤝 ยืม–โอนสาขา"}</button>
              <button type="button" data-nav="1" className={`rounded-full px-3 py-1.5 text-sm ${tab === "uom" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-red-200"}`} onClick={() => setTab("uom")}>📐 หน่วยนับ 3 ระดับ</button>
            </div>
            {tab === "ops" || lock.isBackfillMode ? <OperationsWorkspace branches={branches} shelfItems={shelfItems} brandLock={brand} activeBrand={brand} superAdmin={false} actorName={actorName} actorSource="liff" initialBranch={lock.branchCode} lockedShift={lock.shiftSlot} forcedWorkDate={lock.backfillWorkDate} initialStage={lock.backfillStage} /> : null}
            {tab === "menus" && !lock.isBackfillMode ? <LiffRecipeBook brand={brand} branch={lock.branchCode} /> : null}
            {tab === "schedule" && !lock.isBackfillMode ? <MySchedulePanel brand={brand} /> : null}
            {tab === "stock" && !lock.isBackfillMode ? <StaffBranchStockView branches={branches} branchCode={lock.branchCode} onOpenUomInspector={() => setTab("uom")} /> : null}
            {tab === "uom" && !lock.isBackfillMode ? <StaffUomInspector brand={brand} branchCode={lock.branchCode} /> : null}
            {tab === "receive" && showGoodsReceipt && !lock.isBackfillMode ? <><button type="button" className="mb-3 rounded-md bg-red-800 px-3 py-2 text-sm font-semibold text-white" onClick={() => setItemProposal(true)}>📦 ขอเพิ่ม / แก้ไข / ยกเลิกวัตถุดิบ</button><ManualReceive branches={branches} items={items} brandLock={brand} revealCost={false} actorSource="liff" branchCode={lock.branchCode} onSwitchToInternalMove={() => setTab("stock")} onViewStock={() => setTab("stock")} /></> : null}
            {itemProposal && !lock.isBackfillMode ? <StoreItemProposalModal brand={brand} branch={lock.branchCode} onClose={() => setItemProposal(false)} /> : null}
            {tab === "lots" && showGoodsReceipt && !lock.isBackfillMode ? <ExpiryPanel pending={pendingLots} lots={lots} brandLock={brand} actorSource="liff" /> : null}
            {tab === "count" && !lock.isBackfillMode ? <LiffStockCount brand={brand} branches={branches} branchCode={lock.branchCode} actorName={actorName} onSwitchToReceive={showGoodsReceipt ? () => setTab("receive") : undefined} /> : null}
            {tab === "sales" && menuSales && !lock.isBackfillMode ? <BranchMenuSales branches={branches} branchCode={lock.branchCode} /> : null}
            {tab === "reimburse" && !lock.isBackfillMode ? <ReimburseBox brand={brand} brandLock={brand} branch={lock.branchCode} workDate={new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date())} staffName={actorName} actorSource="liff" /> : null}
            {tab === "loan" && !lock.isBackfillMode ? (() => {
              const loanBranches = (peerBranches ?? branches).filter((row) => row.brand_code === brand && row.branch_status !== "INACTIVE" && row.branch_status !== "PIPELINE").map((row) => ({ code: row.branch_code, name: row.branch_name_th, brandCode: row.brand_code }));
              return <BranchLoanDesk brand={brand} branchCode={lock.branchCode} branches={loanBranches} items={items.map((row) => ({ id: row.id, code: row.short_code, name: row.name_th, uom: row.count_uom, catchWeight: row.is_catch_weight_produce === true, pieceLabel: row.piece_uom_label || "ลูก", front: row.allow_direct_front_receive === true || row.short_code === "LEM" || row.item_category === "ICE_CREAM", packsPerCarton: row.has_carton_uom && (row.packs_per_carton || 0) >= 2 ? row.packs_per_carton || 0 : (row.recipe_per_count_uom || 0) > 0 && (row.recipe_per_purchase_uom || 0) / (row.recipe_per_count_uom || 1) >= 2 ? Math.round(((row.recipe_per_purchase_uom || 0) / (row.recipe_per_count_uom || 1)) * 100) / 100 : 0, cartonLabel: row.carton_uom_label || row.default_purchase_uom || "ลัง" }))} actorSource="liff" isManagerOrAdmin={false} />;
            })() : null}
          </>
        )}
      </LiffShiftSession>
    </main>
  );
  if (!activeSim) return screen;
  return (
    <FnbLiffSimContext.Provider value={{ active: true, role: activeSim.role, shiftSlot: activeSim.stage === "GATE" ? null : activeSim.stage, safeReadOnly: activeSim.safeReadOnly }}>
      {screen}
    </FnbLiffSimContext.Provider>
  );
}

function LiffRecipeTab(props: { brand: FnbBrandCode; branch: string; active: boolean; onOpen: () => void }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!props.branch) return;
    void listPendingMenuProposalsAction(props.brand, props.branch).then((loaded) => setCount(loaded.data.pendingBomMenus.length)).catch((error) => {
      handleFnbClientActionError(error);
    });
  }, [props.brand, props.branch]);
  const label = count > 0 ? `🍹 เมนู · สูตรชง & เบส (รอผูกสูตร ${count})` : "🍹 เมนู · สูตรชง & เบส";
  return <button type="button" data-nav="1" className={`rounded-full px-3 py-1.5 text-sm ${props.active ? "bg-[var(--fnb-brand)] text-white" : count > 0 ? "bg-amber-100 text-amber-950 ring-1 ring-amber-400" : "bg-white ring-1 ring-red-200"}`} onClick={props.onOpen}>{label}</button>;
}

function LiffRecipeBook(props: { brand: FnbBrandCode; branch: string }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof listFnbMenusAction>>["data"] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void listFnbMenusAction().then((loaded) => {
      if (loaded.error) setError(loaded.error);
      setData(loaded.data);
    }).catch((error) => {
      const note = handleFnbClientActionError(error);
      if (note) setError(note);
    });
  }, [props.brand]);
  if (error) return <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{error}</p>;
  if (!data) return <p className="text-sm text-slate-600">กำลังเปิดคู่มือสูตรชง...</p>;
  const menus = data.menus.filter((menu) => menu.brand_code === props.brand);
  const ids = new Set(menus.map((menu) => menu.id));
  return (
    <MenusWorkspace
      bases={data.bases.filter((base) => base.brand_code === props.brand)}
      menus={menus}
      lines={data.lines.filter((line) => ids.has(line.menu_id))}
      catalog={data.catalog}
      prepCosts={[]}
      posCategories={data.posCategories.filter((item) => item.brandCode === props.brand)}
      branches={[]}
      brand={props.brand}
      isSuperAdmin={false}
      canViewCost={false}
      activeBranch={props.branch}
      actorSource="liff"
      brandMenuPosterUrls={data.brandMenuPosterUrlsByBrand[props.brand] ?? []}
    />
  );
}

function LiffStockCount(props: { brand: FnbBrandCode; branches: FnbBranchOption[]; branchCode: string; actorName: string; onSwitchToReceive?: () => void }) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
  return <ZoneCountDesk branch={props.branchCode} workDate={today} brand={props.brand} staffName={props.actorName} stage="CYCLE_COUNT" actorSource="liff" onSwitchToReceive={props.onSwitchToReceive} />;
}

function LineBrowserTip() {
  const [visible, setVisible] = useState(false);
  const [href, setHref] = useState("");
  useEffect(() => {
    setVisible(navigator.userAgent.includes("Line/"));
    const url = new URL(window.location.href);
    url.searchParams.set("openExternalBrowser", "1");
    setHref(url.toString());
  }, []);
  if (!visible) return null;
  return (
    <div className="mb-3 flex flex-col gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-950 ring-1 ring-amber-200">
      <p>💡 แนะนำ: หากเปิดจากแชท LINE แล้วกล้องค้าง กดปุ่มด้านล่างเพื่อเปิดใน Safari / Chrome</p>
      {href ? <a href={href} className="rounded-lg bg-slate-900 px-3 py-2 text-center text-sm font-semibold text-white">🚀 แตะเปิดใน Safari / Chrome (กล้องลื่นไม่ค้าง)</a> : null}
      <div className="flex items-center justify-end gap-2">
      <button
        type="button"
        className="shrink-0 rounded-lg bg-amber-900 px-2 py-1 text-xs font-semibold text-white"
        onClick={() => {
          const url = new URL(window.location.href);
          url.searchParams.set("openExternalBrowser", "1");
          void navigator.clipboard.writeText(url.toString()).then(() => toast.success("คัดลอกลิงก์เปิดนอก LINE แล้ว"));
        }}
      >
        คัดลอกลิงก์
      </button>
      <button type="button" className="shrink-0 text-xs font-semibold" onClick={() => setVisible(false)}>ปิด</button>
      </div>
    </div>
  );
}
