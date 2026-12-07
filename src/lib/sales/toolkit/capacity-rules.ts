// Capacity & pricing sizer (sales toolkit, idea 1) — pure: no imports, no database, safe in the
// browser. Given a prospect's portfolio size and a few call facts, estimates the agents, dialler
// lines and calling numbers it would need, and the seat revenue at a proposed price.
//
// The defaults mirror SamvadX's own rules. They are pinned to the platform's values by
// scripts/sales-toolkit-capacity.test.ts, so a change there fails the test here:
//   - lines per agent: DEFAULT_LINES_PER_AGENT (src/lib/telephony/predictive-rules.ts)
//   - number daily cap: 150, the platform default (src/lib/telephony/guard.server.ts)
//   - calling window: 08:00–20:00 IST (WORK_START_HOUR / WORK_END_HOUR, src/lib/agent-time-stats.ts)
// Nothing here is measured for the prospect. Every output is an estimate built from the inputs
// the salesperson typed, and the page says so.

export const DIALLER_MODES = ["productive", "progressive"] as const;
export type DiallerMode = (typeof DIALLER_MODES)[number];

/** Productive Dial (predictive): several lines per agent, no ring time for the agent. Progressive
 *  Dial (click-to-call): the agent rings first, one line at a time. */
export const DIALLER_MODE_LABEL: Record<DiallerMode, string> = {
  productive: "Productive Dial (several lines per agent)",
  progressive: "Progressive Dial (one line at a time)",
};

export const SIZER_DEFAULTS = {
  attemptsPerAccountPerMonth: 4,
  workingDaysPerMonth: 26,
  shiftHours: 12,
  breakMinutes: 60,
  contactRate: 0.25,
  talkSecondsPerContact: 150,
  wrapSecondsPerCall: 30,
  ringSecondsPerCall: 20,
  utilisation: 0.7,
  linesPerAgent: 5,
  numberDailyCap: 150,
  /** Plan below the cap so a number never reaches the red zone (capLevel yellow starts at 120). */
  numberPlanningCeiling: 120,
  pricePerSeatPerMonth: 0,
} as const;

export interface SizerInputs {
  /** Live accounts the prospect wants worked in the month. */
  accounts: number;
  attemptsPerAccountPerMonth: number;
  workingDaysPerMonth: number;
  /** Hours from 08:00 IST; the calling window is 12 hours at most. */
  shiftHours: number;
  breakMinutes: number;
  /** Share of dials that reach a person, 0–1. */
  contactRate: number;
  talkSecondsPerContact: number;
  wrapSecondsPerCall: number;
  ringSecondsPerCall: number;
  /** Share of the productive shift an agent spends dialling or talking, 0–1. */
  utilisation: number;
  mode: DiallerMode;
  linesPerAgent: number;
  numberDailyCap: number;
  numberPlanningCeiling: number;
  /** Proposed price per agent seat per month, in rupees. 0 = not priced. */
  pricePerSeatPerMonth: number;
}

export interface SizerResult {
  dialsPerMonth: number;
  dialsPerDay: number;
  productiveSecondsPerAgentDay: number;
  secondsPerDial: number;
  dialsPerAgentDay: number;
  agents: number;
  lines: number;
  numbers: number;
  seatRevenuePerMonth: number;
}

