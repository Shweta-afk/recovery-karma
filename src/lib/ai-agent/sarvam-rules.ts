// Pure rules for AI calls through Sarvam's Voice Agents (pilot, 2026-12-07). No I/O here:
// sarvam.server.ts does the HTTP and database work. Tested in scripts/sarvam-ai-call.test.ts.
//
// Sarvam is never named on company screens (same rule as SkyCRM / ProfileX).

import {
  isVoicemail,
  onlyCallScreening,
  saidAlreadyPaid,
  saidBorrowerDied,
  transcriptLines,
} from "./transcript";
import { createHmac, timingSafeEqual } from "node:crypto";
import { normalisePhone, withinCallWindow } from "../telephony/guard-rules";

import { AI_LANGUAGES, type AiLanguage } from "./languages";
import type { AiSettings } from "./settings";
import { AI_AGENT_WEBHOOK_PATH as SARVAM_WEBHOOK_PATH } from "./webhook";
export const SARVAM_API_BASE = "https://apps.sarvam.ai/api";
/** Where the vendor posts results. The webhook path is served on every SamvadX address. */
export const DEFAULT_PUBLIC_URL = "https://app.samvadx.com";

/** Hard calling window for AI calls, whatever the company's own window (RBI guidance + ours). */
export const AI_CALL_WINDOW = { start: "08:00", end: "20:00" } as const;

export interface SarvamConfig {
  apiKey: string;
  orgId: string;
  workspaceId: string;
  appId: string;
  appVersion: number | null;
  connectionId: string | null;
  agentNumber: string | null;
  webhookSecret: string;
  publicBaseUrl: string;
  /** Last-10-digit numbers AI calls may go to. Empty = nobody (pilot rule). */
  pilotNumbers: Set<string>;
}

const REQUIRED = {
  SARVAM_API_KEY: "apiKey",
  SARVAM_ORG_ID: "orgId",
  SARVAM_WORKSPACE_ID: "workspaceId",
  SARVAM_APP_ID: "appId",
  SARVAM_WEBHOOK_SECRET: "webhookSecret",
} as const;

export type ConfigResult = { ok: true; config: SarvamConfig } | { ok: false; missing: string[] };

export function readSarvamConfig(env: Record<string, string | undefined>): ConfigResult {
  const get = (k: string) => env[k]?.trim() ?? "";
  const missing = Object.keys(REQUIRED).filter((k) => !get(k));
  if (missing.length) return { ok: false, missing };
  const version = Number(get("SARVAM_APP_VERSION"));
  return {
    ok: true,
    config: {
      apiKey: get("SARVAM_API_KEY"),
      orgId: get("SARVAM_ORG_ID"),
      workspaceId: get("SARVAM_WORKSPACE_ID"),
      appId: get("SARVAM_APP_ID"),
      appVersion: Number.isInteger(version) && version > 0 ? version : null,
      connectionId: get("SARVAM_CONNECTION_ID") || null,
      agentNumber: get("SARVAM_AGENT_NUMBER") || null,
      webhookSecret: get("SARVAM_WEBHOOK_SECRET"),
      publicBaseUrl: (get("APP_PUBLIC_URL") || DEFAULT_PUBLIC_URL).replace(/\/+$/, ""),
      pilotNumbers: parsePilotNumbers(get("SARVAM_PILOT_NUMBERS")),
    },
  };
}

export function parsePilotNumbers(raw: string): Set<string> {
  return new Set(
    raw
      .split(/[,;\n]+/)
      .map(normalisePhone)
      .filter((p) => p.length === 10),
  );
}

export type AiCallRefusal =
  | "company_off"
  | "company_paused"
  | "not_pilot_number"
  | "bad_number"
  | "outside_window"
  | "do_not_call"
  | "calling_paused";

export const AI_REFUSAL_MESSAGE: Record<AiCallRefusal, string> = {
  company_off: "AI calling is off for this company.",
  company_paused: "This company has paused AI calls.",
  not_pilot_number:
    "AI calls are off for this account's portfolio, or this phone isn't on the test list.",
  bad_number: "That is not a 10-digit Indian mobile number.",
  outside_window: "It is outside this company's AI calling hours.",
  do_not_call: "This number is on the company's do-not-call list.",
  calling_paused: "Calling is paused for this company.",
};

