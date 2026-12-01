"use client";

import { createContext, useContext } from "react";

const CrossShiftLockContext = createContext(false);

export function ShiftWriteLock({ locked, children }: { locked: boolean; children: React.ReactNode }) {
  return <CrossShiftLockContext.Provider value={locked}>{children}</CrossShiftLockContext.Provider>;
}

export function useCrossShiftLocked(): boolean {
  return useContext(CrossShiftLockContext);
}
