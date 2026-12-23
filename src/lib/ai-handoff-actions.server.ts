// After AI calls (2026-12-18): the conversation on the borrower's page, giving accounts to agents,
// and the AI Report. Every read is limited to what the caller can already see.
import { createServerFn } from "@tanstack/react-start";
import { idSchema, tokenSchema, z } from "./schemas";
import { getSupabaseAdmin, verifyCaller, type VerifiedCaller } from "./supabase-admin.server";
import { enforceRateLimit } from "./rate-limit.server";
import { aiPortfolioNames, aiPortfolios, asCaller, recordingsOf } from "./ai-agent/access.server";
import { giveToAgent, teamFor } from "./ai-agent/handoffs.server";
import type { HandoffReason } from "./ai-agent/handoff-rules";
import { buildAiReport, type AiReport, type ReportCall } from "./ai-agent/report";
import { languageName } from "./ai-agent/languages";
import { transcriptLines, type AiTranscriptLine } from "./ai-agent/transcript";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

export interface AiConversation {
  id: string;
  at: string;
  status: string;
  outcome: string | null;
  seconds: number | null;
  language: string;
  summary: string | null;
  promiseAmount: number | null;
  promiseDate: string | null;
  callbackAt: string | null;
  transcript: AiTranscriptLine[];
  /** For RecordingAudio; null when no recording is stored. */
  recording: string | null;
  /** Who the account was given to because of this call. */
  givenTo: string | null;
}

/** A borrower's AI calls, newest first, for whoever can see the borrower. */
export const getAiConversations = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, debtorId: idSchema }).parse(d),
  )
  .handler(async ({ data }): Promise<AiConversation[]> => {
    const caller = await verifyCaller(data.accessToken);
    if (!caller) throw new Error("Please sign in again.");
    const { data: seen } = await asCaller(data.accessToken)
      .from("debtors")
      .select("id")
      .eq("id", data.debtorId)
      .maybeSingle();
    if (!seen) return [];
    const { data: rows, error } = await db()
      .from("ai_calls")
      .select(
        "id, created_at, status, outcome, ai_outcome, duration_seconds, language, summary, promise_amount, promise_date, callback_at, transcript, ledger_id, ai_handoffs(status, agents!ai_handoffs_assigned_agent_id_fkey(name))",
      )
      .eq("client_id", caller.clientId)
      .eq("debtor_id", data.debtorId)
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw new Error("Could not load the AI conversations. Please try again.");
    const calls = (rows ?? []) as {
      id: string;
      created_at: string;
      status: string;
      outcome: string | null;
      ai_outcome: string | null;
      duration_seconds: number | null;
      language: string;
      summary: string | null;
      promise_amount: number | null;
      promise_date: string | null;
      callback_at: string | null;
      transcript: unknown;
      ledger_id: string | null;
      ai_handoffs: { status: string; agents: { name: string } | null }[];
    }[];
    const recordings = await recordingsOf(
      calls.map((r) => r.ledger_id),
      caller.clientId,
    );
    return calls.map((r) => ({
      id: r.id,
      at: r.created_at,
      status: r.status,
      outcome: r.ai_outcome ?? r.outcome,
      seconds: r.duration_seconds,
      language: languageName(r.language),
      summary: r.summary,
      promiseAmount: r.promise_amount,
      promiseDate: r.promise_date,
      callbackAt: r.callback_at,
      transcript: transcriptLines(r.transcript),
      recording: recordings.get(r.ledger_id ?? "") ?? null,
      givenTo: r.ai_handoffs?.find((h) => h.status === "assigned")?.agents?.name ?? null,
    }));
  });

async function requireManager(
  token: string,
  /** The report: a company admin may read it too, and it keeps closed and switched-off portfolios. */
  report = false,
): Promise<VerifiedCaller & { agentId: string; portfolioIds: string[] }> {
  const c = await verifyCaller(token);
  if (!c?.agentId || (c.role !== "manager" && !(report && c.role === "admin")))
    throw new Error("Only the manager can do this.");
  const portfolioIds = await aiPortfolios(token, c.clientId, report);
  if (!portfolioIds.length) throw new Error("AI calls are not switched on for you.");
  return { ...c, agentId: c.agentId, portfolioIds };
}

export interface HandoffRow {
  id: string;
  debtorId: string;
  name: string;
  loan: string;
  reason: HandoffReason;
  summary: string | null;
  callbackAt: string | null;
  at: string;
  suggestedId: string | null;
  why: string | null;
  team: { id: string; name: string }[];
}

export const getAiHandoffs = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<{ automatic: boolean; rows: HandoffRow[] }> => {
    const c = await requireManager(data.accessToken);
    const [{ data: rows, error }, { data: pfs }, teams] = await Promise.all([
      db()
        .from("ai_handoffs")
        .select(
          "id, portfolio_id, debtor_id, reason, suggested_agent_id, suggested_why, created_at, debtors(name, loan_reference), ai_calls(summary, callback_at)",
        )
        .in("portfolio_id", c.portfolioIds)
        .eq("status", "open")
        .order("created_at", { ascending: false })
        .limit(200),
      db().from("ai_call_portfolios").select("auto_assign").in("portfolio_id", c.portfolioIds),
      Promise.all(c.portfolioIds.map(async (id) => [id, await teamFor(id)] as const)),
    ]);
    if (error) throw new Error("Could not load the accounts waiting for an agent.");
    const teamOf = new Map(teams);
    return {
      automatic: ((pfs ?? []) as { auto_assign: boolean }[]).some((p) => p.auto_assign),
      rows: (
        (rows ?? []) as {
          id: string;
          portfolio_id: string;
          debtor_id: string;
          reason: HandoffReason;
          suggested_agent_id: string | null;
          suggested_why: string | null;
          created_at: string;
          debtors: { name: string; loan_reference: string | null } | null;
          ai_calls: { summary: string | null; callback_at: string | null } | null;
        }[]
      ).map((r) => ({
        id: r.id,
        debtorId: r.debtor_id,
        name: r.debtors?.name ?? "Borrower",
        loan: r.debtors?.loan_reference ?? "",
        reason: r.reason,
        summary: r.ai_calls?.summary ?? null,
        callbackAt: r.ai_calls?.callback_at ?? null,
        at: r.created_at,
        suggestedId: r.suggested_agent_id,
        why: r.suggested_why,
        team: teamOf.get(r.portfolio_id) ?? [],
      })),
    };
  });

