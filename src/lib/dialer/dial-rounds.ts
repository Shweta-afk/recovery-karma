// Productive Dial rounds (user, 2026-12-09). A round = one pass over a list. Within a round a
// borrower is rung once: stopping and starting again carries on with the borrowers not yet rung
// in THIS round. When everyone has been rung, the agent may start the next round, which rings
// everyone again from the top. Rounds belong to one IST day; the first round of a day starts at
// midnight IST, which is the old "skip anyone called today" rule.
//
// Pure: the browser keeps the current round (localStorage, per agent + portfolio filter) and
// sends its start time; the server (startDialerRun) skips borrowers called since then.

export interface DialRound {
  /** IST day "YYYY-MM-DD" the round belongs to. */
  day: string;
  /** 1 = the day's first pass. */
  n: number;
  /** ISO time the round started; borrowers called since then are skipped. */
  since: string;
}

/** The server's refusal when nobody in the list is left in this round. The browser matches it
 *  to offer the next round. */
export const ROUND_DONE_MESSAGE = "Everyone in this list has already been called in this round.";

export function isRoundDone(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return msg.includes(ROUND_DONE_MESSAGE);
}

export function roundStorageKey(agentKey: string, scope: string): string {
  return `samvadx:dial-round:${agentKey}:${scope || "all"}`;
}

/** The stored round if it is today's, else null (= round 1, from midnight IST). */
export function currentRound(stored: unknown, today: string): DialRound | null {
  if (!stored || typeof stored !== "object") return null;
  const r = stored as Partial<DialRound>;
  if (r.day !== today || typeof r.n !== "number" || typeof r.since !== "string") return null;
  if (!Number.isFinite(Date.parse(r.since))) return null;
  return { day: r.day, n: r.n, since: r.since };
}

export function nextRound(cur: DialRound | null, today: string, nowIso: string): DialRound {
  return { day: today, n: (cur?.n ?? 1) + 1, since: nowIso };
}

/**
 * The time the server skips from: the round's start, but never before midnight IST today (a
 * round can't reach back into yesterday) and never in the future. Anything unreadable = midnight.
 */
export function skipSince(
  roundSince: string | undefined,
  dayStartIso: string,
  nowMs: number,
): string {
  const floor = Date.parse(dayStartIso);
  const t = roundSince ? Date.parse(roundSince) : NaN;
  if (!Number.isFinite(t) || t < floor || t > nowMs) return dayStartIso;
  return new Date(t).toISOString();
}
