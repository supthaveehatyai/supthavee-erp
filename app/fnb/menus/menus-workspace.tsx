"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { archivePrepBaseAction, copyBrandStarterAction, copyMenuToChatornAction, getBomUsageForecastAction, restorePrepBaseAction, saveMenuAction, saveMenuBomAction, savePrepBaseAction, updateMenuChannelPricesAction } from "@/lib/actions/fnb-menus";
import { setPrepBaseAvailabilityAction } from "@/lib/actions/fnb-shortage";
import { PosAliasPanel } from "@/components/fnb/pos-shift-desk";
import { MenuProposalBanner, StoreMenuProposalModal } from "@/components/fnb/store-menu-proposal-modal";
import { listPendingMenuProposalsAction } from "@/lib/actions/fnb-menu-proposals";
import { bomItemBucket } from "@/lib/fnb/bom-picker";
import { FNB_SCOOP_HINTS, type FnbBomCatalogItem, type FnbBomVarianceRow, type FnbBranchOption, type FnbMenuBomLineRow, type FnbMenuRow, type FnbPrepBaseCost, type FnbPrepBaseRow } from "@/types/fnb";

const field = "h-10 w-full rounded-md border border-slate-200 px-3 text-sm";

function money(value: number): string {
  return `${value.toFixed(2)} ฿`;
}

function profitTone(profit: number, net: number): string {
  if (profit < 0) return "font-semibold text-red-700";
  if (!(net > 0) || profit / net < 0.15) return "font-semibold text-orange-700";
  return "text-emerald-800";
}

function ChannelProfit(props: { retail: number; lineman: number | null; grab: number | null; cost: number }) {
  const storeProfit = props.retail - props.cost;
  const storePct = props.retail > 0 ? (storeProfit / props.retail) * 100 : 0;
  const linemanNet = (props.lineman || 0) * 0.75;
  const linemanMkt = (props.lineman || 0) * (1 - 0.295);
  const linemanProfit = linemanNet - props.cost;
  const grabNet = (props.grab || 0) * (1 - 0.321);
  const grabProfit = grabNet - props.cost;
  return (
    <div className="mt-1 space-y-0.5 text-xs text-slate-600">
      <p>หน้าร้าน: ราคาขาย {money(props.retail)} -&gt; กำไรขั้นต้น {money(storeProfit)} ({storePct.toFixed(1)}%)</p>
      {props.lineman != null && props.lineman > 0 ? <p className={profitTone(linemanProfit, linemanNet)}>LineMan: หัก GP 25.00% รับสุทธิ {money(linemanNet)} · เรตหักรวม MKT เฉลี่ย 29.5% รับสุทธิ {money(linemanMkt)} · กำไรต่อแก้วหลังหัก GP 25% และต้นทุนวัตถุดิบ = {money(linemanProfit)}</p> : null}
      {props.grab != null && props.grab > 0 ? <p className={profitTone(grabProfit, grabNet)}>GrabFood: หัก GP 32.10% รับสุทธิ {money(grabNet)} · กำไรต่อแก้วหลังหัก GP และต้นทุนวัตถุดิบ {money(grabProfit)}</p> : null}
    </div>
  );
}

