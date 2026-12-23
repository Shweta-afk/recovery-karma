// AI calling per company (user, 2026-12-23): SamvadX switches it on and sets the limits, the
// company's admin pauses it, sets its hours and picks the portfolios. Pure and browser-safe;
// tested in scripts/ai-company-settings.test.ts. Database side: settings.server.ts.

export interface AiSettings {
  clientId: string;
  /** SamvadX's switch, and the company is open. */
  on: boolean;
  /** AI agents assigned to this company: that many AI calls ringing or talking at once. */
  maxCalls: number;
  /** AI minutes a month, null = no limit. */
  monthlyMinutes: number | null;
  /** The company's own pause. */
  paused: boolean;
  /** "HH:MM" IST, never outside 08:00–20:00. */
  windowStart: string;
  windowEnd: string;
  /** The AI may name the settlement amount in the bank file. */
  offerSettlement: boolean;
}

export const AI_HOURS = { start: "08:00", end: "20:00" } as const;
export const NEW_COMPANY_MAX_CALLS = 1;

/** AI agents not assigned to any company with AI calling on (user, 2026-12-23: "assign AI agents to
 *  companies"). `except` = the company being changed, whose own agents don't count. Because the
 *  assigned ones never add up to more than there are, no company waits for another's. */
export function agentsFree(total: number, all: Iterable<AiSettings>, except?: string): number {
  let used = 0;
  for (const s of all) if (s.on && s.clientId !== except) used += s.maxCalls;
  return Math.max(0, total - used);
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Why these hours can't be saved, or null. */
export function hoursProblem(start: string, end: string): string | null {
  if (!HHMM.test(start) || !HHMM.test(end)) return "Enter both times.";
  if (start < AI_HOURS.start || end > AI_HOURS.end)
    return "AI calls can only run between 8 am and 8 pm.";
  if (start >= end) return "The start time must be before the end time.";
  return null;
}

/** Why the AI is not calling for this company right now, or null. The list keeps its place. */
export function aiHoldReason(
  s: AiSettings | null,
  now: { time: string; minutesUsed: number; callingPaused: boolean; callingSetUp: boolean },
): string | null {
  if (!s?.on) return "AI calling is off for your company.";
  if (!now.callingSetUp) return "Calling is not set up for your company yet.";
  if (now.callingPaused) return "Calling is paused for your company.";
  if (s.paused) return "Your admin has paused AI calls.";
  if (s.monthlyMinutes !== null && now.minutesUsed >= s.monthlyMinutes)
    return "This month's AI minutes are used up.";
  if (now.time < s.windowStart || now.time >= s.windowEnd)
    return `AI calls run from ${s.windowStart} to ${s.windowEnd}.`;
  return null;
}

/** What is wrong with the lender name the AI will say, or null. English letters: the voice reads it out. */
export function lenderNameProblem(name: string): string | null {
  return /^[A-Za-z][A-Za-z0-9 &.'-]{1,59}$/.test(name.trim())
    ? null
    : "Type the lender's name in English letters, as the AI should say it.";
}
