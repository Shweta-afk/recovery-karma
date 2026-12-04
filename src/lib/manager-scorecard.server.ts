// Manager scorecard data (Admin → Manager Scorecard). Admins only, scoped to their own company.
// Counts come from SQL manager_scorecard() (migrations/20261202_manager_scorecard.sql, service
// role only); rates and the previous-period comparison are built in manager-scorecard.ts.
import { createServerFn } from "@tanstack/react-start";
import { z, tokenSchema } from "./schemas";
import { getSupabaseAdmin, verifyCaller } from "./supabase-admin.server";
import {
  buildScorecard,
  previousRange,
  type ScorecardRaw,
  type ScorecardRow,
} from "./manager-scorecard";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- function newer than generated types
const db = () => getSupabaseAdmin() as any;

const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const MAX_DAYS = 366;

type SqlRow = Record<string, string | number | boolean | null>;
const n = (v: unknown) => Number(v) || 0;

async function load(clientId: string, from: string, to: string): Promise<ScorecardRaw[]> {
  const { data, error } = await db().rpc("manager_scorecard", {
    p_client: clientId,
    p_from: from,
    p_to: to,
  });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883")
      throw new Error(
        "The manager scorecard needs a database update that hasn't been applied yet.",
      );
    throw new Error(error.message);
  }
  return ((data ?? []) as SqlRow[]).map((r) => ({
    managerId: String(r.manager_id),
    managerName: String(r.manager_name ?? "—"),
    isActive: r.is_active !== false,
    portfolios: n(r.portfolios),
    accounts: n(r.accounts),
    worked: n(r.worked),
    calls: n(r.calls),
    contacts: n(r.contacts),
    collected: n(r.collected),
    ptpsMade: n(r.ptps_made),
    ptpsDue: n(r.ptps_due),
    ptpsKept: n(r.ptps_kept),
    escManager: n(r.esc_manager),
    escAdmin: n(r.esc_admin),
    agents: n(r.agents),
    signedInSeconds: n(r.signed_in_seconds),
    idleSeconds: n(r.idle_seconds),
    audits: n(r.audits),
    auditAvg: r.audit_avg == null ? null : Number(r.audit_avg),
    auditsSeen: n(r.audits_seen),
    lookups: n(r.lookups),
    lookupCost: n(r.lookup_cost),
    ownCalls: n(r.own_calls),
    waiting: n(r.waiting),
    oldestWaiting: r.oldest_waiting == null ? null : String(r.oldest_waiting),
  }));
}

export const getManagerScorecard = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, from: daySchema, to: daySchema }).parse(d),
  )
  .handler(
    async ({
      data,
    }): Promise<{
      from: string;
      to: string;
      prevFrom: string;
      prevTo: string;
      rows: ScorecardRow[];
    }> => {
      const c = await verifyCaller(data.accessToken);
      if (!c) throw new Error("Not authenticated");
      if (c.role !== "admin") throw new Error("Only admins can see the manager scorecard");
      const [from, to] = data.from <= data.to ? [data.from, data.to] : [data.to, data.from];
      const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
      if (days > MAX_DAYS) throw new Error(`Pick a range of at most ${MAX_DAYS} days`);
      const prev = previousRange(from, to);
      const [current, previous] = await Promise.all([
        load(c.clientId, from, to),
        load(c.clientId, prev.from, prev.to),
      ]);
      return {
        from,
        to,
        prevFrom: prev.from,
        prevTo: prev.to,
        rows: buildScorecard(current, previous),
      };
    },
  );