export function MenusWorkspace({
  bases,
  menus,
  lines,
  catalog,
  prepCosts,
  branches,
  brand,
  isSuperAdmin = false,
  canViewCost = false,
  activeBranch = "",
  actorSource = "desktop",
}: {
  bases: FnbPrepBaseRow[];
  menus: FnbMenuRow[];
  lines: FnbMenuBomLineRow[];
  catalog: FnbBomCatalogItem[];
  prepCosts: FnbPrepBaseCost[];
  branches: FnbBranchOption[];
  brand: "LUCKY_CUP" | "CHATORN";
  isSuperAdmin?: boolean;
  canViewCost?: boolean;
  activeBranch?: string;
  actorSource?: "desktop" | "liff";
}) {
  const [tab, setTab] = useState<"bom" | "forecast">("bom");
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  const [pendingOnly, setPendingOnly] = useState(false);
  const [proposalOpen, setProposalOpen] = useState(false);
  const [channelPrices, setChannelPrices] = useState<Record<string, { retail: string; lineman: string; grab: string }>>({});
  const branchCode = activeBranch || branches.find((item) => item.brand_code === brand)?.branch_code || branches[0]?.branch_code || "";
  void actorSource;
  const [editing, setEditing] = useState<string | null>(null);
  const visible = menus.filter((menu) => menu.brand_code === brand);
  const pendingCount = visible.filter((menu) => menu.is_bom_pending).length;
  const shown = pendingOnly ? visible.filter((menu) => menu.is_bom_pending) : visible;
  const visibleBases = bases.filter((base) => base.brand_code === brand && base.is_active);
  const archivedBases = bases.filter((base) => base.brand_code === brand && !base.is_active);
  const [editingBase, setEditingBase] = useState<FnbPrepBaseRow | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<FnbPrepBaseRow | null>(null);
  const [archiveReason, setArchiveReason] = useState("");
  const [pauseTarget, setPauseTarget] = useState<FnbPrepBaseRow | null>(null);
  const [pauseNote, setPauseNote] = useState("");
  if (!isSuperAdmin) {
    return <StaffRecipeBook bases={bases} menus={menus} lines={lines} catalog={catalog} brand={brand} branchCode={branchCode} />;
  }
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold text-slate-900">เมนู สูตรชง และเบส</h1>
      <PosAliasPanel brand={brand} />
      {branchCode ? <MenuProposalBanner brand={brand} branch={branchCode} /> : null}
      <button type="button" className="rounded-md bg-[#DC2626] px-3 py-2 text-sm text-white" onClick={() => setProposalOpen(true)}>➕ ขอเพิ่มไซส์ / เมนูใหม่ / ปรับสูตรแฟรนไชส์</button>
      {proposalOpen && branchCode ? <StoreMenuProposalModal brand={brand} branch={branchCode} onClose={() => setProposalOpen(false)} /> : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`rounded-full px-3 py-1 text-sm ${tab === "bom" ? "bg-[var(--fnb-brand)] text-white" : "bg-white"}`} onClick={() => setTab("bom")}>🍹 ทะเบียนเมนู ต้นทุนต่อแก้ว & ปรับปรุงสูตรชง (BOM & Tolerance %)</button>
        <button type="button" className={`rounded-full px-3 py-1 text-sm ${tab === "forecast" ? "bg-[var(--fnb-brand)] text-white" : "bg-white"}`} onClick={() => setTab("forecast")}>📈 คาดการณ์การเบิกวัตถุดิบ & เทียบต้นทุนตามสูตร vs ใช้จริง</button>
      </div>
      {tab === "forecast" ? <ForecastPanel branches={branches} canViewCost={canViewCost} /> : null}
      {tab === "bom" ? <>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`rounded-full px-3 py-1 text-xs ${pendingOnly ? "bg-amber-500 text-white" : "bg-amber-100 text-amber-950"}`} onClick={() => setPendingOnly((value) => !value)}>🆕 เมนูใหม่จากสลิป POS รอผูกสูตร ({pendingCount})</button>
        {FNB_SCOOP_HINTS.map((hint) => <span key={hint} className="rounded-full bg-red-50 px-3 py-1 text-xs text-red-800">{hint}</span>)}
      </div>
      {message ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{message}</p> : null}
      <form key={editingBase?.base_code ?? "new-base"} className="grid gap-2 rounded-xl border bg-white p-4 md:grid-cols-5" onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        start(async () => {
          const saved = await savePrepBaseAction({
            base_code: editingBase?.base_code || String(form.get("base_code") ?? ""),
            brand_code: brand,
            base_name_th: String(form.get("base_name_th") ?? ""),
            yield_qty_ml: Number(form.get("yield_qty_ml") ?? 0),
            shelf_life_hours: Number(form.get("shelf_life_hours") ?? 0),
          });
          setMessage(saved.error ?? "บันทึกเบสแล้ว");
          if (!saved.error) setEditingBase(null);
        });
      }}>
        <label className="text-sm">รหัสเบส<input className={field} name="base_code" placeholder="JT / BT / MMK / ML" defaultValue={editingBase?.base_code ?? ""} readOnly={Boolean(editingBase)} required /></label>
        <label className="text-sm">ชื่อเบส<input className={field} name="base_name_th" defaultValue={editingBase?.base_name_th ?? ""} required /></label>
        <label className="text-sm">ปริมาตรที่ได้ (ml)<input className={field} name="yield_qty_ml" type="number" defaultValue={editingBase?.yield_qty_ml ?? ""} /></label>
        <label className="text-sm">อายุหลังต้ม (ชม.)<input className={field} name="shelf_life_hours" type="number" defaultValue={editingBase?.shelf_life_hours ?? ""} /></label>
        <button className="rounded-md bg-[var(--fnb-brand)] px-4 py-2 text-sm text-white" disabled={pending}>{editingBase ? "บันทึกการแก้ไข" : "เพิ่มเบส"}</button>
      </form>
      <div className="grid gap-2 md:grid-cols-3">
        {visibleBases.map((base) => (
          <article key={`${base.brand_code}-${base.base_code}`} className="rounded-lg border bg-white p-3 text-sm">
            <p className="font-semibold">{base.base_code}</p>
            <p>{base.base_name_th}</p>
            <p className="text-slate-500">{base.yield_qty_ml} ml · อายุ {base.shelf_life_hours ?? "-"} ชม.</p>
            {base.availability_mode === "FRANCHISE_SHORTAGE_PAUSED" ? <p className="text-xs text-amber-800">⏸️ พักชั่วคราว: {base.shortage_pause_note}</p> : null}
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className="rounded-md border px-2 py-1" onClick={() => setEditingBase(base)}>✏️ แก้ไข</button>
              {base.availability_mode === "FRANCHISE_SHORTAGE_PAUSED" ? <button type="button" className="rounded-md border px-2 py-1" onClick={() => start(async () => { const saved = await setPrepBaseAvailabilityAction({ brandCode: brand, baseCode: base.base_code, mode: "AVAILABLE" }); setMessage(saved.error ?? "เปิดกลับมาขายปกติแล้ว"); })}>▶️ เปิดกลับมาขายปกติ</button> : <button type="button" className="rounded-md border px-2 py-1" onClick={() => { setPauseTarget(base); setPauseNote(""); }}>⏸️ พักชั่วคราว (ของขาดจากแฟรนไชส์)</button>}
              <button type="button" className="rounded-md border px-2 py-1" onClick={() => { setArchiveTarget(base); setArchiveReason(""); }}>🚫 ระงับถาวร</button>
            </div>
          </article>
        ))}
      </div>
      {archivedBases.length > 0 ? <p className="text-xs text-slate-400">รายการเบสที่ระงับการใช้ ({archivedBases.length}): {archivedBases.map((base) => `${base.base_code} · ${base.base_name_th} (สาเหตุ: ${base.archive_reason || "-"})`).join(" · ")} — {archivedBases.map((base) => <button key={base.base_code} type="button" className="underline" onClick={() => start(async () => { const saved = await restorePrepBaseAction({ brand_code: brand, base_code: base.base_code }); setMessage(saved.error ?? "เปิดใช้งานอีกครั้งแล้ว"); })}>เปิดใช้งานอีกครั้ง {base.base_code}</button>)}</p> : null}
      {pauseTarget ? (
        <form className="grid gap-2 rounded-xl border bg-amber-50 p-4" onSubmit={(event) => {
          event.preventDefault();
          if (pauseNote.trim().length < 2) { setMessage("ระบุหมายเหตุของขาดจากแฟรนไชส์"); return; }
          start(async () => {
            const saved = await setPrepBaseAvailabilityAction({ brandCode: brand, baseCode: pauseTarget.base_code, mode: "FRANCHISE_SHORTAGE_PAUSED", note: pauseNote });
            setMessage(saved.error ?? "พักเบสชั่วคราวแล้ว");
            if (!saved.error) setPauseTarget(null);
          });
        }}>
          <p className="font-semibold">พักชั่วคราว {pauseTarget.base_code} · {pauseTarget.base_name_th}</p>
          <input className={field} value={pauseNote} required placeholder="เช่น ผงมัทฉะขาดตลาดจากคลังกลาง" onChange={(event) => setPauseNote(event.target.value)} />
          <button className="rounded-md bg-amber-700 px-3 py-2 text-sm text-white" disabled={pending}>ยืนยันพักชั่วคราว</button>
        </form>
      ) : null}
      {archiveTarget ? (
        <form className="grid gap-2 rounded-xl border bg-white p-4" onSubmit={(event) => {
          event.preventDefault();
          if (!archiveReason.trim()) { setMessage("กรอกสาเหตุการลบ/ระงับการใช้งาน"); return; }
          start(async () => {
            const saved = await archivePrepBaseAction({ brand_code: brand, base_code: archiveTarget.base_code, reason: archiveReason });
            setMessage(saved.error ?? (saved.data.mode === "HARD_DELETED" ? "ลบเบสแล้ว" : "ระงับการใช้เบสแล้ว"));
            if (!saved.error) setArchiveTarget(null);
          });
        }}>
          <p className="font-semibold">ระงับ {archiveTarget.base_code} · {archiveTarget.base_name_th}</p>
          <label className="text-sm">สาเหตุการลบ/ระงับการใช้งาน<input className={field} value={archiveReason} required onChange={(event) => setArchiveReason(event.target.value)} /></label>
          <button className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" disabled={pending}>ยืนยัน</button>
        </form>
      ) : null}
      {isSuperAdmin ? <button type="button" className="rounded-md border border-[var(--fnb-brand)] px-3 py-2 text-sm text-[var(--fnb-brand)]" disabled={pending} onClick={() => start(async () => {
        const saved = await copyBrandStarterAction(brand, brand === "LUCKY_CUP" ? "CHATORN" : "LUCKY_CUP");
        setMessage(saved.error ?? `คัดลอกเบส ${saved.data.bases} รายการ และเมนู ${saved.data.menus} รายการไปอีกแบรนด์แล้ว`);
      })}>คัดลอกรายการตั้งต้นไปยังอีกแบรนด์ (สร้างชุดข้อมูลแยกอิสระ)</button> : null}
      <form className="grid gap-2 rounded-xl border bg-white p-4 md:grid-cols-3" onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        start(async () => {
          const saved = await saveMenuAction({
            brand_code: brand,
            menu_code: String(form.get("menu_code") ?? ""),
            menu_name_th: String(form.get("menu_name_th") ?? ""),
            cup_size: String(form.get("cup_size") ?? "R"),
            temperature: String(form.get("temperature") ?? "ICE"),
            retail_price: Number(form.get("retail_price") ?? 0),
            bom: [{
              component_type: String(form.get("component_type") ?? "RAW_ITEM"),
              item_id: String(form.get("item_id") ?? ""),
              prep_base_code: String(form.get("prep_base_code") ?? ""),
              usage_qty: Number(form.get("usage_qty") ?? 0),
              usage_uom: String(form.get("usage_uom") ?? "g"),
            }],
          });
          setMessage(saved.error ?? "บันทึกเมนูแล้ว");
        });
      }}>
        <label className="text-sm">รหัสเมนู<input className={field} name="menu_code" required /></label>
        <label className="text-sm">ชื่อเมนู<input className={field} name="menu_name_th" required /></label>
        <select className={field} name="cup_size"><option>R</option><option>L</option><option>16A</option><option>SINGLE</option></select>
        <select className={field} name="temperature"><option>ICE</option><option>HOT</option><option>FRAPPE</option><option>READY</option></select>
        <input className={field} name="retail_price" type="number" step="0.01" placeholder="ราคา" />
        <select className={field} name="component_type"><option value="RAW_ITEM">วัตถุดิบ</option><option value="PREP_BASE">เบส</option></select>
        <label className="text-sm">วัตถุดิบตั้งต้น / รหัสเบส<input className={field} name="prep_base_code" placeholder="JT" /></label>
        <label className="text-sm">ปริมาณที่ใช้<input className={field} name="usage_qty" type="number" step="0.01" /></label>
        <input className={field} name="usage_uom" placeholder="g / ml" defaultValue="g" />
        <button className="rounded-md bg-[var(--fnb-brand)] px-4 py-2 text-sm text-white" disabled={pending}>บันทึกเมนู</button>
      </form>
      <div className="space-y-3">
        {groupMenus(shown).map(([category, rows]) => (
          <section key={category} className="space-y-2">
            <h2 className="font-semibold">{category}</h2>
            {rows.map((menu) => {
              const cost = menu.theoretical_cost_thb;
              const draft = channelPrices[menu.id] || { retail: String(menu.retail_price || ""), lineman: menu.lineman_price == null ? "" : String(menu.lineman_price), grab: menu.grab_price == null ? "" : String(menu.grab_price) };
              const retail = Number(draft.retail) || 0;
              const lineman = draft.lineman.trim() === "" ? null : Number(draft.lineman);
              const grab = draft.grab.trim() === "" ? null : Number(draft.grab);
              return (
                <article key={menu.id} className="rounded-lg border bg-white p-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="font-semibold">{menu.menu_code} · {menu.menu_name_th}{menu.is_bom_pending ? " · 🆕 รอผูกสูตร" : ""}</p>
                      <p className="text-xs text-slate-500">{menu.cup_size} {menu.temperature}</p>
                      {canViewCost && cost != null ? <ChannelProfit retail={retail} lineman={lineman} grab={grab} cost={cost} /> : null}
                    </div>
                    <div className="flex gap-2">
                      <button type="button" className="rounded-md border px-3 py-1 text-sm" onClick={() => setEditing(editing === menu.id ? null : menu.id)}>ปรับสูตร</button>
                      {menu.brand_code === "LUCKY_CUP" ? (
                        <button className="rounded-md border px-3 py-1 text-sm" disabled={pending} onClick={() => start(async () => {
                          const copied = await copyMenuToChatornAction(menu.id);
                          setMessage(copied.error ?? `คัดลอกเป็น ${copied.data.menu_code}`);
                        })}>คัดลอกโครงสร้างไปปรับใช้กับชาทรตะโหมด</button>
                      ) : null}
                    </div>
                  </div>
                  <form className="mt-2 grid gap-2 md:grid-cols-4" onSubmit={(event) => {
                    event.preventDefault();
                    start(async () => {
                      const saved = await updateMenuChannelPricesAction(menu.id, retail, lineman != null && Number.isFinite(lineman) ? lineman : null, grab != null && Number.isFinite(grab) ? grab : null);
                      if (saved.error || !saved.data.ok) { toast.error(saved.error || "บันทึกราคาไม่สำเร็จ"); return; }
                      setChannelPrices((current) => ({ ...current, [menu.id]: draft }));
                      toast.success("บันทึกราคา 3 ช่องทางแล้ว");
                    });
                  }}>
                    <label className="text-xs">ราคาหน้าร้าน<input className={field} inputMode="decimal" value={draft.retail} onChange={(event) => setChannelPrices((current) => ({ ...current, [menu.id]: { ...draft, retail: event.target.value } }))} /></label>
                    <label className="text-xs">ราคา LineMan<input className={field} inputMode="decimal" value={draft.lineman} onChange={(event) => setChannelPrices((current) => ({ ...current, [menu.id]: { ...draft, lineman: event.target.value } }))} /></label>
                    <label className="text-xs">ราคา GrabFood<input className={field} inputMode="decimal" value={draft.grab} onChange={(event) => setChannelPrices((current) => ({ ...current, [menu.id]: { ...draft, grab: event.target.value } }))} /></label>
                    <button className="h-10 self-end rounded-md bg-slate-900 px-3 text-sm text-white" disabled={pending}>บันทึกราคา</button>
                  </form>
                  <ul className="mt-2 text-sm text-slate-600">
                    {lines.filter((line) => line.menu_id === menu.id).map((line) => (
                      <li key={line.id}>{line.is_packaging ? "บรรจุภัณฑ์" : line.component_type} {line.prep_base_code ?? catalog.find((item) => item.id === line.item_id)?.short_code ?? line.item_id} {line.usage_qty} {line.usage_uom} · ±{line.line_tolerance_pct}%</li>
                    ))}
                  </ul>
                  {editing === menu.id ? <BomEditor menuId={menu.id} lines={lines.filter((line) => line.menu_id === menu.id)} catalog={catalog.filter((item) => item.brand_scope === menu.brand_code)} bases={[...visibleBases].sort((left, right) => left.base_code.localeCompare(right.base_code, "en"))} pending={pending} onSave={(next) => start(async () => {
                    const saved = await saveMenuBomAction({ menu_id: menu.id, lines: next });
                    if (saved.error) toast.error(saved.error);
                    else toast.success("บันทึกสูตรแล้ว");
                    setMessage(saved.error ?? "บันทึกสูตรแล้ว");
                    if (!saved.error) setEditing(null);
                  })} /> : null}
                </article>
              );
            })}
          </section>
        ))}
      </div>
      </> : null}
    </div>
  );
}

