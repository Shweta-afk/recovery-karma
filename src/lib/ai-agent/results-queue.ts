// Manager → Call Queue → AI Queue → "AI results" (user, 2026-12-22): every account the AI has called
// in a portfolio, by what the AI itself recorded on its latest call, next to the ordinary queue
// (which goes by the agents' dispositions). Pure and browser-safe; tested in
// scripts/ai-results-queue.test.ts. Data: getAiResults in ai-queue-actions.server.ts.

import { aiCallGroup, type AiCallGroup } from "./live-rules";

/** One AI call as the server reads it. */
export interface AiResultCall {
  debtorId: string;
  at: string;
  /** connected | no_answer | busy | failed | … */
  status: string;
  /** The AI's own word (ai_outcome), else SamvadX's outcome. */
  outcome: string | null;
  summary: string | null;
  seconds: number | null;
  promiseAmount: number | null;
  promiseDate: string | null;
  callbackAt: string | null;
  needsHuman: boolean;
}

/** One account in the AI results list: its latest AI call, and how often the AI has rung it. */
export interface AiResultRow extends AiResultCall {
  name: string;
  loan: string;
  amount: number | null;
  agent: string | null;
  calls: number;
  /** The AI has spoken with them on any call, not just the latest. */
  everTalked: boolean;
}

export const answered = (c: Pick<AiResultCall, "status">) => c.status === "connected";

/** Latest call per borrower (calls in any order), with counts. */
export function latestByBorrower(
  calls: AiResultCall[],
): Map<string, AiResultCall & { calls: number; everTalked: boolean }> {
  const out = new Map<string, AiResultCall & { calls: number; everTalked: boolean }>();
  for (const c of calls) {
    const talked = aiCallGroup(answered(c), c.outcome) === "talked";
    const had = out.get(c.debtorId);
    if (!had) {
      out.set(c.debtorId, { ...c, calls: 1, everTalked: talked });
      continue;
    }
    const n = had.calls + 1;
    const ever = had.everTalked || talked;
    out.set(
      c.debtorId,
      c.at > had.at ? { ...c, calls: n, everTalked: ever } : { ...had, calls: n, everTalked: ever },
    );
  }
  return out;
}

type Filter = { key: string; label: string; test: (r: AiResultRow) => boolean };

const word =
  (...w: string[]) =>
  (r: AiResultRow) =>
    !!r.outcome && w.includes(r.outcome);
const group = (g: AiCallGroup) => (r: AiResultRow) => aiCallGroup(answered(r), r.outcome) === g;

/** What the AI recorded, as filters. The first four are the call's group; an account is in exactly
 *  one of them. The rest are the AI's dispositions. */
export const AI_RESULT_FILTERS: Filter[] = [
  { key: "talked", label: "Conversation", test: group("talked") },
  { key: "no_talk", label: "Picked up, no conversation", test: group("no_talk") },
  { key: "voicemail", label: "Voicemail", test: group("voicemail") },
  { key: "no_answer", label: "No answer", test: group("no_answer") },
  { key: "promised", label: "Promised to pay", test: word("ptp") },
  { key: "settlement", label: "Settlement", test: word("settlement", "settlement_unclear") },
  { key: "paid", label: "Says paid", test: word("paid", "wrong_number_unclear") },
  {
    key: "callback",
    label: "Call back",
    test: word("callback", "ptp_unclear", "ended_early", "transferred"),
  },
  { key: "dispute", label: "Dispute", test: word("dispute") },
  { key: "refused", label: "Refused", test: word("refused") },
  { key: "not_borrower", label: "Someone else answered", test: word("not_borrower") },
  { key: "wrong_number", label: "Wrong number", test: word("wrong_number") },
  { key: "deceased", label: "Reported deceased", test: word("deceased") },
  { key: "medical", label: "Too ill to talk", test: word("medical") },
  { key: "person", label: "Needs a person", test: (r) => r.needsHuman },
];

export type AiResultFilter = (typeof AI_RESULT_FILTERS)[number]["key"];

export function inResultFilter(r: AiResultRow, key: string | null): boolean {
  if (!key) return true;
  return AI_RESULT_FILTERS.find((f) => f.key === key)?.test(r) ?? false;
}

export function countResultFilters(rows: AiResultRow[]): Record<string, number> {
  const n: Record<string, number> = {};
  for (const f of AI_RESULT_FILTERS) n[f.key] = rows.filter(f.test).length;
  return n;
}

/** "today" | "7d" | "all": rows whose latest AI call falls in it (IST days). */
export function inPeriod(r: Pick<AiResultRow, "at">, period: string, todayKey: string): boolean {
  if (period === "all") return true;
  const day = new Date(r.at).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  if (period === "today") return day === todayKey;
  const from = new Date(`${todayKey}T00:00:00+05:30`).getTime() - 6 * 86_400_000;
  return Date.parse(r.at) >= from;
}

/** Name or loan ID contains every word typed, any order, any case. */
export function matchesSearch(r: Pick<AiResultRow, "name" | "loan">, q: string): boolean {
  const hay = `${r.name} ${r.loan}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}
