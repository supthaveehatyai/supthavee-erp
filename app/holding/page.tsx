import Link from "next/link";
import { requireSuperAdmin } from "@/lib/holding/workspace-access";

export const dynamic = "force-dynamic";

const CARDS = [
  { href: "/holding/people", title: "บุคลากรและสิทธิ์ทั้งเครือ", detail: "IAM, HR ประจำบริษัท และบัญชีคุณจวง" },
  { href: "/holding/backup", title: "สำรองข้อมูลทั้งเครือ", detail: "ชุดอ่านอย่างเดียว 5 สคีมา และรายการไฟล์" },
  { href: "/holding/vault", title: "คลังเอกสารบริษัท", detail: "PDF และรูปในถังส่วนตัว พร้อมลิงก์ 1 ชั่วโมง" },
  { href: "/holding/entities", title: "ทะเบียนนิติบุคคล", detail: "ทรัพย์ทวี จัสมิน พลัส ลิ่มวรวิวัฒน์ และครอบครัว" },
  { href: "/holding/partners", title: "ทะเบียนคู่ค้ากลางข้ามธุรกิจ", detail: "ซัพพลายเออร์ร้านน้ำ Lucky Cup & ชาทร, ผู้รับเหมา, สมุดบัญชีคู่ค้า และกลุ่มภาษี 1.1 / 1.2 / 1.3" },
  { href: "/holding/bank-accounts", title: "สมุดบัญชีและ QR", detail: "บัญชีรับเงินของทุกธุรกิจ" },
  { href: "/holding/line-access", title: "LINE OA และ LIFF", detail: "คัดลอก Webhook และอนุมัติสิทธิ์" },
  { href: "/holding/media-studio", title: "สตูดิโอคลิปสั้น 4 แบรนด์", detail: "OWEN108 ทรัพย์ทวี Lucky Cup และชาทรตะโหมด" },
];

export default async function HoldingHomePage() {
  await requireSuperAdmin();
  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold tracking-wide text-slate-500">HD</p>
        <h1 className="text-2xl font-bold text-slate-900">ศูนย์ผู้บริหาร</h1>
        <p className="text-sm text-slate-500">คลังเอกสาร สมุดบัญชี และสิทธิ์ข้ามบริษัท</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {CARDS.map((card) => (
          <Link key={card.href} href={card.href} className="rounded-xl border border-slate-200 bg-white p-5 hover:border-slate-400">
            <h2 className="font-semibold text-slate-900">{card.title}</h2>
            <p className="mt-1 text-sm text-slate-500">{card.detail}</p>
          </Link>
        ))}
      </div>
    </div>
  );
}