function StaffRecipeBook(props: {
  bases: FnbPrepBaseRow[];
  menus: FnbMenuRow[];
  lines: FnbMenuBomLineRow[];
  catalog: FnbBomCatalogItem[];
  brand: "LUCKY_CUP" | "CHATORN";
  branchCode: string;
}) {
  const [query, setQuery] = useState("");
  const [requested, setRequested] = useState<Set<string>>(new Set());
  const [preset, setPreset] = useState<{ mode: "EDIT_BOM" | "REMOVE_NONEXISTENT"; sourceMenuId: string; name?: string } | null>(null);
  useEffect(() => {
    if (!props.branchCode) return;
    void listPendingMenuProposalsAction(props.brand, props.branchCode).then((loaded) => {
      setRequested(new Set(loaded.data.proposals.map((row) => row.menuId).filter(Boolean)));
    });
  }, [props.brand, props.branchCode, preset]);
  const needle = query.trim().toLowerCase();
  const visible = props.menus.filter((menu) => menu.brand_code === props.brand && menu.is_active);
  const pending = visible.filter((menu) => menu.is_bom_pending);
  const filtered = visible.filter((menu) => !needle || `${menu.menu_code} ${menu.menu_name_th}`.toLowerCase().includes(needle));
  const bases = props.bases.filter((base) => base.brand_code === props.brand && base.is_active);
  function partName(line: FnbMenuBomLineRow): string {
    if (line.component_type === "PREP_BASE") {
      const base = props.bases.find((row) => row.base_code === line.prep_base_code);
      return base ? `${base.base_code} ${base.base_name_th}` : (line.prep_base_code || "เบส");
    }
    const item = props.catalog.find((row) => row.id === line.item_id);
    return item ? `${item.short_code} ${item.name_th}` : "วัตถุดิบ";
  }
  function kind(line: FnbMenuBomLineRow): string {
    if (line.is_packaging) return "บรรจุภัณฑ์";
    if (line.component_type === "PREP_BASE") return "เบส";
    return "วัตถุดิบ";
  }
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">🍹 ทะเบียนเมนู · สูตรชงมาตรฐาน (BOM) & เบสเตรียมขาย</h1>
      {props.branchCode ? <MenuProposalBanner brand={props.brand} branch={props.branchCode} /> : null}
      {pending.length > 0 ? (
        <section className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3">
          <p className="font-semibold">🆕 เมนูใหม่รอผูกสูตรชง ({pending.length} รายการ)</p>
          {pending.map((menu) => (
            <article key={menu.id} className="space-y-2 rounded-lg bg-white p-3 text-sm">
              <p className="font-semibold">{menu.menu_code} · {menu.menu_name_th} · {menu.cup_size}</p>
              <p>ราคาขายหน้าร้าน {menu.retail_price.toFixed(2)} ฿</p>
              {requested.has(menu.id) ? <p className="font-semibold text-sky-800">⏳ ส่งคำขอสูตรแล้ว · รอตรวจอนุมัติ</p> : (
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-white" onClick={() => setPreset({ mode: "EDIT_BOM", sourceMenuId: menu.id })}>[ 📝 กดผูกสูตรชง & ส่งอนุมัติ ]</button>
                  <button type="button" className="rounded-md border border-red-300 px-3 py-2 text-red-800" onClick={() => setPreset({ mode: "REMOVE_NONEXISTENT", sourceMenuId: menu.id, name: menu.menu_name_th })}>[ 🗑️ ไม่มีเมนูนี้จริง / เลิกขาย ]</button>
                </div>
              )}
            </article>
          ))}
        </section>
      ) : null}
      <section className="space-y-2">
        <h2 className="font-semibold">🫖 มาตรฐานเบสเตรียมขาย & ช้อนตวงหน้าบาร์</h2>
        <div className="flex flex-wrap gap-2">{FNB_SCOOP_HINTS.map((hint) => <span key={hint} className="rounded-full bg-red-50 px-3 py-1 text-xs text-red-800">ช้อนตวง {hint}</span>)}</div>
        <div className="grid gap-2 md:grid-cols-2">
          {bases.map((base) => (
            <article key={base.base_code} className="rounded-xl border bg-white p-3 text-sm">
              <p className="font-semibold">{base.base_code} · {base.base_name_th}</p>
              <p>ปริมาตรที่ได้ {base.yield_qty_ml} ml · อายุหลังต้ม {base.shelf_life_hours ?? "—"} ชม.</p>
            </article>
          ))}
        </div>
      </section>
      <input className={field} value={query} placeholder="ค้นหาชื่อหรือรหัสเมนู" onChange={(event) => setQuery(event.target.value)} />
      {groupMenus(filtered).map(([category, rows]) => (
        <section key={category} className="space-y-2">
          <h2 className="font-semibold">{category}</h2>
          {rows.map((menu) => {
            const recipe = props.lines.filter((line) => line.menu_id === menu.id);
            return (
              <article key={menu.id} className="space-y-2 rounded-xl border bg-white p-3 text-sm">
                <p className="font-semibold">{menu.menu_code} · {menu.menu_name_th}</p>
                <p>ราคาขายหน้าร้าน {menu.retail_price.toFixed(2)} ฿ · ไซส์ {menu.cup_size || "—"} · {menu.temperature || "—"}</p>
                {requested.has(menu.id) ? <p className="font-semibold text-sky-800">⏳ ส่งคำขอสูตรแล้ว · รอตรวจอนุมัติ</p> : null}
                <ul className="space-y-1">
                  {recipe.length === 0 ? <li>ยังไม่มีสูตรชง</li> : recipe.map((line) => (
                    <li key={line.id}>{kind(line)} · {partName(line)} · {line.usage_qty} {line.usage_uom}</li>
                  ))}
                </ul>
                <button type="button" className="rounded-md border px-3 py-2" onClick={() => setPreset({ mode: "EDIT_BOM", sourceMenuId: menu.id, name: menu.menu_name_th })}>[ ✏️ ขอปรับสูตร / เพิ่มไซส์ / แจ้งยกเลิก ]</button>
              </article>
            );
          })}
        </section>
      ))}
      {preset && props.branchCode ? <StoreMenuProposalModal brand={props.brand} branch={props.branchCode} preset={preset} onClose={() => setPreset(null)} onSaved={() => setPreset(null)} /> : null}
    </div>
  );
}

