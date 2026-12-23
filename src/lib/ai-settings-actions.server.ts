// AI calling controls (user, 2026-12-23). Superadmin: the switch, AI calls at once and monthly
// minutes per company. Company admin: pause, hours, settlement. Admin or the portfolio's own manager:
// whether the AI works on a portfolio, and the lender name it says.
import { createServerFn } from "@tanstack/react-start";
import { idSchema, tokenSchema, z } from "./schemas";
import { getSupabaseAdmin, verifyCaller, verifySuperadminCaller } from "./supabase-admin.server";
import { requirePortfolioOwner } from "./portfolio-owner.server";
import { logSuperadminActivity } from "./superadmin-actions.server";
import { todayIstKey } from "./date-filter";
import { AI_AGENTS } from "./ai-agent/productive-rules";
import {
  agentsFree,
  hoursProblem,
  lenderNameProblem,
  NEW_COMPANY_MAX_CALLS,
  type AiSettings,
} from "./ai-agent/settings";
import {
  aiSettings,
  aiUsage,
  allAiSettings,
  forgetAiSettings,
  NO_AI_USAGE,
  stopWaiting,
  type AiUsage,
} from "./ai-agent/settings.server";
import { whyWaiting } from "./ai-agent/queue.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

// ─── Superadmin ───────────────────────────────────────────────────────────────

export interface AiCompanyRow {
  id: string;
  name: string;
  on: boolean;
  maxCalls: number;
  monthlyMinutes: number | null;
  /** Paused by the company's own admin. */
  paused: boolean;
  usage: AiUsage;
  portfoliosOn: number;
  aiNumbers: number;
  /** What must be done before the AI can call for this company. Empty = ready. */
  needs: string[];
}

async function requireSuperadmin(token: string) {
  const s = await verifySuperadminCaller(token);
  if (!s) throw new Error("Superadmins only.");
  return s;
}

export const getAiCompanies = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, clientId: idSchema.optional() }).parse(d),
  )
  .handler(async ({ data }): Promise<{ agents: number; free: number; rows: AiCompanyRow[] }> => {
    await requireSuperadmin(data.accessToken);
    let q = db()
      .from("clients")
      .select("id, company_name")
      .eq("status", "approved")
      .is("closed_at", null)
      .order("company_name")
      .limit(1000);
    if (data.clientId) q = q.eq("id", data.clientId);
    const [clients, settings, usage, tel, dids, pfs] = await Promise.all([
      q,
      allAiSettings(),
      aiUsage(),
      db().from("telephony_settings").select("client_id, enabled").limit(1000),
      db().from("telephony_dids").select("client_id").eq("ai_only", true).limit(1000),
      db()
        .from("ai_call_portfolios")
        .select("client_id, portfolios!inner(closed_at, deleted_at, end_date)")
        .eq("enabled", true)
        .eq("is_test", false)
        .is("portfolios.closed_at", null)
        .is("portfolios.deleted_at", null)
        .or(`end_date.is.null,end_date.gte.${todayIstKey()}`, { referencedTable: "portfolios" })
        .limit(1000),
    ]);
    if (clients.error || tel.error || dids.error || pfs.error)
      throw new Error("Could not load the companies.");
    const count = (rows: { client_id: string | null }[], id: string) =>
      rows.filter((r) => r.client_id === id).length;
    const calling = new Set(
      (tel.data as { client_id: string; enabled: boolean }[])
        .filter((t) => t.enabled)
        .map((t) => t.client_id),
    );
    return {
      agents: AI_AGENTS,
      free: agentsFree(AI_AGENTS, settings.values()),
      rows: (clients.data as { id: string; company_name: string }[]).map((c) => {
        const s = settings.get(c.id);
        const aiNumbers = count(dids.data, c.id);
        const portfoliosOn = count(pfs.data, c.id);
        const needs: string[] = [];
        if (!calling.has(c.id)) needs.push("Calling set up (company page, Calling tab)");
        if (!aiNumbers) needs.push("Numbers kept for the AI (Numbers & Lines)");
        if (!portfoliosOn) needs.push("Their admin to switch on a portfolio");
        return {
          id: c.id,
          name: c.company_name,
          on: !!s?.on,
          maxCalls: s?.maxCalls ?? NEW_COMPANY_MAX_CALLS,
          monthlyMinutes: s?.monthlyMinutes ?? null,
          paused: !!s?.paused,
          usage: usage.get(c.id) ?? NO_AI_USAGE,
          portfoliosOn,
          aiNumbers,
          needs,
        };
      }),
    };
  });