/** Checks in order; the first failure wins. */
export function aiCallRefusal(input: {
  /** The company's AI settings; null = it has none. */
  company: AiSettings | null;
  phone: string;
  pilotNumbers: Set<string>;
  onDoNotCall: boolean;
  callingPaused: boolean;
  /** A superadmin's own test, or a demo to someone who agreed to it: any number, also while the company has paused
   *  its own AI calls (that pause holds its lists). Everything else still applies. */
  demo?: boolean;
  now: Date;
}): AiCallRefusal | null {
  if (!input.company?.on) return "company_off";
  const p = normalisePhone(input.phone);
  if (!/^[6-9]\d{9}$/.test(p)) return "bad_number";
  if (!input.demo && !input.pilotNumbers.has(p)) return "not_pilot_number";
  if (input.callingPaused) return "calling_paused";
  if (!input.demo && input.company.paused) return "company_paused";
  if (input.onDoNotCall) return "do_not_call";
  if (
    !withinCallWindow(AI_CALL_WINDOW.start, AI_CALL_WINDOW.end, input.now) ||
    !withinCallWindow(input.company.windowStart, input.company.windowEnd, input.now)
  )
    return "outside_window";
  return null;
}

/** Demo calls a day, over all superadmins: a stop on mistakes and on the AI's credit. */
export const DEMO_CALLS_A_DAY = 30;

/** The same phone as bank files write it, for looking it up among borrowers. */
export function phoneForms(phone: string): string[] {
  const p = normalisePhone(phone);
  return [p, `91${p}`, `+91${p}`, `0${p}`];
}

