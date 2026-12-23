// Call Queue's AI calls (pilot, 2026-12-16): which portfolios have them, handing accounts over,
// stopping, and how each one went. Every other company gets an empty answer and sees nothing.
import { createServerFn } from "@tanstack/react-start";
import { idSchema, tokenSchema, z } from "./schemas";
import { getSupabaseAdmin, verifyCaller } from "./supabase-admin.server";
import { enforceRateLimit } from "./rate-limit.server";
import { istDayKey } from "./monthly-trend";
import { todayIstKey } from "./date-filter";
import { AI_CALL_WINDOW } from "./ai-agent/sarvam-rules";
import { aiPortfolioNames, aiPortfolios, asCaller } from "./ai-agent/access.server";
import { withinCallWindow } from "./telephony/guard-rules";
import { AI_QUEUE_MAX } from "./ai-agent/queue-rules";
import { whyWaitingForScreen } from "./ai-agent/queue.server";
import { pauseRunning } from "./ai-agent/campaigns.server";
import { latestByBorrower, type AiResultCall, type AiResultRow } from "./ai-agent/results-queue";
import { aiCallPhase, type AiCallPhase } from "./ai-agent/live-rules";
import { hasLiveSound, requestBarge, watchCall, type LiveLine } from "./ai-agent/live.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

export interface AiQueueItem {
  id: string;
  debtorId: string;
  name: string;
  status: "waiting" | "calling" | "done" | "failed" | "stopped";
  reason: string | null;
  outcome: string | null;
  summary: string | null;
  promiseAmount: number | null;
  promiseDate: string | null;
  callbackAt: string | null;
  needsHuman: boolean;
  /** The borrower picked up. */
  answered: boolean;
  seconds: number | null;
  finishedAt: string | null;
}

/** The AI call going on now. */
export interface AiLiveCall {
  callId: string;
  debtorId: string;
  name: string;
  loanReference: string | null;
  amount: number;
  phase: AiCallPhase;
  startedAt: string;
  answeredAt: string | null;
  /** Its sound is reaching SamvadX, so it can be listened to and read. */
  canListen: boolean;
}

export interface AiLiveStatus {
  available: boolean;
  /** The one to show first: a conversation, else the newest. */
  call: AiLiveCall | null;
  /** Every AI call going on, one per AI line, newest first. */
  calls: AiLiveCall[];
  waiting: number;
  /** Why the waiting accounts aren't being called now (paused, hours, numbers…); null when they are. */
  noNumber?: string | null;
  /** Changes whenever an account starts or finishes: time to read the list again. */
  version: string;
}

export interface AiQueueView {
  /** Portfolios whose accounts the AI may call, of those the caller can see. Empty = AI is off. */
  portfolioIds: string[];
  /** The same, real ones first. isTest = made-up borrowers on our own phones. */
  portfolios: { id: string; name: string; isTest: boolean }[];
  items: AiQueueItem[];
}

const OFF: AiQueueView = { portfolioIds: [], portfolios: [], items: [] };