/** Gives the account to an agent, or (no agent) takes it off the list. */
export const decideAiHandoff = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({ accessToken: tokenSchema, handoffId: idSchema, agentId: idSchema.nullable() })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const c = await requireManager(data.accessToken);
    enforceRateLimit(`ai-handoff:${c.authUserId}`, 120, 60_000);
    const { data: mine } = await db()
      .from("ai_handoffs")
      .select("id")
      .eq("id", data.handoffId)
      .in("portfolio_id", c.portfolioIds)
      .maybeSingle();
    if (!mine) throw new Error("This account is no longer on the list.");
    if (data.agentId) await giveToAgent(data.handoffId, data.agentId, c.agentId);
    else {
      const { error } = await db()
        .from("ai_handoffs")
        .update({
          status: "dismissed",
          decided_by: c.agentId,
          decided_at: new Date().toISOString(),
        })
        .eq("id", data.handoffId)
        .eq("status", "open");
      if (error) throw new Error("Could not remove this account. Please try again.");
    }
    return { ok: true };
  });

export const setAiAutoAssign = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema, on: z.boolean() }).parse(d))
  .handler(async ({ data }) => {
    const c = await requireManager(data.accessToken);
    const { error } = await db()
      .from("ai_call_portfolios")
      .update({ auto_assign: data.on })
      .in("portfolio_id", c.portfolioIds);
    if (error) throw new Error("Could not change this. Please try again.");
    return { ok: true };
  });

const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const PAGE = 1000;

/** Every row of a query, page by page. */
async function all<T>(query: () => unknown): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await (
      query() as {
        range: (a: number, b: number) => Promise<{ data: T[] | null; error: unknown }>;
      }
    ).range(from, from + PAGE - 1);
    if (error) throw new Error("Could not build the AI report. Please try again.");
    out.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return out;
  }
}

/** Rows belonging to these borrowers, 100 borrowers at a time. */
async function forBorrowers<T>(ids: string[], query: (chunk: string[]) => unknown): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100)
    out.push(...(await all<T>(() => query(ids.slice(i, i + 100)))));
  return out;
}

export const getAiReport = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, from: daySchema, to: daySchema }).parse(d),
  )
  .handler(async ({ data }): Promise<AiReport> => {
    const c = await requireManager(data.accessToken, true);
    // Once real borrowers are called, test calls to our own phones stay out of the figures.
    const known = await aiPortfolioNames(c.portfolioIds);
    const real = known.filter((p) => !p.isTest).map((p) => p.id);
    const counted = real.length ? real : c.portfolioIds;
    enforceRateLimit(`ai-report:${c.authUserId}`, 30, 60_000);
    const start = new Date(`${data.from}T00:00:00+05:30`).toISOString();
    const end = new Date(
      new Date(`${data.to}T00:00:00+05:30`).getTime() + 86_400_000,
    ).toISOString();
    const calls = await all<
      ReportCall & { debtors: { name: string; loan_reference: string | null } }
    >(() =>
      db()
        .from("ai_calls")
        .select(
          "debtor_id, created_at, language, status, ai_outcome, outcome, promise_amount, promise_date, billed_minutes, duration_seconds, summary, transcript, debtors!inner(name, loan_reference, portfolio_id)",
        )
        .eq("client_id", c.clientId)
        .in("debtors.portfolio_id", counted)
        .gte("created_at", start)
        .lt("created_at", end)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true }),
    );
    const ids = [...new Set(calls.map((r) => r.debtor_id))];
    const [handoffs, humanCalls, payments, { data: people }] = await Promise.all([
      forBorrowers<never>(ids, (chunk) =>
        db()
          .from("ai_handoffs")
          .select("debtor_id, reason, status, assigned_agent_id, created_at, decided_at")
          .in("debtor_id", chunk)
          .gte("created_at", start)
          .order("id"),
      ),
      forBorrowers<never>(ids, (chunk) =>
        db()
          .from("call_logs")
          .select("debtor_id, agent_id, outcome, created_at")
          .in("debtor_id", chunk)
          .not("agent_id", "is", null)
          .gte("created_at", start)
          .order("id"),
      ),
      forBorrowers<never>(ids, (chunk) =>
        db()
          .from("payments")
          .select("debtor_id, amount, received_at")
          .in("debtor_id", chunk)
          .eq("status", "completed")
          .gte("received_at", start)
          .order("id"),
      ),
      db().from("agents").select("id, name").eq("client_id", c.clientId).limit(1000),
    ]);
    return buildAiReport({
      calls: calls.map((r) => ({ ...r, language: languageName(r.language) })),
      handoffs,
      humanCalls,
      payments,
      borrowers: new Map(
        calls.map((r) => [
          r.debtor_id,
          { name: r.debtors.name, loan: r.debtors.loan_reference ?? "" },
        ]),
      ),
      agents: new Map(
        ((people ?? []) as { id: string; name: string }[]).map((a) => [a.id, a.name]),
      ),
    });
  });
