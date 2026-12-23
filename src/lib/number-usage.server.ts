// Number Usage data (Admin / Manager → Number Usage, 2026-12-02). Service role after verifyCaller,
// scoped to the caller's company; a manager gets scopeForManager's view (own row + "rest of the
// company", own portfolios). Reads the call ledger (telephony_calls) for one IST day. Rules in
// telephony/number-usage.ts.
import { createServerFn } from "@tanstack/react-start";
import { z, tokenSchema } from "./schemas";
import { getSupabaseAdmin, verifyCaller } from "./supabase-admin.server";
import { loadCompanyDids, loadTrunk } from "./telephony/guard.server";
import { isLivePortfolio } from "./portfolio-live";
import { todayIstKey } from "./date-filter";
import {
  buildUsageReport,
  scopeForManager,
  shiftElapsed,
  type AgentManager,
  type UsageCall,
  type UsageReport,
} from "./telephony/number-usage";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const PAGE = 1000;
const MAX_CALLS = 50_000;

const hourOf = (hhmm: string | null | undefined, fallback: number) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm ?? "");
  return m ? Number(m[1]) + Number(m[2]) / 60 : fallback;
};

export type NumberUsageResult =
  | { hasNumbers: false }
  | (UsageReport & {
      hasNumbers: true;
      day: string;
      truncated: boolean;
      scope: "admin" | "manager";
    });