export interface AiCallVariablesInput {
  borrowerName: string;
  lenderName: string;
  agencyName: string;
  amountDue: number | null;
  dueDate: string | null; // YYYY-MM-DD
  /** The first (and only) settlement amount the AI may name, set by a person. Null = it names none. */
  settlementOffer: number | null;
  /** POS: the main loan amount still left. */
  principalOutstanding: number | null;
  loanReference: string | null;
  language: AiLanguage;
  purpose: "reminder" | "overdue" | "broken_ptp" | "callback_requested" | "settlement_follow_up";
  humanAvailable: boolean;
  /** What happened with this borrower so far (history.ts). Left out = not available. */
  history?: string;
  /** Loan facts the AI may tell the borrower (loan-details.ts). Undefined = not sent at all: an agent
   *  version older than 15 doesn't know the variable. */
  loanDetails?: string;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** The `agent_variables` the instructions in docs/AI_AGENT_INSTRUCTIONS.md expect. All strings. */
export function aiCallVariables(v: AiCallVariablesInput, today: string): Record<string, string> {
  const due =
    v.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(v.dueDate) ? v.dueDate.split("-").map(Number) : null;
  const ref = (v.loanReference ?? "").replace(/\s+/g, "");
  return {
    borrower_name: spokenName(v.borrowerName),
    lender_name: v.lenderName.trim(),
    agency_name: v.agencyName.trim(),
    amount_due: rupees(v.amountDue),
    settlement_offer: rupees(v.settlementOffer),
    principal_outstanding: rupees(v.principalOutstanding),
    due_date: due
      ? `${due[2]} ${MONTHS[due[1] - 1]} ${due[0]}, ${dueWords(daysBetween(today, v.dueDate!))}`
      : NOT_KNOWN,
    loan_last4: ref.slice(-4) || NOT_KNOWN,
    // The name, not the code: "Start in hi." reads as nonsense.
    preferred_language: AI_LANGUAGES[v.language],
    call_purpose: v.purpose,
    human_available: v.humanAvailable ? "yes" : "no",
    calendar: calendarWords(today),
    account_history: v.history || NOT_KNOWN,
    ...(v.loanDetails === undefined ? {} : { loan_details: v.loanDetails || NOT_KNOWN }),
  };
}

/** The name as people say it (2026-12-22: "MR MOHD SAEED SHAIKH ji" and three-word bank-file names
 *  sounded like a machine, and most hang-ups came while it was read out). The first two words always
 *  hold the person's own name, whether the file puts the surname first or last. */
export function spokenName(raw: string): string {
  const all = raw
    .replace(/[^\p{L}\p{M}\s.'-]/gu, " ")
    .split(/[\s.]+/)
    .filter(Boolean);
  while (all.length > 1 && /^(mr|mrs|ms|miss|dr|shri|smt|kumari|m\/s)$/i.test(all[0])) all.shift();
  const words: string[] = [];
  for (const w of all) {
    if (words.filter((x) => x.length > 1).length === 2) break;
    words.push(w);
  }
  while (words.length > 1 && words[words.length - 1].length === 1) words.pop();
  if (words[0] && /^(mohd|md)$/i.test(words[0]) && words.length > 1) words[0] = "Mohammad";
  return words.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(" ") || raw.trim();
}

/** Sent for a fact we don't have. Never left blank: each variable has a sample default in the
 *  vendor's console (₹5,250, "4821"…), and an unsent one is filled with it. */
const NOT_KNOWN = "not available";

const rupees = (n: number | null) =>
  n != null && Number.isFinite(n) ? Math.round(n).toLocaleString("en-IN") : NOT_KNOWN;

/** The due date's place in time, worked out here: left to itself the AI told a borrower that
 *  tomorrow's date "was" the due date (first call, 2026-12-15). */
function dueWords(days: number): string {
  if (days === 0) return "which is today";
  if (days === 1) return "which is tomorrow";
  if (days > 1) return `which is ${days} days from now`;
  if (days === -1) return "which was yesterday";
  return `which was ${-days} days ago`;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The next two weeks with their weekdays. The vendor's own date has no weekday, so the AI guessed:
 *  "I'll pay on Friday" was saved as Saturday's date (test chat, 2026-12-16). */
function calendarWords(today: string): string {
  const start = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: 15 }, (_, i) => {
    const d = new Date(start + i * 86_400_000);
    const note = i === 0 ? " (today)" : i === 1 ? " (tomorrow)" : "";
    return `${WEEKDAYS[d.getUTCDay()]} ${d.toISOString().slice(0, 10)}${note}`;
  }).join(", ");
}

/** HMAC of the call id, put in the webhook URL so a webhook can't be forged for another call. */
export function webhookToken(secret: string, aiCallId: string): string {
  return createHmac("sha256", secret).update(`sarvam-ai-call:${aiCallId}`).digest("hex");
}

export function webhookTokenValid(secret: string, aiCallId: string, given: string | null): boolean {
  if (!given || !/^[0-9a-f]{64}$/.test(given)) return false;
  return timingSafeEqual(Buffer.from(webhookToken(secret, aiCallId)), Buffer.from(given));
}

export function webhookUrl(cfg: SarvamConfig, aiCallId: string): string {
  const q = new URLSearchParams({ call: aiCallId, t: webhookToken(cfg.webhookSecret, aiCallId) });
  return `${cfg.publicBaseUrl}${SARVAM_WEBHOOK_PATH}?${q}`;
}

/** Instant Outbound request (Sarvam docs: POST …/outbounds). */
export function outboundRequest(
  cfg: SarvamConfig,
  call: {
    aiCallId: string;
    phone: string;
    language: AiLanguage;
    variables: Record<string, string>;
  },
): { url: string; headers: Record<string, string>; body: Record<string, unknown> } {
  const connection: Record<string, string> = {};
  if (cfg.connectionId) connection.connection_id = cfg.connectionId;
  if (cfg.agentNumber) connection.agent_phone_number = cfg.agentNumber;
  const appConfig: Record<string, unknown> = {
    app_id: cfg.appId,
    app_type: "agent",
    agent_variables: call.variables,
    app_overrides: { initial_language_name: AI_LANGUAGES[call.language] },
  };
  if (cfg.appVersion) appConfig.app_version = cfg.appVersion;
  if (Object.keys(connection).length) appConfig.connection_config = connection;
  return {
    url: `${SARVAM_API_BASE}/outbounds/v1/orgs/${encodeURIComponent(cfg.orgId)}/workspaces/${encodeURIComponent(cfg.workspaceId)}/outbounds`,
    headers: { "content-type": "application/json", "X-API-Key": cfg.apiKey },
    body: {
      app_config: appConfig,
      user_config: { user_phone_number: `+91${normalisePhone(call.phone)}` },
      webhook_config: {
        url: webhookUrl(cfg, call.aiCallId),
        metadata: { ai_call_id: call.aiCallId },
      },
    },
  };
}

export type SarvamCallStatus = "connected" | "no_answer" | "busy" | "failed";

export interface SarvamResult {
  attemptId: string | null;
  status: SarvamCallStatus;
  durationSeconds: number;
  interactionId: string | null;
  failureReason: string | null;
  variables: Record<string, string>;
  transcript: unknown;
}

/** On a voicemail our own gateway heard and ended before the AI joined (2026-12-24): never charged,
 *  and the vendor's later "not answered" must not replace it. */
export const HEARD_FIRST = "Voicemail heard before the AI joined: not charged.";

const STATUSES = new Set<SarvamCallStatus>(["connected", "no_answer", "busy", "failed"]);

export function parseSarvamWebhook(body: unknown): SarvamResult | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const status = String(b.status ?? "").toLowerCase() as SarvamCallStatus;
  if (!STATUSES.has(status)) return null;
  const vars: Record<string, string> = {};
  const raw = b.final_agent_variables;
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (v != null && typeof v !== "object") vars[k] = String(v).trim();
    }
  }
  const dur = Number(b.duration);
  return {
    attemptId: typeof b.attempt_id === "string" ? b.attempt_id : null,
    status,
    durationSeconds: Number.isFinite(dur) && dur > 0 ? Math.round(dur) : 0,
    interactionId: typeof b.interaction_id === "string" ? b.interaction_id : null,
    failureReason: typeof b.failure_reason === "string" ? b.failure_reason : null,
    variables: vars,
    transcript: b.interaction_transcript ?? null,
  };
}