export const setCompanyAi = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        clientId: idSchema,
        on: z.boolean(),
        maxCalls: z.number().int().min(1).max(AI_AGENTS),
        monthlyMinutes: z.number().int().min(1).max(1_000_000).nullable(),
      })
      .parse(d),
  )
  .handler(async ({ data }): Promise<{ stopped: number }> => {
    const s = await requireSuperadmin(data.accessToken);
    if (data.on) {
      forgetAiSettings();
      const free = agentsFree(AI_AGENTS, (await allAiSettings()).values(), data.clientId);
      if (data.maxCalls > free)
        throw new Error(
          free
            ? `Only ${free} of the ${AI_AGENTS} AI agents can be given to this company. Take some back from another company first.`
            : `All ${AI_AGENTS} AI agents are assigned. Take one back from another company first.`,
        );
    }
    const { error } = await db().from("client_ai_settings").upsert(
      {
        client_id: data.clientId,
        enabled: data.on,
        max_calls: data.maxCalls,
        monthly_minutes: data.monthlyMinutes,
        updated_by_superadmin: s.superadminId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "client_id" },
    );
    if (error) throw new Error("Could not save. Please try again.");
    forgetAiSettings();
    // Switched on again later, the AI must not start ringing an old list by itself.
    const stopped = data.on
      ? 0
      : await stopWaiting({ clientId: data.clientId }, "AI calling was switched off.");
    void logSuperadminActivity({
      superadminId: s.superadminId,
      action: "ai_calling_set",
      clientId: data.clientId,
      summary: data.on
        ? `AI calling on: ${data.maxCalls} AI agents, ${data.monthlyMinutes ? `${data.monthlyMinutes} minutes a month` : "no minute limit"}`
        : "Turned off AI calling",
      detail: { on: data.on, maxCalls: data.maxCalls, monthlyMinutes: data.monthlyMinutes },
    });
    return { stopped };
  });

// ─── Company admin ────────────────────────────────────────────────────────────

export interface AiPortfolioRow {
  id: string;
  name: string;
  manager: string | null;
  /** The file's lender name, shown as a hint only: it can hold a person's name. */
  lender: string | null;
  bankName: string;
  on: boolean;
  autoAssign: boolean;
  waiting: number;
}

export interface AiAdminView {
  settings: AiSettings;
  usage: AiUsage;
  /** Why the AI isn't calling right now, or null. */
  hold: string | null;
  portfolios: AiPortfolioRow[];
}

async function requireAdmin(token: string) {
  const c = await verifyCaller(token);
  if (!c?.agentId || c.role !== "admin") throw new Error("Only an admin can do this.");
  const settings = await aiSettings(c.clientId);
  if (!settings?.on) throw new Error("AI calling isn't on your plan. Contact SamvadX to add it.");
  return { clientId: c.clientId, agentId: c.agentId, settings };
}

export const getAiAdminView = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<AiAdminView> => {
    const c = await requireAdmin(data.accessToken);
    const [pfs, ai, usage, hold] = await Promise.all([
      db()
        .from("portfolios")
        .select("id, name, lender_name, manager_id, team_id")
        .eq("client_id", c.clientId)
        .is("closed_at", null)
        .is("deleted_at", null)
        .or(`end_date.is.null,end_date.gte.${todayIstKey()}`)
        .order("uploaded_at", { ascending: false })
        .limit(500),
      db()
        .from("ai_call_portfolios")
        .select("portfolio_id, bank_name, is_test, enabled, auto_assign")
        .eq("client_id", c.clientId),
      aiUsage(),
      whyWaiting(c.clientId),
    ]);
    if (pfs.error || ai.error) throw new Error("Could not load your portfolios.");
    const [teams, people] = await Promise.all([
      db().from("teams").select("id, manager_id").eq("client_id", c.clientId),
      db().from("agents").select("id, name").eq("client_id", c.clientId).limit(1000),
    ]);
    const nameOf = new Map(
      ((people.data ?? []) as { id: string; name: string }[]).map((p) => [p.id, p.name]),
    );
    const teamManager = new Map(
      ((teams.data ?? []) as { id: string; manager_id: string | null }[]).map((t) => [
        t.id,
        t.manager_id,
      ]),
    );
    const set = new Map(
      (
        (ai.data ?? []) as {
          portfolio_id: string;
          bank_name: string;
          is_test: boolean;
          enabled: boolean;
          auto_assign: boolean;
        }[]
      ).map((r) => [r.portfolio_id, r]),
    );
    const rows = (
      pfs.data as {
        id: string;
        name: string;
        lender_name: string | null;
        manager_id: string | null;
        team_id: string | null;
      }[]
    ).filter((p) => !set.get(p.id)?.is_test);
    const waiting = new Map<string, number>();
    await Promise.all(
      rows
        .filter((p) => set.get(p.id)?.enabled)
        .map(async (p) => {
          const { count } = await db()
            .from("ai_call_queue")
            .select("id", { count: "exact", head: true })
            .eq("portfolio_id", p.id)
            .eq("status", "waiting");
          waiting.set(p.id, count ?? 0);
        }),
    );
    return {
      settings: c.settings,
      usage: usage.get(c.clientId) ?? NO_AI_USAGE,
      hold,
      portfolios: rows.map((p) => {
        const s = set.get(p.id);
        const manager = (p.team_id && teamManager.get(p.team_id)) || p.manager_id;
        return {
          id: p.id,
          name: p.name,
          manager: manager ? (nameOf.get(manager) ?? null) : null,
          lender: p.lender_name,
          bankName: s?.bank_name ?? "",
          on: !!s?.enabled,
          autoAssign: !!s?.auto_assign,
          waiting: waiting.get(p.id) ?? 0,
        };
      }),
    };
  });

