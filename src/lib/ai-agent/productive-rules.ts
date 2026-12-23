// AI Productive Dial (user, 2026-12-22): the AI works like an agent on Productive Dial. Its one
// extension stays in its own queue; SamvadX has the calling service ring a few borrowers per team and
// starts the AI conversation only when one picks up. Four "AI agents", each on one team at a time,
// teams taking turns. Pure, tested in scripts/ai-productive-dial.test.ts.

/** Extensions used only by AI Productive Dial, beside the AI's first line, all in that line's queue
 *  (user, 2026-12-22: "add extensions"). The calling service gives a borrower who picks up to any
 *  free one; with a single extension a second pick-up waited unheard (test, 2026-12-22 17:08).
 *  Must belong to nobody: checked before every dial. */
export const PRODUCTIVE_EXTRA_EXTENSIONS = ["8622", "8623"];
/** Once the AI's, now RR debt agents' phones (user, 2026-12-23). They stay in the AI's queue at the
 *  calling service until taken out, and another company's borrower would then ring them: the AI
 *  dials nobody until each is confirmed out (aiLinesProblem). */
export const FORMER_AI_EXTENSIONS = ["8638", "8639", "8641", "8642"];
/** AI conversations at once: one per extension. */
export const AI_AGENTS = 1 + PRODUCTIVE_EXTRA_EXTENSIONS.length;
/** Borrowers ringing or talking at once for one team, so one busy team can't take every AI agent
 *  while another waits (user, 2026-12-22: up to 4 per team, like a small team of agents). */
export const AI_PER_TEAM = Math.min(4, AI_AGENTS);
/** The calling service sends nothing for an unanswered predictive call: give up after this. */
export const SILENT_RING_SECONDS = 45;
/** Dials started in one 10 s step at most. */
export const DIALS_PER_STEP = 4;

export interface TeamState {
  teamId: string;
  /** The company it belongs to. */
  clientId: string;
  /** AI conversations going on now for this team. */
  talking: number;
  /** Borrowers ringing for it now (no pick-up yet). */
  ringing: number;
  /** When its last AI dial started (null = never), for taking turns. */
  lastStartedAt: string | null;
  hasWaiting: boolean;
}

/** What a company may still do in this step. */
export interface CompanyRoom {
  /** AI calls it may have ringing or talking at once (client_ai_settings.max_calls). */
  maxCalls: number;
  /** Lines it may still take, after the ones kept for its agents. */
  lines: number;
}

/** Which teams get one more borrower dialled now, longest-waiting first: one each per step, a team
 *  up to AI_PER_TEAM ringing or talking, a company up to its own limit, and never more in all than
 *  there are AI extensions, so whoever picks up has one free. A company missing from `companies`
 *  can't call now and must not hold a place in the turn: the AI's lines are shared by everyone. */
export function teamsToDial(
  teams: TeamState[],
  companies: ReadonlyMap<string, CompanyRoom>,
): string[] {
  const at = (t: TeamState) => (t.lastStartedAt ? Date.parse(t.lastStartedAt) : -Infinity);
  const busy = teams.reduce((n, t) => n + t.talking + t.ringing, 0);
  const room = Math.min(DIALS_PER_STEP, AI_AGENTS - busy);
  const out: string[] = [];
  const active = new Map<string, number>();
  for (const t of teams)
    active.set(t.clientId, (active.get(t.clientId) ?? 0) + t.talking + t.ringing);
  const dialled = new Map<string, number>();
  for (const t of [...teams].sort((a, b) => at(a) - at(b))) {
    if (out.length >= room) break;
    const c = companies.get(t.clientId);
    const now = dialled.get(t.clientId) ?? 0;
    if (!c || !t.hasWaiting || t.talking + t.ringing >= AI_PER_TEAM) continue;
    if (now >= c.lines || (active.get(t.clientId) ?? 0) + now >= c.maxCalls) continue;
    out.push(t.teamId);
    dialled.set(t.clientId, now + 1);
  }
  return out;
}

/** A dial nobody picked up within SILENT_RING_SECONDS. */
export function ringOver(createdAt: string, now: number): boolean {
  return now - Date.parse(createdAt) > SILENT_RING_SECONDS * 1000;
}

/** The 10-digit borrower number from what the calling service shows as the caller: our number's
 *  prefix + the borrower's number, so the last ten digits. */
export function borrowerFromCaller(callerId: string): string | null {
  const d = callerId.replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : null;
}
