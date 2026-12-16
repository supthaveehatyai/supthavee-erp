"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { saveHoldingBankAccountAction, updateHoldingBankQrSettingsAction, uploadHoldingBankQrAction } from "@/lib/actions/holding-entities";
import { compressImage } from "@/lib/utils/image-compression";
import { isPlatformClearingWallet } from "@/types/bank-account";
import { WORKSPACE_THEMES, type HoldingBankAccountRow, type LegalEntityRow, type WorkspaceKey } from "@/types/holding";
import { Button } from "@/components/ui/button";

const WORKSPACES: WorkspaceKey[] = ["supthavee", "fnb", "agri", "prop", "holding"];

export function HoldingBankWorkspace({
  accounts,
  entities,
  schemaMessage,
  initialWorkspace,
  fnbBranches = [],
}: {
  accounts: HoldingBankAccountRow[];
  entities: LegalEntityRow[];
  schemaMessage: string | null;
  initialWorkspace: string;
  fnbBranches?: { branch_code: string; branch_name: string }[];
}) {
  const [pending, startTransition] = useTransition();
  const [draftWorkspace, setDraftWorkspace] = useState(initialWorkspace || "holding");

  useEffect(() => {
    const block = (event: DragEvent) => event.preventDefault();
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);

  function save(formData: FormData) {
    startTransition(async () => {
      const result = await saveHoldingBankAccountAction(formData);
      if (result.error) toast.error(result.error);
      else toast.success("บันทึกบัญชีแล้ว");
    });
  }

  return (
    <div className="space-y-4">
      {schemaMessage ? <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{schemaMessage}</div> : null}
      <form action={save} className="grid gap-2 rounded-xl border border-slate-200 bg-white p-4 md:grid-cols-3">
        <select name="workspace_key" value={draftWorkspace} onChange={(event) => setDraftWorkspace(event.target.value)} className="h-10 rounded border border-slate-200 px-3 text-sm">
          {WORKSPACES.map((key) => <option key={key} value={key}>{WORKSPACE_THEMES[key].label}</option>)}
        </select>
        <select name="legal_entity_id" className="h-10 rounded border border-slate-200 px-3 text-sm" defaultValue="">
          <option value="">ไม่ระบุนิติบุคคล</option>
          {entities.map((entity) => <option key={entity.id} value={entity.id}>{entity.entity_name_th}</option>)}
        </select>
        <input name="bank_name" required placeholder="ธนาคาร" className="h-10 rounded border border-slate-200 px-3 text-sm" />
        <input name="account_no" required placeholder="เลขบัญชีเต็ม" className="h-10 rounded border border-slate-200 px-3 text-sm" />
        <input name="account_name" required placeholder="ชื่อบัญชี" className="h-10 rounded border border-slate-200 px-3 text-sm" />
        <input name="branch_name" placeholder="สาขา" className="h-10 rounded border border-slate-200 px-3 text-sm" />
        {draftWorkspace === "fnb" ? <FnbOwnerFields branches={fnbBranches} branchCode="" businessUnit="" /> : null}
        <input name="payment_instruction" placeholder="หมายเหตุพร้อมเพย์/การโอน" className="h-10 rounded border border-slate-200 px-3 text-sm" />
        <input name="sort_order" type="number" defaultValue={10} className="h-10 rounded border border-slate-200 px-3 text-sm" />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="is_default_receiving" value="true" /> บัญชีรับเงินหลัก</label>
        <Button type="submit" disabled={pending}>เพิ่มบัญชี</Button>
      </form>
      <div className="space-y-3">
        {accounts.map((account) => (
          <div key={account.id} className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
          <form action={save} className="grid gap-2 md:grid-cols-3">
            <input type="hidden" name="id" value={account.id} />
            <select name="workspace_key" defaultValue={account.workspace_key} className="h-10 rounded border border-slate-200 px-3 text-sm">
              {WORKSPACES.map((key) => <option key={key} value={key}>{WORKSPACE_THEMES[key].label}</option>)}
            </select>
            <select name="legal_entity_id" defaultValue={account.legal_entity_id ?? ""} className="h-10 rounded border border-slate-200 px-3 text-sm">
              <option value="">ไม่ระบุนิติบุคคล</option>
              {entities.map((entity) => <option key={entity.id} value={entity.id}>{entity.entity_name_th}</option>)}
            </select>
            <input name="bank_name" defaultValue={account.bank_name} className="h-10 rounded border border-slate-200 px-3 text-sm" />
            <input name="account_no" defaultValue={account.account_no} className="h-10 rounded border border-slate-200 px-3 text-sm" />
            <input name="account_name" defaultValue={account.account_name} className="h-10 rounded border border-slate-200 px-3 text-sm" />
            <input name="branch_name" defaultValue={account.branch_name ?? ""} className="h-10 rounded border border-slate-200 px-3 text-sm" />
            <input name="bank_code" defaultValue={account.bank_code ?? ""} placeholder="รหัสธนาคาร" className="h-10 rounded border border-slate-200 px-3 text-sm" />
            {account.workspace_key === "fnb" ? <FnbOwnerFields branches={fnbBranches} branchCode={account.branch_code ?? ""} businessUnit={account.business_unit_code ?? ""} /> : <>
            <input name="business_unit_code" defaultValue={account.business_unit_code ?? ""} placeholder="รหัสหน่วยธุรกิจ" className="h-10 rounded border border-slate-200 px-3 text-sm" />
            <input name="branch_code" defaultValue={account.branch_code ?? ""} placeholder="รหัสสาขา" className="h-10 rounded border border-slate-200 px-3 text-sm" />
            </>}
            <input name="promptpay_id" defaultValue={account.promptpay_id ?? ""} placeholder="พร้อมเพย์" className="h-10 rounded border border-slate-200 px-3 text-sm" />
            <input name="payment_instruction" defaultValue={account.payment_instruction ?? ""} className="h-10 rounded border border-slate-200 px-3 text-sm" />
            <input name="sort_order" type="number" defaultValue={account.sort_order} className="h-10 rounded border border-slate-200 px-3 text-sm" />
            <select name="is_active" defaultValue={account.is_active ? "true" : "false"} className="h-10 rounded border border-slate-200 px-3 text-sm">
              <option value="true">ใช้งาน</option>
              <option value="false">ปิด</option>
            </select>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="is_default_receiving" value="true" defaultChecked={account.is_default_receiving} />
              บัญชีรับเงินหลัก
            </label>
            <Button type="submit" variant="outline" disabled={pending}>บันทึกการแก้ไข</Button>
          </form>
          <HoldingAccountQr account={account} />
          </div>
        ))}
      </div>
    </div>
  );

}

function FnbOwnerFields({ branches, branchCode, businessUnit }: { branches: { branch_code: string; branch_name: string }[]; branchCode: string; businessUnit: string }) {
  const [code, setCode] = useState(branchCode);
  const unit = code.startsWith("CT-") ? "BU_CHATORN" : code.startsWith("LC-") ? "BU_LUCKY_CUP" : businessUnit;
  return (
    <>
      <select name="branch_code" value={code} onChange={(event) => setCode(event.target.value)} className="h-10 rounded border border-slate-200 px-3 text-sm">
        <option value="">เลือกสาขาเจ้าของบัญชี</option>
        {branches.map((branch) => <option key={branch.branch_code} value={branch.branch_code}>{branch.branch_code} · {branch.branch_name}</option>)}
      </select>
      <input type="hidden" name="business_unit_code" value={unit} />
    </>
  );
}

function HoldingAccountQr({ account }: { account: HoldingBankAccountRow }) {
  const router = useRouter();
  const [label, setLabel] = useState(account.qr_label ?? "");
  const [note, setNote] = useState(account.payment_instruction ?? "");
  const [visible, setVisible] = useState(account.is_qr_customer_visible);
  const [pending, startTransition] = useTransition();
  const platformWallet = isPlatformClearingWallet({
    accountNo: account.account_no,
    bankName: account.bank_name,
    accountName: account.account_name,
    qrLabel: label,
  });
  const noteDirty = label !== (account.qr_label ?? "") || note !== (account.payment_instruction ?? "");

  useEffect(() => {
    const block = (event: DragEvent) => event.preventDefault();
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);

  async function upload(file: File) {
    const image = await compressImage(file);
    const formData = new FormData();
    formData.set("bank_account_id", account.id);
    formData.set("workspace_key", account.workspace_key);
    formData.set("qr_label", label);
    formData.set("payment_instruction", note);
    formData.set("is_qr_customer_visible", visible ? "true" : "false");
    formData.set("file", image);
    startTransition(async () => {
      const result = await uploadHoldingBankQrAction(formData);
      if (result.error) toast.error(result.error);
      else toast.success("อัปโหลด QR แล้ว");
    });
  }

  return (
    <div className={`grid gap-2 rounded-lg border p-3 md:grid-cols-3 ${platformWallet ? "border-slate-300 bg-slate-50" : "border-slate-200"}`}>
      <div className="flex flex-wrap items-center gap-2 md:col-span-3">
        <span className={`rounded px-2 py-0.5 text-[11px] font-semibold ${visible && !platformWallet ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-600"}`}>
          {platformWallet ? "กระเป๋าพักเงินแพลตฟอร์ม (ไม่ส่งลูกค้า)" : visible ? "แสดงใน #qr" : "ซ่อนจาก #qr"}
        </span>
        {platformWallet ? null : (
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={visible}
              disabled={pending}
              onChange={(event) => {
                const checked = event.target.checked;
                setVisible(checked);
                startTransition(async () => {
                  const result = await updateHoldingBankQrSettingsAction({
                    id: account.id,
                    qr_label: account.qr_label,
                    payment_instruction: account.payment_instruction,
                    is_qr_customer_visible: checked,
                  });
                  if (result.error) {
                    setVisible(!checked);
                    toast.error(result.error);
                    return;
                  }
                  toast.success(checked ? "เปิดส่งใน #qr แล้ว" : "ซ่อนจากคำสั่ง #qr แล้ว");
                  router.refresh();
                });
              }}
            />
            อนุญาตส่งในคำสั่ง #qr ลูกค้า
          </label>
        )}
      </div>
      {account.qr_image_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={account.qr_image_url} alt="QR" className="h-24 w-24 rounded border object-contain" />
      ) : null}
      <input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="ชื่อเรียก QR (เช่น บริษัท, กรุงเทพ)" className="h-10 rounded border border-slate-200 px-3 text-sm" />
      <input value={note} onChange={(event) => setNote(event.target.value)} placeholder="หมายเหตุพร้อมเพย์/การโอน" className="h-10 rounded border border-slate-200 px-3 text-sm" />
      <Button
        type="button"
        variant={noteDirty ? "default" : "outline"}
        className={noteDirty ? "bg-blue-700 text-white hover:bg-blue-800" : ""}
        disabled={pending}
        onClick={() => {
          startTransition(async () => {
            const result = await updateHoldingBankQrSettingsAction({
              id: account.id,
              qr_label: label.trim() || null,
              payment_instruction: note.trim() || null,
              is_qr_customer_visible: platformWallet ? false : visible,
            });
            if (result.error) toast.error(result.error);
            else {
              toast.success("บันทึกชื่อเรียกและหมายเหตุ QR แล้ว");
              router.refresh();
            }
          });
        }}
      >
        💾 บันทึกชื่อเรียก/หมายเหตุ QR
      </Button>
      <label
        className="text-xs text-slate-600"
        onDragOver={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const file = event.dataTransfer.files?.[0];
          if (file) void upload(file);
        }}
      >
        วางรูป QR รับเงิน
        <input
          type="file"
          accept="image/*"
          className="mt-1 block"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void upload(file);
          }}
        />
      </label>
    </div>
  );
}
