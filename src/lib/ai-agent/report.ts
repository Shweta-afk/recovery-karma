// The AI Report (2026-12-18): what the AI's calls did, and what people did with those borrowers
// afterwards, so neither gets the other's credit. Pure; tested in scripts/ai-handoffs.test.ts.
import { istDayKey } from "../monthly-trend";
import { askedForSettlement } from "./transcript";
import type { HandoffReason } from "./handoff-rules";

export interface ReportCall {
  debtor_id: string;
  created_at: string;
  language: string;
  status: string;
  ai_outcome: string | null;
  outcome: string | null;
  promise_amount: number | string | null;
  promise_date: string | null;
  billed_minutes: number | null;
  duration_seconds: number | null;
  summary: string | null;
  transcript: unknown;
}
export interface ReportHandoff {
  debtor_id: string;
  reason: HandoffReason;
  status: "open" | "assigned" | "dismissed";
  assigned_agent_id: string | null;
  created_at: string;
  decided_at: string | null;
}
/** A person's call. */
export interface ReportHumanCall {
  debtor_id: string;
  agent_id: string;
  outcome: string | null;
  created_at: string;
}
export interface ReportPayment {
  debtor_id: string;
  amount: number | string;
  received_at: string;
}
export interface ReportInput {
  calls: ReportCall[];
  handoffs: ReportHandoff[];
  humanCalls: ReportHumanCall[];
  payments: ReportPayment[];
  borrowers: Map<string, { name: string; loan: string }>;
  agents: Map<string, string>;
}

export interface BorrowerRow {
  debtorId: string;
  name: string;
  loan: string;
  aiCalls: number;
  lastAiCall: string;
  aiResult: string;
  askedSettlement: boolean;
  summary: string | null;
  givenTo: string | null;
  givenAt: string | null;
  /** The last person who spoke to them after the AI did. */
  agentSpoke: string | null;
  agentResult: string | null;
  collectedByAi: number;
  collectedWithAgent: number;
}

export interface AgentRow {
  agentId: string;
  name: string;
  received: number;
  spokeTo: number;
  agreed: number;
  collected: number;
}

export interface AiReport {
  calls: number;
  answered: number;
  /** Answered calls where the borrower themself talked it through. */
  conversations: number;
  minutes: number;
  promises: number;
  promised: number;
  settlementAsked: number;
  given: number;
  waiting: number;
  collectedByAi: number;
  collectedWithAgent: number;
  results: { result: string; calls: number }[];
  languages: { language: string; calls: number; answered: number }[];
  agents: AgentRow[];
  borrowers: BorrowerRow[];
}

const NO_TALK = new Set([
  "not_borrower",
  "wrong_number",
  "ended_early",
  "no_conversation",
  "voicemail",
]);
/** Someone picked up (the same rule as everywhere else: anything but these two). */
const isContact = (o: string | null) => !!o && o !== "no_answer" && o !== "voicemail";
const AGREED = new Set(["promised", "settlement", "paid", "partial_paid"]);

/** One word for how a call went. */
export const resultOf = (c: Pick<ReportCall, "status" | "ai_outcome" | "outcome">): string =>
  c.status === "connected" ? (c.ai_outcome ?? c.outcome ?? "no_conversation") : c.status;

