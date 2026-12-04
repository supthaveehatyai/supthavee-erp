"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { approveMenuProposalAction, listPendingMenuProposalsAction, listStoreMenuProposalContextAction, packagingPresetAction, reviewStoreMenuProposalAction, submitStoreMenuProposalAction } from "@/lib/actions/fnb-menu-proposals";

type Line = { componentType: "RAW_ITEM" | "PREP_BASE"; itemId: string; prepBaseCode: string; shortCode: string; usageQty: number; usageUom: string; isPackaging: boolean };
type Context = Awaited<ReturnType<typeof listStoreMenuProposalContextAction>>["data"];
type PendingBook = Awaited<ReturnType<typeof listPendingMenuProposalsAction>>["data"];
type Proposal = PendingBook["proposals"][number];
type MenuMode = "ADD_SIZE" | "NEW_MENU" | "EDIT_BOM" | "REMOVE_NONEXISTENT" | "DEACTIVATE_DISCONTINUED";

const field = "h-10 w-full rounded-md border px-2 text-base";

export function MenuProposalBanner({ brand, branch, onChanged }: { brand: string; branch: string; onChanged?: () => void }) {
  const [book, setBook] = useState<PendingBook>({ proposals: [], pendingBomMenus: [] });
  const [openBom, setOpenBom] = useState(false);
  const [pinFor, setPinFor] = useState("");
  const [pin, setPin] = useState("");
  const [approverId, setApproverId] = useState("");
  const [approvers, setApprovers] = useState<{ id: string; name: string; position: string }[]>([]);
  const [preset, setPreset] = useState<{ mode: MenuMode; sourceMenuId?: string; name?: string } | null>(null);
  function reload() {
    void listPendingMenuProposalsAction(brand, branch).then((loaded) => setBook(loaded.data));
  }
  useEffect(() => { reload(); }, [brand, branch]);
  useEffect(() => { void listStoreMenuProposalContextAction(brand, branch).then((loaded) => setApprovers(loaded.data.approvers)); }, [brand, branch]);
  const rows = book.proposals;
  const pendingBom = book.pendingBomMenus;
  if (rows.length === 0 && pendingBom.length === 0) return null;
  async function approve(row: Proposal, method: "SESSION" | "PIN") {
    const saved = await approveMenuProposalAction({ branchCode: row.branchCode || branch, proposalId: row.id, method, approverEmployeeId: approverId || row.approverEmployeeId, pin });
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "อนุมัติไม่สำเร็จ"); return; }
    toast.success(saved.data.mode === "FINAL_APPROVED" ? "✅ อนุมัติสูตรขั้นสุดท้ายเรียบร้อยแล้ว" : "👍 ผู้จัดการตรวจผ่านขั้นที่ 1 แล้ว — ส่งต่อให้พี่มะเส็งอนุมัติขั้นสุดท้าย");
    setPinFor("");
    reload();
    onChanged?.();
  }
  async function reject(row: Proposal) {
    const saved = await reviewStoreMenuProposalAction({ branchCode: row.branchCode || branch, proposalId: row.id, decision: "REJECT", note: "ตีกลับให้แก้สูตร" });
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "ตีกลับไม่สำเร็จ"); return; }
    toast.success("ตีกลับให้แก้สูตรแล้ว");
    reload();
    onChanged?.();
  }
  return (
    <div className="space-y-2">
      {pendingBom.length > 0 ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm">
          <button type="button" className="w-full text-left font-semibold text-amber-950" onClick={() => setOpenBom((value) => !value)}>🆕 มีเมนูใหม่รอพนักงานช่วยผูกสูตรชง {pendingBom.length} รายการ — [ กดดูรายการ & ผูกสูตรส่งอนุมัติ ]</button>
          {openBom ? pendingBom.map((menu) => (
            <article key={menu.id} className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white p-3">
              <p className="font-semibold">{menu.code} · {menu.name} · {menu.size}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="rounded-md bg-emerald-700 px-3 py-2 text-white" onClick={() => setPreset({ mode: "EDIT_BOM", sourceMenuId: menu.id })}>[ 📝 กดผูกสูตร ]</button>
                <button type="button" className="rounded-md border border-red-300 px-3 py-2 text-red-800" onClick={() => setPreset({ mode: "REMOVE_NONEXISTENT", sourceMenuId: menu.id, name: menu.name })}>[ 🗑️ ไม่มีเมนูนี้จริง ]</button>
              </div>
            </article>
          )) : null}
        </div>
      ) : null}
      {rows.length > 0 ? (
        <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm">
          <p className="font-semibold">คำขอเมนู/สูตรรอตรวจ {rows.length} รายการ</p>
          {rows.map((row) => {
            const tier1 = row.status === "PENDING_MANAGER" || row.status === "PENDING_APPROVAL";
            return (
              <article key={row.id} className="space-y-2 rounded-lg bg-white p-3">
                <p className="font-semibold">{row.code} · {row.name}</p>
                <p>สาขา {row.branchCode || "—"} · ผู้ขอ {row.requesterName} · ผู้อนุมัติที่ระบุ {row.approverName}{row.reason ? ` · ${row.reason}` : ""}</p>
                <ul className="text-xs text-slate-600">{row.lines.map((line, index) => <li key={`${row.id}-${index}`}>{line.shortCode || line.prepBaseCode} {line.usageQty} {line.usageUom}</li>)}</ul>
                {row.status === "PENDING_EXEC" ? <p className="rounded-md bg-sky-100 px-2 py-1 font-semibold text-sky-900">⏳ ผู้จัดการกะตรวจผ่านแล้ว · รอพี่มะเส็งอนุมัติขั้นสุดท้ายที่ศูนย์อนุมัติร้านน้ำ</p> : null}
                {tier1 ? (
                  <>
                    <button type="button" className="w-full rounded-md bg-emerald-700 px-3 py-2 text-white" onClick={() => void approve(row, "SESSION")}>👍 ผู้จัดการตรวจสูตรผ่าน -&gt; ส่งต่อพี่มะเส็ง</button>
                    <button type="button" className="w-full rounded-md border border-red-300 px-3 py-2 text-red-800" onClick={() => void reject(row)}>✕ ตีกลับให้แก้</button>
                    <button type="button" className="w-full rounded-md border px-3 py-2" onClick={() => { setPinFor(row.id); setApproverId(row.approverEmployeeId); }}>🔐 ผู้จัดการกะกดรหัส PIN 6 หลักบนเครื่องนี้</button>
                    {pinFor === row.id ? (
                      <div className="space-y-2">
                        <select className={field} value={approverId} onChange={(event) => setApproverId(event.target.value)}>
                          {approvers.map((person) => <option key={person.id} value={person.id}>{person.name} · {person.position}</option>)}
                        </select>
                        <input className={field} inputMode="numeric" maxLength={6} placeholder="PIN 6 หลัก" value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 6))} />
                        <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-white" onClick={() => void approve(row, "PIN")}>ยืนยัน PIN</button>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </article>
            );
          })}
        </div>
      ) : null}
      {preset ? <StoreMenuProposalModal brand={brand} branch={branch} preset={preset} onClose={() => setPreset(null)} onSaved={() => { setPreset(null); reload(); onChanged?.(); }} /> : null}
    </div>
  );
}

