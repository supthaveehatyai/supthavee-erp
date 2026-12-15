"use client";

/**
 * Login form — submits to signInWithPin Server Action only.
 * Loading via useTransition (no client-side Supabase).
 */

import { useEffect, useState, useTransition } from "react";
import { Loader2, LockKeyhole, Mail } from "lucide-react";
import { signInWithPin } from "@/lib/actions/auth.actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function LoginForm({
  nextPath = null,
  deactivated = false,
}: {
  nextPath?: string | null;
  deactivated?: boolean;
}) {
  const [email, setEmail] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(
    deactivated ? "บัญชีนี้ถูกระงับสิทธิ์การเข้าใช้งานแล้ว กรุณาติดต่อผู้ดูแลระบบ" : null,
  );
  const [isPending, startTransition] = useTransition();
  const [isLineInApp, setIsLineInApp] = useState(false);
  const [externalUrl, setExternalUrl] = useState("");

  useEffect(() => {
    const agent = navigator.userAgent;
    const inLine = agent.includes("Line/");
    const path = nextPath && nextPath.startsWith("/") ? nextPath : `${window.location.pathname}${window.location.search}`;
    const target = new URL(path, window.location.origin);
    target.searchParams.set("openExternalBrowser", "1");
    const url = target.toString();
    setIsLineInApp(inLine);
    setExternalUrl(url);
    if (!inLine || !/Android/i.test(agent)) return;
    const stamp = "stv-line-external-breakout";
    if (sessionStorage.getItem(stamp)) return;
    sessionStorage.setItem(stamp, "1");
    const urlWithoutScheme = url.replace(/^https?:\/\//, "");
    window.location.href = `intent://${urlWithoutScheme}#Intent;scheme=https;action=android.intent.action.VIEW;end`;
  }, [nextPath]);

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    startTransition(async () => {
      const result = await signInWithPin(
        email.trim().toLowerCase(),
        String(pin).trim(),
        nextPath,
      );
      // Successful login redirects — result only returns on failure.
      if (result && !result.success) {
        setError(result.error);
      }
    });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {isLineInApp && externalUrl ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-3">
          <a
            href={externalUrl}
            className="flex min-h-12 w-full items-center justify-center rounded-xl bg-amber-500 px-4 py-3 text-center text-sm font-semibold leading-snug text-amber-950"
          >
            🚀 เปิดใน Safari / Chrome (ใช้บัญชีที่ล็อกอินไว้แล้ว ไม่ต้องกรอกรหัสใหม่)
          </a>
        </div>
      ) : null}
      <div className="space-y-2">
        <Label htmlFor="login-email">ชื่อผู้ใช้ (เช่น nuttawat.lim) หรือ อีเมล</Label>
        <div className="relative">
          <Mail className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
          <Input
            id="login-email"
            name="email"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            disabled={isPending}
            placeholder="nuttawat.lim"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="h-11 pl-10"
          />
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="login-pin">รหัสผ่าน (PIN 6 หลัก)</Label>
        <div className="relative">
          <LockKeyhole className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
          <Input
            id="login-pin"
            name="pin"
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            required
            disabled={isPending}
            placeholder="••••••"
            maxLength={6}
            pattern="\d{6}"
            value={pin}
            onChange={(event) => {
              const next = event.target.value.replace(/\D/g, "").slice(0, 6);
              setPin(next);
            }}
            className="h-11 pl-10 tracking-[0.35em]"
          />
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700"
        >
          {error}
        </div>
      ) : null}

      <Button
        type="submit"
        disabled={isPending || pin.length !== 6}
        className="h-11 w-full gap-2 text-sm font-semibold"
      >
        {isPending ? (
          <>
            <Loader2 className="size-4 animate-spin" />
            กำลังตรวจสอบรหัส...
          </>
        ) : (
          "เข้าสู่ระบบ"
        )}
      </Button>
    </form>
  );
}
