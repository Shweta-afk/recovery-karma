// Pure rules for AI calls through Sarvam's Voice Agents (pilot, 2026-12-07). No I/O here:
// sarvam.server.ts does the HTTP and database work. Tested in scripts/sarvam-ai-call.test.ts.
//
// Sarvam is never named on company screens (same rule as SkyCRM / ProfileX).

import { createHmac, timingSafeEqual } from "node:crypto";
import { normalisePhone, withinCallWindow } from "../telephony/guard-rules";

import { AI_AGENT_WEBHOOK_PATH as SARVAM_WEBHOOK_PATH } from "./webhook";
export const SARVAM_API_BASE = "https://apps.sarvam.ai/api";
/** Where the vendor posts results. The webhook path is served on every SamvadX address. */
export const DEFAULT_PUBLIC_URL = "https://app.samvadx.com";

/** Hard calling window for AI calls, whatever the company's own window (RBI guidance + ours). */
export const AI_CALL_WINDOW = { start: "08:00", end: "20:00" } as const;

/** The only companies AI calls may be made for during the pilot (user, 2026-12-15: Axiotta
 *  Technologies only; nothing about it shows on any company's own screens). Checked on the server
 *  when a call is placed and again when it is dialled. */
export const AI_PILOT_COMPANY_IDS: ReadonlySet<string> = new Set([
  "0a3aedc6-4227-455c-8c89-6821194e2442", // Axiotta Technologies Private Limited
]);

export type AiLanguage = "hi" | "en" | "mr";
export const AI_LANGUAGES: Record<AiLanguage, string> = {
  hi: "Hindi",
  en: "English",
  mr: "Marathi",
};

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
  | "not_pilot_company"
  | "not_pilot_number"
  | "bad_number"
  | "outside_window"
  | "do_not_call"
  | "calling_paused";

export const AI_REFUSAL_MESSAGE: Record<AiCallRefusal, string> = {
  not_pilot_company: "AI calls are switched on for Axiotta Technologies only.",
  not_pilot_number:
    "This phone number isn't on the pilot list. AI calls go only to the pilot numbers for now.",
  bad_number: "That is not a 10-digit Indian mobile number.",
  outside_window: "AI calls are only placed between 08:00 and 20:00 IST.",
  do_not_call: "This number is on the company's do-not-call list.",
  calling_paused: "Calling is paused for this company.",
};

/** Checks in order; the first failure wins. */
export function aiCallRefusal(input: {
  clientId: string;
  phone: string;
  pilotNumbers: Set<string>;
  onDoNotCall: boolean;
  callingPaused: boolean;
  now: Date;
}): AiCallRefusal | null {
  if (!AI_PILOT_COMPANY_IDS.has(input.clientId)) return "not_pilot_company";
  const p = normalisePhone(input.phone);
  if (!/^[6-9]\d{9}$/.test(p)) return "bad_number";
  if (!input.pilotNumbers.has(p)) return "not_pilot_number";
  if (input.callingPaused) return "calling_paused";
  if (input.onDoNotCall) return "do_not_call";
  if (!withinCallWindow(AI_CALL_WINDOW.start, AI_CALL_WINDOW.end, input.now))
    return "outside_window";
  return null;
}

export interface AiCallVariablesInput {
  borrowerName: string;
  lenderName: string;
  agencyName: string;
  amountDue: number | null;
  dueDate: string | null; // YYYY-MM-DD
  loanReference: string | null;
  language: AiLanguage;
  purpose: "reminder" | "overdue" | "broken_ptp";
  humanAvailable: boolean;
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
export function aiCallVariables(v: AiCallVariablesInput): Record<string, string> {
  const due =
    v.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(v.dueDate) ? v.dueDate.split("-").map(Number) : null;
  const ref = (v.loanReference ?? "").replace(/\s+/g, "");
  return {
    borrower_name: v.borrowerName.trim(),
    lender_name: v.lenderName.trim(),
    agency_name: v.agencyName.trim(),
    amount_due:
      v.amountDue != null && Number.isFinite(v.amountDue)
        ? Math.round(v.amountDue).toLocaleString("en-IN")
        : "",
    due_date: due ? `${due[2]} ${MONTHS[due[1] - 1]} ${due[0]}` : "",
    loan_last4: ref.slice(-4),
    preferred_language: v.language,
    call_purpose: v.purpose,
    human_available: v.humanAvailable ? "yes" : "no",
  };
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
  outcome: "promised" | "paid" | "callback" | "dispute" | "refused" | "no_answer";
  /** The AI's own word, kept for the report ("not_borrower", "transferred", …). */
  aiOutcome: string;
  promiseAmount: number | null;
  promiseDate: string | null;
  callbackAt: string | null;
  needsHuman: boolean;
  summary: string;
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
  switch (word) {
    case "ptp": {
      const amount = Number((v.ptp_amount ?? "").replace(/[^\d.]/g, ""));
      const date = v.ptp_date ?? "";
      const ok =
        amount > 0 &&
        /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        daysBetween(today, date) >= 0 &&
        daysBetween(today, date) <= 30;
      return ok
        ? { ...base, outcome: "promised", promiseAmount: amount, promiseDate: date }
        : { ...base, outcome: "callback", needsHuman: true, aiOutcome: "ptp_unclear" };
    }
    case "paid":
      // The borrower's word only — never a payment row. A person checks it.
      return { ...base, outcome: "paid", needsHuman: true };
    case "callback": {
      const at = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(v.callback_time ?? "")
        ? v.callback_time
        : null;
      return { ...base, outcome: "callback", callbackAt: at };
    }
    case "dispute":
      return { ...base, outcome: "dispute", needsHuman: true };
    case "refused":
      return { ...base, outcome: "refused", needsHuman: true };
    case "transferred":
      return { ...base, outcome: "callback", needsHuman: true };
    case "wrong_number":
    case "not_borrower":
      return { ...base, outcome: "no_answer", needsHuman: true };
    default:
      return { ...base, outcome: "no_answer" };
  }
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
