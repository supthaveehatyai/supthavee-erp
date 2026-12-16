"use client";

import { useEffect, useState } from "react";
import { scanPublicOnboardingImageAction, submitPublicOnboardingAction } from "@/app/actions/fnb/employee-onboarding-actions";
import { blockWindowFileDrop, fileToWebp } from "@/lib/fnb/client-webp";
import { staffUsernameBase, stripEnglishHonorific, thaiNationalIdChecksumOk } from "@/lib/fnb/thai-national-id";

function stopDrag(event: React.DragEvent) {
  event.preventDefault();
  event.stopPropagation();
}

export function PublicOnboardForm({ token, mode, brand, branch, branchNameTh, branches, tone }: { token: string; mode: string; brand: string; branch: string; branchNameTh: string; branches: { code: string; name: string }[]; tone: string }) {
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [checksum, setChecksum] = useState(true);
  const [bankWarn, setBankWarn] = useState("");
  const [deferBank, setDeferBank] = useState(mode === "UPLOAD_BANK_LATER");
  const [idPath, setIdPath] = useState("");
  const [bankPath, setBankPath] = useState("");
  const [pdpa, setPdpa] = useState(false);
  const [branchCode, setBranchCode] = useState(branch || branches[0]?.code || "");
  const bankOnly = mode === "UPLOAD_BANK_LATER";
  const hiring = mode === "NEW_HIRE";
  const [form, setForm] = useState({
    full_name_th: "",
    nickname: "",
    first_name_en: "",
    last_name_en: "",
    username: "",
    national_id: "",
    title_th: "",
    birth_date: "",
    id_card_expiry_date: "",
    is_lifetime_id_card: false,
    registered_address: "",
    phone: "",
    email: "",
    emergency_contact_name: "",
    emergency_contact_phone: "",
    emergency_contact_relation: "",
    bank_code: "",
    bank_name: "",
    account_no: "",
    bank_account_name: "",
  });

  useEffect(() => blockWindowFileDrop(), []);

  async function upload(kind: "idcard" | "bankbook", file: File) {
    setError("");
    const image = await fileToWebp(file);
    const body = new FormData();
    body.set("file", new File([image.blob], `${kind}.jpg`, { type: "image/jpeg" }));
    body.set("kind", kind);
    body.set("token", token);
    const response = await fetch("/api/fnb/onboarding-file", { method: "POST", body });
    const json = await response.json() as { ok?: boolean; storagePath?: string; error?: string };
    if (!json.ok || !json.storagePath) throw new Error(json.error || "อัปโหลดไม่สำเร็จ");
    const read = await scanPublicOnboardingImageAction({
      token,
      kind,
      imageBase64: image.base64,
      idFullName: `${form.full_name_th}`.trim(),
    });
    if (!read.data) throw new Error(read.error || "สแกนไม่สำเร็จ");
    if (kind === "idcard" && "national_id" in read.data) {
      setIdPath(json.storagePath);
      setChecksum(read.data.checksum_ok);
      setForm((current) => ({
        ...current,
        national_id: read.data && "national_id" in read.data ? read.data.national_id : current.national_id,
        title_th: read.data && "title_th" in read.data ? read.data.title_th : current.title_th,
        full_name_th: read.data && "first_name_th" in read.data ? `${read.data.first_name_th} ${read.data.last_name_th}`.trim() : current.full_name_th,
        first_name_en: read.data && "first_name_en" in read.data ? stripEnglishHonorific(read.data.first_name_en) : current.first_name_en,
        last_name_en: read.data && "last_name_en" in read.data ? stripEnglishHonorific(read.data.last_name_en) : current.last_name_en,
        username: read.data && "suggested_username" in read.data ? read.data.suggested_username : current.username,
        birth_date: read.data && "birth_date" in read.data ? read.data.birth_date : current.birth_date,
        id_card_expiry_date: read.data && "id_card_expiry_date" in read.data ? read.data.id_card_expiry_date : current.id_card_expiry_date,
        is_lifetime_id_card: read.data && "is_lifetime_id_card" in read.data ? read.data.is_lifetime_id_card : current.is_lifetime_id_card,
        registered_address: read.data && "registered_address" in read.data ? read.data.registered_address : current.registered_address,
      }));
    }
    if (kind === "bankbook" && "account_no" in read.data) {
      setBankPath(json.storagePath);
      setBankWarn(read.data.warning || "");
      setForm((current) => ({
        ...current,
        bank_code: read.data && "bank_code" in read.data ? read.data.bank_code : current.bank_code,
        bank_name: read.data && "bank_name" in read.data ? read.data.bank_name : current.bank_name,
        account_no: read.data && "account_no" in read.data ? read.data.account_no : current.account_no,
        bank_account_name: read.data && "bank_account_name" in read.data ? read.data.bank_account_name : current.bank_account_name,
      }));
    }
  }

  if (done) return <p className="rounded-2xl bg-white p-6 text-center">ส่งข้อมูลแล้ว รอฝ่ายบุคคลตรวจสอบอนุมัติ</p>;

  const company = brand === "CHATORN" ? "บจก. ลิ่มวรวิวัฒน์ จำกัด" : "บจก. จัสมิน พลัส จำกัด";
  return (
    <form
      className="space-y-3 rounded-2xl bg-white p-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!pdpa) {
          setError("กรุณายินยอมให้ใช้ข้อมูลตาม PDPA");
          return;
        }
        if (hiring && (!form.full_name_th.trim() || !form.nickname.trim() || !form.first_name_en.trim() || !form.last_name_en.trim() || !form.phone.trim())) {
          setError("กรุณากรอกชื่อ-นามสกุล ชื่อเล่น ชื่อ-นามสกุลภาษาอังกฤษ และเบอร์ติดต่อ");
          return;
        }
        if (!branch && !branchCode) {
          setError("กรุณาเลือกสาขาต้นสังกัด");
          return;
        }
        setPending(true);
        const cleanFirst = stripEnglishHonorific(form.first_name_en);
        const cleanLast = stripEnglishHonorific(form.last_name_en);
        const username = staffUsernameBase(cleanFirst, cleanLast);
        const payload: Record<string, string | boolean> = {
          link_mode: mode,
          ...form,
          first_name_en: cleanFirst,
          last_name_en: cleanLast,
          username,
          primary_branch_code: branch || branchCode,
          id_card_vault_path: idPath,
          bank_book_vault_path: bankPath,
          is_bank_book_pending: deferBank,
          bank_name_match_status: bankWarn ? "MISMATCH" : "MATCHED",
        };
        const saved = await submitPublicOnboardingAction({ token, payload, pdpaAccepted: true });
        setPending(false);
        if (!saved.ok) setError(saved.error);
        else setDone(true);
      }}
    >
      <p className="text-sm text-slate-500">{company}{branch ? ` · สาขา ${branchNameTh || branch}` : ""}</p>
      {!branch && branches.length > 0 ? (
        <label className="block text-sm">สาขาต้นสังกัด
          <select className="mt-1 w-full rounded-lg border px-3 py-2" value={branchCode} onChange={(event) => setBranchCode(event.target.value)}>
            {branches.map((item) => <option key={item.code} value={item.code}>{item.code} {item.name}</option>)}
          </select>
        </label>
      ) : null}
      {bankOnly ? null : (
        <label className="block rounded-xl border border-dashed p-3 text-sm" onDragOver={stopDrag} onDrop={(event) => { stopDrag(event); const file = event.dataTransfer.files[0]; if (file) void upload("idcard", file).catch((reason) => setError(reason instanceof Error ? reason.message : "สแกนไม่สำเร็จ")); }}>
          🪪 ถ่ายบัตรประชาชน
          <input type="file" accept="image/*" capture="environment" className="mt-2 block text-xs" onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload("idcard", file).catch((reason) => setError(reason instanceof Error ? reason.message : "สแกนไม่สำเร็จ")); }} />
        </label>
      )}
      <label className="block rounded-xl border border-dashed p-3 text-sm" onDragOver={stopDrag} onDrop={(event) => { stopDrag(event); const file = event.dataTransfer.files[0]; if (file) void upload("bankbook", file).catch((reason) => setError(reason instanceof Error ? reason.message : "สแกนไม่สำเร็จ")); }}>
        🏦 ถ่ายหน้าสมุดบัญชี
        <input type="file" accept="image/*" capture="environment" className="mt-2 block text-xs" disabled={deferBank} onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload("bankbook", file).catch((reason) => setError(reason instanceof Error ? reason.message : "สแกนไม่สำเร็จ")); }} />
        {bankOnly ? null : <span className="mt-2 flex items-center gap-2 text-xs"><input type="checkbox" checked={deferBank} onChange={(event) => setDeferBank(event.target.checked)} />ส่งสมุดบัญชีตามทีหลัง</span>}
      </label>
      {!checksum ? <p className="text-sm text-orange-600">เลขบัตรประชาชนไม่ผ่านสูตรตรวจสอบ</p> : null}
      {bankWarn ? <p className="text-sm text-amber-700">{bankWarn}</p> : null}
      {bankOnly ? null : (
        <>
          <input className="w-full rounded-lg border px-3 py-2" placeholder="ชื่อ-นามสกุล" required={hiring} value={form.full_name_th} onChange={(event) => setForm({ ...form, full_name_th: event.target.value })} onBlur={() => setChecksum(form.national_id ? thaiNationalIdChecksumOk(form.national_id) : true)} />
          <input className="w-full rounded-lg border px-3 py-2" placeholder="ชื่อเล่น" required={hiring} value={form.nickname} onChange={(event) => setForm({ ...form, nickname: event.target.value })} />
          {hiring ? (
            <>
              <input className="w-full rounded-lg border px-3 py-2" placeholder="ชื่อจริงภาษาอังกฤษ (First Name EN)" required value={form.first_name_en} onChange={(event) => setForm({ ...form, first_name_en: event.target.value })} onBlur={() => setForm((current) => ({ ...current, first_name_en: stripEnglishHonorific(current.first_name_en) }))} />
              <input className="w-full rounded-lg border px-3 py-2" placeholder="นามสกุลภาษาอังกฤษ (Last Name EN)" required value={form.last_name_en} onChange={(event) => setForm({ ...form, last_name_en: event.target.value })} />
              <p className="text-sm text-slate-600">ตัวอย่าง Username <strong>{staffUsernameBase(form.first_name_en, form.last_name_en) || "firstname.las"}</strong></p>
            </>
          ) : null}
          <input className="w-full rounded-lg border px-3 py-2" placeholder="เลขบัตร 13 หลัก" value={form.national_id} onChange={(event) => setForm({ ...form, national_id: event.target.value })} onBlur={() => setChecksum(thaiNationalIdChecksumOk(form.national_id) || form.national_id.replace(/\D/g, "").length < 13)} />
          <textarea className="w-full rounded-lg border px-3 py-2" placeholder="ที่อยู่ตามบัตร" value={form.registered_address} onChange={(event) => setForm({ ...form, registered_address: event.target.value })} />
          <input className="w-full rounded-lg border px-3 py-2" placeholder="เบอร์ติดต่อ" required={hiring} value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} />
          <input className="w-full rounded-lg border px-3 py-2" placeholder="อีเมล" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} />
          <input className="w-full rounded-lg border px-3 py-2" placeholder="ชื่อผู้ติดต่อฉุกเฉิน" value={form.emergency_contact_name} onChange={(event) => setForm({ ...form, emergency_contact_name: event.target.value })} />
          <input className="w-full rounded-lg border px-3 py-2" placeholder="เบอร์ฉุกเฉิน" value={form.emergency_contact_phone} onChange={(event) => setForm({ ...form, emergency_contact_phone: event.target.value })} />
          <input className="w-full rounded-lg border px-3 py-2" placeholder="ความสัมพันธ์" value={form.emergency_contact_relation} onChange={(event) => setForm({ ...form, emergency_contact_relation: event.target.value })} />
        </>
      )}
      <input className="w-full rounded-lg border px-3 py-2" placeholder="ธนาคาร" value={form.bank_name} onChange={(event) => setForm({ ...form, bank_name: event.target.value })} />
      <input className="w-full rounded-lg border px-3 py-2" placeholder="เลขบัญชี" value={form.account_no} onChange={(event) => setForm({ ...form, account_no: event.target.value })} />
      <input className="w-full rounded-lg border px-3 py-2" placeholder="ชื่อบัญชี" value={form.bank_account_name} onChange={(event) => setForm({ ...form, bank_account_name: event.target.value })} />
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={pdpa} onChange={(event) => setPdpa(event.target.checked)} />ยินยอมให้{company}ใช้สำเนาบัตรและข้อมูลติดต่อเพื่องานบุคคลเท่านั้น</label>
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
      <button type="submit" disabled={pending} className="w-full rounded-xl py-3 font-semibold text-white disabled:opacity-60" style={{ backgroundColor: tone }}>{pending ? "กำลังส่ง..." : "ส่งข้อมูล"}</button>
    </form>
  );
}