export interface SizerOutput {
  base: SizerResult;
  /** The same plan if contact rate were 5 points lower / higher. Agent count only. */
  agentsIfContactLower: number;
  agentsIfContactHigher: number;
  warnings: string[];
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const finiteOr = (v: unknown, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

/** Read whatever the form sent and clamp it to sane ranges. Never throws. */
export function normaliseInputs(raw: Partial<Record<keyof SizerInputs, unknown>>): SizerInputs {
  const d = SIZER_DEFAULTS;
  const mode = DIALLER_MODES.includes(raw.mode as DiallerMode)
    ? (raw.mode as DiallerMode)
    : "productive";
  return {
    accounts: Math.max(0, Math.round(finiteOr(raw.accounts, 0))),
    attemptsPerAccountPerMonth: clamp(
      Math.round(finiteOr(raw.attemptsPerAccountPerMonth, d.attemptsPerAccountPerMonth)),
      1,
      60,
    ),
    workingDaysPerMonth: clamp(
      Math.round(finiteOr(raw.workingDaysPerMonth, d.workingDaysPerMonth)),
      1,
      31,
    ),
    shiftHours: clamp(finiteOr(raw.shiftHours, d.shiftHours), 1, 12),
    breakMinutes: clamp(Math.round(finiteOr(raw.breakMinutes, d.breakMinutes)), 0, 240),
    contactRate: clamp(finiteOr(raw.contactRate, d.contactRate), 0, 1),
    talkSecondsPerContact: clamp(
      Math.round(finiteOr(raw.talkSecondsPerContact, d.talkSecondsPerContact)),
      0,
      3600,
    ),
    wrapSecondsPerCall: clamp(
      Math.round(finiteOr(raw.wrapSecondsPerCall, d.wrapSecondsPerCall)),
      0,
      600,
    ),
    ringSecondsPerCall: clamp(
      Math.round(finiteOr(raw.ringSecondsPerCall, d.ringSecondsPerCall)),
      0,
      120,
    ),
    utilisation: clamp(finiteOr(raw.utilisation, d.utilisation), 0.3, 0.95),
    mode,
    linesPerAgent: clamp(Math.round(finiteOr(raw.linesPerAgent, d.linesPerAgent)), 1, 10),
    numberDailyCap: clamp(Math.round(finiteOr(raw.numberDailyCap, d.numberDailyCap)), 1, 1000),
    numberPlanningCeiling: clamp(
      Math.round(finiteOr(raw.numberPlanningCeiling, d.numberPlanningCeiling)),
      1,
      1000,
    ),
    pricePerSeatPerMonth: clamp(finiteOr(raw.pricePerSeatPerMonth, 0), 0, 10_000_000),
  };
}

/** Agent seconds one dial costs: wrap-up on every call, talk on the share that connects, and ring
 *  time only in Progressive Dial, where the agent's own phone rings first. */
export function secondsPerDial(
  i: Pick<
    SizerInputs,
    "mode" | "contactRate" | "talkSecondsPerContact" | "wrapSecondsPerCall" | "ringSecondsPerCall"
  >,
): number {
  const ring = i.mode === "progressive" ? i.ringSecondsPerCall : 0;
  return ring + i.wrapSecondsPerCall + i.contactRate * i.talkSecondsPerContact;
}

export function estimate(i: SizerInputs): SizerResult {
  const dialsPerMonth = i.accounts * i.attemptsPerAccountPerMonth;
  const dialsPerDay = Math.ceil(dialsPerMonth / i.workingDaysPerMonth);
  const productiveSecondsPerAgentDay = Math.max(0, i.shiftHours * 3600 - i.breakMinutes * 60);
  const perDial = secondsPerDial(i);
  const dialsPerAgentDay =
    perDial > 0 ? Math.floor((productiveSecondsPerAgentDay * i.utilisation) / perDial) : 0;
  const agents =
    dialsPerDay > 0 && dialsPerAgentDay > 0 ? Math.ceil(dialsPerDay / dialsPerAgentDay) : 0;
  const lines = i.mode === "productive" ? agents * i.linesPerAgent : 0;
  const numbers =
    dialsPerDay > 0
      ? Math.ceil(dialsPerDay / Math.max(1, Math.min(i.numberPlanningCeiling, i.numberDailyCap)))
      : 0;
  return {
    dialsPerMonth,
    dialsPerDay,
    productiveSecondsPerAgentDay,
    secondsPerDial: Math.round(perDial),
    dialsPerAgentDay,
    agents,
    lines,
    numbers,
    seatRevenuePerMonth: agents * i.pricePerSeatPerMonth,
  };
}

export function size(i: SizerInputs): SizerOutput {
  const base = estimate(i);
  const warnings: string[] = [];
  if (i.accounts === 0) warnings.push("Enter the number of accounts to work.");
  if (i.breakMinutes >= i.shiftHours * 60) warnings.push("The break is as long as the shift.");
  if (base.dialsPerAgentDay > 0 && base.dialsPerAgentDay < 10)
    warnings.push(
      "An agent can make fewer than 10 dials a day on these figures; check talk and wrap times.",
    );
  return {
    base,
    agentsIfContactLower: estimate({ ...i, contactRate: clamp(i.contactRate - 0.05, 0, 1) }).agents,
    agentsIfContactHigher: estimate({ ...i, contactRate: clamp(i.contactRate + 0.05, 0, 1) })
      .agents,
    warnings,
  };
}

/** "1h 05m" / "42m" / "30s" for the page. */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}
