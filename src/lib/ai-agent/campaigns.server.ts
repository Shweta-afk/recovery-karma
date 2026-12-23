// Runs AI call campaigns (user, 2026-12-23). Called by aiQueueTick before anything is dialled: hands
// each campaign whose hours are on a few accounts at a time, takes its waiting ones back when its
// hours end, and closes it when it is finished. It never dials: ai_call_queue does, with all its rules.
import { getSupabaseAdmin } from "../supabase-admin.server";
import { istParts } from "../report-schedule";
import { allAiSettings } from "./settings.server";
import {
  CAMPAIGN_FEED,
  RETRY_GAP_HOURS,
  inHours,
  nextRun,
  type CampaignPlan,
  type CampaignStatus,
} from "./campaign-rules";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

export const CAMPAIGN_COLUMNS =
  "id, client_id, portfolio_id, name, created_by, start_date, end_date, weekdays, window_start, window_end, max_tries, tries_per_day, status, note, created_at";

export interface CampaignRow {
  id: string;
  client_id: string;
  portfolio_id: string;
  name: string;
  created_by: string | null;
  start_date: string;
  end_date: string;
  weekdays: number[];
  window_start: string;
  window_end: string;
  max_tries: number;
  tries_per_day: number;
  status: CampaignStatus;
  note: string | null;
  created_at: string;
}

export const planOf = (r: CampaignRow): CampaignPlan => ({
  startDate: r.start_date,
  endDate: r.end_date,
  weekdays: r.weekdays,
  windowStart: r.window_start,
  windowEnd: r.window_end,
  maxTries: r.max_tries,
  triesPerDay: r.tries_per_day,
});

export interface CampaignCounts {
  accounts: number;
  called: number;
  calls: number;
  talked: number;
  promised: number;
  promisedAmount: number;
  /** Paid or closed before the AI reached them. */
  gone: number;
  left: number;
}

const dayStart = (now: Date) => new Date(`${istParts(now).day}T00:00:00+05:30`).toISOString();

export async function campaignCounts(
  ids: string[],
  now = new Date(),
): Promise<Map<string, CampaignCounts>> {
  if (!ids.length) return new Map();
  const { data, error } = await db().rpc("ai_campaign_progress", {
    p_campaigns: ids,
    p_day: dayStart(now),
  });
  if (error) throw new Error(`Campaign figures unreadable: ${error.message}`);
  return new Map(
    ((data ?? []) as Record<string, string | number>[]).map((r) => [
      String(r.campaign_id),
      {
        accounts: Number(r.accounts),
        called: Number(r.called),
        calls: Number(r.calls),
        talked: Number(r.talked),
        promised: Number(r.promised),
        promisedAmount: Number(r.promised_amount),
        gone: Number(r.gone),
        left: Number(r.left_n),
      },
    ]),
  );
}

/** Takes campaigns' accounts that haven't been rung off the AI's list. Deleted, not marked
 *  stopped: they go back on the next time the campaign's hours are on. */
export async function takeBack(campaignId: string): Promise<void> {
  const { error } = await db()
    .from("ai_call_queue")
    .delete()
    .eq("status", "waiting")
    .eq("campaign_id", campaignId);
  if (error) throw new Error("Could not take the campaign's accounts off the AI's list.");
}

async function end(c: CampaignRow, note: string): Promise<void> {
  const at = new Date().toISOString();
  const { data, error } = await db()
    .from("ai_campaigns")
    .update({ status: "done", note, ended_at: at, updated_at: at })
    .eq("id", c.id)
    .eq("status", "active")
    .select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) return; // paused or stopped by somebody meanwhile
  if (!c.created_by) return;
  const n = (await campaignCounts([c.id])).get(c.id);
  const { error: told } = await db()
    .from("notifications")
    .insert({
      client_id: c.client_id,
      to_agent_id: c.created_by,
      from_name: "SamvadX",
      message: `AI campaign "${c.name}" has finished. ${note}${
        n
          ? ` Called ${n.called} of ${n.accounts} accounts, ${n.talked} ${n.talked === 1 ? "conversation" : "conversations"}, ${n.promised} promised to pay.`
          : ""
      }`,
    });
  if (told) console.warn(`[ai-campaigns] notification not saved: ${told.message}`);
}

/** Nobody can be called now (all in their gap, or waiting elsewhere): ask again after this. */
const quietUntil = new Map<string, number>();
const QUIET_MS = 60_000;

