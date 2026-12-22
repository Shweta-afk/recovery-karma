// Pure rules for AI calls started from Call Queue (pilot, 2026-12-16): what the AI is told about an
// account, and how its result is written on the borrower. I/O is in queue.server.ts.
// Tested in scripts/ai-call-queue.test.ts.

import { createHash } from "node:crypto";
import { TOO_ILL } from "./history";
import { AI_LANGUAGES, type AiLanguage } from "./languages";
export { AI_QUEUE_MAX, AI_QUEUE_KEEP_DAYS } from "./live-rules";
import type { AiCallVariablesInput, AiOutcome, SarvamCallStatus } from "./sarvam-rules";

export interface QueueAccount {
  name: string;
  loan_reference: string | null;
  loan_amount: number | string | null;
  outstanding_balance: number | string | null;
  principal_amount: number | string | null;
  dpd: number | null;
  extra: Record<string, unknown> | null;
}

/** The bank file's value under the first column whose name matches. */
function column(extra: QueueAccount["extra"], name: RegExp): string {
  for (const [k, v] of Object.entries(extra ?? {}))
    if (name.test(k.trim()) && v != null && String(v).trim()) return String(v).trim();
  return "";
}

function money(v: unknown): number | null {
  const n =
    typeof v === "number" ? v : Number(String(v ?? "").replace(/[₹,\s]|rs\.?/gi, "") || NaN);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** YYYY-MM-DD or day-first DD/MM/YYYY. Anything else is unknown: the AI then names no date. */
export function dueDateOf(raw: string): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(raw);
  if (!iso && !dmy) return null;
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : [dmy![3], dmy![2], dmy![1]];
  const day = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const t = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === day ? day : null;
}

/** The account's own language if the AI speaks it, else Hindi (the AI follows the borrower). */
export function languageOf(extra: QueueAccount["extra"]): AiLanguage {
  const said = column(extra, /^(preferred\s*)?language$/i).toLowerCase();
  const hit = Object.entries(AI_LANGUAGES).find(
    ([code, name]) => said === code || said === name.toLowerCase(),
  );
  return (hit?.[0] as AiLanguage | undefined) ?? "hi";
}

export function accountInput(
  a: QueueAccount,
  bankName: string,
  agencyName: string,
): AiCallVariablesInput {
  const amountDue =
    money(column(a.extra, /^(total\s*)?(amount\s*due|due\s*amount|overdue(\s*amount)?)$/i)) ??
    money(a.outstanding_balance) ??
    money(a.loan_amount);
  const principal =
    money(a.principal_amount) ?? money(column(a.extra, /^(pos|principal(\s*outstanding)?)$/i));
  return {
    borrowerName: a.name,
    lenderName: bankName,
    agencyName,
    amountDue,
    dueDate: dueDateOf(column(a.extra, /^(emi\s*)?due\s*date$/i)),
    // Only an amount a person put in the file. The AI never works one out.
    settlementOffer: money(column(a.extra, /^settlement\s*(offer|amount)$/i)),
    // Told only when it is more than the amount due. A smaller one is already inside that amount, and
    // the AI gave a borrower both as "what is left": 35,000, then 20,000 (2026-12-18).
    principalOutstanding: principal && principal > (amountDue ?? 0) ? principal : null,
    loanReference: a.loan_reference,
    language: languageOf(a.extra),
    purpose: (a.dpd ?? 0) > 0 ? "overdue" : "reminder",
    humanAvailable: false,
  };
}

/** Most times the AI rings a real borrower in one day. */
export const AI_CALLS_PER_DAY = 2;
const NOT_SPOKEN = new Set(["no_answer", "voicemail"]);

/** Why a real borrower may not be rung by the AI (again) today, or null. Test accounts are exempt. */
export function enoughForToday(
  today: { outcome: string; call_type: string | null }[],
  /** They asked to be called back today, and it is time (callbackDueNow). */
  callbackDue = false,
): string | null {
  if (!callbackDue && today.some((c) => !NOT_SPOKEN.has(c.outcome)))
    return "Already spoken to today.";
  if (today.filter((c) => c.call_type === "bot").length >= AI_CALLS_PER_DAY)
    return `The AI already rang them ${AI_CALLS_PER_DAY} times today.`;
  return null;
}

export interface AiCallLog {
  outcome:
    | "promised"
    | "settlement"
    | "callback"
    | "dispute"
    | "refused"
    | "wrong_number"
    | "deceased"
    | "no_answer"
    | "voicemail";
  reason: string | null;
  promiseAmount: number | null;
  promiseDate: string | null;
  callbackDate: string | null;
  callbackTime: string | null;
  notes: string;
}

