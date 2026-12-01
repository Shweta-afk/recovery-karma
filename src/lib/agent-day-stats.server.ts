// Builds agent_day_stats (see agent-day-stats.ts): one row per agent per IST day, from that day's
// call_logs + agent_status_log with the company's own shift and fixed break.
//
// Runs on the single server instance (railway.json pins one replica):
//  - every night after 00:30 IST: the NIGHTLY_DAYS days before today, for every company;
//  - first run with nothing built for a company: every day back to BACKFILL_FROM;
//  - when an admin changes the shift or break: this month's finished days for that company.
// Building a day replaces it, so running twice is harmless.
import { getSupabaseAdmin } from "./supabase-admin.server";
import {
  BACKFILL_FROM,
  NIGHTLY_DAYS,
  buildAgentDayRow,
  dayMinus,
  hasActivity,
  istMinutes,
  istToday,
  type AgentDayRow,
} from "./agent-day-stats";
import {
  daysBetween,
  getFixedBreak,
  getWorkShift,
  setFixedBreak,
  setWorkShift,
} from "./agent-time-stats";
import type { DispositionRecord } from "./disposition-store";
import type { StatusInterval } from "./agent-presence-store";
import type { AgentStatus } from "./call-queue/types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => getSupabaseAdmin() as any;

interface Company {
  id: string;
  shift_start: string | null;
  shift_end: string | null;
  fixed_break_start: string | null;
  fixed_break_end: string | null;
}

async function pageAll<T>(
  q: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

/** Build (or rebuild) one company's rows for one IST day. Returns how many agents had activity. */
export async function buildCompanyDay(company: Company, day: string): Promise<number> {
  const agents = await pageAll<{ id: string; email: string | null }>((a, b) =>
    db().from("agents").select("id, email").eq("client_id", company.id).order("id").range(a, b),
  );
  if (!agents.length) return 0;
  const ids = agents.map((a) => a.id);
  const keyOf = new Map(agents.map((a) => [a.id, a.email || a.id]));
  const dayStart = `${day}T00:00:00+05:30`;
  const dayEnd = `${day}T23:59:59.999+05:30`;

  const logs: Array<Record<string, unknown>> = [];
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    logs.push(
      ...(await pageAll<Record<string, unknown>>((a, b) =>
        db()
          .from("call_logs")
          .select(
            "id, agent_id, outcome, promise_amount, balance_amount, duration_seconds, ring_seconds, wrap_seconds, created_at",
          )
          .in("agent_id", chunk)
          .gte("created_at", dayStart)
          .lte("created_at", dayEnd)
          .order("id")
          .range(a, b),
      )),
    );
  }

  const statusRows = await pageAll<Record<string, unknown>>((a, b) =>
    db()
      .from("agent_status_log")
      .select("agent_id, status, started_at, ended_at, last_seen_at")
      .eq("client_id", company.id)
      .lte("started_at", dayEnd)
      .or(`ended_at.is.null,ended_at.gte.${dayStart}`)
      .order("id")
      .range(a, b),
  );

  const dispsBy = new Map<string, DispositionRecord[]>();
  for (const l of logs) {
    const outcome = String(l.outcome ?? "");
    const amount = l.promise_amount != null ? Number(l.promise_amount) : undefined;
    const agentId = String(l.agent_id);
    // Only the fields getAgentTimeStats and callCounts read.
    const d = {
      id: String(l.id),
      agentId: keyOf.get(agentId) ?? agentId,
      outcome,
      time: String(l.created_at),
      durationSeconds: (l.duration_seconds as number | null) ?? undefined,
      ringSeconds: (l.ring_seconds as number | null) ?? undefined,
      wrapSeconds: (l.wrap_seconds as number | null) ?? undefined,
      ptpAmount:
        outcome === "promised"
          ? amount
          : outcome === "partial_paid" && l.balance_amount != null
            ? Number(l.balance_amount)
            : undefined,
      paidAmount: outcome === "paid" || outcome === "partial_paid" ? amount : undefined,
    } as DispositionRecord;
    const list = dispsBy.get(agentId);
    if (list) list.push(d);
    else dispsBy.set(agentId, [d]);
  }
  const intervalsBy = new Map<string, StatusInterval[]>();
  for (const r of statusRows) {
    const agentId = String(r.agent_id);
    const iv: StatusInterval = {
      agentId: keyOf.get(agentId) ?? agentId,
      status: r.status as AgentStatus,
      startedAt: String(r.started_at),
      endedAt: (r.ended_at as string | null) ?? null,
      lastSeenAt: (r.last_seen_at as string | null) ?? null,
    };
    const list = intervalsBy.get(agentId);
    if (list) list.push(iv);
    else intervalsBy.set(agentId, [iv]);
  }

  // getAgentTimeStats reads the shift and break from module state. Set this company's, compute
  // synchronously (nothing else can run in between), then put the previous values back.
  const prevShift = getWorkShift();
  const prevBreak = getFixedBreak();
  const shift =
    company.shift_start && company.shift_end
      ? { start: company.shift_start, end: company.shift_end }
      : null;
  const brk =
    company.fixed_break_start && company.fixed_break_end
      ? { start: company.fixed_break_start, end: company.fixed_break_end }
      : null;
  let rows: AgentDayRow[];
  try {
    setWorkShift(shift);
    setFixedBreak(brk);
    rows = agents
      .map((a) =>
        buildAgentDayRow(
          company.id,
          a.id,
          keyOf.get(a.id) ?? a.id,
          day,
          dispsBy.get(a.id) ?? [],
          intervalsBy.get(a.id) ?? [],
        ),
      )
      .filter(hasActivity);
  } finally {
    setWorkShift(prevShift);
    setFixedBreak(prevBreak);
  }

  const computedAt = new Date().toISOString();
  const del = await db()
    .from("agent_day_stats")
    .delete()
    .eq("client_id", company.id)
    .eq("day", day);
  if (del.error) throw new Error(del.error.message);
  for (let i = 0; i < rows.length; i += 500) {
    const ins = await db()
      .from("agent_day_stats")
      .insert(rows.slice(i, i + 500).map((r) => ({ ...r, computed_at: computedAt })));
    if (ins.error) throw new Error(ins.error.message);
  }
  const run = await db()
    .from("agent_day_stats_runs")
    .upsert({
      client_id: company.id,
      day,
      computed_at: computedAt,
      shift_start: shift?.start ?? null,
      shift_end: shift?.end ?? null,
      break_start: brk?.start ?? null,
      break_end: brk?.end ?? null,
    });
  if (run.error) throw new Error(run.error.message);
  return rows.length;
}

