type GuardWindow = Window & { __fnbCameraBusyUntil?: number };

export function markFnbCameraBusy(durationMs = 20_000) {
  if (typeof window === "undefined") return;
  (window as GuardWindow).__fnbCameraBusyUntil = Date.now() + durationMs;
}

export function releaseFnbCameraBusy(cooldownMs = 4_000) {
  if (typeof window === "undefined") return;
  (window as GuardWindow).__fnbCameraBusyUntil = Date.now() + cooldownMs;
}

export function shouldSkipFnbBackgroundSync(): boolean {
  if (typeof document === "undefined") return false;
  if (document.visibilityState !== "visible") return true;
  const until = typeof window === "undefined" ? 0 : (window as GuardWindow).__fnbCameraBusyUntil ?? 0;
  if (Date.now() < until) return true;
  const tag = document.activeElement?.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}
