"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { getStoreOpsPolicyAction, listKnownLineGroupsAction, saveBranchLineGroupAction, saveStoreOpsPolicyAction, testLineGroupAction } from "@/lib/actions/fnb-shortage";

export function StoreOpsLineSettings(props: { brand: string; branch: string }) {
  const [groups, setGroups] = useState<{ id: string; name: string; source: string }[]>([]);
  const [crosscheck, setCrosscheck] = useState(false);
  const [mgmtGroupId, setMgmtGroupId] = useState("");
  const [branchGroupId, setBranchGroupId] = useState("");
  const [pending, start] = useTransition();
  useEffect(() => {
    void listKnownLineGroupsAction().then((listed) => setGroups(listed.data ?? []));
    void getStoreOpsPolicyAction(props.brand).then((loaded) => {
      if (!loaded.data) return;
      setCrosscheck(loaded.data.crosscheck);
      setMgmtGroupId(loaded.data.mgmtGroupId);
    });
  }, [props.brand]);
  const channel = props.brand === "CHATORN" ? "FNB_CHATORN" : "FNB_LUCKY_CUP";
  return (
    <section className="space-y-3 rounded-xl border bg-white p-4">
      <h2 className="font-semibold">แจ้งของขาดทาง LINE และเช็กชนสต็อก</h2>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={crosscheck} onChange={(event) => setCrosscheck(event.target.checked)} />
        เปิดการเตือนเทียบยอดสต็อกคลัง (ค่าเริ่มต้นปิด — เลข 0 ไม่บล็อกหน้างาน)
      </label>
      <label className="block text-sm">กลุ่ม LINE ผู้บริหาร/ฝ่ายบัญชี
        <select className="mt-1 h-10 w-full rounded-md border px-2" value={mgmtGroupId} onChange={(event) => setMgmtGroupId(event.target.value)}>
          <option value="">ยังไม่ผูก</option>
          {groups.map((group) => <option key={`${group.source}-${group.id}`} value={group.id}>{group.name}</option>)}
        </select>
      </label>
      <label className="block text-sm">กลุ่ม LINE พนักงานสาขา {props.branch}
        <select className="mt-1 h-10 w-full rounded-md border px-2" value={branchGroupId} onChange={(event) => setBranchGroupId(event.target.value)}>
          <option value="">ยังไม่ผูก</option>
          {groups.map((group) => <option key={`b-${group.source}-${group.id}`} value={group.id}>{group.name}</option>)}
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" disabled={pending} onClick={() => start(async () => {
          const group = groups.find((item) => item.id === mgmtGroupId);
          const saved = await saveStoreOpsPolicyAction({ brandCode: props.brand, enableStockCrosscheck: crosscheck, mgmtGroupId, mgmtGroupLabel: group?.name || "", mgmtChannelCode: channel });
          const branchSaved = await saveBranchLineGroupAction({ branchCode: props.branch, groupId: branchGroupId, groupLabel: groups.find((item) => item.id === branchGroupId)?.name || "", channelCode: channel });
          if (saved.error || branchSaved.error) toast.error(saved.error || branchSaved.error || "บันทึกไม่สำเร็จ");
          else toast.success("บันทึกกลุ่ม LINE และสวิตช์เช็กสต็อกแล้ว");
        })}>บันทึก</button>
        <button type="button" className="rounded-md border px-3 py-2 text-sm" disabled={pending || !mgmtGroupId} onClick={() => start(async () => {
          const sent = await testLineGroupAction({ brandCode: props.brand, channelCode: channel, groupId: mgmtGroupId });
          if (sent.error) toast.error(sent.error);
          else toast.success("ส่งทดสอบเข้ากลุ่มผู้บริหารแล้ว");
        })}>🔔 ทดสอบกลุ่มผู้บริหาร</button>
        <button type="button" className="rounded-md border px-3 py-2 text-sm" disabled={pending || !branchGroupId} onClick={() => start(async () => {
          const sent = await testLineGroupAction({ brandCode: props.brand, channelCode: channel, groupId: branchGroupId });
          if (sent.error) toast.error(sent.error);
          else toast.success("ส่งทดสอบเข้ากลุ่มสาขาแล้ว");
        })}>🔔 ทดสอบกลุ่มสาขา</button>
      </div>
    </section>
  );
}
