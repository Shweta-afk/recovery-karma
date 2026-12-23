// Which companies have AI calling, and their limits (client_ai_settings,
// migrations/20261224_ai_calling_per_company.sql). Rules are pure in settings.ts.
import { getSupabaseAdmin } from "../supabase-admin.server";
import { todayIstKey } from "../date-filter";
import { pausedServices } from "../service-pause.server";
import { aiHoldReason, type AiSettings } from "./settings";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- table newer than generated types
const db = () => getSupabaseAdmin() as any;

interface Row {
  client_id: string;
  enabled: boolean;
  max_calls: number;
  monthly_minutes: number | null;
  paused: boolean;
  window_start: string;
  window_end: string;
  offer_settlement: boolean;
  clients: { status: string; blocked_at: string | null; closed_at: string | null } | null;
}

// Read on every AI dial and by every manager page's poll: kept for ten seconds.
const TTL_MS = 10_000;
let cache: { at: number; map: Map<string, AiSettings> } | null = null;

export function forgetAiSettings(): void {
  cache = null;
}

/** Every company that has a row, on or off. Throws when unreadable: callers then place no call. */
export async function allAiSettings(): Promise<Map<string, AiSettings>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.map;
  const { data, error } = await db()
    .from("client_ai_settings")
    .select(
      "client_id, enabled, max_calls, monthly_minutes, paused, window_start, window_end, offer_settlement, clients(status, blocked_at, closed_at)",
    )
    .limit(1000);
  if (error) throw new Error(`AI settings unreadable: ${error.message}`);
  const map = new Map(
    ((data ?? []) as Row[]).map((r) => [
      r.client_id,
      {
        clientId: r.client_id,
        on:
          r.enabled &&
          r.clients?.status === "approved" &&
          !r.clients.blocked_at &&
          !r.clients.closed_at,
        maxCalls: r.max_calls,
        monthlyMinutes: r.monthly_minutes,
        paused: r.paused,
        windowStart: r.window_start,
        windowEnd: r.window_end,
        offerSettlement: r.offer_settlement,
      },
    ]),
  );
  cache = { at: Date.now(), map };
  return map;
}

export async function aiSettings(clientId: string): Promise<AiSettings | null> {
  return (await allAiSettings()).get(clientId) ?? null;
}

/** For screens: unreadable means off. */
export async function aiIsOn(clientId: string): Promise<boolean> {
  return !!(await aiSettings(clientId).catch(() => null))?.on;
}

export interface AiUsage {
  callsToday: number;
  callsMonth: number;
  talkedMonth: number;
  minutesMonth: number;
}
export const NO_AI_USAGE: AiUsage = {
  callsToday: 0,
  callsMonth: 0,
  talkedMonth: 0,
  minutesMonth: 0,
};

let usage: { at: number; map: Map<string, AiUsage> } | null = null;

/** AI calls and minutes per company, today and this month (IST), counted once a minute. */
export async function aiUsage(): Promise<Map<string, AiUsage>> {
  if (usage && Date.now() - usage.at < 60_000) return usage.map;
  const day = todayIstKey();
  const { data, error } = await db().rpc("ai_company_usage", {
    p_day: `${day}T00:00:00+05:30`,
    p_month: `${day.slice(0, 7)}-01T00:00:00+05:30`,
  });
  if (error) throw new Error(`AI usage unreadable: ${error.message}`);
  const map = new Map(
    (
      (data ?? []) as {
        client_id: string;
        calls_today: number;
        calls_month: number;
        talked_month: number;
        minutes_month: number;
      }[]
    ).map((r) => [
      r.client_id,
      {
        callsToday: Number(r.calls_today),
        callsMonth: Number(r.calls_month),
        talkedMonth: Number(r.talked_month),
        minutesMonth: Number(r.minutes_month),
      },
    ]),
  );
  usage = { at: Date.now(), map };
  return map;
}

const IST_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Why the AI is not calling for this company now, apart from its numbers and lines. */
export async function aiHold(clientId: string): Promise<string | null> {
  const [s, used, paused, tel] = await Promise.all([
    aiSettings(clientId),
    aiUsage(),
    pausedServices(clientId),
    db().from("telephony_settings").select("enabled").eq("client_id", clientId).maybeSingle(),
  ]);
  if (tel.error) throw new Error(`Calling settings unreadable: ${tel.error.message}`);
  return aiHoldReason(s, {
    time: IST_TIME.format(new Date()),
    minutesUsed: used.get(clientId)?.minutesMonth ?? 0,
    callingPaused: paused.has("calling"),
    callingSetUp: !!tel.data?.enabled,
  });
}

/** Takes a company's (or one portfolio's) waiting accounts off the AI's list. */
export async function stopWaiting(
  where: { clientId: string; portfolioId?: string },
  reason: string,
): Promise<number> {
  let q = db()
    .from("ai_call_queue")
    .update({ status: "stopped", reason, finished_at: new Date().toISOString() })
    .eq("status", "waiting")
    .eq("client_id", where.clientId);
  if (where.portfolioId) q = q.eq("portfolio_id", where.portfolioId);
  const { data, error } = await q.select("id");
  if (error) throw new Error("Could not take the waiting accounts off the AI's list.");
  return data?.length ?? 0;
}