export function StoreMenuProposalModal({ brand, branch, onClose, onSaved, preset }: { brand: string; branch: string; onClose: () => void; onSaved?: () => void; preset?: { mode: MenuMode; sourceMenuId?: string; itemId?: string; name?: string } | null }) {
  const [ctx, setCtx] = useState<Context | null>(null);
  const [mode, setMode] = useState<MenuMode>(preset?.mode || "ADD_SIZE");
  const [itemId, setItemId] = useState(preset?.itemId || "");
  const [removeReason, setRemoveReason] = useState<"REMOVE_NONEXISTENT" | "DEACTIVATE_DISCONTINUED">(preset?.mode === "DEACTIVATE_DISCONTINUED" ? "DEACTIVATE_DISCONTINUED" : "REMOVE_NONEXISTENT");
  const [sourceId, setSourceId] = useState(preset?.sourceMenuId || "");
  const [name, setName] = useState(preset?.name || "");
  const [posCat, setPosCat] = useState("");
  const [size, setSize] = useState("L");
  const [temp, setTemp] = useState("ICE");
  const [price, setPrice] = useState("");
  const [reason, setReason] = useState("");
  const [approverId, setApproverId] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void listStoreMenuProposalContextAction(brand, branch).then((loaded) => {
      setCtx(loaded.data);
      if (preset?.sourceMenuId) {
        const menu = loaded.data.menus.find((row) => row.id === preset.sourceMenuId);
        if (!menu) return;
        setSourceId(menu.id);
        setName(menu.name);
        setPosCat(menu.posCat);
        setTemp(menu.temp || "ICE");
        setPrice(String(menu.price || ""));
        setSize(menu.size || "R");
        setLines(loaded.data.lines.filter((line) => line.menuId === menu.id).map((line) => ({ ...line })));
        if (preset.mode === "EDIT_BOM" && menu.isBomPending) setReason((current) => current || "ผูกสูตรมาตรฐานครั้งแรกสำหรับเมนูใหม่");
      }
    });
  }, [brand, branch, preset?.sourceMenuId, preset?.mode]);
  const source = ctx?.menus.find((menu) => menu.id === sourceId);
  function loadSource(id: string, nextSize?: string) {
    setSourceId(id);
    const menu = ctx?.menus.find((row) => row.id === id);
    if (!menu || !ctx) return;
    setName(menu.name);
    setPosCat(menu.posCat);
    setTemp(menu.temp || "ICE");
    setPrice(String(menu.price || ""));
    if (!nextSize) setSize(menu.size || "R");
    const copied = ctx.lines.filter((line) => line.menuId === id).map((line) => ({ ...line }));
    const target = nextSize || size;
    setLines(copied.map((line) => swapPack(line, menu.size, target, menu.temp)));
  }
  function swapPack(line: Line, fromSize: string, toSize: string, drinkTemp: string): Line {
    if (!line.isPackaging && !/^(CUP-|LID-|STRAW)/.test(line.shortCode)) return line;
    let code = line.shortCode;
    if (drinkTemp === "HOT" || toSize === "16A") code = code.startsWith("LID") ? "LID-PP" : "CUP-16A";
    else if (fromSize && toSize && fromSize !== toSize) code = code.replace(`-${fromSize}`, `-${toSize}`);
    const item = ctx?.items.find((row) => row.code === code);
    return { ...line, shortCode: code, itemId: item?.id || line.itemId };
  }
  async function fillPack() {
    const preset = await packagingPresetAction(branch, size, temp);
    if (preset.error) { toast.error(preset.error); return; }
    setLines((current) => [...current.filter((line) => !line.isPackaging), ...preset.data]);
  }
  function applyTemplate(id: string) {
    setTemplateId(id);
    if (!ctx || !id) return;
    const menu = ctx.menus.find((row) => row.id === id);
    if (!menu) return;
    const copied = ctx.lines.filter((line) => line.menuId === id).map((line) => ({ ...line }));
    setLines(copied.map((line) => swapPack(line, menu.size, size, temp || menu.temp)));
  }
  function addLine(kind: "RAW_ITEM" | "PREP_BASE") {
    setLines((current) => [...current, { componentType: kind, itemId: "", prepBaseCode: "", shortCode: "", usageQty: 0, usageUom: kind === "PREP_BASE" ? "ml" : "g", isPackaging: false }]);
  }
  async function submit() {
    if (!ctx) return;
    setBusy(true);
    const removal = mode === "REMOVE_NONEXISTENT" || mode === "DEACTIVATE_DISCONTINUED";
    const category = ctx.categories.find((row) => row.code === (mode === "ADD_SIZE" ? source?.posCat : posCat));
    const reasonText = reason.trim() || (mode === "EDIT_BOM" && source?.isBomPending ? "ผูกสูตรมาตรฐานครั้งแรกสำหรับเมนูใหม่" : reason);
    const saved = await submitStoreMenuProposalAction({
      brand,
      branchCode: branch,
      mode: removal ? removeReason : mode,
      itemId,
      sourceMenuId: sourceId,
      name: mode === "ADD_SIZE" ? (source?.name || name) : name,
      posCatCode: mode === "ADD_SIZE" ? (source?.posCat || "") : posCat,
      categoryName: category?.name || source?.category || "",
      size,
      temp,
      price: Number(price) || 0,
      reason: reasonText,
      approverEmployeeId: approverId,
      lines,
    });
    setBusy(false);
    if (saved.error || !saved.data.ok) { toast.error(saved.error || "ส่งคำขอไม่สำเร็จ"); return; }
    toast.success(removal ? "ซ่อนรายการนี้ชั่วคราวแล้ว และส่งเข้าศูนย์อนุมัติร้านน้ำ" : mode === "EDIT_BOM" ? "ส่งคำขอแก้สูตรแล้ว สูตรเดิมยังใช้จนกว่าจะอนุมัติ" : `เปิดขายรหัส ${saved.data.menuCode} แล้ว รออนุมัติสูตร`);
    onSaved?.();
    onClose();
  }
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center">
      <div className="max-h-[92vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-t-2xl bg-white p-4 sm:rounded-2xl">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">ขอเพิ่มเมนู / ไซส์ / ปรับสูตร</h2>
          <button type="button" onClick={onClose}>ปิด</button>
        </div>
        <div className="grid gap-2">
          <button type="button" className={`rounded-md px-3 py-2 text-left text-sm ${mode === "ADD_SIZE" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setMode("ADD_SIZE")}>➕ เพิ่มไซส์แก้วจากเมนูเดิม</button>
          <button type="button" className={`rounded-md px-3 py-2 text-left text-sm ${mode === "NEW_MENU" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setMode("NEW_MENU")}>🆕 เพิ่มเมนูขายใหม่ตามโครงสร้างมาตรฐาน</button>
          <button type="button" className={`rounded-md px-3 py-2 text-left text-sm ${mode === "EDIT_BOM" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setMode("EDIT_BOM")}>✏️ ขอแก้ไขสูตร BOM / ราคาขายของเมนูเดิม</button>
          <button type="button" className={`rounded-md px-3 py-2 text-left text-sm ${mode === "REMOVE_NONEXISTENT" || mode === "DEACTIVATE_DISCONTINUED" ? "bg-slate-900 text-white" : "bg-slate-100"}`} onClick={() => setMode("REMOVE_NONEXISTENT")}>🗑️ ขอยกเลิก / ลบเมนูที่ไม่มีจริงหรือเลิกขาย</button>
        </div>
        {mode === "REMOVE_NONEXISTENT" || mode === "DEACTIVATE_DISCONTINUED" ? (
          <div className="space-y-2 text-sm">
            {preset?.name ? <p className="rounded-md bg-amber-50 px-2 py-1">รายการที่แจ้ง: {preset.name}</p> : null}
            <label className="flex gap-2"><input type="radio" checked={removeReason === "REMOVE_NONEXISTENT"} onChange={() => setRemoveReason("REMOVE_NONEXISTENT")} />🗑️ ไม่มีเมนู/สินค้านี้จริงในร้าน (ขอถอดออกจากระบบ)</label>
            <label className="flex gap-2"><input type="radio" checked={removeReason === "DEACTIVATE_DISCONTINUED"} onChange={() => setRemoveReason("DEACTIVATE_DISCONTINUED")} />🚫 ซัพพลายเออร์ยกเลิกการขาย / เลิกจำหน่าย</label>
            <label className="text-sm">เมนูที่จะถอด
              <select className={field} value={sourceId} onChange={(event) => loadSource(event.target.value)}>
                <option value="">{preset?.itemId ? "ใช้สินค้าจากหน้านับนี้" : "เลือกเมนู"}</option>
                {ctx?.menus.map((menu) => <option key={menu.id} value={menu.id}>{menu.name} · {menu.size}</option>)}
              </select>
            </label>
            <label>หมายเหตุ<textarea className="min-h-16 w-full rounded-md border px-2 py-2" value={reason} onChange={(event) => setReason(event.target.value)} /></label>
            <button type="button" className="w-full rounded-md bg-[#DC2626] px-3 py-2 text-white disabled:opacity-60" disabled={busy} onClick={() => void submit()}>{busy ? "กำลังส่ง..." : "ซ่อนชั่วคราวและส่งคำขอ"}</button>
          </div>
        ) : null}
        {mode !== "NEW_MENU" && mode !== "REMOVE_NONEXISTENT" && mode !== "DEACTIVATE_DISCONTINUED" ? (
          <label className="text-sm">เมนูต้นแบบ
            <select className={field} value={sourceId} onChange={(event) => loadSource(event.target.value)}>
              <option value="">เลือกเมนู</option>
              {ctx?.menus.map((menu) => <option key={menu.id} value={menu.id}>{menu.name} · {menu.size}</option>)}
            </select>
          </label>
        ) : null}
        {mode === "NEW_MENU" ? (
          <>
            <label className="text-sm">หมวดตามสลิป POS
              <select className={field} value={posCat} onChange={(event) => setPosCat(event.target.value)}>
                <option value="">เลือกหมวด</option>
                {ctx?.categories.map((row) => <option key={row.code} value={row.code}>{row.name}</option>)}
              </select>
            </label>
            {ctx?.categories.some((row) => row.code === posCat && (row.groupType === "COMBO_VIRTUAL" || /ชุดเมนู|ชุดเดลิเวอรี/.test(row.name))) ? <p className="text-xs text-sky-800">หมายเหตุ: ในใบสลิปปิดกะ เครื่อง POS จะแตกชุดนี้ออกเป็นรายการน้ำและเบเกอรี่แยกชิ้นให้อัตโนมัติ</p> : null}
            <label className="text-sm">ชื่อเมนูตามใบสลิป POS<input className={field} value={name} onChange={(event) => setName(event.target.value)} /></label>
          </>
        ) : mode === "ADD_SIZE" || mode === "EDIT_BOM" ? <p className="text-sm">หมวดสลิปถูกล็อกตามเมนูเดิม: {source?.category || source?.posCat || "—"}</p> : null}
        {mode === "ADD_SIZE" || mode === "NEW_MENU" ? (
          <div className="grid grid-cols-2 gap-2">
            <label className="text-sm">ขนาดแก้ว
              <select className={field} value={size} onChange={(event) => { const next = event.target.value; setSize(next); if (source) loadSource(source.id, next); }}>
                {["R", "L", "16A", "SINGLE"].map((row) => <option key={row}>{row}</option>)}
              </select>
            </label>
            <label className="text-sm">อุณหภูมิ
              <select className={field} value={temp} onChange={(event) => setTemp(event.target.value)}>
                {["ICE", "HOT", "FRAPPE", "READY"].map((row) => <option key={row}>{row}</option>)}
              </select>
            </label>
          </div>
        ) : null}
        {mode === "REMOVE_NONEXISTENT" || mode === "DEACTIVATE_DISCONTINUED" ? null : <label className="text-sm">ราคาขายตามสลิป (บาท)<input className={field} inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value)} /></label>}
        {mode === "EDIT_BOM" ? (
          <>
            <label className="text-sm">📋 คัดลอกโครงส่วนผสมตั้งต้นจากเมนูใกล้เคียง (ไม่บังคับ)
              <select className={field} value={templateId} onChange={(event) => applyTemplate(event.target.value)}>
                <option value="">ไม่คัดลอก — ใช้สูตรของเมนูนี้</option>
                {ctx?.menus.filter((menu) => menu.id !== sourceId).map((menu) => <option key={menu.id} value={menu.id}>{menu.name} · {menu.size}</option>)}
              </select>
            </label>
            <label className="text-sm">เหตุผลการปรับสูตร/ราคา<textarea className="min-h-20 w-full rounded-md border px-2 py-2 text-base" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="เช่น แฟรนไชส์ปรับปริมาณไซรัปใหม่" /></label>
          </>
        ) : null}
        {mode === "REMOVE_NONEXISTENT" || mode === "DEACTIVATE_DISCONTINUED" ? null : <label className="text-sm">ผู้ตรวจอนุมัติ
          <select className={field} value={approverId} onChange={(event) => setApproverId(event.target.value)}>
            <option value="MANAGER">ส่งให้ผู้จัดการสาขา / ผู้บริหารอนุมัติ</option>
            {ctx?.approvers.map((row) => <option key={row.id} value={row.id}>{row.name} · {row.position}</option>)}
          </select>
        </label>}
        {mode === "REMOVE_NONEXISTENT" || mode === "DEACTIVATE_DISCONTINUED" ? null : <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={() => void fillPack()}>🥤 เติมชุดแก้ว+ฝา+หลอดมาตรฐานอัตโนมัติ</button>
          <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={() => addLine("PREP_BASE")}>+ เบสเตรียมขาย</button>
          <button type="button" className="rounded-md border px-3 py-2 text-sm" onClick={() => addLine("RAW_ITEM")}>+ วัตถุดิบ</button>
        </div>}
        {mode === "REMOVE_NONEXISTENT" || mode === "DEACTIVATE_DISCONTINUED" ? null : lines.map((line, index) => (
          <div key={`${line.shortCode}-${index}`} className="grid grid-cols-[1fr_5rem_5rem] gap-2">
            {line.componentType === "PREP_BASE" ? (
              <select className={field} value={line.prepBaseCode} onChange={(event) => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, prepBaseCode: event.target.value, shortCode: event.target.value } : row))}>
                <option value="">เลือกเบส</option>
                {ctx?.bases.map((base) => <option key={base.code} value={base.code}>{base.code} {base.name}</option>)}
              </select>
            ) : (
              <select className={field} value={line.itemId} onChange={(event) => {
                const item = ctx?.items.find((row) => row.id === event.target.value);
                setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, itemId: event.target.value, shortCode: item?.code || "", usageUom: item?.uom || row.usageUom } : row));
              }}>
                <option value="">{line.shortCode || "เลือกวัตถุดิบ"}</option>
                {ctx?.items.map((item) => <option key={item.id} value={item.id}>{item.code} {item.name}</option>)}
              </select>
            )}
            <input className={field} inputMode="decimal" value={line.usageQty || ""} onChange={(event) => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, usageQty: Number(event.target.value) || 0 } : row))} />
            <select className={field} value={line.usageUom} onChange={(event) => setLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, usageUom: event.target.value } : row))}>
              {["ml", "g", "pcs"].map((unit) => <option key={unit}>{unit}</option>)}
            </select>
          </div>
        ))}
        {mode === "REMOVE_NONEXISTENT" || mode === "DEACTIVATE_DISCONTINUED" ? null : <button type="button" className="w-full rounded-md bg-[#DC2626] px-3 py-2 text-white disabled:opacity-60" disabled={busy} onClick={() => void submit()}>{busy ? "กำลังส่ง..." : "ส่งคำขอ"}</button>}
      </div>
    </div>
  );
}