export function buildAiReport(x: ReportInput): AiReport {
  const by = <T extends { debtor_id: string }>(rows: T[], at: (r: T) => string) => {
    const m = new Map<string, T[]>();
    for (const r of [...rows].sort((a, b) => at(a).localeCompare(at(b))))
      m.set(r.debtor_id, [...(m.get(r.debtor_id) ?? []), r]);
    return m;
  };
  const calls = by(x.calls, (c) => c.created_at);
  const handoffs = by(x.handoffs, (h) => h.created_at);
  const human = by(
    x.humanCalls.filter((c) => isContact(c.outcome)),
    (c) => c.created_at,
  );
  const payments = by(x.payments, (p) => p.received_at);
  const nameOf = (id: string | null | undefined) =>
    id ? (x.agents.get(id) ?? "Someone who left") : null;

  const agents = new Map<string, AgentRow>();
  const borrowers = [...calls].map(([id, cs]): BorrowerRow => {
    const answered = cs.filter((c) => c.status === "connected");
    const last = answered.at(-1) ?? cs.at(-1)!;
    // Credit starts with the AI's first real conversation; nothing before it is the AI's doing.
    const start = answered.find((c) => !NO_TALK.has(resultOf(c)))?.created_at;
    const after = start ? (human.get(id) ?? []).filter((c) => c.created_at > start) : [];
    const given = (handoffs.get(id) ?? []).filter((h) => h.status === "assigned").at(-1);
    let alone = 0;
    let withAgent = 0;
    const paidTo = new Map<string, number>();
    for (const p of start ? (payments.get(id) ?? []) : []) {
      // A payment carries a day, not a time of day.
      const day = istDayKey(p.received_at);
      if (day < istDayKey(start!)) continue;
      const amount = Number(p.amount) || 0;
      const closer = after.filter((c) => istDayKey(c.created_at) <= day).at(-1);
      if (!closer) alone += amount;
      else {
        withAgent += amount;
        paidTo.set(closer.agent_id, (paidTo.get(closer.agent_id) ?? 0) + amount);
      }
    }
    const row = (agentId: string): AgentRow => {
      if (!agents.has(agentId))
        agents.set(agentId, {
          agentId,
          name: nameOf(agentId)!,
          received: 0,
          spokeTo: 0,
          agreed: 0,
          collected: 0,
        });
      return agents.get(agentId)!;
    };
    if (given?.assigned_agent_id) row(given.assigned_agent_id).received++;
    for (const agentId of new Set(after.map((c) => c.agent_id))) {
      const r = row(agentId);
      r.spokeTo++;
      if (after.some((c) => c.agent_id === agentId && AGREED.has(c.outcome ?? ""))) r.agreed++;
    }
    for (const [agentId, amount] of paidTo) row(agentId).collected += amount;
    return {
      debtorId: id,
      name: x.borrowers.get(id)?.name ?? "Borrower",
      loan: x.borrowers.get(id)?.loan ?? "",
      aiCalls: cs.length,
      lastAiCall: last.created_at,
      aiResult: resultOf(last),
      askedSettlement: answered.some((c) => askedForSettlement(c.transcript)),
      summary: last.summary,
      givenTo: nameOf(given?.assigned_agent_id),
      givenAt: given?.decided_at ?? null,
      agentSpoke: nameOf(after.at(-1)?.agent_id),
      agentResult: after.at(-1)?.outcome ?? null,
      collectedByAi: alone,
      collectedWithAgent: withAgent,
    };
  });

  const answered = x.calls.filter((c) => c.status === "connected");
  const promises = answered.filter((c) => c.outcome === "promised");
  const tally = (key: (c: ReportCall) => string) => {
    const m = new Map<string, ReportCall[]>();
    for (const c of x.calls) m.set(key(c), [...(m.get(key(c)) ?? []), c]);
    return [...m].sort((a, b) => b[1].length - a[1].length);
  };
  const sum = (f: (b: BorrowerRow) => number) => borrowers.reduce((n, b) => n + f(b), 0);
  return {
    calls: x.calls.length,
    answered: answered.length,
    conversations: answered.filter((c) => !NO_TALK.has(resultOf(c))).length,
    minutes: x.calls.reduce((n, c) => n + (c.billed_minutes ?? 0), 0),
    promises: promises.length,
    promised: promises.reduce((n, c) => n + (Number(c.promise_amount) || 0), 0),
    settlementAsked: borrowers.filter((b) => b.askedSettlement).length,
    given: borrowers.filter((b) => b.givenTo).length,
    waiting: x.handoffs.filter((h) => h.status === "open").length,
    collectedByAi: sum((b) => b.collectedByAi),
    collectedWithAgent: sum((b) => b.collectedWithAgent),
    results: tally(resultOf).map(([result, c]) => ({ result, calls: c.length })),
    languages: tally((c) => c.language).map(([language, c]) => ({
      language,
      calls: c.length,
      answered: c.filter((r) => r.status === "connected").length,
    })),
    agents: [...agents.values()].sort((a, b) => b.received - a.received || b.spokeTo - a.spokeTo),
    borrowers: borrowers.sort((a, b) => b.lastAiCall.localeCompare(a.lastAiCall)),
  };
}