export const setAiCompanyRules = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        paused: z.boolean(),
        windowStart: z.string().max(5),
        windowEnd: z.string().max(5),
        offerSettlement: z.boolean(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const c = await requireAdmin(data.accessToken);
    const problem = hoursProblem(data.windowStart, data.windowEnd);
    if (problem) throw new Error(problem);
    const { error } = await db()
      .from("client_ai_settings")
      .update({
        paused: data.paused,
        window_start: data.windowStart,
        window_end: data.windowEnd,
        offer_settlement: data.offerSettlement,
        updated_by_agent: c.agentId,
        updated_at: new Date().toISOString(),
      })
      .eq("client_id", c.clientId);
    if (error) throw new Error("Could not save. Please try again.");
    forgetAiSettings();
    return { ok: true };
  });

/** The caller and portfolio, when they may change its AI calls and the company has AI calling. */
async function requireAiPortfolio(token: string, portfolioId: string) {
  const c = await verifyCaller(token);
  if (!c) throw new Error("Not authenticated");
  const pf = await requirePortfolioOwner(c, portfolioId, "AI calls");
  if (!(await aiSettings(c.clientId))?.on)
    throw new Error("AI calling isn't on your plan. Contact SamvadX to add it.");
  return { clientId: c.clientId, pf };
}

export const getAiPortfolio = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, portfolioId: idSchema }).parse(d),
  )
  .handler(async ({ data }): Promise<{ on: boolean; lenderName: string; waiting: number }> => {
    const { pf } = await requireAiPortfolio(data.accessToken, data.portfolioId);
    const [row, waiting] = await Promise.all([
      db()
        .from("ai_call_portfolios")
        .select("bank_name, enabled")
        .eq("portfolio_id", pf.id)
        .maybeSingle(),
      db()
        .from("ai_call_queue")
        .select("id", { count: "exact", head: true })
        .eq("portfolio_id", pf.id)
        .eq("status", "waiting"),
    ]);
    if (row.error || waiting.error) throw new Error("Could not load this portfolio's AI setting.");
    return {
      on: !!row.data?.enabled,
      lenderName: row.data?.bank_name ?? "",
      waiting: waiting.count ?? 0,
    };
  });

export const setAiPortfolio = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        portfolioId: idSchema,
        on: z.boolean(),
        bankName: z.string().trim().max(60),
        /** Left out = as it was. */
        autoAssign: z.boolean().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }): Promise<{ stopped: number }> => {
    const { clientId, pf } = await requireAiPortfolio(data.accessToken, data.portfolioId);
    const problem = data.on ? lenderNameProblem(data.bankName) : null;
    if (problem) throw new Error(problem);
    if (data.on) {
      if (pf.closed_at || pf.deleted_at || (pf.end_date && pf.end_date < todayIstKey()))
        throw new Error("This portfolio is closed.");
      const { data: was } = await db()
        .from("ai_call_portfolios")
        .select("is_test")
        .eq("portfolio_id", pf.id)
        .maybeSingle();
      if (was?.is_test) throw new Error("This is a test portfolio.");
      const { error } = await db()
        .from("ai_call_portfolios")
        .upsert(
          {
            portfolio_id: pf.id,
            client_id: clientId,
            bank_name: data.bankName,
            ...(data.autoAssign === undefined ? {} : { auto_assign: data.autoAssign }),
            enabled: true,
            is_test: false,
            // Rings borrowers first and joins the AI on pick-up; the other way allows one call at a
            // time across every company.
            productive: true,
          },
          { onConflict: "portfolio_id" },
        );
      if (error) throw new Error("Could not save. Please try again.");
      return { stopped: 0 };
    }
    // Off keeps the row: its past AI calls stay in the AI Report.
    const { error } = await db()
      .from("ai_call_portfolios")
      .update({ enabled: false })
      .eq("portfolio_id", pf.id)
      .eq("client_id", clientId);
    if (error) throw new Error("Could not save. Please try again.");
    return {
      stopped: await stopWaiting(
        { clientId, portfolioId: pf.id },
        "AI calls were switched off for this portfolio.",
      ),
    };
  });
