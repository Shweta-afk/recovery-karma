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
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const { data: rows } = await db()
      .from("ai_call_queue")
      .select(
        "id, debtor_id, status, reason, created_at, position, debtors(name), ai_calls(outcome, summary, promise_amount, promise_date, callback_at, needs_human)",
      )
      .in("portfolio_id", portfolioIds)
      .gt("created_at", since)
      .order("created_at", { ascending: true })
      .order("position", { ascending: true })
      .limit(200);
    const mine = (rows ?? []) as {
      id: string;
      debtor_id: string;
      status: AiQueueItem["status"];
      reason: string | null;
      created_at: string;
      debtors: { name: string } | null;
      ai_calls: {
        outcome: string | null;
        summary: string | null;
        promise_amount: number | null;
        promise_date: string | null;
        callback_at: string | null;
        needs_human: boolean;
      } | null;
    }[];
    const today = todayIstKey();
    // Names and results only for accounts this person can open.
    const { data: open } = await asCaller(data.accessToken)
      .from("debtors")
      .select("id")
      .in("id", [...new Set(mine.map((r) => r.debtor_id))]);
    const visible = new Set(((open ?? []) as { id: string }[]).map((d) => d.id));
    return {
      portfolioIds,
      portfolios: await aiPortfolioNames(portfolioIds),
      items: mine
        .filter((r) => visible.has(r.debtor_id) && istDayKey(r.created_at) === today)
        .map((r) => ({
          id: r.id,
          debtorId: r.debtor_id,
          name: r.debtors?.name ?? "Borrower",
          status: r.status,
          reason: r.reason,
          outcome: r.ai_calls?.outcome ?? null,
          summary: r.ai_calls?.summary ?? null,
          promiseAmount: r.ai_calls?.promise_amount ?? null,
          promiseDate: r.ai_calls?.promise_date ?? null,
          callbackAt: r.ai_calls?.callback_at ?? null,
          needsHuman: r.ai_calls?.needs_human ?? false,
        })),
    };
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
    if (!withinCallWindow(AI_CALL_WINDOW.start, AI_CALL_WINDOW.end, new Date()))
      throw new Error("AI calls are only placed between 08:00 and 20:00 IST.");
    const { data: seen, error } = await asCaller(data.accessToken)
      .from("debtors")
      .select("id, portfolio_id")
      .in("id", data.debtorIds)
      .in("portfolio_id", portfolioIds);
    if (error) throw new Error("Could not read these accounts.");
    const byId = new Map(
      ((seen ?? []) as { id: string; portfolio_id: string }[]).map((d) => [d.id, d.portfolio_id]),
    );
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
    // All at once; one by one only when some are already waiting.
    const { error: all } = await db().from("ai_call_queue").insert(rows);
    if (!all) added = rows.length;
    else if (all.code !== "23505") throw new Error("Could not add these accounts.");
    else
      for (const row of rows) {
        const { error: e } = await db().from("ai_call_queue").insert(row);
        if (!e) added++;
        else if (e.code !== "23505") throw new Error("Could not add these accounts.");
      }
    return { added, alreadyWaiting: ids.length - added };
  });

/** Takes every waiting account back. The call already going on finishes by itself. */
export const stopAiQueue = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<{ stopped: number }> => {
    const caller = await verifyCaller(data.accessToken);
    if (!caller?.agentId) throw new Error("Please sign in again.");
    const portfolioIds = await aiPortfolios(data.accessToken, caller.clientId);
    if (!portfolioIds.length) return { stopped: 0 };
    if (caller.role === "agent") return { stopped: 0 };
    const q = db()
      .from("ai_call_queue")
      .update({ status: "stopped", reason: "Stopped", finished_at: new Date().toISOString() })
      .eq("status", "waiting")
      .in("portfolio_id", portfolioIds);
    const { data: rows, error } = await q.select("id");
    if (error) throw new Error("Could not stop the AI calls. Please try again.");
    return { stopped: rows?.length ?? 0 };
  });
