export function normalizeAccountMaskPattern(raw: string | null | undefined): string {
  const withoutNotes = String(raw ?? "").replace(/\([^)]*\)/g, " ");
  const digits = withoutNotes.replace(/\D/g, "");
  if (digits.length < 3) return "";
  return withoutNotes.toLowerCase().replace(/[^0-9x*]/g, "").replace(/\*/g, "x");
}

function positionalScore(left: string, right: string): number {
  if (left.length !== right.length || left.length === 0) return 0;
  let matchedDigits = 0;
  for (let index = 0; index < left.length; index += 1) {
    const ca = left[index];
    const cb = right[index];
    if (ca !== "x" && cb !== "x" && ca !== cb) return 0;
    if (ca !== "x" && cb !== "x" && ca === cb) matchedDigits += 1;
  }
  return matchedDigits >= 3 ? 100 + matchedDigits * 10 : 0;
}

export function scoreMaskedAccountMatch(dbAccountRaw: string | null | undefined, slipAccountRaw: string | null | undefined): number {
  const dbPattern = normalizeAccountMaskPattern(dbAccountRaw);
  const slipPattern = normalizeAccountMaskPattern(slipAccountRaw);
  if (!dbPattern || !slipPattern) return 0;
  if (dbPattern.length === slipPattern.length) return positionalScore(dbPattern, slipPattern);
  const minLen = Math.min(dbPattern.length, slipPattern.length);
  if (minLen >= 6) {
    const tail = positionalScore(dbPattern.slice(-minLen), slipPattern.slice(-minLen));
    if (tail > 0) return tail - 5;
  }
  const slipRuns = slipPattern.match(/\d{4,}/g) ?? [];
  const dbRuns = dbPattern.match(/\d{4,}/g) ?? [];
  const dbDigits = dbRuns.join("");
  let best = 0;
  for (const run of slipRuns) {
    if (dbDigits.includes(run) || dbRuns.some((item) => item.includes(run))) best = Math.max(best, 70 + run.length);
  }
  return best;
}

export function compactAccountHint(raw: string | null | undefined): string {
  const pattern = normalizeAccountMaskPattern(raw);
  const runs = pattern.match(/\d{2,}/g) ?? [];
  const tail = runs[runs.length - 1] ?? "";
  if (!tail) return "";
  return `x${tail.slice(-4)}`;
}
