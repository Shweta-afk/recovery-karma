// AI call campaigns (user, 2026-12-23): rules for when one runs and what may be saved. Pure and
// browser-safe; tested in scripts/ai-campaigns.test.ts. Who is called next is decided in SQL
// (ai_campaign_next, migrations/20261225_ai_campaigns.sql); the timer is campaigns.server.ts.
import { istParts } from "../report-schedule";
import { hoursProblem } from "./settings";

export type CampaignStatus = "active" | "paused" | "stopped" | "done";

export interface CampaignPlan {
  /** "YYYY-MM-DD" IST, both included. */
  startDate: string;
  endDate: string;
  /** 0 = Sunday … 6 = Saturday. */
  weekdays: number[];
  /** "HH:MM" IST. */
  windowStart: string;
  windowEnd: string;
  /** Calls to one borrower in the whole campaign, and in one day. */
  maxTries: number;
  triesPerDay: number;
}

export const CAMPAIGN_MAX_DAYS = 60;
export const CAMPAIGN_MAX_TRIES = 10;
/** Between two calls to the same person on one day. */
export const RETRY_GAP_HOURS = 3;
/** Waiting on the AI's list at once per campaign: small, so a pause works at once and a list the
 *  manager starts by hand is soon reached. */
export const CAMPAIGN_FEED = 30;
/** Calls one AI agent gets through in an hour (about 150 an hour for three, 2026-12-23). */
export const CALLS_PER_AGENT_HOUR = 50;

/** Every calling day of the plan from `from` on, in order. */
export function callingDays(p: CampaignPlan, from = p.startDate): string[] {
  const days: string[] = [];
  const t = new Date(`${from > p.startDate ? from : p.startDate}T00:00:00Z`);
  for (let i = 0; i <= CAMPAIGN_MAX_DAYS && !Number.isNaN(t.getTime()); i++) {
    const day = t.toISOString().slice(0, 10);
    if (day > p.endDate) break;
    if (p.weekdays.includes(t.getUTCDay())) days.push(day);
    t.setUTCDate(t.getUTCDate() + 1);
  }
  return days;
}

const isDay = (d: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(d) &&
  !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) &&
  new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

/** Why this plan can't be saved, or null. `company` = the hours the company's admin allows. */
export function planProblem(
  p: CampaignPlan,
  now: Date,
  company?: { windowStart: string; windowEnd: string } | null,
): string | null {
  if (!isDay(p.startDate) || !isDay(p.endDate)) return "Choose the first and the last day.";
  if (p.endDate < p.startDate) return "The last day can't be before the first day.";
  const days = (Date.parse(p.endDate) - Date.parse(p.startDate)) / 86_400_000 + 1;
  if (days > CAMPAIGN_MAX_DAYS) return `A campaign can run for at most ${CAMPAIGN_MAX_DAYS} days.`;
  if (!p.weekdays.length) return "Choose at least one day of the week.";
  const hours = hoursProblem(p.windowStart, p.windowEnd);
  if (hours) return hours;
  if (company && (p.windowStart < company.windowStart || p.windowEnd > company.windowEnd))
    return `Your company's AI calls run from ${company.windowStart} to ${company.windowEnd}. Choose hours inside that.`;
  if (!Number.isInteger(p.maxTries) || p.maxTries < 1 || p.maxTries > CAMPAIGN_MAX_TRIES)
    return `Choose between 1 and ${CAMPAIGN_MAX_TRIES} calls to a borrower.`;
  if (p.triesPerDay !== 1 && p.triesPerDay !== 2) return "Choose one or two calls a day.";
  if (!nextRun(p, now)) return "No calling time is left in these days and hours.";
  return null;
}

/** Its hours are on right now. */
export function inHours(p: CampaignPlan, now: Date): boolean {
  const { day, time, weekday } = istParts(now);
  return (
    day >= p.startDate &&
    day <= p.endDate &&
    p.weekdays.includes(weekday) &&
    time >= p.windowStart &&
    time < p.windowEnd
  );
}

/** The day and time it calls next (today while its hours are on), or null when they are all over. */
export function nextRun(p: CampaignPlan, now: Date): { day: string; time: string } | null {
  const { day, time } = istParts(now);
  const next = callingDays(p, day).find((d) => d > day || time < p.windowEnd);
  return next ? { day: next, time: p.windowStart } : null;
}

export type CampaignPhase = "calling" | "scheduled" | "between" | "paused" | "stopped" | "done";

/** What the screen says about it. "between" = started, waiting for its next hours. */
export function campaignPhase(
  c: CampaignPlan & { status: CampaignStatus },
  now: Date,
): CampaignPhase {
  if (c.status !== "active") return c.status;
  if (inHours(c, now)) return "calling";
  const next = nextRun(c, now);
  if (!next) return "done";
  return next.day === callingDays(c)[0] ? "scheduled" : "between";
}

const DAY = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
export const dayWords = (d: string) => DAY.format(new Date(`${d}T00:00:00Z`));
export function timeWords(t: string): string {
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "am" : "pm"}`;
}

const NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** "24 Dec to 30 Dec, Mon to Sat, 10 am to 1 pm". */
export function planWords(p: CampaignPlan): string {
  const w = [1, 2, 3, 4, 5, 6, 0].filter((d) => p.weekdays.includes(d));
  const key = w.join("");
  const week =
    key === "1234560"
      ? "every day"
      : key === "123456"
        ? "Mon to Sat"
        : key === "12345"
          ? "Mon to Fri"
          : w.map((d) => NAMES[d]).join(", ");
  const dates =
    p.startDate === p.endDate
      ? dayWords(p.startDate)
      : `${dayWords(p.startDate)} to ${dayWords(p.endDate)}, ${week}`;
  return `${dates}, ${timeWords(p.windowStart)} to ${timeWords(p.windowEnd)}`;
}

/** Hours of calling left in the plan, and those one call to everybody needs. */
export function fits(
  p: CampaignPlan,
  accounts: number,
  aiAgents: number,
  now: Date,
): { hours: number; needed: number; enough: boolean } {
  const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const { day, time } = istParts(now);
  let left = 0;
  for (const d of callingDays(p, day)) {
    const from = d === day && time > p.windowStart ? time : p.windowStart;
    left += Math.max(0, mins(p.windowEnd) - mins(from));
  }
  const hours = left / 60;
  const needed = accounts / (CALLS_PER_AGENT_HOUR * Math.max(1, aiAgents));
  return { hours, needed, enough: needed <= hours };
}