export const getAiQueue = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<AiQueueView> => {
    const caller = await verifyCaller(data.accessToken);
    // Managers and admins run the AI; an agent's Call Queue is unchanged.
    if (!caller || caller.role === "agent") return OFF;
    const portfolioIds = await aiPortfolios(data.accessToken, caller.clientId);
    if (!portfolioIds.length) return OFF;
    const today = todayIstKey();
    const dayStart = new Date(`${today}T00:00:00+05:30`).toISOString();
    // Today's calls, and accounts still waiting from an earlier day (they carry on at 8 am).
    const rows: unknown[] = [];
    for (let from = 0; from < 6000; from += 1000) {
      const { data: page } = await db()
        .from("ai_call_queue")
        .select(
          "id, debtor_id, status, reason, created_at, finished_at, position, debtors(name), ai_calls(outcome, ai_outcome, duration_seconds, summary, promise_amount, promise_date, callback_at, needs_human, status)",
        )
        .in("portfolio_id", portfolioIds)
        .or(
          `status.in.(waiting,calling),created_at.gte."${dayStart}",finished_at.gte."${dayStart}"`,
        )
        .order("created_at", { ascending: true })
        .order("position", { ascending: true })
        .range(from, from + 999);
      rows.push(...(page ?? []));
      if ((page ?? []).length < 1000) break;
    }
    const mine = rows as {
      id: string;
      debtor_id: string;
      status: AiQueueItem["status"];
      reason: string | null;
      created_at: string;
      finished_at: string | null;
      debtors: { name: string } | null;
      ai_calls: {
        outcome: string | null;
        ai_outcome: string | null;
        duration_seconds: number | null;
        summary: string | null;
        promise_amount: number | null;
        promise_date: string | null;
        callback_at: string | null;
        needs_human: boolean;
        status: string;
      } | null;
    }[];
    // Names and results only for accounts this person can open.
    const visible = new Set<string>();
    const ids = [...new Set(mine.map((r) => r.debtor_id))];
    // In batches: the ids travel in the address, which has a length limit.
    for (let i = 0; i < ids.length; i += 200) {
      const { data: open } = await asCaller(data.accessToken)
        .from("debtors")
        .select("id")
        .in("id", ids.slice(i, i + 200));
      for (const d of (open ?? []) as { id: string }[]) visible.add(d.id);
    }
    return {
      portfolioIds,
      portfolios: await aiPortfolioNames(portfolioIds),
      items: mine
        .filter((r) => visible.has(r.debtor_id))
        .map((r) => ({
          id: r.id,
          debtorId: r.debtor_id,
          name: r.debtors?.name ?? "Borrower",
          status: r.status,
          reason: r.reason,
          // The AI's own result: "outcome" calls a voicemail or a silent pick-up "no answer".
          outcome: r.ai_calls?.ai_outcome ?? r.ai_calls?.outcome ?? null,
          summary: r.ai_calls?.summary ?? null,
          promiseAmount: r.ai_calls?.promise_amount ?? null,
          promiseDate: r.ai_calls?.promise_date ?? null,
          callbackAt: r.ai_calls?.callback_at ?? null,
          needsHuman: r.ai_calls?.needs_human ?? false,
          answered: r.ai_calls?.status === "connected",
          seconds: r.ai_calls?.duration_seconds ?? null,
          finishedAt: r.finished_at,
        })),
    };
  });

const mayWatch = new Map<string, number>();

/** The caller can open this borrower (their own access, RLS), remembered for ten minutes. */
async function canOpen(token: string, authUserId: string, debtorId: string): Promise<boolean> {
  const key = `${authUserId} ${debtorId}`;
  if ((mayWatch.get(key) ?? 0) > Date.now()) return true;
  const { data } = await asCaller(token)
    .from("debtors")
    .select("id")
    .eq("id", debtorId)
    .maybeSingle();
  if (!data) return false;
  if (mayWatch.size > 2000) mayWatch.clear();
  mayWatch.set(key, Date.now() + 10 * 60_000);
  return true;
}

