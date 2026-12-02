// Incoming calls (Admin / Manager → Incoming Calls, 2026-12-02). Pure rules, no I/O; tested in
// scripts/incoming-calls.test.ts. The server (incoming-calls.server.ts) reads the call ledger.
import { normalisePhone } from "./guard-rules";

/**
 * Was an incoming call picked up? SkyCRM does not always send an answer time, so a call the
 * ledger closed as `completed` (or still `connected`) counts as answered too. Before 2026-12-02
 * the missed-call lists used `answered_at IS NULL` alone, so completed calls with no answer time
 * showed as missed. The SQL twin is MISSED_STATUS_FILTER below — change them together.
 */
export function isInboundAnswered(r: {
  status: string | null;
  answeredAt: string | null;
}): boolean {
  return r.answeredAt != null || r.status === "completed" || r.status === "connected";
}

/** PostgREST filter for "not answered by status" — pair with `.is("answered_at", null)`. */
export const MISSED_STATUS_FILTER = "status.is.null,status.not.in.(completed,connected)";

export type InboundResult = "answered" | "missed" | "ringing";

export interface InboundLedgerRow {
  id: string;
  phone: string;
  startedAt: string;
  endedAt: string | null;
  answeredAt: string | null;
  status: string | null;
  durationSeconds: number | null;
  didNumber: string | null;
  agentId: string | null;
  agentName: string | null;
  debtorId: string | null;
  callbackDoneAt: string | null;
}

export interface IncomingCall extends Omit<InboundLedgerRow, "callbackDoneAt"> {
  result: InboundResult;
  /** Talk seconds, for answered calls only (on a missed call the ledger figure is ringing). */
  talkSeconds: number | null;
  /** Missed calls: when someone at the company first called the number back (or cleared it). */
  calledBackAt: string | null;
  debtorName: string | null;
  loanReference: string | null;
}

export function inboundResult(r: InboundLedgerRow): InboundResult {
  if (isInboundAnswered(r)) return "answered";
  return r.endedAt ? "missed" : "ringing";
}

/** First outbound call to the same number at or after `at`, or null. */
export function firstCallbackAfter(
  phone: string,
  at: string,
  outbound: Array<{ phone: string; startedAt: string }>,
): string | null {
  const key = normalisePhone(phone);
  let best: string | null = null;
  for (const o of outbound) {
    if (normalisePhone(o.phone) !== key || o.startedAt < at) continue;
    if (!best || o.startedAt < best) best = o.startedAt;
  }
  return best;
}

export function buildIncomingCalls(
  rows: InboundLedgerRow[],
  outbound: Array<{ phone: string; startedAt: string }>,
  debtors: Map<string, { name: string; loanReference: string | null }>,
): IncomingCall[] {
  return rows
    .map((r) => {
      const result = inboundResult(r);
      const back =
        result === "missed"
          ? (firstCallbackAfter(r.phone, r.startedAt, outbound) ?? r.callbackDoneAt)
          : null;
      const d = r.debtorId ? debtors.get(r.debtorId) : undefined;
      const { callbackDoneAt: _skip, ...rest } = r;
      return {
        ...rest,
        result,
        talkSeconds: result === "answered" ? (r.durationSeconds ?? null) : null,
        calledBackAt: back,
        debtorName: d?.name ?? null,
        loanReference: d?.loanReference ?? null,
      };
    })
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export interface IncomingSummary {
  total: number;
  answered: number;
  missed: number;
  calledBack: number;
  waiting: number;
  /** Median minutes from a missed call to its call back; null when none were called back. */
  medianCallbackMinutes: number | null;
  /** Distinct callers whose latest call was missed and who have not been called back. */
  callersWaiting: number;
}

export function summarise(calls: IncomingCall[]): IncomingSummary {
  const missed = calls.filter((c) => c.result === "missed");
  const back = missed.filter((c) => c.calledBackAt);
  const mins = back
    .map((c) => (Date.parse(c.calledBackAt!) - Date.parse(c.startedAt)) / 60_000)
    .sort((a, b) => a - b);
  const mid = mins.length
    ? mins.length % 2
      ? mins[(mins.length - 1) / 2]
      : (mins[mins.length / 2 - 1] + mins[mins.length / 2]) / 2
    : null;
  // Latest call per caller (calls are newest first).
  const latest = new Map<string, IncomingCall>();
  for (const c of calls) {
    const k = normalisePhone(c.phone);
    if (k.length === 10 && !latest.has(k)) latest.set(k, c);
  }
  return {
    total: calls.length,
    answered: calls.filter((c) => c.result === "answered").length,
    missed: missed.length,
    calledBack: back.length,
    waiting: missed.length - back.length,
    medianCallbackMinutes: mid == null ? null : Math.round(mid),
    callersWaiting: [...latest.values()].filter((c) => c.result === "missed" && !c.calledBackAt)
      .length,
  };
}

export const INCOMING_HEADERS = [
  "Date & time (IST)",
  "Caller",
  "Borrower",
  "Loan ID",
  "Number they dialled",
  "Result",
  "Taken by / rang",
  "Talk (sec)",
  "Called back at (IST)",
  "Minutes to call back",
];

export const istDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: "Asia/Kolkata",
  });

export const RESULT_LABEL: Record<InboundResult, string> = {
  answered: "Answered",
  missed: "Missed",
  ringing: "Ringing",
};

export function incomingXlsxRows(calls: IncomingCall[]) {
  return calls.map((c) => [
    istDateTime(c.startedAt),
    c.phone,
    c.debtorName,
    c.loanReference,
    c.didNumber,
    c.result === "missed"
      ? c.calledBackAt
        ? "Missed — called back"
        : "Missed — not called back"
      : RESULT_LABEL[c.result],
    c.agentName,
    c.talkSeconds,
    c.calledBackAt ? istDateTime(c.calledBackAt) : null,
    c.calledBackAt
      ? Math.round((Date.parse(c.calledBackAt) - Date.parse(c.startedAt)) / 60_000)
      : null,
  ]);
}
