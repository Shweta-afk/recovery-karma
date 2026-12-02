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
/** A full reload at least this often, for edits to older rows (audits, AI tone). */
export const FULL_REFRESH_MS = 10 * 60 * 1000;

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
