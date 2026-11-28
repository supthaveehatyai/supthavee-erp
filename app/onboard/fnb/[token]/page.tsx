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
  return (
    <main className="mx-auto min-h-screen max-w-lg bg-slate-100 p-4">
      <h1 className="mb-3 text-xl font-bold">{title}</h1>
      <PublicOnboardForm token={token} mode={data.mode} brand={data.brand} />
    </main>
  );
}