/** What the AI call amounts to, in SamvadX's own outcome words (CallOutcome) plus the fields a
 *  disposition carries. A promise outside 1..30 days or without an amount is not trusted as a PTP. */
export interface AiOutcome {
  outcome:
    | "promised"
    | "settlement"
    | "paid"
    | "callback"
    | "dispute"
    | "refused"
    | "deceased"
    | "no_answer";
  /** The AI's own word, kept for the report ("not_borrower", "transferred", …). */
  aiOutcome: string;
  promiseAmount: number | null;
  promiseDate: string | null;
  callbackAt: string | null;
  needsHuman: boolean;
  summary: string;
}

/** Sunday to Saturday, as the AI says them in English, Hindi, Marathi and Gujarati. */
const WEEKDAY_WORDS = [
  /\bsunday\b|\bravi ?vaa?r\b|\bitvaar\b|रविवार|इतवार|संडे|રવિવાર/i,
  /\bmonday\b|\bsom ?vaa?r\b|सोमवार|मंडे|સોમવાર/i,
  /\btuesday\b|\bmangal ?vaa?r\b|मंगलवार|मंगळवार|ट्यूज़?डे|મંગળવાર/i,
  /\bwednesday\b|\bbudh ?vaa?r\b|बुधवार|वेडनेसडे|બુધવાર/i,
  /\bthursday\b|\bguru ?vaa?r\b|गुरुवार|गुरूवार|थर्सडे|ગુરુવાર/i,
  /\bfriday\b|\bshukra ?vaa?r\b|शुक्रवार|फ्राइडे|શુક્રવાર/i,
  /\bsaturday\b|\bshani ?vaa?r\b|शनिवार|सैटरडे|શનિવાર/i,
];

/** The vendor's end-of-call summary has no calendar and saves a named weekday one day off: "Saturday"
 *  (26 Dec) came back as the 27th, "Friday" as Saturday (23 and 24 Dec 2026). When the AI's last words
 *  naming a weekday name just one, and the saved date is a day away from it, the weekday wins. A wider
 *  gap is left alone: they may have agreed two dates. */
export function dateForNamedDay(date: string, transcript: unknown, today: string): string {
  const at = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(at)) return date;
  for (const line of transcriptLines(transcript).reverse()) {
    if (line.who !== "ai") continue;
    const text = `${line.text} ${line.english ?? ""}`;
    const named = WEEKDAY_WORDS.flatMap((w, i) => (w.test(text) ? [i] : []));
    if (!named.length) continue;
    if (named.length > 1) return date;
    for (const shift of [0, -1, 1]) {
      const d = new Date(at + shift * 86_400_000);
      const key = d.toISOString().slice(0, 10);
      if (d.getUTCDay() === named[0]) return daysBetween(today, key) >= 0 ? key : date;
    }
    return date;
  }
  return date;
}