async function loadCompanies(onlyId?: string): Promise<Company[]> {
  let q = db()
    .from("clients")
    .select("id, shift_start, shift_end, fixed_break_start, fixed_break_end");
  if (onlyId) q = q.eq("id", onlyId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as Company[];
}

/** Rebuild one company's days, oldest first. Never today (today is always calculated live). */
export async function rebuildCompanyDays(clientId: string, fromDay: string, toDay: string) {
  const yesterday = dayMinus(istToday(), 1);
  const last = toDay < yesterday ? toDay : yesterday;
  if (fromDay > last) return;
  const [company] = await loadCompanies(clientId);
  if (!company) return;
  for (const day of daysBetween(fromDay, last)) await buildCompanyDay(company, day);
}

/** After an admin changes the shift or break: this month's finished days follow the new times.
 *  Earlier months keep the times they were measured under. Runs in the background. */
export function rebuildAfterShiftChange(clientId: string): void {
  const today = istToday();
  void rebuildCompanyDays(clientId, `${today.slice(0, 7)}-01`, dayMinus(today, 1)).catch((e) =>
    console.warn("[agent-day-stats] rebuild after shift change failed:", e),
  );
}

let lastNightly = "";

async function tick(): Promise<void> {
  const today = istToday();
  if (lastNightly === today || istMinutes() < 30) return;
  const yesterday = dayMinus(today, 1);
  const companies = await loadCompanies();
  for (const c of companies) {
    const { data } = await db()
      .from("agent_day_stats_runs")
      .select("day")
      .eq("client_id", c.id)
      .order("day", { ascending: true })
      .limit(1);
    const firstBuilt = (data?.[0]?.day as string | undefined) ?? null;
    // Nothing built yet: back-fill everything; otherwise just the last few days.
    const from = firstBuilt ? dayMinus(today, NIGHTLY_DAYS) : BACKFILL_FROM;
    let built = 0;
    for (const day of daysBetween(from, yesterday)) built += await buildCompanyDay(c, day);
    if (!firstBuilt)
      console.info(`[agent-day-stats] back-filled ${c.id} from ${from}: ${built} rows`);
  }
  lastNightly = today;
}

const g = globalThis as { __samvadxAgentDayStats?: ReturnType<typeof setInterval> };

/** Checked every 10 minutes; does the nightly work once per IST day. */
export function startAgentDayStats(): void {
  if (g.__samvadxAgentDayStats || typeof setInterval === "undefined") return;
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    void tick()
      .catch((e) => console.warn("[agent-day-stats] nightly build failed:", e))
      .finally(() => (running = false));
  };
  g.__samvadxAgentDayStats = setInterval(run, 10 * 60_000);
  const unref = (t: unknown) => (t as { unref?: () => void }).unref?.();
  unref(g.__samvadxAgentDayStats);
  unref(setTimeout(run, 60_000));
}
