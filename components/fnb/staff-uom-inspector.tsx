"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { listFnbMasterUomsAction } from "@/lib/actions/fnb-items";
import { listPendingItemUomProposalsAction, listStoreItemProposalContextAction, submitStoreItemProposalAction } from "@/lib/actions/fnb-item-proposals";
import { FNB_OVERVIEW_CATEGORIES, inventorySections } from "@/lib/utils/fnb-inventory-groups";
import type { FnbBrandCode, FnbMasterUomRow } from "@/types/fnb";

type ItemRow = Awaited<ReturnType<typeof listStoreItemProposalContextAction>>["data"]["items"][number];
type PendingRow = Awaited<ReturnType<typeof listPendingItemUomProposalsAction>>["data"]["proposals"][number];
type Filter = "ALL" | "PENDING";

function closedGroups(): Record<string, boolean> {
  return Object.fromEntries([...FNB_OVERVIEW_CATEGORIES.map((group) => [group.key, false]), ["OTHER", false]]);
}

function tierLines(item: Pick<ItemRow, "recipeUom" | "baseUom" | "countUom" | "recipePer" | "purchaseUom" | "recipePerPurchase">): [string, string, string] {
  const base = item.recipeUom === "g" ? "g" : item.recipeUom === "ml" ? "ml" : (item.baseUom || "ชิ้น");
  const packs = item.recipePer > 0 ? Math.round((item.recipePerPurchase / item.recipePer) * 100) / 100 : 1;
  const tier3 = packs >= 2 && item.purchaseUom !== item.countUom
    ? `ขั้น 3 หน่วยสั่งซื้อใหญ่: 1 ${item.purchaseUom} = ${packs.toLocaleString("th-TH")} ${item.countUom}`
    : `ขั้น 3 หน่วยสั่งซื้อใหญ่: ซื้อแยกเป็นราย${item.countUom}`;
  return [
    `ขั้น 1 หน่วยย่อย: ${base}`,
    `ขั้น 2 นับสต็อกหน้าร้าน: 1 ${item.countUom} = ${item.recipePer.toLocaleString("th-TH")} ${base}`,
    tier3,
  ];
}