/** The borrower's call record for an AI result, or null when no call reached them. "Paid" is only
 *  the borrower's word, so it is a call back to check it — never Paid, never a payment. */
export function callLogFor(status: SarvamCallStatus, o: AiOutcome): AiCallLog | null {
  if (status === "failed") return null;
  const [date, time] = o.callbackAt?.split(" ") ?? [null, null];
  const said: string[] = [];
  if (o.summary) said.push(o.summary);
  if (o.outcome === "settlement" && o.promiseAmount)
    said.push(
      `Settlement ₹${o.promiseAmount.toLocaleString("en-IN")} by ${o.promiseDate}: needs approval.`,
    );
  if (o.callbackAt) said.push(`Call back agreed for ${o.callbackAt}.`);
  const log: AiCallLog = {
    outcome: "no_answer",
    reason: null,
    promiseAmount: null,
    promiseDate: null,
    callbackDate: null,
    callbackTime: null,
    notes: `AI call. ${said.join(" ")}`.trim(),
  };
  const callBack = (reason: string): AiCallLog => ({
    ...log,
    outcome: "callback",
    reason,
    callbackDate: date,
    callbackTime: time ?? null,
  });
  if (status === "busy") return { ...log, reason: "Busy" };
  if (status === "no_answer") return { ...log, reason: "Ringing" };
  if (o.outcome === "deceased")
    return {
      ...log,
      outcome: "deceased",
      notes: `AI call. Told the borrower has died: please check. ${said.join(" ")}`.trim(),
    };
  if (o.aiOutcome === "medical") return callBack(TOO_ILL);
  if (o.aiOutcome === "voicemail") return { ...log, outcome: "voicemail" };
  if (o.aiOutcome === "wrong_number") return { ...log, outcome: "wrong_number" };
  if (o.aiOutcome === "not_borrower") return callBack("Third Party Call Back");
  switch (o.outcome) {
    case "promised":
      return {
        ...log,
        outcome: "promised",
        reason: "PTP",
        promiseAmount: o.promiseAmount,
        promiseDate: o.promiseDate,
      };
    case "paid":
      return {
        ...callBack("Supervisor Follow Up"),
        notes:
          `AI call. Says it is already paid${o.aiOutcome === "wrong_number_unclear" ? ", then said wrong number" : ""}: please check. ${said.join(" ")}`.trim(),
      };
    case "callback":
      return callBack(
        o.aiOutcome === "ended_early"
          ? "Disconnected – Purpose of Call Shared Partially"
          : "Call Back",
      );
    case "settlement":
      return { ...log, outcome: "settlement", reason: "Settlement Proposed" };
    case "dispute":
      return { ...log, outcome: "dispute" };
    case "refused":
      return { ...log, outcome: "refused" };
    default:
      return log;
  }
}

/** A fixed id for a second row made from the same AI call, so a repeated result can't double it. */
export function derivedId(aiCallId: string, what: string): string {
  const h = createHash("sha256").update(`${aiCallId}:${what}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export interface RunningCall {
  status: string;
  created_at: string;
  bridge_started_at: string | null;
  bridge_ended_at: string | null;
}

const OVER = new Set(["connected", "no_answer", "busy", "failed", "error"]);

/** What became of the call the AI is on: still going, over, or given up on (no result came). */
export function callState(c: RunningCall, now: number): "going" | "over" | "lost" {
  if (OVER.has(c.status)) return "over";
  const mins = (iso: string) => (now - Date.parse(iso)) / 60_000;
  if (c.bridge_ended_at) return mins(c.bridge_ended_at) > 3 ? "lost" : "going";
  if (!c.bridge_started_at) return mins(c.created_at) > 4 ? "lost" : "going";
  return mins(c.created_at) > 15 ? "lost" : "going";
}

/** Teams take turns on the AI lines (user, 2026-12-22): of the portfolios with accounts waiting,
 *  the one whose last AI call started longest ago goes next (never started = first). Ties keep the
 *  given order. */
export function nextPortfolioTurn(
  waiting: { portfolioId: string; lastStartedAt: string | null }[],
): string | null {
  let best: { portfolioId: string; at: number } | null = null;
  for (const w of waiting) {
    const at = w.lastStartedAt ? Date.parse(w.lastStartedAt) : -Infinity;
    if (!best || at < best.at) best = { portfolioId: w.portfolioId, at };
  }
  return best?.portfolioId ?? null;
}
