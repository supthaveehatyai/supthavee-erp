"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { useLiveBranch } from "@/components/fnb/shift-crew-bar";

type Author = { name: string; userId: string };

const AuthorContext = createContext<Author>({ name: "", userId: "" });

export function useSectionAuthor(): Author {
  return useContext(AuthorContext);
}

export function SectionAuthorPicker({ shift, onChange, children }: { shift: "SHIFT_1" | "SHIFT_2"; onChange?: (name: string, userId: string) => void; children?: React.ReactNode }) {
  const live = useLiveBranch();
  const members = (live.snapshot?.rosters ?? [])
    .filter((roster) => roster.shiftSlot === shift)
    .flatMap((roster) => roster.members);
  const viewerId = live.snapshot?.viewer.userId ?? "";
  const [picked, setPicked] = useState("");
  const selectedId = picked || viewerId;
  const selected = members.find((member) => member.userId === selectedId) ?? members[0];
  const name = selected?.staffName || live.snapshot?.viewer.name || "";
  const userId = selected?.userId || viewerId;
  useEffect(() => { onChange?.(name, userId); }, [name, userId, onChange]);
  return (
    <AuthorContext.Provider value={{ name, userId }}>
      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
        <span className="font-semibold">👤 ผู้นำเข้าข้อมูลหมวดนี้:</span>
        {members.length === 0 ? <span>{name || "พนักงานกะนี้"}</span> : members.map((member) => (
          <button key={member.userId} type="button" data-nav="1" className={`rounded-full px-3 py-1 ${member.userId === userId ? "bg-slate-900 text-white" : "bg-white ring-1 ring-slate-200"}`} onClick={() => setPicked(member.userId)}>{member.staffName}</button>
        ))}
      </div>
      {children}
    </AuthorContext.Provider>
  );
}

export function SectionAuthorLine({ name, at }: { name: string; at: string }) {
  if (!name) return null;
  return <p className="text-sm">ผู้นำเข้าข้อมูล: {name} · {at} น.</p>;
}