export function aiOutcome(r: SarvamResult, today: string): AiOutcome {
  const v = r.variables;
  const word = (v.outcome ?? "").toLowerCase();
  const base = {
    aiOutcome: word || (r.status === "connected" ? "no_conversation" : r.status),
    promiseAmount: null,
    promiseDate: null,
    callbackAt: null,
    needsHuman: false,
    summary: (v.summary ?? "").slice(0, 1000),
  };
  if (r.status !== "connected") return { ...base, outcome: "no_answer" };
  // Nobody was there, whatever the AI called it (two were saved as call backs, 2026-12-18).
  if (isVoicemail(r.transcript)) return { ...base, outcome: "no_answer", aiOutcome: "voicemail" };
  // "Please stay on the line" was the phone talking, not a borrower asking for a call back.
  if (onlyCallScreening(r.transcript))
    return {
      ...base,
      outcome: "no_answer",
      aiOutcome: "call_screening",
      summary: "The phone's automatic call screening answered. Nobody came on the line.",
    };
  // Kept whatever the outcome: the AI also agrees a time on a dispute, and with whoever picks up
  // when the borrower is out.
  const callbackAt = callbackTime(v.callback_time);
  // Whatever the AI called it: never a call back, never rung again, a person checks it.
  if (
    word === "deceased" ||
    saidBorrowerDied(r.transcript, word === "not_borrower" || word === "wrong_number")
  )
    return { ...base, outcome: "deceased", aiOutcome: "deceased", needsHuman: true };
  // In hospital, paralysed, too ill to talk: a person collects the document; the AI stops ringing.
  if (word === "medical") return { ...base, outcome: "callback", needsHuman: true };
  switch (word) {
    case "ptp":
    case "settlement": {
      const amount = Number((v.ptp_amount ?? "").replace(/[^\d.]/g, ""));
      const date = dateForNamedDay(v.ptp_date ?? "", r.transcript, today);
      const ok =
        amount > 0 &&
        /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        daysBetween(today, date) >= 0 &&
        daysBetween(today, date) <= 30;
      if (!ok)
        return {
          ...base,
          outcome: "callback",
          callbackAt,
          needsHuman: true,
          aiOutcome: `${word}_unclear`,
        };
      // A part payment can come with an agreed call about the rest (dropped until 2026-12-16).
      const agreed = { ...base, promiseAmount: amount, promiseDate: date, callbackAt };
      // The borrower accepted the first offer. Only a person can approve a settlement.
      return word === "settlement"
        ? { ...agreed, outcome: "settlement", needsHuman: true }
        : { ...agreed, outcome: "promised", needsHuman: callbackAt !== null };
    }
    case "paid":
      // The borrower's word only — never a payment row. A person checks it.
      return { ...base, outcome: "paid", needsHuman: true };
    case "callback":
      return { ...base, outcome: "callback", callbackAt };
    case "dispute":
      return { ...base, outcome: "dispute", callbackAt, needsHuman: true };
    case "refused":
      return { ...base, outcome: "refused", callbackAt, needsHuman: true };
    case "transferred":
      return { ...base, outcome: "callback", callbackAt, needsHuman: true };
    case "wrong_number":
      // Someone who knew about a payment or a settlement is not a wrong number: a person checks, and
      // the number is not marked wrong (2026-12-18).
      if (saidAlreadyPaid(r.transcript))
        return { ...base, outcome: "paid", needsHuman: true, aiOutcome: "wrong_number_unclear" };
      return { ...base, outcome: "no_answer", needsHuman: true };
    case "not_borrower":
      return { ...base, outcome: "no_answer", callbackAt, needsHuman: true };
    default:
      // They picked up, spoke, and the call ended before anything was agreed. That is not "no
      // answer": someone should call them back.
      return borrowerSpoke(r.transcript)
        ? { ...base, outcome: "callback", needsHuman: true, aiOutcome: "ended_early" }
        : { ...base, outcome: "no_answer" };
  }
}

/** "YYYY-MM-DD HH:MM", or the day alone when no time was agreed: "call me tomorrow" came back as
 *  midnight (2026-12-22). Outside calling hours counts as no time. */
function callbackTime(raw: string | undefined): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?$/.exec(raw ?? "");
  if (!m) return null;
  return m[2] && m[2] >= AI_CALL_WINDOW.start && m[2] <= AI_CALL_WINDOW.end ? m[0] : m[1];
}

/** The transcript has at least one line from the person who picked up. */
function borrowerSpoke(transcript: unknown): boolean {
  return (
    Array.isArray(transcript) &&
    transcript.some((t) => {
      const line = t as { role?: unknown; en_text?: unknown; indic_text?: unknown } | null;
      return line?.role === "user" && !!String(line.indic_text ?? line.en_text ?? "").trim();
    })
  );
}

function daysBetween(fromYmd: string, toYmd: string): number {
  const a = Date.UTC(...ymd(fromYmd));
  const b = Date.UTC(...ymd(toYmd));
  return Math.round((b - a) / 86_400_000);
}

function ymd(s: string): [number, number, number] {
  const [y, m, d] = s.split("-").map(Number);
  return [y, m - 1, d];
}

/** Sarvam bills connected calls in 60-second pulses, rounded up. */
export function billedMinutes(r: Pick<SarvamResult, "status" | "durationSeconds">): number {
  return r.status === "connected" ? Math.max(1, Math.ceil(r.durationSeconds / 60)) : 0;
}
