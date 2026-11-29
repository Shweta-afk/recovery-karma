// Sales demos — pure rules (2026-11-28). Safe in both the browser and the server.
// Tested in scripts/demo-rules.test.ts.

export const DEMO_STATUSES = ["scheduled", "done", "no_show", "cancelled"] as const;
export type DemoStatus = (typeof DEMO_STATUSES)[number];

export const INTEREST_LEVELS = [
  { key: "hot", label: "Hot" },
  { key: "warm", label: "Warm" },
  { key: "cold", label: "Cold" },
  { key: "none", label: "No interest" },
] as const;
export type InterestLevel = (typeof INTEREST_LEVELS)[number]["key"];

export const NEXT_STEPS = [
  { key: "trial", label: "Trial / pilot" },
  { key: "proposal", label: "Send a proposal" },
  { key: "another_demo", label: "Another demo" },
  { key: "not_now", label: "Not now" },
  { key: "signed", label: "Ready to sign" },
] as const;
export type NextStep = (typeof NEXT_STEPS)[number]["key"];

/** Public attendee subset — same shape as what a sales user types in and what the attendee
 *  sees in the feedback link. */
export interface Attendee {
  name: string;
  email: string;
}

export function cleanAttendees(input: unknown): Attendee[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: Attendee[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const name = String(r.name ?? "")
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .trim()
      .slice(0, 120);
    const email = String(r.email ?? "")
      .trim()
      .toLowerCase()
      .slice(0, 254);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;
    if (seen.has(email)) continue;
    seen.add(email);
    out.push({ name, email });
  }
  return out;
}

/** The feedback link is good for this many days after the demo ends. */
export const FEEDBACK_TTL_DAYS = 14;

/** Hex token, 32 characters (128 bits of entropy). `getRandomValues` lives in Node 20+ and
 *  every browser we support, so this file stays pure. */
export function makeFeedbackToken(rand: Pick<Crypto, "getRandomValues"> = globalThis.crypto): string {
  const b = new Uint8Array(16);
  rand.getRandomValues(b);
  return Array.from(b, (n) => n.toString(16).padStart(2, "0")).join("");
}

/** Used by status labels and tabs. */
export function demoStatusLabel(status: string): string {
  if (status === "scheduled") return "Scheduled";
  if (status === "done") return "Done";
  if (status === "no_show") return "No-show";
  if (status === "cancelled") return "Cancelled";
  return status;
}

/** Classify a scheduled demo by its time against `now` for a list. */
export function demoWindow(
  scheduledAt: string,
  status: string,
  now: Date = new Date(),
): "upcoming" | "today" | "past" | "closed" {
  if (status === "cancelled" || status === "no_show" || status === "done") return "closed";
  const t = Date.parse(scheduledAt);
  if (Number.isNaN(t)) return "upcoming";
  const diffMs = t - now.getTime();
  if (diffMs < -60 * 60 * 1000) return "past"; // over an hour ago and still "scheduled"
  if (Math.abs(diffMs) <= 12 * 60 * 60 * 1000) return "today";
  return "upcoming";
}

/** The feedback form's allowed values, matched by the public endpoint before saving. */
export const FEEDBACK_FEATURES = [
  "Productive Dial",
  "Call Queue",
  "Insights (skip tracing)",
  "Reports & Feedback File",
  "Call Audit",
  "Numbers management",
  "Compliance controls",
  "Something else",
] as const;

export interface FeedbackInput {
  overall_rating?: number | null;
  clarity_rating?: number | null;
  buy_likelihood?: number | null;
  features_of_interest?: unknown;
  concerns?: string | null;
  next_step?: string | null;
  comment?: string | null;
}

export interface CleanedFeedback {
  overall_rating: number | null;
  clarity_rating: number | null;
  buy_likelihood: number | null;
  features_of_interest: string[];
  concerns: string | null;
  next_step: NextStep | null;
  comment: string | null;
}

export function cleanFeedback(input: FeedbackInput): CleanedFeedback {
  const int1to5 = (v: unknown): number | null => {
    const n = typeof v === "string" ? parseInt(v, 10) : typeof v === "number" ? v : NaN;
    return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
  };
  const int1to10 = (v: unknown): number | null => {
    const n = typeof v === "string" ? parseInt(v, 10) : typeof v === "number" ? v : NaN;
    return Number.isInteger(n) && n >= 1 && n <= 10 ? n : null;
  };
  const trim = (v: unknown, max: number): string | null => {
    const s = String(v ?? "")
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .trim();
    if (!s) return null;
    return s.slice(0, max);
  };
  const feats: string[] = [];
  if (Array.isArray(input.features_of_interest)) {
    const allow = new Set<string>(FEATURE_SET);
    for (const f of input.features_of_interest) {
      const s = typeof f === "string" ? f.trim() : "";
      if (allow.has(s) && !feats.includes(s)) feats.push(s);
    }
  }
  const next = (() => {
    const s = typeof input.next_step === "string" ? input.next_step : "";
    return (NEXT_STEPS.slice(0, 4).map((n) => n.key) as string[]).includes(s)
      ? (s as NextStep)
      : null;
  })();
  return {
    overall_rating: int1to5(input.overall_rating),
    clarity_rating: int1to5(input.clarity_rating),
    buy_likelihood: int1to10(input.buy_likelihood),
    features_of_interest: feats,
    concerns: trim(input.concerns, 2000),
    next_step: next,
    comment: trim(input.comment, 2000),
  };
}

const FEATURE_SET: readonly string[] = FEEDBACK_FEATURES;

/** Average and buckets for a list of feedback — used on a demo detail's summary. */
export function summariseFeedback(
  rows: { overall_rating: number | null; buy_likelihood: number | null; submitted_at: string | null }[],
): {
  responded: number;
  avgOverall: number | null;
  avgBuy: number | null;
} {
  const submitted = rows.filter((r) => r.submitted_at);
  const overalls = submitted.map((r) => r.overall_rating).filter((n): n is number => n != null);
  const buys = submitted.map((r) => r.buy_likelihood).filter((n): n is number => n != null);
  const avg = (ns: number[]) => (ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : null);
  return {
    responded: submitted.length,
    avgOverall: avg(overalls),
    avgBuy: avg(buys),
  };
}
