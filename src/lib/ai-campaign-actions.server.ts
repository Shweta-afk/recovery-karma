// Manager → Call Queue → AI Queue → Campaigns (user, 2026-12-23): make, change, pause and stop
// scheduled AI calls. Managers and admins only, and only for portfolios they can open.
import { createServerFn } from "@tanstack/react-start";
import { idSchema, shortText, tokenSchema, z } from "./schemas";
import { getSupabaseAdmin, verifyCaller } from "./supabase-admin.server";
import { enforceRateLimit } from "./rate-limit.server";
import { aiPortfolioNames, aiPortfolios, asCaller } from "./ai-agent/access.server";
import { AI_QUEUE_MAX } from "./ai-agent/live-rules";
import { aiSettings } from "./ai-agent/settings.server";
import {
  campaignPhase,
  inHours,
  nextRun,
  planProblem,
  type CampaignPhase,
  type CampaignPlan,
} from "./ai-agent/campaign-rules";
import {
  CAMPAIGN_COLUMNS,
  campaignCounts,
  planOf,
  takeBack,
  type CampaignCounts,
  type CampaignRow,
} from "./ai-agent/campaigns.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

export interface AiCampaign extends CampaignCounts {
  id: string;
  name: string;
  portfolioId: string;
  portfolioName: string;
  plan: CampaignPlan;
  phase: CampaignPhase;
  next: { day: string; time: string } | null;
  note: string | null;
  createdBy: string | null;
}

export interface AiCampaignsView {
  campaigns: AiCampaign[];
  /** AI agents the company has, for the time estimate. */
  aiAgents: number;
  /** The hours the company's admin allows. */
  windowStart: string;
  windowEnd: string;
}

const planSchema = z.object({
  startDate: z.string().max(10),
  endDate: z.string().max(10),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7),
  windowStart: z.string().max(5),
  windowEnd: z.string().max(5),
  maxTries: z.number().int(),
  triesPerDay: z.number().int(),
});

async function requireManager(token: string) {
  const caller = await verifyCaller(token);
  if (!caller?.agentId) throw new Error("Please sign in again.");
  if (caller.role !== "manager" && caller.role !== "admin")
    throw new Error("Only a manager or admin can schedule AI calls.");
  return { ...caller, agentId: caller.agentId };
}

const planColumns = (p: CampaignPlan) => ({
  start_date: p.startDate,
  end_date: p.endDate,
  weekdays: [...new Set(p.weekdays)].sort(),
  window_start: p.windowStart,
  window_end: p.windowEnd,
  max_tries: p.maxTries,
  tries_per_day: p.triesPerDay,
});

/** The campaign, if this person can open its portfolio. */
async function ownCampaign(token: string, clientId: string, id: string): Promise<CampaignRow> {
  const { data, error } = await db()
    .from("ai_campaigns")
    .select(CAMPAIGN_COLUMNS)
    .eq("id", id)
    .eq("client_id", clientId)
    .maybeSingle();
  if (error) throw new Error("Could not read this campaign. Please try again.");
  if (!data || !(await aiPortfolios(token, clientId)).includes(data.portfolio_id))
    throw new Error("Campaign not found.");
  return data as CampaignRow;
}

export const getAiCampaigns = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<AiCampaignsView> => {
    const caller = await requireManager(data.accessToken);
    const [portfolioIds, s] = await Promise.all([
      aiPortfolios(data.accessToken, caller.clientId),
      aiSettings(caller.clientId),
    ]);
    const view: AiCampaignsView = {
      campaigns: [],
      aiAgents: s?.maxCalls ?? 1,
      windowStart: s?.windowStart ?? "08:00",
      windowEnd: s?.windowEnd ?? "20:00",
    };
    if (!portfolioIds.length) return view;
    const { data: found, error } = await db()
      .from("ai_campaigns")
      .select(CAMPAIGN_COLUMNS)
      .in("portfolio_id", portfolioIds)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw new Error("Could not load the campaigns. Please try again.");
    const rows = (found ?? []) as CampaignRow[];
    if (!rows.length) return view;
    const makers = [...new Set(rows.map((r) => r.created_by).filter(Boolean))];
    const now = new Date();
    const [counts, names, { data: people }] = await Promise.all([
      campaignCounts(rows.map((r) => r.id)),
      aiPortfolioNames(portfolioIds),
      db().from("agents").select("id, name").eq("client_id", caller.clientId).in("id", makers),
    ]);
    const portfolioName = new Map(names.map((p) => [p.id, p.name]));
    const maker = new Map(
      ((people ?? []) as { id: string; name: string }[]).map((p) => [p.id, p.name]),
    );
    view.campaigns = rows.map((r) => {
      const plan = planOf(r);
      return {
        ...(counts.get(r.id) ?? {
          accounts: 0,
          called: 0,
          calls: 0,
          talked: 0,
          promised: 0,
          promisedAmount: 0,
          gone: 0,
          left: 0,
        }),
        id: r.id,
        name: r.name,
        portfolioId: r.portfolio_id,
        portfolioName: portfolioName.get(r.portfolio_id) ?? "Portfolio",
        plan,
        phase: campaignPhase({ ...plan, status: r.status }, now),
        next: r.status === "active" && !inHours(plan, now) ? nextRun(plan, now) : null,
        note: r.note,
        createdBy: maker.get(r.created_by ?? "") ?? null,
      };
    });
    return view;
  });