function groupMenus(menus: FnbMenuRow[]): [string, FnbMenuRow[]][] {
  const groups = new Map<string, FnbMenuRow[]>();
  for (const menu of menus) {
    const key = menu.menu_category || "ไม่ระบุหมวด";
    groups.set(key, [...(groups.get(key) ?? []), menu]);
  }
  return [...groups.entries()];
}

function BomEditor(props: {
  menuId: string;
  lines: FnbMenuBomLineRow[];
  catalog: FnbBomCatalogItem[];
  bases: FnbPrepBaseRow[];
  pending: boolean;
  onSave: (lines: { component_type: string; item_id: string; prep_base_code: string; usage_qty: number; usage_uom: string; line_tolerance_pct: number; is_packaging: boolean }[]) => void;
}) {
  const [rows, setRows] = useState(props.lines.map((line) => ({
    component_type: line.component_type || "RAW_ITEM",
    item_id: line.item_id ?? "",
    prep_base_code: line.prep_base_code ?? "",
    usage_qty: String(line.usage_qty),
    usage_uom: line.usage_uom || "g",
    line_tolerance_pct: String(line.line_tolerance_pct || 5),
    is_packaging: line.is_packaging,
  })));
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const drink = props.catalog.filter((item) => bomItemBucket(item.item_category, item.short_code) === "drink" && (!needle || `${item.short_code} ${item.name_th}`.toLowerCase().includes(needle)));
  const ice = props.catalog.filter((item) => bomItemBucket(item.item_category, item.short_code) === "ice" && (!needle || `${item.short_code} ${item.name_th}`.toLowerCase().includes(needle)));
  const leaf = props.catalog.filter((item) => bomItemBucket(item.item_category, item.short_code) === "leaf" && (!needle || `${item.short_code} ${item.name_th}`.toLowerCase().includes(needle)));
  const packs = props.catalog.filter((item) => bomItemBucket(item.item_category, item.short_code) === "pack");
  function kindOf(row: (typeof rows)[number]): "base" | "drink" | "pack" {
    if (row.component_type === "PREP_BASE") return "base";
    const item = props.catalog.find((entry) => entry.id === row.item_id);
    if (row.is_packaging || bomItemBucket(item?.item_category || "", item?.short_code || "") === "pack") return "pack";
    return "drink";
  }
  function patch(index: number, next: Partial<(typeof rows)[number]>) {
    setRows((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, ...next } : item));
  }
  const blank = { component_type: "RAW_ITEM", item_id: "", prep_base_code: "", usage_qty: "", usage_uom: "g", line_tolerance_pct: "5", is_packaging: false };
  return (
    <div className="mt-3 space-y-3 rounded-lg bg-slate-50 p-3">
      <section className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3">
        <div className="flex items-center justify-between"><p className="font-semibold">🫖 น้ำเบสเตรียมขาย (Prep Base)</p><button type="button" className="rounded-md border bg-white px-2 py-1 text-sm" onClick={() => setRows((current) => [...current, { ...blank, component_type: "PREP_BASE", usage_uom: "ml" }])}>+ เพิ่มน้ำเบส</button></div>
        {rows.map((row, index) => kindOf(row) === "base" ? (
          <div key={`${props.menuId}-base-${index}`} className="grid grid-cols-[1fr_6rem_2.5rem] gap-2">
            <select className={field} value={row.prep_base_code} onChange={(event) => patch(index, { prep_base_code: event.target.value, usage_uom: "ml" })}><option value="">เลือกเบส</option>{props.bases.map((base) => <option key={base.base_code} value={base.base_code}>{base.base_code} {base.base_name_th}</option>)}</select>
            <input className={field} type="number" step="0.01" value={row.usage_qty} onChange={(event) => patch(index, { usage_qty: event.target.value, usage_uom: "ml" })} />
            <button type="button" className="rounded-md border text-red-700" onClick={() => setRows((current) => current.filter((_, itemIndex) => itemIndex !== index))}>[×]</button>
          </div>
        ) : null)}
      </section>
      <section className="space-y-2 rounded-xl border border-sky-200 bg-sky-50 p-3">
        <p className="font-semibold">🥛 วัตถุดิบชง · นม · ไซรัป · ท็อปปิ้ง & ไอศกรีม</p>
        <input className={field} value={query} placeholder="🔍 พิมพ์รหัสย่อหรือชื่อวัตถุดิบ..." onChange={(event) => setQuery(event.target.value)} />
        <button type="button" className="rounded-md border bg-white px-2 py-1 text-sm" onClick={() => setRows((current) => [...current, blank])}>+ เพิ่มวัตถุดิบชง</button>
        {rows.map((row, index) => kindOf(row) === "drink" ? (
          <div key={`${props.menuId}-drink-${index}`} className="grid grid-cols-[1fr_6rem_5rem_2.5rem] gap-2">
            <select className={field} value={row.item_id} onChange={(event) => {
              const item = props.catalog.find((entry) => entry.id === event.target.value);
              patch(index, { item_id: event.target.value, usage_uom: item?.recipe_uom || "g", is_packaging: false, component_type: "RAW_ITEM" });
            }}>
              <option value="">เลือกวัตถุดิบชง</option>
              <optgroup label="🥛 วัตถุดิบชง · นม · ไซรัป · ผลไม้ (A–Z)">{drink.map((item) => <option key={item.id} value={item.id}>{item.short_code} {item.name_th}</option>)}</optgroup>
              <optgroup label="🍦 เนื้อไอศกรีม & โคน (A–Z)">{ice.map((item) => <option key={item.id} value={item.id}>{item.short_code} {item.name_th}</option>)}</optgroup>
              <optgroup label="🍃 ใบชาแห้ง (เฉพาะกรณีชงตรงไม่ผ่านเบส)">{leaf.map((item) => <option key={item.id} value={item.id}>{item.short_code} {item.name_th}</option>)}</optgroup>
            </select>
            <input className={field} type="number" step="0.01" value={row.usage_qty} onChange={(event) => patch(index, { usage_qty: event.target.value })} />
            <select className={field} value={row.usage_uom} onChange={(event) => patch(index, { usage_uom: event.target.value })}>{["ml", "g", "pcs"].map((unit) => <option key={unit}>{unit}</option>)}</select>
            <button type="button" className="rounded-md border text-red-700" onClick={() => setRows((current) => current.filter((_, itemIndex) => itemIndex !== index))}>[×]</button>
          </div>
        ) : null)}
      </section>
      <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">🥤 บรรจุภัณฑ์ (แก้ว · ฝา · หลอด · ช้อน · ถุง)</p><button type="button" className="rounded-md border px-2 py-1 text-sm" onClick={() => setRows((current) => [...current, { ...blank, usage_uom: "pcs", is_packaging: true }])}>+ เพิ่มบรรจุภัณฑ์</button></div>
        {rows.map((row, index) => kindOf(row) === "pack" ? (
          <div key={`${props.menuId}-pack-${index}`} className="grid grid-cols-[1fr_6rem_2.5rem] gap-2">
            <select className={field} value={row.item_id} onChange={(event) => patch(index, { item_id: event.target.value, usage_uom: "pcs", is_packaging: true, component_type: "RAW_ITEM" })}>
              <option value="">เลือกบรรจุภัณฑ์</option>
              {packs.map((item) => <option key={item.id} value={item.id}>{item.short_code} {item.name_th}</option>)}
            </select>
            <input className={field} type="number" step="0.01" value={row.usage_qty} onChange={(event) => patch(index, { usage_qty: event.target.value, usage_uom: "pcs", is_packaging: true })} />
            <button type="button" className="rounded-md border text-red-700" onClick={() => setRows((current) => current.filter((_, itemIndex) => itemIndex !== index))}>[×]</button>
          </div>
        ) : null)}
      </section>
      <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" disabled={props.pending} onClick={() => props.onSave(rows.map((row) => ({ ...row, usage_qty: Number(row.usage_qty) || 0, line_tolerance_pct: Number(row.line_tolerance_pct) || 0 })))}>บันทึกสูตรนี้</button>
    </div>
  );
}

