"use client";

const pastel = ["bg-rose-100 text-rose-800", "bg-amber-100 text-amber-800", "bg-emerald-100 text-emerald-800", "bg-sky-100 text-sky-800", "bg-violet-100 text-violet-800"];

export function UnifiedCountRow(props: {
  name: string;
  code: string;
  imageUrl?: string;
  unit: string;
  value: string;
  mark?: string;
  hint?: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      {props.imageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={props.imageUrl} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" />
      ) : (
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs font-bold ${pastel[props.code.length % pastel.length]}`}>{props.code.slice(0, 2)}</span>
      )}
      <div className="min-w-0 flex-1">
        <p className="break-words text-[15px] font-bold leading-snug text-slate-900">{props.name}</p>
        <p className="text-xs font-mono text-slate-500">{props.code}{props.mark ? <span className="ml-2 font-sans">{props.mark}</span> : null}</p>
        {props.hint ? <p className="mt-0.5 text-[11px] leading-snug text-slate-500">{props.hint}</p> : null}
      </div>
      <span className="flex shrink-0 items-center gap-1">
        <input className="h-10 w-16 rounded-lg border border-slate-300 px-2 text-right text-base font-semibold tabular-nums" type="text" inputMode="decimal" value={props.value} onChange={(event) => props.onChange(event.target.value)} />
        <span className="w-10 text-xs text-slate-600">{props.unit}</span>
      </span>
    </div>
  );
}