/** Small and asked for every few seconds on every manager page: the call going on and how many wait. */
export const getAiLive = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<AiLiveStatus> => {
    const off: AiLiveStatus = {
      available: false,
      call: null,
      calls: [],
      waiting: 0,
      version: "",
    };
    const caller = await verifyCaller(data.accessToken);
    if (!caller || caller.role === "agent") return off;
    const portfolioIds = await aiPortfolios(data.accessToken, caller.clientId);
    if (!portfolioIds.length) return off;
    const { data: rows, error } = await db()
      .from("ai_call_queue")
      .select(
        "id, debtor_id, status, started_at, finished_at, ai_call_id, debtors(name, loan_reference, outstanding_balance), ai_calls(id, bridge_started_at, bridge_ended_at, ended_at, ledger_id)",
      )
      .in("portfolio_id", portfolioIds)
      .eq("status", "calling")
      .order("started_at", { ascending: false })
      .limit(12);
    if (error) throw new Error("Could not read the AI calls.");
    const [{ count }, { data: last }] = await Promise.all([
      db()
        .from("ai_call_queue")
        .select("id", { count: "exact", head: true })
        .in("portfolio_id", portfolioIds)
        .eq("status", "waiting"),
      db()
        .from("ai_call_queue")
        .select("id")
        .in("portfolio_id", portfolioIds)
        .not("finished_at", "is", null)
        .order("finished_at", { ascending: false })
        .limit(1),
    ]);
    const going = (rows ?? []) as {
      id: string;
      debtor_id: string;
      started_at: string;
      debtors: { name: string; loan_reference: string | null; outstanding_balance: number };
      ai_calls: {
        id: string;
        bridge_started_at: string | null;
        bridge_ended_at: string | null;
        ended_at: string | null;
        ledger_id: string | null;
      } | null;
    }[];
    const ledgerIds = going.map((r) => r.ai_calls?.ledger_id).filter(Boolean) as string[];
    const answered = new Map<string, string | null>();
    if (ledgerIds.length) {
      const { data: lines } = await db()
        .from("telephony_calls")
        .select("id, answered_at")
        .in("id", ledgerIds);
      for (const l of (lines ?? []) as { id: string; answered_at: string | null }[])
        answered.set(l.id, l.answered_at);
    }
    const calls: AiLiveCall[] = [];
    for (const r of going) {
      if (!(await canOpen(data.accessToken, caller.authUserId, r.debtor_id))) continue;
      const answeredAt = answered.get(r.ai_calls?.ledger_id ?? "") ?? null;
      calls.push({
        callId: r.ai_calls?.id ?? "",
        debtorId: r.debtor_id,
        name: r.debtors.name,
        loanReference: r.debtors.loan_reference,
        amount: Number(r.debtors.outstanding_balance ?? 0),
        phase: aiCallPhase({
          bridgeStartedAt: r.ai_calls?.bridge_started_at ?? null,
          answeredAt,
          endedAt: r.ai_calls?.bridge_ended_at ?? r.ai_calls?.ended_at ?? null,
        }),
        startedAt: r.started_at,
        answeredAt,
        canListen: !!r.ai_calls && hasLiveSound(r.ai_calls.id),
      });
    }
    return {
      available: true,
      call: calls.find((c) => c.phase === "talking") ?? calls[0] ?? null,
      calls,
      waiting: count ?? 0,
      noNumber: count ? await whyWaitingForScreen(caller.clientId) : null,
      version: `${going.map((r) => r.id).join(",")} ${count ?? 0} ${last?.[0]?.id ?? ""}`,
    };
  });

/** The sound since `from` and the words so far of the call going on. `from` null = words only,
 *  -1 = start listening from now. */
export const watchAiCall = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        callId: idSchema,
        debtorId: idSchema,
        from: z.number().int().min(-1).nullable(),
      })
      .parse(d),
  )
  .handler(
    async ({
      data,
    }): Promise<{
      sound: string;
      next: number;
      seconds: number;
      lines: LiveLine[];
      ended: boolean;
      wordsOff: boolean;
    } | null> => {
      const caller = await verifyCaller(data.accessToken);
      if (!caller || (caller.role !== "manager" && caller.role !== "admin"))
        throw new Error("Only managers and admins can listen to AI calls.");
      if (!(await canOpen(data.accessToken, caller.authUserId, data.debtorId)))
        throw new Error("You can't open this borrower.");
      return watchCall(data.callId, caller.clientId, data.debtorId, data.from);
    },
  );

/** Barge in (user, 2026-12-22): rings the manager's own phone; when they answer they are joined to
 *  the borrower and the AI leaves the call. */
export const bargeAiCall = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, callId: idSchema, debtorId: idSchema }).parse(d),
  )
  .handler(async ({ data }): Promise<{ extension: string }> => {
    const caller = await verifyCaller(data.accessToken);
    if (!caller || (caller.role !== "manager" && caller.role !== "admin"))
      throw new Error("Only managers and admins can barge in on AI calls.");
    if (!(await canOpen(data.accessToken, caller.authUserId, data.debtorId)))
      throw new Error("You can't open this borrower.");
    const { data: me } = await db()
      .from("agents")
      .select("agent_extension")
      .eq("id", caller.agentId)
      .maybeSingle();
    const extension = (me as { agent_extension: string | null } | null)?.agent_extension ?? "";
    if (!/^\d{3,6}$/.test(extension))
      throw new Error("You need a calling extension on SamvadX to barge in.");
    if (!requestBarge(data.callId, caller.clientId, data.debtorId, extension))
      throw new Error("This AI call has already ended.");
    console.info(`[ai-live] barge on ${data.callId} by ${caller.agentId}`);
    return { extension };
  });

