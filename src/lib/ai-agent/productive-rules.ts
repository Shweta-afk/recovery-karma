// AI Productive Dial (user, 2026-12-22): the AI works like an agent on Productive Dial. Its one
// extension stays in its own queue; SamvadX has the calling service ring a few borrowers per team and
// starts the AI conversation only when one picks up. Four "AI agents", each on one team at a time,
// teams taking turns. Pure, tested in scripts/ai-productive-dial.test.ts.

/** AI conversations at once, one team each (user: "all 4 work separately on each team"). */
export const AI_AGENTS = 4;
/** Borrowers ringing at once for one team's AI agent while it waits for a pick-up. */
export const RINGS_PER_AI = 2;
/** The calling service sends nothing for an unanswered predictive call: give up after this. */
export const SILENT_RING_SECONDS = 45;
/** Dials started in one 10 s step at most. */
export const DIALS_PER_STEP = 4;

export interface TeamState {
  teamId: string;
  /** AI conversations going on now for this team. */
  talking: number;
  /** Borrowers ringing for it now (no pick-up yet). */
  ringing: number;
  /** When its last AI dial started (null = never), for taking turns. */
  lastStartedAt: string | null;
  hasWaiting: boolean;
}

/** Which teams get one more borrower dialled now. A team whose AI agent is talking dials nobody
 *  more; a team not yet working joins only while fewer than AI_AGENTS teams are. */
export function teamsToDial(teams: TeamState[]): string[] {
  const at = (t: TeamState) => (t.lastStartedAt ? Date.parse(t.lastStartedAt) : -Infinity);
  let working = teams.filter((t) => t.talking + t.ringing > 0).length;
  const out: string[] = [];
  for (const t of [...teams].sort((a, b) => at(a) - at(b))) {
    if (out.length >= DIALS_PER_STEP) break;
    if (!t.hasWaiting || t.talking > 0 || t.ringing >= RINGS_PER_AI) continue;
    const isWorking = t.talking + t.ringing > 0;
    if (!isWorking) {
      if (working >= AI_AGENTS) continue;
      working++;
    }
    out.push(t.teamId);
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
