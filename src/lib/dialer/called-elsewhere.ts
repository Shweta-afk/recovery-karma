// Two people can dial one queue at once: an agent, and their manager running a dialer on that
// agent's queue (user, 2026-12-23). A borrower one of them is calling, or has just called, is left
// out for the other. Pure; tested in scripts/called-elsewhere.test.ts.

/** How far back someone else's call keeps Progressive Dial off a borrower. */
export const CALLED_ELSEWHERE_MINUTES = 30;

export interface RecentCall {
  agentId: string | null;
  handle: string | null;
  /** Productive Dial: the extension the call was asked for (it has no agent until one answers). */
  requestExtension: string | null;
  ended: boolean;
  isAi: boolean;
}

/** `rows` = the borrower's outbound calls in the window. Our own calls never count. Someone else's
 *  counts while it is open, and after it ended unless it was the AI's: a person is meant to follow
 *  those up. */
export function calledElsewhere(
  rows: RecentCall[],
  me: { agentId: string | null; handles: string[] },
): boolean {
  const mine = (h: string | null) => !!h && me.handles.includes(h);
  return rows.some((r) => {
    if ((r.agentId && r.agentId === me.agentId) || mine(r.handle) || mine(r.requestExtension))
      return false;
    return !r.ended || !r.isAi;
  });
}