/** Hands accounts to the AI, in the order given. Returns how many were added. */
export const addToAiQueue = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        debtorIds: z.array(idSchema).min(1).max(AI_QUEUE_MAX),
      })
      .parse(d),
  )
  .handler(async ({ data }): Promise<{ added: number; alreadyWaiting: number }> => {
    const caller = await verifyCaller(data.accessToken);
    if (!caller?.agentId) throw new Error("Please sign in again.");
    if (caller.role === "agent") throw new Error("Only a manager can start AI calls.");
    enforceRateLimit(`ai-queue:${caller.authUserId}`, 30, 60_000);
    const portfolioIds = await aiPortfolios(data.accessToken, caller.clientId);
    if (!portfolioIds.length) throw new Error("AI calls are not switched on for these accounts.");
    // Added outside 8 am–8 pm, they wait for the morning.
    const byId = new Map<string, string>();
    const asked = [...new Set(data.debtorIds)];
    // In batches: the ids travel in the address, which has a length limit.
    for (let i = 0; i < asked.length; i += 200) {
      const { data: seen, error } = await asCaller(data.accessToken)
        .from("debtors")
        .select("id, portfolio_id")
        .in("id", asked.slice(i, i + 200))
        .in("portfolio_id", portfolioIds);
      if (error) throw new Error("Could not read these accounts.");
      for (const d of (seen ?? []) as { id: string; portfolio_id: string }[])
        byId.set(d.id, d.portfolio_id);
    }
    const ids = [...new Set(data.debtorIds)].filter((id) => byId.has(id));
    if (!ids.length) throw new Error("AI calls are not switched on for these accounts.");
    let added = 0;
    const createdAt = new Date().toISOString();
    const rows = ids.map((id, position) => ({
      client_id: caller.clientId,
      portfolio_id: byId.get(id),
      debtor_id: id,
      requested_by: caller.agentId,
      position,
      created_at: createdAt,
    }));
    // 500 at a time; one by one only in a batch where some are already waiting.
    for (let i = 0; i < rows.length; i += 500) {
      const batch = rows.slice(i, i + 500);
      const { error: all } = await db().from("ai_call_queue").insert(batch);
      if (!all) added += batch.length;
      else if (all.code !== "23505") throw new Error("Could not add these accounts.");
      else
        for (const row of batch) {
          const { error: e } = await db().from("ai_call_queue").insert(row);
          if (!e) added++;
          else if (e.code !== "23505") throw new Error("Could not add these accounts.");
          // Waiting for a campaign: now also asked for by hand, so it stays when the campaign's hours end.
          else
            await db()
              .from("ai_call_queue")
              .update({ campaign_id: null })
              .eq("debtor_id", row.debtor_id)
              .eq("status", "waiting")
              .not("campaign_id", "is", null);
        }
    }
    return { added, alreadyWaiting: ids.length - added };
  });

/** Takes every waiting account back, and pauses the campaigns calling now. The call already going on
 *  finishes by itself. */
export const stopAiQueue = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<{ stopped: number; campaigns: number }> => {
    const caller = await verifyCaller(data.accessToken);
    if (!caller?.agentId) throw new Error("Please sign in again.");
    const portfolioIds = await aiPortfolios(data.accessToken, caller.clientId);
    if (!portfolioIds.length) return { stopped: 0, campaigns: 0 };
    if (caller.role === "agent") return { stopped: 0, campaigns: 0 };
    const campaigns = await pauseRunning(portfolioIds);
    const q = db()
      .from("ai_call_queue")
      .update({ status: "stopped", reason: "Stopped", finished_at: new Date().toISOString() })
      .eq("status", "waiting")
      .in("portfolio_id", portfolioIds);
    const { data: rows, error } = await q.select("id");
    if (error) throw new Error("Could not stop the AI calls. Please try again.");
    return { stopped: rows?.length ?? 0, campaigns };
  });