function ForecastPanel({ branches, canViewCost }: { branches: FnbBranchOption[]; canViewCost: boolean }) {
  const today = useMemo(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date()), []);
  const [branch, setBranch] = useState(branches[0]?.branch_code ?? "");
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [days, setDays] = useState(7);
  const [rows, setRows] = useState<FnbBomVarianceRow[]>([]);
  const [pending, start] = useTransition();
  return (
    <section className="space-y-3 rounded-xl border bg-white p-4">
      <div className="grid gap-2 md:grid-cols-5">
        <select className={field} value={branch} onChange={(event) => setBranch(event.target.value)}>{branches.map((item) => <option key={item.branch_code} value={item.branch_code}>{item.branch_code}</option>)}</select>
        <input className={field} type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
        <input className={field} type="date" value={to} onChange={(event) => setTo(event.target.value)} />
        <select className={field} value={days} onChange={(event) => setDays(Number(event.target.value))}>{[3, 7, 14].map((value) => <option key={value} value={value}>คาดการณ์ {value} วัน</option>)}</select>
        <button type="button" className="rounded-md bg-[var(--fnb-brand)] px-3 py-2 text-sm text-white" disabled={pending} onClick={() => start(async () => {
          const loaded = await getBomUsageForecastAction({ branch_code: branch, from_date: from, to_date: to, forecast_days: days });
          if (loaded.error) toast.error(loaded.error);
          setRows(loaded.data.items);
        })}>คำนวณ</button>
      </div>
      <button type="button" className="rounded-md border px-3 py-1 text-sm" onClick={() => {
        const sheet = XLSX.utils.json_to_sheet(rows.map((row) => ({
          รหัส: row.short_code,
          ชื่อ: row.name_th,
          หน่วย: row.count_uom,
          ตามสูตร: row.theoretical_recipe_qty,
          ใช้จริง: row.actual_used_recipe_qty,
          "ส่วนต่าง%": row.variance_pct,
          เกินกรอบ: row.is_over_tolerance ? "ใช่" : "",
          คงเหลือ: row.on_hand_count_qty,
          "ควรสั่ง": row.recommended_order_count_qty,
          ...(canViewCost ? { ทุนตามสูตร: row.theoretical_cost_thb, ทุนใช้จริง: row.actual_cost_thb } : {}),
        })));
        const book = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(book, sheet, "Forecast");
        XLSX.writeFile(book, `fnb-bom-forecast-${branch}.xlsx`);
      }}>ดาวน์โหลด .xlsx</button>
      <div className="overflow-auto">
        <table className="min-w-full text-sm">
          <thead><tr className="text-left"><th className="p-2">รหัส</th><th>ชื่อ</th><th>ตามสูตร</th><th>ใช้จริง</th><th>ส่วนต่าง</th><th>คงเหลือ</th><th>ควรสั่ง</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.item_id} className={row.is_over_tolerance ? "bg-red-50" : ""}>
                <td className="p-2">{row.short_code}</td>
                <td>{row.name_th}</td>
                <td>{row.theoretical_recipe_qty}</td>
                <td>{row.actual_used_recipe_qty}</td>
                <td>{row.variance_pct}% {row.is_over_tolerance ? `เกิน ±${row.tolerance_pct}%` : ""}</td>
                <td>{row.on_hand_count_qty} {row.count_uom}</td>
                <td>{row.recommended_order_count_qty} {row.count_uom}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
