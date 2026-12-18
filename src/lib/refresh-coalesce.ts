// Pure helpers that keep the store refreshes from hammering the database (2 Dec 2026).
//
// refreshDispositions() used to re-read the caller's WHOLE call history (every page of
// call_logs, ~10 pages for an agent, ~60 for an admin) and was called 3+ times per call: when the
// call screen opened, by the Call Queue, and after the disposition was saved — often at the same
// moment. 4,705 full reloads in five hours on 2 Dec, each page ~400 ms under RLS, kept PostgREST
// saturated ("Thread killed by timeout manager"), which is the lag agents saw and what made
// sign-in checks time out.

/**
 * Wraps an async refresh so that concurrent callers share ONE run. A caller arriving while a run
 * is in flight gets one trailing run after it (its write may postdate the data being read), and
 * every further caller in that time shares that same trailing run.
 */
export function coalesced(run: () => Promise<void>): () => Promise<void> {
  let inflight: Promise<void> | null = null;
  let trailing: Promise<void> | null = null;
  const trigger = (): Promise<void> => {
    if (!inflight) {
      inflight = run().finally(() => {
        inflight = null;
      });
      return inflight;
    }
    if (!trailing) {
      trailing = inflight
        .catch(() => {})
        .then(() => {
          trailing = null;
          return trigger();
        });
    }
    return trailing;
  };
  return trigger;
}

/** Recent rows re-read on an incremental refresh. Covers what changes on a row after it is
 * written: ring seconds, talk time copied from the ledger, the recording importer (every 5 min),
 * a loan ID attached from the disposition screen. */
export const RECENT_WINDOW_MS = 3 * 60 * 60 * 1000;
/** A full reload at least this often, for edits to older rows (audits, AI tone). Was 10 min;
 * the full read was the second-heaviest query on the database when it stalled calling on
 * 14 Dec 2026, so once an hour. */
export const FULL_REFRESH_MS = 60 * 60 * 1000;

export function needsFullRefresh(opts: {
  requested: boolean;
  lastFullAt: number | null;
  lastFullUser: string | null;
  user: string | null;
  cachedRows: number;
  now: number;
}): boolean {
  return (
    opts.requested ||
    opts.lastFullAt === null ||
    opts.user === null ||
    opts.lastFullUser !== opts.user ||
    opts.cachedRows === 0 ||
    opts.now - opts.lastFullAt >= FULL_REFRESH_MS
  );
}

/**
 * Replaces every cached row from `windowStartMs` on with `fresh` (all visible rows in that
 * window, so a row deleted or no longer visible in it disappears too), keeps older cached rows,
 * newest first.
 */
export function mergeRecent<T extends { id: string; time: string }>(
  cached: T[],
  fresh: T[],
  windowStartMs: number,
): T[] {
  const freshIds = new Set(fresh.map((r) => r.id));
  const older = cached.filter((r) => Date.parse(r.time) < windowStartMs && !freshIds.has(r.id));
  return [...fresh, ...older].sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
}

/** How old the last read may be before the call screen reads again. It mounts up to three times
 * per call (ringing, connected, ended) and used to re-read calls and payments each time. */
export const CALL_SCREEN_MAX_AGE_MS = 60 * 1000;

export function isFreshEnough(
  lastReadAt: number | null,
  maxAgeMs: number | undefined,
  now: number,
): boolean {
  return maxAgeMs !== undefined && lastReadAt !== null && now - lastReadAt < maxAgeMs;
}

/** The parts of a call that decide what the debtor lists show (queue status, PTP, scheduled time,
 * own outcome, times called). Talk time, recordings and audits change later and don't. */
export interface ListCall {
  id: string;
  debtorId: string;
  outcome: string;
  reason?: string;
  ptpAmount?: number;
  ptpDate?: string;
  ptpTime?: string;
  callbackDate?: string;
  callbackTime?: string;
  dialMode?: string;
  portfolioId?: string;
  accountClosed?: boolean;
}

function listSignature(c: ListCall): string {
  return JSON.stringify([
    c.debtorId,
    c.outcome,
    c.reason,
    c.ptpAmount,
    c.ptpDate,
    c.ptpTime,
    c.callbackDate,
    c.callbackTime,
    c.dialMode,
    c.portfolioId,
    c.accountClosed,
  ]);
}

/**
 * Did this read bring anything the debtor lists would show differently? `known` is what this tab
 * has already seen (null before its first read, which always counts as changed) and is updated in
 * place. A full read also notices calls that disappeared.
 */
export function noteListCalls(
  known: Map<string, string> | null,
  rows: ListCall[],
  full: boolean,
): { known: Map<string, string>; changed: boolean } {
  let changed = known === null || (full && known.size !== rows.length);
  const next = known && !full ? known : new Map<string, string>();
  for (const r of rows) {
    const sig = listSignature(r);
    if (known?.get(r.id) !== sig) changed = true;
    next.set(r.id, sig);
  }
  return { known: next, changed };
}
