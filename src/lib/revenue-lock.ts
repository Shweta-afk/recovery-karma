// Browser side of the Revenue password: the unlock lives in this tab only (sessionStorage) and
// ends when the tab closes, after UNLOCK_HOURS, or when the password changes.
export const REVENUE_LOCKED = "REVENUE_LOCKED";
const KEY = "samvadx:revenue-unlock";

export function readRevenueUnlock(now = Date.now()): string | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const { token, expiresAt } = JSON.parse(raw) as { token: string; expiresAt: number };
    return expiresAt > now ? token : null;
  } catch {
    return null;
  }
}

export function saveRevenueUnlock(u: { token: string; expiresAt: number } | null) {
  try {
    if (u) sessionStorage.setItem(KEY, JSON.stringify(u));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* private mode — the unlock just won't survive a reload */
  }
}

export function isRevenueLocked(e: unknown): boolean {
  return e instanceof Error && e.message.includes(REVENUE_LOCKED);
}
