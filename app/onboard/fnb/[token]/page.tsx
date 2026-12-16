import { getPublicOnboardingLinkAction } from "@/app/actions/fnb/employee-onboarding-actions";
import { PublicOnboardForm } from "./onboard-form";

export const dynamic = "force-dynamic";

const TITLE = {
  NEW_HIRE: "กรอกประวัติพนักงานใหม่",
  UPDATE_PROFILE: "อัปเดตข้อมูลติดต่อ",
  UPLOAD_BANK_LATER: "ส่งหน้าสมุดบัญชี",
} as const;

export default async function PublicOnboardPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const loaded = await getPublicOnboardingLinkAction(token);
  const data = loaded.data;
  if (!data || data.expired) {
    return <main className="mx-auto min-h-screen max-w-lg bg-slate-100 p-4"><p className="rounded-2xl bg-white p-6 text-center">ลิงก์นี้หมดอายุหรือถูกใช้ไปแล้ว</p></main>;
  }
  const title = TITLE[data.mode as keyof typeof TITLE] ?? TITLE.NEW_HIRE;
  const lucky = data.brand !== "CHATORN";
  const tone = lucky ? "#DC2626" : "#6B0F1A";
  const brandName = lucky ? "Lucky Cup" : "ชาทรตะโหมด";
  const entity = lucky ? "บจก. จัสมิน พลัส จำกัด" : "บจก. ลิ่มวรวิวัฒน์ จำกัด";
  const branchLabel = data.branch ? `สาขาต้นสังกัด ${data.branchNameTh || data.branch} (${data.branch})` : "ยังไม่ล็อกสาขา — เลือกสาขาต้นสังกัดในแบบฟอร์ม";
  return (
    <main className="mx-auto min-h-screen max-w-lg bg-slate-100 p-4">
      <header className="mb-3 rounded-2xl px-4 py-3 text-white" style={{ backgroundColor: tone }}>
        <p className="text-lg font-bold">{brandName}</p>
        <p className="text-sm">{entity}</p>
        <p className="text-sm">{branchLabel}</p>
        <h1 className="mt-1 text-xl font-bold">{title}</h1>
      </header>
      <PublicOnboardForm token={token} mode={data.mode} brand={data.brand} branch={data.branch} branchNameTh={data.branchNameTh} branches={data.branches} tone={tone} />
    </main>
  );
}
