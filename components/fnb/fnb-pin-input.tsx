"use client";

import { useEffect, useRef, useState } from "react";
import { Eye, EyeOff } from "lucide-react";

export function FnbPinInput({ value, onChange, placeholder, disabled, className }: { value: string; onChange: (pin: string) => void; placeholder?: string; disabled?: boolean; className?: string }) {
  const [revealed, setRevealed] = useState(false);
  const eyePressed = useRef(false);
  const hint = placeholder || "PIN 6 หลัก";
  useEffect(() => {
    if (!revealed) return;
    const timer = window.setTimeout(() => setRevealed(false), 4000);
    return () => window.clearTimeout(timer);
  }, [revealed]);
  useEffect(() => {
    if (value === "") setRevealed(false);
  }, [value]);
  return (
    <div
      className={`relative flex items-center ${className ?? ""}`}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (eyePressed.current || (next instanceof Node && event.currentTarget.contains(next))) return;
        setRevealed(false);
      }}
    >
      <input
        type="tel"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        data-1p-ignore="true"
        data-lpignore="true"
        maxLength={6}
        disabled={disabled}
        value={value}
        placeholder={revealed ? hint : ""}
        aria-label={hint}
        className={revealed
          ? "h-10 w-full rounded-md border border-slate-200 bg-white pl-3 font-mono text-base font-semibold tracking-[0.35em] text-slate-900 pr-11 outline-none"
          : "h-10 w-full rounded-md border border-slate-200 bg-white pl-3 font-mono text-lg tracking-[0.35em] text-transparent caret-slate-900 selection:bg-transparent pr-11 outline-none"}
        onChange={(event) => onChange(event.target.value.replace(/\D/g, "").slice(0, 6))}
        onCopy={(event) => event.preventDefault()}
        onCut={(event) => event.preventDefault()}
        onContextMenu={(event) => event.preventDefault()}
      />
      {revealed ? null : (
        <span className="pointer-events-none select-none absolute inset-y-0 left-3 right-11 flex items-center">
          {value.length > 0 ? <span className="font-mono text-lg font-bold tracking-[0.35em] text-slate-900">{"*".repeat(value.length)}</span> : <span className="font-sans text-sm font-normal tracking-normal text-slate-400">{hint}</span>}
        </span>
      )}
      <button type="button" tabIndex={-1} aria-label={revealed ? "ซ่อนรหัส PIN" : "กดดูรหัส PIN"} className="absolute right-2 inline-flex size-8 items-center justify-center text-slate-500" disabled={disabled} onPointerDown={() => { eyePressed.current = true; }} onClick={() => { eyePressed.current = false; setRevealed((open) => !open); }}>
        {revealed ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}
