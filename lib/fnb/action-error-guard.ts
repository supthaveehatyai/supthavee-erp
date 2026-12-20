import { toast } from "sonner";

const SKEW = /unexpected response was received from the server|Failed to find Server Action|deployment/i;
const RELOAD_KEY = "fnb_skew_reload_at";
const RELOAD_WINDOW_MS = 45_000;

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) return String((error as { message?: unknown }).message ?? "");
  return String(error ?? "");
}

export function handleFnbClientActionError(
  error: unknown,
  fallbackTh = "การเชื่อมต่อสะดุดชั่วคราว กรุณาลองใหม่อีกครั้ง",
): string | null {
  const message = errorText(error);
  if (!SKEW.test(message)) return message || fallbackTh;
  if (typeof window === "undefined") return "หน้าจอค้างจากเวอร์ชันเก่า กรุณากดรีเฟรชหน้าเว็บ 1 ครั้ง";
  const last = Number(window.sessionStorage.getItem(RELOAD_KEY) || "0");
  if (last > 0 && Date.now() - last < RELOAD_WINDOW_MS) {
    return "หน้าจอค้างจากเวอร์ชันเก่า กรุณากดรีเฟรชหน้าเว็บ 1 ครั้ง";
  }
  window.sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  toast.info("ระบบอัปเดตเวอร์ชันใหม่ กำลังรีเฟรชซิงก์หน้าจออัตโนมัติ...");
  window.setTimeout(() => window.location.reload(), 600);
  return null;
}

export function isFnbServerActionSkew(error: unknown): boolean {
  return SKEW.test(errorText(error));
}
