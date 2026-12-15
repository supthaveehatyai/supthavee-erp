import type { Metadata } from "next";
import { Building2, ShieldCheck } from "lucide-react";
import { LoginForm } from "./login-form";

export const metadata: Metadata = {
  title: "เข้าสู่ระบบ",
  description: "Supthavee ERP — Secure Login",
};

/** Public route — Root layout skips session lookup when pathname is /login or /auth. */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; reason?: string }>;
}) {
  const params = await searchParams;
  const nextRaw = String(params.next ?? "");
  const fnbLogin = nextRaw.startsWith("/fnb") || nextRaw.startsWith("/liff");
  const chatornLogin = fnbLogin && (nextRaw.includes("CHATORN") || nextRaw.includes("/liff/chatorn"));
  const glow = !fnbLogin
    ? "bg-[radial-gradient(ellipse_at_top,_rgba(37,99,235,0.35),_transparent_55%),radial-gradient(ellipse_at_bottom_right,_rgba(15,23,42,0.9),_transparent_50%)]"
    : chatornLogin
      ? "bg-[radial-gradient(ellipse_at_top,_rgba(136,19,55,0.55),_transparent_55%),radial-gradient(ellipse_at_bottom_right,_rgba(15,23,42,0.9),_transparent_50%)]"
      : "bg-[radial-gradient(ellipse_at_top,_rgba(185,28,28,0.48),_transparent_55%),radial-gradient(ellipse_at_bottom_right,_rgba(15,23,42,0.9),_transparent_50%)]";
  const badge = !fnbLogin
    ? "bg-blue-600 shadow-lg shadow-blue-900/40 ring-1 ring-blue-400/30"
    : chatornLogin
      ? "bg-rose-950 shadow-lg shadow-rose-950/50 ring-1 ring-rose-300/30"
      : "bg-red-700 shadow-lg shadow-red-950/40 ring-1 ring-red-400/30";
  const eyebrow = !fnbLogin
    ? "text-blue-300"
    : chatornLogin
      ? "text-rose-200"
      : "text-red-300";
  const accent = !fnbLogin ? "text-blue-600" : chatornLogin ? "text-rose-800" : "text-red-600";
  const kicker = !fnbLogin
    ? "Supthavee ERP"
    : chatornLogin
      ? "F&B WORKSPACE · ชาทรตะโหมด"
      : "F&B WORKSPACE · LUCKY CUP";
  const title = !fnbLogin
    ? "บริษัท ทรัพย์ทวี หาดใหญ่ จำกัด"
    : chatornLogin
      ? "ระบบบริหารหน้าร้าน & ตารางกะ (ชาทรตะโหมด)"
      : "ระบบบริหารหน้าร้าน & ตารางกะ (Lucky Cup)";
  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-slate-950 px-4 py-10">
      {/* Atmosphere — enterprise, not purple AI defaults */}
      <div
        aria-hidden
        className={`pointer-events-none absolute inset-0 ${glow}`}
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-[0.07]"
        style={{
          backgroundImage:
            "linear-gradient(rgba(255,255,255,0.08) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.08) 1px, transparent 1px)",
          backgroundSize: "48px 48px",
        }}
      />

      <div className="relative z-10 w-full max-w-md">
        <div className="mb-8 text-center">
          <div className={`mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl ${badge}`}>
            <Building2 className="size-7 text-white" />
          </div>
          <p className={`text-xs font-semibold tracking-[0.2em] uppercase ${eyebrow}`}>
            {kicker}
          </p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-white">
            {title}
          </h1>
          <p className="mt-2 text-sm text-slate-400">
            เข้าสู่ระบบด้วยชื่อผู้ใช้หรืออีเมล และรหัส PIN 6 หลัก
          </p>
        </div>

        <div className="rounded-2xl border border-white/10 bg-white p-6 shadow-2xl shadow-slate-950/50 sm:p-8">
          <div className="mb-6 flex items-center gap-2 text-slate-600">
            <ShieldCheck className={`size-4 ${accent}`} />
            <span className="text-xs font-medium tracking-wide uppercase">
              Secure Staff Login
            </span>
          </div>
          <LoginForm nextPath={params.next ?? null} deactivated={params.reason === "deactivated"} />
        </div>

        <p className="mt-6 text-center text-[11px] text-slate-500">
          Session ถูกจัดการฝั่ง Server · Zero Client-Side Fetching
        </p>
      </div>
    </div>
  );
}