/** Manager → AI Queue → "AI results": every account the AI has called in one portfolio, by the AI's
 *  own result on its latest call. Only accounts the caller can open. */
export const getAiResults = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, portfolioId: idSchema }).parse(d),
  )
  .handler(async ({ data }): Promise<AiResultRow[]> => {
    const caller = await verifyCaller(data.accessToken);
    if (!caller || caller.role === "agent") throw new Error("Only a manager can see AI results.");
    const portfolioIds = await aiPortfolios(data.accessToken, caller.clientId);
    if (!portfolioIds.includes(data.portfolioId))
      throw new Error("AI calls are not switched on for this portfolio.");
    const calls: AiResultCall[] = [];
    for (let from = 0; from < 20_000; from += 1000) {
      const { data: page, error } = await db()
        .from("ai_calls")
        .select(
          "debtor_id, created_at, status, outcome, ai_outcome, summary, duration_seconds, promise_amount, promise_date, callback_at, needs_human, debtors!inner(portfolio_id)",
        )
        .eq("client_id", caller.clientId)
        .eq("debtors.portfolio_id", data.portfolioId)
        .not("status", "in", "(requested,placed,error)")
        .order("created_at", { ascending: false })
        .range(from, from + 999);
      if (error) throw new Error("Could not load the AI results. Please try again.");
      for (const r of (page ?? []) as {
        debtor_id: string;
        created_at: string;
        status: string;
        outcome: string | null;
        ai_outcome: string | null;
        summary: string | null;
        duration_seconds: number | null;
        promise_amount: number | null;
        promise_date: string | null;
        callback_at: string | null;
        needs_human: boolean | null;
      }[])
        calls.push({
          debtorId: r.debtor_id,
          at: r.created_at,
          status: r.status,
          // "outcome" calls a voicemail or a silent pick-up "no answer"; the AI's word says which.
          outcome: r.ai_outcome ?? r.outcome,
          summary: r.summary,
          seconds: r.duration_seconds,
          promiseAmount: r.promise_amount,
          promiseDate: r.promise_date,
          callbackAt: r.callback_at,
          needsHuman: !!r.needs_human,
        });
      if ((page ?? []).length < 1000) break;
    }
    const latest = latestByBorrower(calls);
    // Names, loans and agents read AS the caller, so RLS decides who appears.
    const ids = [...latest.keys()];
    const people = new Map<
      string,
      {
        name: string;
        loan_reference: string | null;
        outstanding_balance: number | null;
        assigned_agent_id: string | null;
      }
    >();
    for (let i = 0; i < ids.length; i += 200) {
      const { data: seen } = await asCaller(data.accessToken)
        .from("debtors")
        .select("id, name, loan_reference, outstanding_balance, assigned_agent_id")
        .in("id", ids.slice(i, i + 200));
      for (const d of (seen ?? []) as {
        id: string;
        name: string;
        loan_reference: string | null;
        outstanding_balance: number | null;
        assigned_agent_id: string | null;
      }[])
        people.set(d.id, d);
    }
    const agentIds = [
      ...new Set([...people.values()].map((p) => p.assigned_agent_id).filter(Boolean)),
    ] as string[];
    const agentName = new Map<string, string>();
    for (let i = 0; i < agentIds.length; i += 200) {
      const { data: ags } = await db()
        .from("agents")
        .select("id, name")
        .eq("client_id", caller.clientId)
        .in("id", agentIds.slice(i, i + 200));
      for (const a of (ags ?? []) as { id: string; name: string }[]) agentName.set(a.id, a.name);
    }
    return [...latest.values()]
      .filter((c) => people.has(c.debtorId))
      .map((c) => {
        const p = people.get(c.debtorId)!;
        return {
          ...c,
          name: p.name,
          loan: p.loan_reference ?? "",
          amount: p.outstanding_balance == null ? null : Number(p.outstanding_balance),
          agent: p.assigned_agent_id ? (agentName.get(p.assigned_agent_id) ?? null) : null,
        };
      })
      .sort((a, b) => b.at.localeCompare(a.at));
  });