async function feed(c: CampaignRow, now: Date): Promise<void> {
  if ((quietUntil.get(c.id) ?? 0) > now.getTime()) return;
  const { count, error } = await db()
    .from("ai_call_queue")
    .select("id", { count: "exact", head: true })
    .eq("campaign_id", c.id)
    .eq("status", "waiting");
  if (error) throw new Error(error.message);
  const room = CAMPAIGN_FEED - (count ?? 0);
  // Topped up in handfuls, not one account at a time.
  if (room < CAMPAIGN_FEED / 3) return;
  const { data, error: e } = await db().rpc("ai_campaign_next", {
    p_campaign: c.id,
    p_day: dayStart(now),
    p_before: new Date(now.getTime() - RETRY_GAP_HOURS * 3600_000).toISOString(),
    p_limit: room,
  });
  if (e) throw new Error(e.message);
  const next = (data ?? []) as { debtor_id: string }[];
  const createdAt = now.toISOString();
  for (const [position, { debtor_id }] of next.entries()) {
    const { error: x } = await db().from("ai_call_queue").insert({
      client_id: c.client_id,
      portfolio_id: c.portfolio_id,
      debtor_id,
      requested_by: c.created_by,
      campaign_id: c.id,
      position,
      created_at: createdAt,
    });
    // Put on the list by somebody in the same moment: theirs counts.
    if (x && x.code !== "23505") throw new Error(x.message);
  }
  if (next.length) return;
  quietUntil.set(c.id, now.getTime() + QUIET_MS);
  if (count) return;
  const { data: going, error: g } = await db()
    .from("ai_call_queue")
    .select("id")
    .eq("campaign_id", c.id)
    .in("status", ["waiting", "calling"])
    .limit(1);
  if (g) throw new Error(g.message);
  if (going?.length) return;
  if ((await campaignCounts([c.id], now)).get(c.id)?.left === 0)
    await end(c, "Every account has been worked.");
}

/** The tables aren't there yet: code deployed before its migration must not stop the AI's list. */
const missing = (e: { code?: string }) =>
  ["42P01", "42703", "PGRST204", "PGRST205"].includes(e.code ?? "");

/** One step. Throws when the campaigns can't be read: then nobody is dialled in this tick, because
 *  a campaign's hours may be over. */
export async function campaignStep(now = new Date()): Promise<void> {
  const { data, error } = await db()
    .from("ai_campaigns")
    .select(CAMPAIGN_COLUMNS)
    .eq("status", "active")
    .limit(500);
  if (error) {
    if (missing(error)) return;
    throw new Error(`Campaigns unreadable: ${error.message}`);
  }
  const active = (data ?? []) as CampaignRow[];

  const today = istParts(now).day;
  const usable = new Set<string>();
  const closed = new Set<string>();
  if (active.length) {
    const settings = await allAiSettings();
    const { data: ports, error: p } = await db()
      .from("ai_call_portfolios")
      .select("portfolio_id, client_id, enabled, portfolios(closed_at, deleted_at, end_date)")
      .in("portfolio_id", [...new Set(active.map((c) => c.portfolio_id))]);
    if (p) throw new Error(`AI portfolios unreadable: ${p.message}`);
    for (const r of (ports ?? []) as {
      portfolio_id: string;
      client_id: string;
      enabled: boolean;
      portfolios: {
        closed_at: string | null;
        deleted_at: string | null;
        end_date: string | null;
      } | null;
    }[]) {
      const f = r.portfolios;
      if (!f || f.closed_at || f.deleted_at || (f.end_date && f.end_date < today))
        closed.add(r.portfolio_id);
      else if (r.enabled && settings.get(r.client_id)?.on) usable.add(r.portfolio_id);
    }
  }
  const running = active.filter((c) => usable.has(c.portfolio_id) && inHours(planOf(c), now));

  // First take back what no running campaign owns: hours over, paused, stopped, switched off.
  let back = db()
    .from("ai_call_queue")
    .delete()
    .eq("status", "waiting")
    .not("campaign_id", "is", null);
  if (running.length) back = back.not("campaign_id", "in", `(${running.map((c) => c.id).join()})`);
  const { error: b } = await back;
  if (b) throw new Error(`Campaign accounts not taken back: ${b.message}`);

  for (const c of active) {
    // One campaign's trouble must not stop the others.
    try {
      if (closed.has(c.portfolio_id)) await end(c, "Its portfolio was closed.");
      else if (!nextRun(planOf(c), now)) await end(c, "Its last day is over.");
      else if (running.includes(c)) await feed(c, now);
    } catch (e) {
      console.warn(`[ai-campaigns] ${c.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** "Stop" on the AI's list also pauses the campaigns calling in these portfolios now, or they would
 *  fill the list again seconds later. Ones due later are left alone. */
export async function pauseRunning(portfolioIds: string[]): Promise<number> {
  const { data, error } = await db()
    .from("ai_campaigns")
    .select(CAMPAIGN_COLUMNS)
    .eq("status", "active")
    .in("portfolio_id", portfolioIds);
  if (error) {
    if (missing(error)) return 0;
    throw new Error("Could not pause the AI campaigns. Please try again.");
  }
  const ids = ((data ?? []) as CampaignRow[])
    .filter((c) => inHours(planOf(c), new Date()))
    .map((c) => c.id);
  if (!ids.length) return 0;
  const { error: e } = await db()
    .from("ai_campaigns")
    .update({
      status: "paused",
      note: "Paused by Stop on the AI's list.",
      updated_at: new Date().toISOString(),
    })
    .in("id", ids)
    .eq("status", "active");
  if (e) throw new Error("Could not pause the AI campaigns. Please try again.");
  for (const id of ids) await takeBack(id);
  return ids.length;
}