/** Saves a campaign with the accounts it will call, in the order given. */
export const createAiCampaign = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        portfolioId: idSchema,
        name: shortText(80),
        plan: planSchema,
        debtorIds: z.array(idSchema).min(1).max(AI_QUEUE_MAX),
      })
      .parse(d),
  )
  .handler(async ({ data }): Promise<{ id: string; accounts: number }> => {
    const caller = await requireManager(data.accessToken);
    enforceRateLimit(`ai-campaign:${caller.authUserId}`, 10, 60_000);
    const problem = planProblem(data.plan, new Date(), await aiSettings(caller.clientId));
    if (problem) throw new Error(problem);
    if (!(await aiPortfolios(data.accessToken, caller.clientId)).includes(data.portfolioId))
      throw new Error("AI calls are not switched on for this portfolio.");
    // Only accounts this person can open, read as them. In batches: the ids travel in the address.
    const asked = [...new Set(data.debtorIds)];
    const seen = new Set<string>();
    for (let i = 0; i < asked.length; i += 200) {
      const { data: open, error } = await asCaller(data.accessToken)
        .from("debtors")
        .select("id")
        .eq("portfolio_id", data.portfolioId)
        .in("id", asked.slice(i, i + 200));
      if (error) throw new Error("Could not read these accounts. Please try again.");
      for (const d of (open ?? []) as { id: string }[]) seen.add(d.id);
    }
    const ids = asked.filter((id) => seen.has(id));
    if (!ids.length) throw new Error("None of these accounts can be called from this portfolio.");
    // Paused until every account is saved, so the timer can't start (or finish) half a campaign.
    const { data: made, error } = await db()
      .from("ai_campaigns")
      .insert({
        client_id: caller.clientId,
        portfolio_id: data.portfolioId,
        name: data.name,
        created_by: caller.agentId,
        status: "paused",
        ...planColumns(data.plan),
      })
      .select("id")
      .single();
    if (error) throw new Error("Could not save the campaign. Please try again.");
    const id = (made as { id: string }).id;
    try {
      for (let i = 0; i < ids.length; i += 1000) {
        const { error: e } = await db()
          .from("ai_campaign_accounts")
          .insert(
            ids
              .slice(i, i + 1000)
              .map((debtor_id, n) => ({ campaign_id: id, debtor_id, position: i + n })),
          );
        if (e) throw new Error(e.message);
      }
      const { error: e } = await db()
        .from("ai_campaigns")
        .update({ status: "active" })
        .eq("id", id);
      if (e) throw new Error(e.message);
    } catch (e) {
      console.error("[ai-campaigns] not saved:", e);
      await db().from("ai_campaigns").delete().eq("id", id);
      throw new Error("Could not save the campaign. Please try again.");
    }
    return { id, accounts: ids.length };
  });

/** New days, hours or number of calls. The accounts stay the same. */
export const updateAiCampaign = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({ accessToken: tokenSchema, id: idSchema, name: shortText(80), plan: planSchema })
      .parse(d),
  )
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const caller = await requireManager(data.accessToken);
    const c = await ownCampaign(data.accessToken, caller.clientId, data.id);
    const problem = planProblem(data.plan, new Date(), await aiSettings(caller.clientId));
    if (problem) throw new Error(problem);
    const { data: saved, error } = await db()
      .from("ai_campaigns")
      .update({
        name: data.name,
        ...planColumns(data.plan),
        updated_at: new Date().toISOString(),
      })
      .eq("id", c.id)
      .in("status", ["active", "paused"])
      .select("id");
    if (error) throw new Error("Could not save the campaign. Please try again.");
    if (!saved?.length) throw new Error("This campaign is over, so it can't be changed.");
    return { ok: true };
  });

export const setAiCampaignStatus = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        id: idSchema,
        to: z.enum(["pause", "resume", "stop"]),
      })
      .parse(d),
  )
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const caller = await requireManager(data.accessToken);
    const c = await ownCampaign(data.accessToken, caller.clientId, data.id);
    if (data.to === "resume" && !nextRun(planOf(c), new Date()))
      throw new Error("Its last day is over. Change the dates first, then resume.");
    const at = new Date().toISOString();
    const to = {
      pause: { from: ["active"], set: { status: "paused", note: null } },
      resume: { from: ["paused"], set: { status: "active", note: null } },
      stop: {
        from: ["active", "paused"],
        set: { status: "stopped", note: "Stopped by hand.", ended_at: at },
      },
    }[data.to];
    const { data: saved, error } = await db()
      .from("ai_campaigns")
      .update({ ...to.set, updated_at: at })
      .eq("id", c.id)
      .in("status", to.from)
      .select("id");
    if (error) throw new Error("Could not change the campaign. Please try again.");
    if (!saved?.length)
      throw new Error("This campaign has changed meanwhile. Reload and try again.");
    if (data.to !== "resume") await takeBack(c.id);
    return { ok: true };
  });