export function StaffUomInspector({ brand, branchCode }: { brand: FnbBrandCode; branchCode: string }) {
  const [items, setItems] = useState<ItemRow[]>([]);
  const [pending, setPending] = useState<PendingRow[]>([]);
  const [uoms, setUoms] = useState<FnbMasterUomRow[]>([]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("ALL");
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(closedGroups);
  const [editing, setEditing] = useState<ItemRow | null>(null);
  useEffect(() => {
    void listStoreItemProposalContextAction(brand).then((loaded) => setItems(loaded.data.items));
    void listPendingItemUomProposalsAction(brand).then((loaded) => setPending(loaded.data.proposals));
    void listFnbMasterUomsAction().then((loaded) => setUoms(loaded.data.uoms));
  }, [brand]);
  const pendingByItem = useMemo(() => {
    const map = new Map<string, PendingRow>();
    for (const row of pending) if (!map.has(row.itemId)) map.set(row.itemId, row);
    return map;
  }, [pending]);
  const shown = items.filter((item) => {
    const hay = `${item.code} ${item.externalCode} ${item.name}`.toLowerCase();
    if (query.trim() && !hay.includes(query.trim().toLowerCase())) return false;
    if (filter === "PENDING") return pendingByItem.has(item.id);
    return true;
  });
  const known = new Set<string>(FNB_OVERVIEW_CATEGORIES.map((group) => group.key));
  const present = [...new Set(shown.map((item) => known.has(item.category) ? item.category : "OTHER"))].sort().join("|");
  useEffect(() => {
    if (query.trim() === "" && filter === "ALL") {
      setOpenGroups(closedGroups());
      return;
    }
    const next = closedGroups();
    for (const key of present.split("|").filter(Boolean)) next[key] = true;
    setOpenGroups(next);
  }, [query, filter, present]);
  const groups = [
    ...FNB_OVERVIEW_CATEGORIES.map((group) => ({ key: group.key, label: group.label, rows: shown.filter((item) => item.category === group.key) })),
    { key: "OTHER", label: "อื่นๆ", rows: shown.filter((item) => !known.has(item.category)) },
  ].filter((group) => group.rows.length > 0);
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-bold text-slate-900">ตรวจโครงสร้างหน่วยนับ 3 ระดับ</h2>
      <input className="h-11 w-full rounded-md border bg-white px-3" placeholder="ค้นรหัสย่อ / รหัสคลังจีน / ชื่อไทย" value={query} onChange={(event) => setQuery(event.target.value)} />
      <div className="flex items-center gap-2">
        <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto pb-1 whitespace-nowrap">
          <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${filter === "ALL" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setFilter("ALL")}>ทั้งหมด</button>
          <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${filter === "PENDING" ? "bg-[var(--fnb-brand)] text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setFilter("PENDING")}>⏳ รออนุมัติ ({pendingByItem.size})</button>
        </div>
        <button type="button" className="shrink-0 rounded-full border bg-white px-2.5 py-1 text-xs font-semibold" onClick={() => setOpenGroups(Object.fromEntries([...FNB_OVERVIEW_CATEGORIES.map((group) => [group.key, true]), ["OTHER", true]]))}>[ ขยายทุกหมวด ]</button>
        <button type="button" className="shrink-0 rounded-full border bg-white px-2.5 py-1 text-xs font-semibold" onClick={() => setOpenGroups(closedGroups())}>[ ยุบทุกหมวด ]</button>
      </div>
      {groups.map((group) => {
        const pendingCount = group.rows.filter((row) => pendingByItem.has(row.id)).length;
        const warnCount = group.rows.filter((row) => row.countUom === "ลัง").length;
        const open = openGroups[group.key] === true;
        const sections = inventorySections(group.key, group.rows.map((row) => ({ ...row, name_th: row.name, display_sub_group: row.displayGroup })));
        return (
          <article key={group.key} className="overflow-hidden rounded-2xl border bg-white">
            <button type="button" className="flex w-full items-center gap-2 bg-slate-50 px-3 py-2 text-left" onClick={() => setOpenGroups((current) => ({ ...current, [group.key]: !open }))}>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">{group.label}</span>
                <span className="text-[11px] text-slate-500">{group.rows.length} รายการ</span>
                {pendingCount > 0 ? <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">⏳ รออนุมัติ {pendingCount}</span> : null}
                {warnCount > 0 ? <span className="ml-1 rounded bg-orange-100 px-1.5 py-0.5 text-[10px] font-semibold text-orange-800">ตรวจหน่วยนับ {warnCount}</span> : null}
              </span>
              <span className="shrink-0 rounded-full border bg-white px-2 py-1 text-[11px] font-semibold">{open ? "หุบ ⌃" : `กางดู ${group.rows.length} ⌄`}</span>
            </button>
            {open ? sections.map((block) => {
              const subKey = `${group.key}:${block.name || "all"}`;
              const subOpen = block.name === "" || openGroups[subKey] !== false;
              return (
                <div key={subKey}>
                  {block.name ? <button type="button" className="flex w-full items-center justify-between bg-slate-50 px-3 py-1.5 text-left text-xs font-semibold" onClick={() => setOpenGroups((current) => ({ ...current, [subKey]: !subOpen }))}><span>{block.name}</span><span>{subOpen ? "หุบ ⌃" : `กางดู ${block.rows.length} ⌄`}</span></button> : null}
                  {subOpen ? block.rows.map((row) => {
                    const item = group.rows.find((entry) => entry.id === row.id) ?? row;
                    const ask = pendingByItem.get(item.id);
                    const lines = tierLines(item);
                    return (
                      <div key={item.id} className="space-y-2 border-t px-3 py-3">
                        <div className="flex gap-3">
                          {item.imageUrl ? <img src={item.imageUrl} alt={item.name} className="h-16 w-16 rounded-lg object-cover" /> : <span className="grid h-16 w-16 place-items-center rounded-lg bg-slate-100 text-xs text-slate-400">ไม่มีรูป</span>}
                          <div className="min-w-0">
                            <p className="font-semibold">{item.code} {item.externalCode ? `· ${item.externalCode}` : ""} {item.name}</p>
                            {lines.map((line) => <p key={line} className="text-sm leading-6 text-slate-700">{line}</p>)}
                            {ask ? <p className="text-xs font-semibold text-amber-800">{ask.status === "PENDING_EXEC" ? "⏳ รอผู้บริหารอนุมัติแก้หน่วยนับ" : "⏳ รอผู้จัดการตรวจแก้หน่วยนับ"} · {ask.requestedBy}</p> : null}
                          </div>
                        </div>
                        <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm font-semibold text-white" onClick={() => setEditing(item)}>[ ✏️ ขอแก้ไขหน่วยนับ 3 ระดับ ]</button>
                      </div>
                    );
                  }) : null}
                </div>
              );
            }) : null}
          </article>
        );
      })}
      {editing ? <UomEditModal brand={brand} branchCode={branchCode} item={editing} uoms={uoms} onClose={() => setEditing(null)} onSent={() => { setEditing(null); void listPendingItemUomProposalsAction(brand).then((loaded) => setPending(loaded.data.proposals)); }} /> : null}
    </section>
  );
}

function UomEditModal({ brand, branchCode, item, uoms, onClose, onSent }: { brand: FnbBrandCode; branchCode: string; item: ItemRow; uoms: FnbMasterUomRow[]; onClose: () => void; onSent: () => void }) {
  const [recipeUom, setRecipeUom] = useState<"g" | "ml" | "pcs">(item.recipeUom === "g" || item.recipeUom === "ml" ? item.recipeUom : "pcs");
  const [baseUom, setBaseUom] = useState(item.recipeUom === "g" ? "g" : item.recipeUom === "ml" ? "ml" : (item.baseUom || "ชิ้น"));
  const [countUom, setCountUom] = useState(item.countUom);
  const [purchaseUom, setPurchaseUom] = useState(item.purchaseUom);
  const [recipePer, setRecipePer] = useState(String(item.recipePer));
  const [packs, setPacks] = useState(String(item.packsPerCarton || 1));
  const [reason, setReason] = useState("");
  const [photoUrl, setPhotoUrl] = useState(item.imageUrl);
  const [busy, setBusy] = useState(false);
  const pieceLocked = recipeUom === "pcs" && countUom === baseUom;
  const per = pieceLocked ? 1 : (Number(recipePer) || 1);
  const packCount = purchaseUom === countUom ? 1 : Number(packs) || 1;
  const preview = tierLines({ ...item, recipeUom, baseUom, countUom, purchaseUom, recipePer: per, recipePerPurchase: Math.round(per * packCount * 100) / 100 }).join(" · ");
  async function upload(file: File) {
    const body = new FormData();
    body.set("file", file);
    body.set("branchCode", branchCode);
    body.set("stage", "UOM_LABEL");
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch("/api/fnb/upload-photo", { method: "POST", body, signal: controller.signal });
      const payload = await response.json() as { ok?: boolean; publicUrl?: string; error?: string };
      if (!response.ok || !payload.publicUrl) {
        toast.error(payload.error || "อัปโหลดรูปไม่สำเร็จ");
        return;
      }
      setPhotoUrl(payload.publicUrl);
    } catch {
      toast.error("อัปโหลดรูปไม่สำเร็จ");
    } finally {
      window.clearTimeout(timer);
    }
  }
  async function send() {
    if (reason.trim().length < 3) {
      toast.error("กรุณาระบุเหตุผลการแก้ไขหน่วยนับสั้นๆ (อย่างน้อย 3 ตัวอักษร)");
      return;
    }
    setBusy(true);
    const saved = await submitStoreItemProposalAction({
      brand,
      branchCode,
      mode: "UPDATE_ITEM",
      editScope: "UOM_3TIER",
      actorSource: "liff",
      itemId: item.id,
      name: item.name,
      externalCode: item.externalCode,
      recipeUom,
      baseUomLabel: baseUom,
      countUom,
      recipePer: per,
      purchaseUom,
      packsPerCarton: packCount,
      recipePerPurchase: Math.round(per * packCount * 100) / 100,
      photoUrl,
      reason,
    });
    setBusy(false);
    if (saved.error || !saved.data.ok) {
      toast.error(saved.error || "ส่งคำขอไม่สำเร็จ");
      return;
    }
    toast.success("ส่งคำขอแก้หน่วยนับแล้ว");
    onSent();
  }
  const counts = uoms.filter((row) => row.allowAsCountUom);
  const purchases = uoms.filter((row) => row.allowAsPurchaseUom);
  const bases = uoms.filter((row) => row.allowAsBaseUom || row.uomGroup === "PIECE_SINGLE");
  const tier1 = recipeUom === "pcs" ? `pcs:${baseUom}` : recipeUom;
  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/50 p-3" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="mx-auto max-w-lg space-y-3 rounded-2xl bg-white p-4">
        <h3 className="font-bold">{item.code} {item.name}</h3>
        <label className="block text-sm">ขั้น 1 หน่วยย่อยที่สุด<select className="mt-1 h-10 w-full rounded-md border px-2" value={tier1} onChange={(event) => {
          const value = event.target.value;
          if (value === "g" || value === "ml") { setRecipeUom(value); setBaseUom(value); return; }
          const label = value.replace(/^pcs:/, "") || "ชิ้น";
          setRecipeUom("pcs");
          setBaseUom(label);
          if (countUom === label) setRecipePer("1");
        }}><option value="g">กรัม (g)</option><option value="ml">มิลลิลิตร (ml)</option>{bases.map((row) => <option key={row.id} value={`pcs:${row.uomNameTh}`}>{row.uomNameTh}</option>)}{recipeUom === "pcs" && baseUom && !bases.some((row) => row.uomNameTh === baseUom) ? <option value={`pcs:${baseUom}`}>{baseUom}</option> : null}</select></label>
        <label className="block text-sm">ขั้น 2 หน่วยนับสต็อก<select className="mt-1 h-10 w-full rounded-md border px-2" value={countUom} onChange={(event) => { const next = event.target.value; setCountUom(next); if (recipeUom === "pcs" && next === baseUom) setRecipePer("1"); }}>{counts.map((row) => <option key={row.id} value={row.uomNameTh}>{row.uomNameTh}</option>)}{countUom && !counts.some((row) => row.uomNameTh === countUom) ? <option value={countUom}>{countUom}</option> : null}</select></label>
        <label className="block text-sm">1 {countUom} = กี่ {baseUom}<input className="mt-1 h-10 w-full rounded-md border px-2" inputMode="decimal" value={pieceLocked ? "1" : recipePer} readOnly={pieceLocked} onChange={(event) => setRecipePer(event.target.value)} /></label>
        <label className="block text-sm">ขั้น 3 หน่วยสั่งซื้อใหญ่<select className="mt-1 h-10 w-full rounded-md border px-2" value={purchaseUom} onChange={(event) => setPurchaseUom(event.target.value)}>{purchases.map((row) => <option key={row.id} value={row.uomNameTh}>{row.uomNameTh}</option>)}{purchaseUom && !purchases.some((row) => row.uomNameTh === purchaseUom) ? <option value={purchaseUom}>{purchaseUom}</option> : null}</select></label>
        <label className="block text-sm">1 {purchaseUom} มีกี่ {countUom}<input className="mt-1 h-10 w-full rounded-md border px-2" inputMode="decimal" value={purchaseUom === countUom ? "1" : packs} readOnly={purchaseUom === countUom} onChange={(event) => setPacks(event.target.value)} /></label>
        <p className="rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-950">{preview}</p>
        <label className="block text-sm">รูปฉลากข้างถุง/ข้างลัง<input className="mt-1 block text-sm" type="file" accept="image/*" onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file); }} /></label>
        {photoUrl ? <img src={photoUrl} alt="ฉลาก" className="h-24 w-24 rounded object-cover" /> : null}
        <label className="block text-sm">เหตุผลที่ขอแก้ไข *<textarea className="mt-1 w-full rounded-md border px-2 py-2" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="ตรวจฉลากข้างลังจริง 1 ลังมี 12 แกลลอน แกลลอนละ 1,200 กรัม" /></label>
        <div className="flex justify-end gap-2">
          <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={onClose}>ปิด</button>
          <button type="button" className="rounded-md bg-red-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60" disabled={busy} onClick={() => void send()}>{busy ? "กำลังส่ง..." : "ส่งคำขอแก้หน่วยนับ"}</button>
        </div>
      </div>
    </div>
  );
}