export const getNumberUsage = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, day: daySchema.optional() }).parse(d),
  )
  .handler(async ({ data }): Promise<NumberUsageResult> => {
    const c = await verifyCaller(data.accessToken);
    if (!c) throw new Error("Not authenticated");
    if (c.role !== "admin" && c.role !== "manager")
      throw new Error("Only admins and managers can see number usage");
    const today = todayIstKey();
    const day = data.day && data.day <= today ? data.day : today;

    const dids = (await loadCompanyDids(c.clientId)).filter((d) => d.use !== "inbound");
    if (!dids.length) return { hasNumbers: false };
    const now = new Date();
    const trunk = await loadTrunk().catch(() => null);
    const defaultCap = trunk?.defaultDidDailyCap ?? 150;

    const [{ data: ports }, { data: teams }, { data: links }, { data: agents }, { data: client }] =
      await Promise.all([
        db()
          .from("portfolios")
          .select("id, name, team_id, manager_id, closed_at, end_date")
          .eq("client_id", c.clientId),
        db()
          .from("teams")
          .select("id, manager_id, team_agents(agent_id)")
          .eq("client_id", c.clientId),
        db().from("portfolio_dids").select("portfolio_id, did_id").eq("client_id", c.clientId),
        db().from("agents").select("id, name, role, agent_extension").eq("client_id", c.clientId),
        db().from("clients").select("shift_start, shift_end").eq("id", c.clientId).maybeSingle(),
      ]);

    const agentRows = (agents ?? []) as Array<{
      id: string;
      name: string;
      role: string;
      agent_extension: string | null;
    }>;
    const nameOf = new Map(agentRows.map((a) => [a.id, a.name]));
    const byExtension = new Map(
      agentRows.filter((a) => a.agent_extension).map((a) => [a.agent_extension!.trim(), a.id]),
    );
    const teamRows = (teams ?? []) as Array<{
      id: string;
      manager_id: string | null;
      team_agents: Array<{ agent_id: string }> | null;
    }>;
    const teamManager = new Map(teamRows.map((t) => [t.id, t.manager_id]));

    // A call with no account: the caller's own manager (first team), or the caller if a manager.
    const agentManager: AgentManager = new Map();
    for (const a of agentRows)
      if (a.role === "manager") agentManager.set(a.id, { managerId: a.id, managerName: a.name });
    for (const t of teamRows) {
      if (!t.manager_id) continue;
      for (const ta of t.team_agents ?? [])
        if (!agentManager.has(ta.agent_id))
          agentManager.set(ta.agent_id, {
            managerId: t.manager_id,
            managerName: nameOf.get(t.manager_id) ?? "—",
          });
    }

    const numbersOf = new Map<string, string[]>();
    for (const l of (links ?? []) as Array<{ portfolio_id: string; did_id: string }>) {
      const list = numbersOf.get(l.portfolio_id) ?? [];
      list.push(l.did_id);
      numbersOf.set(l.portfolio_id, list);
    }
    const portfolios = (
      (ports ?? []) as Array<{
        id: string;
        name: string;
        team_id: string | null;
        manager_id: string | null;
        closed_at: string | null;
        end_date: string | null;
      }>
    ).map((p) => {
      const managerId = (p.team_id ? teamManager.get(p.team_id) : null) ?? p.manager_id ?? null;
      return {
        id: p.id,
        name: p.name,
        managerId,
        managerName: managerId ? (nameOf.get(managerId) ?? "—") : null,
        live: isLivePortfolio(p, day),
        numberIds: numbersOf.get(p.id) ?? [],
      };
    });

    // The day's outbound calls on the company's numbers.
    const from = new Date(`${day}T00:00:00+05:30`).toISOString();
    const to = new Date(Date.parse(`${day}T00:00:00+05:30`) + 86_400_000).toISOString();
    const raw: Array<{
      did_id: string;
      agent_id: string | null;
      debtor_id: string | null;
      request_extension: string | null;
    }> = [];
    let truncated = false;
    for (let offset = 0; ; offset += PAGE) {
      const { data: rows, error } = await db()
        .from("telephony_calls")
        .select("did_id, agent_id, debtor_id, request_extension")
        .eq("client_id", c.clientId)
        .eq("direction", "outbound")
        .not("did_id", "is", null)
        .gte("started_at", from)
        .lt("started_at", to)
        .order("id")
        .range(offset, offset + PAGE - 1);
      if (error) throw new Error(error.message);
      raw.push(...(rows ?? []));
      if ((rows ?? []).length < PAGE) break;
      if (raw.length >= MAX_CALLS) {
        truncated = true;
        break;
      }
    }

    const debtorIds = [...new Set(raw.map((r) => r.debtor_id).filter(Boolean))] as string[];
    const portfolioOf = new Map<string, string>();
    for (let i = 0; i < debtorIds.length; i += 300) {
      const { data: ds } = await db()
        .from("debtors")
        .select("id, portfolio_id")
        .eq("client_id", c.clientId)
        .in("id", debtorIds.slice(i, i + 300));
      for (const d of (ds ?? []) as Array<{ id: string; portfolio_id: string | null }>)
        if (d.portfolio_id) portfolioOf.set(d.id, d.portfolio_id);
    }

    const calls: UsageCall[] = raw.map((r) => ({
      didId: r.did_id,
      agentId:
        r.agent_id ??
        (r.request_extension ? (byExtension.get(r.request_extension.trim()) ?? null) : null),
      portfolioId: r.debtor_id ? (portfolioOf.get(r.debtor_id) ?? null) : null,
    }));

    const shift = client as { shift_start: string | null; shift_end: string | null } | null;
    const elapsed = shiftElapsed(day, now, {
      startHour: hourOf(shift?.shift_start, 8),
      endHour: hourOf(shift?.shift_end, 20),
    });
    const report = buildUsageReport({
      numbers: dids.map((d) => ({
        id: d.id,
        number: d.number,
        // Daily-rotation numbers only ever make Manual Dial calls.
        manual: d.manual || d.rotation,
        ai: d.ai_only,
        dailyCap: d.daily_cap,
        resting: !!d.resting_until && new Date(d.resting_until) > now,
      })),
      portfolios,
      calls,
      agentManager,
      defaultCap,
      elapsed,
    });
    const scoped = c.role === "manager" ? scopeForManager(report, c.agentId ?? "") : report;
    return { ...scoped, hasNumbers: true, day, truncated, scope: c.role };
  });
