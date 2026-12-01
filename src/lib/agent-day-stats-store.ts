// Browser read of agent_day_stats (see agent-day-stats.ts). RLS decides whose rows come back:
// admins their company, everyone else the agents they can already see.
import { supabase } from "./supabase";
import { resolveAgentKeys } from "./agent-presence-store";
import type { AgentDayRow } from "./agent-day-stats";

export interface StoredDays {
  /** IST days already built for the caller's company. */
  built: Set<string>;
  /** Rows by agent key (the email the screens use as agentId). */
  rows: Map<string, AgentDayRow[]>;
}

const EMPTY: StoredDays = { built: new Set(), rows: new Map() };

// Finished ranges never change within a session (the nightly job runs once a day).
const cache = new Map<string, StoredDays>();

export async function fetchStoredDays(
  agentKeys: string[],
  fromDay: string,
  toDay: string,
): Promise<StoredDays> {
  if (!agentKeys.length || fromDay > toDay) return EMPTY;
  const key = `${agentKeys.join("|")}#${fromDay}#${toDay}`;
  const hit = cache.get(key);
  if (hit) return hit;
  try {
    const keyOf = await resolveAgentKeys(agentKeys);
    if (!keyOf.size) return EMPTY;
    const db = supabase as unknown as {
      from: (t: string) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
    };
    const [runs, rows] = await Promise.all([
      db.from("agent_day_stats_runs").select("day").gte("day", fromDay).lte("day", toDay),
      db
        .from("agent_day_stats")
        .select("*")
        .in("agent_id", [...keyOf.keys()])
        .gte("day", fromDay)
        .lte("day", toDay)
        .order("day")
        .limit(10000),
    ]);
    if (runs.error || rows.error) return EMPTY; // table missing → everything is calculated live
    const out: StoredDays = {
      built: new Set((runs.data as { day: string }[]).map((r) => r.day)),
      rows: new Map(),
    };
    for (const r of rows.data as AgentDayRow[]) {
      const k = keyOf.get(r.agent_id) ?? r.agent_id;
      const list = out.rows.get(k);
      if (list) list.push(r);
      else out.rows.set(k, [r]);
    }
    cache.set(key, out);
    return out;
  } catch {
    return EMPTY;
  }
}
