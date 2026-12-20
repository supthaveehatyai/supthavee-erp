"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { getBranchLineBindingContextAction, saveBranchLineGroupAction, saveStoreOpsPolicyAction, testLineGroupAction } from "@/lib/actions/fnb-shortage";

export function StoreOpsLineSettings(props: { brand: string; branch: string }) {
  const [groups, setGroups] = useState<{ id: string; name: string; source: string; suggestedChannelCode: string }[]>([]);
  const [channels, setChannels] = useState<{ channelCode: string; channelName: string; oaBasicId: string }[]>([]);
  const [crosscheck, setCrosscheck] = useState(false);
  const [mgmtGroupId, setMgmtGroupId] = useState("");
  const [branchGroupId, setBranchGroupId] = useState("");
  const [mgmtChannelCode, setMgmtChannelCode] = useState("");
  const [branchChannelCode, setBranchChannelCode] = useState("");
  const [pending, start] = useTransition();
  useEffect(() => {
    void getBranchLineBindingContextAction(props.brand, props.branch).then((loaded) => {
      if (loaded.error) toast.error(loaded.error);
      setGroups(loaded.data.groups);
      setChannels(loaded.data.channels);
      setCrosscheck(loaded.data.crosscheck);
      setMgmtGroupId(loaded.data.mgmtGroupId);
      setBranchGroupId(loaded.data.branchGroupId);
      setMgmtChannelCode(loaded.data.mgmtChannelCode || (props.brand === "CHATORN" ? "FNB_CHATORN" : "FNB_LUCKY_CUP"));
      setBranchChannelCode(loaded.data.branchChannelCode || (props.brand === "CHATORN" ? "FNB_CHATORN" : "FNB_LUCKY_CUP"));
    });
  }, [props.brand, props.branch]);
  function pickGroup(groupId: string, setGroup: (value: string) => void, setChannel: (value: string) => void) {
    setGroup(groupId);
    const suggested = groups.find((group) => group.id === groupId)?.suggestedChannelCode;
    if (suggested) setChannel(suggested);
  }
  return (
    <section className="space-y-3 rounded-xl border bg-white p-4">
      <h2 className="font-semibold">แจ้งของขาดทาง LINE และเช็กชนสต็อก</h2>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={crosscheck} onChange={(event) => setCrosscheck(event.target.checked)} />
        เปิดการเตือนเทียบยอดสต็อกคลัง (ค่าเริ่มต้นปิด — เลข 0 ไม่บล็อกหน้างาน)
      </label>
      <label className="block text-sm">กลุ่ม LINE ผู้บริหาร/ฝ่ายบัญชี
        <select className="mt-1 h-10 w-full rounded-md border px-2" value={mgmtGroupId} onChange={(event) => pickGroup(event.target.value, setMgmtGroupId, setMgmtChannelCode)}>
          <option value="">ยังไม่ผูก</option>
          {groups.map((group) => <option key={`${group.source}-${group.id}`} value={group.id}>{group.name}</option>)}
        </select>
      </label>
      <label className="block text-sm">LINE OA ของกลุ่มผู้บริหาร
        <select className="mt-1 h-10 w-full rounded-md border px-2" value={mgmtChannelCode} onChange={(event) => setMgmtChannelCode(event.target.value)}>
          <option value="">เลือก Channel</option>
          {channels.map((channel) => <option key={channel.channelCode} value={channel.channelCode}>{channel.channelCode}{channel.oaBasicId ? ` ${channel.oaBasicId}` : ""} · {channel.channelName}</option>)}
        </select>
      </label>
      <label className="block text-sm">กลุ่ม LINE พนักงานสาขา {props.branch}
        <select className="mt-1 h-10 w-full rounded-md border px-2" value={branchGroupId} onChange={(event) => pickGroup(event.target.value, setBranchGroupId, setBranchChannelCode)}>
          <option value="">ยังไม่ผูก</option>
          {groups.map((group) => <option key={`b-${group.source}-${group.id}`} value={group.id}>{group.name}</option>)}
        </select>
      </label>
      <label className="block text-sm">LINE OA ของกลุ่มสาขา
        <select className="mt-1 h-10 w-full rounded-md border px-2" value={branchChannelCode} onChange={(event) => setBranchChannelCode(event.target.value)}>
          <option value="">เลือก Channel</option>
          {channels.map((channel) => <option key={`bc-${channel.channelCode}`} value={channel.channelCode}>{channel.channelCode}{channel.oaBasicId ? ` ${channel.oaBasicId}` : ""} · {channel.channelName}</option>)}
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white" disabled={pending} onClick={() => start(async () => {
          const group = groups.find((item) => item.id === mgmtGroupId);
          const saved = await saveStoreOpsPolicyAction({ brandCode: props.brand, enableStockCrosscheck: crosscheck, mgmtGroupId, mgmtGroupLabel: group?.name || "", mgmtChannelCode });
          const branchSaved = await saveBranchLineGroupAction({ branchCode: props.branch, groupId: branchGroupId, groupLabel: groups.find((item) => item.id === branchGroupId)?.name || "", channelCode: branchChannelCode });
          if (saved.error || branchSaved.error) toast.error(saved.error || branchSaved.error || "บันทึกไม่สำเร็จ");
          else toast.success("บันทึกกลุ่ม LINE และสวิตช์เช็กสต็อกแล้ว");
        })}>บันทึก</button>
        <button type="button" className="rounded-md border px-3 py-2 text-sm" disabled={pending || !mgmtGroupId} onClick={() => start(async () => {
          const sent = await testLineGroupAction({ brandCode: props.brand, channelCode: mgmtChannelCode, groupId: mgmtGroupId });
          if (sent.error) toast.error(sent.error);
          else toast.success("ส่งทดสอบเข้ากลุ่มผู้บริหารแล้ว");
        })}>🔔 ทดสอบกลุ่มผู้บริหาร</button>
        <button type="button" className="rounded-md border px-3 py-2 text-sm" disabled={pending || !branchGroupId} onClick={() => start(async () => {
          const sent = await testLineGroupAction({ brandCode: props.brand, channelCode: branchChannelCode, groupId: branchGroupId });
          if (sent.error) toast.error(sent.error);
          else toast.success("ส่งทดสอบเข้ากลุ่มสาขาแล้ว");
        })}>🔔 ทดสอบกลุ่มสาขา</button>
      </div>
    </section>
  );
}
