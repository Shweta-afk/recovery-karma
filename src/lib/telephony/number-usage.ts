// Number Usage (Admin / Manager → Number Usage, 2026-12-02). Pure rules, no I/O; tested in
// scripts/number-usage.test.ts. The server (number-usage.server.ts) reads the ledger.
//
// Who used the company's calling numbers on one IST day, and whether each portfolio has enough
// numbers. A call's kind (Manual Dial vs Call Queue) is the kind of NUMBER it went out on —
// manual numbers are used only by Manual Dial and the rest only by the Call Queue (did-rules.ts).
// A number moved between the two during the day counts under what it is now.
// A call belongs to the manager of its account's portfolio (its team's manager, else
// portfolios.manager_id — the Manager Scorecard's rule); a call with no account (manual) to the
// caller's team's manager; a manager's own call to that manager.
import { capLevel, type CapLevel } from "./did-rules";

export interface UsageNumber {
  id: string;
  number: string;
  manual: boolean;
  /** Kept for the AI alone: its calls count as AI calls, never as a team's Call Queue calls. */
  ai?: boolean;
  /** This number's own cap; null = the platform default. */
  dailyCap: number | null;
  resting: boolean;
}

export interface UsagePortfolio {
  id: string;
  name: string;
  managerId: string | null;
  managerName: string | null;
  live: boolean;
  numberIds: string[];
}

export interface UsageCall {
  didId: string;
  agentId: string | null;
  portfolioId: string | null;
}

/** Who a call with no portfolio belongs to: the caller's manager (or themselves, if a manager). */
export type AgentManager = Map<string, { managerId: string; managerName: string }>;

export interface ManagerUsage {
  managerId: string;
  managerName: string;
  manualCalls: number;
  queueCalls: number;
  /** AI calls on this manager's accounts, on the AI's own numbers. */
  aiCalls: number;
  /** Share of the company's Manual Dial / Call Queue calls that day, 0–1. */
  manualShare: number;
  queueShare: number;
}

export type PortfolioVerdict = "ok" | "tight" | "short" | "no_numbers" | "idle";

export interface PortfolioUsage {
  id: string;
  name: string;
  managerId: string | null;
  managerName: string | null;
  numbers: number;
  calls: number;
  /** Calls this day is heading for, at the pace so far (= calls for a finished day). */
  projected: number;
  /** Numbers needed for `projected` at the cap: ceil(projected / cap). */
  needed: number;
  /** Calls the portfolio's numbers made today in total — including other portfolios sharing them. */
  numbersLoad: number;
  numbersCapacity: number;
  verdict: PortfolioVerdict;
}

export interface NumberUsage {
  id: string;
  number: string;
  manual: boolean;
  ai: boolean;
  resting: boolean;
  cap: number;
  calls: number;
  level: CapLevel;
  portfolios: string[];
  /** Calls on this number by manager, most first. */
  byManager: Array<{ managerId: string; managerName: string; calls: number }>;
}

export interface UsageReport {
  totals: {
    manualNumbers: number;
    queueNumbers: number;
    aiNumbers: number;
    aiCalls: number;
    aiCapacity: number;
    manualCalls: number;
    queueCalls: number;
    manualCapacity: number;
    queueCapacity: number;
    overCap: number;
    /** Share of the shift gone by (1 for a finished day); projections divide by it. */
    shiftElapsed: number;
  };
  managers: ManagerUsage[];
  portfolios: PortfolioUsage[];
  numbers: NumberUsage[];
}

export const NO_MANAGER = { managerId: "none", managerName: "Not on a team" };

/** Share of the shift (hours from IST midnight, may be fractional; default 08:00–20:00) gone by at `now` on `day` (1 when the day is over). */
export function shiftElapsed(
  day: string,
  now: Date,
  shift: { startHour: number; endHour: number } = { startHour: 8, endHour: 20 },
): number {
  const midnight = Date.parse(`${day}T00:00:00+05:30`);
  const start = midnight + shift.startHour * 3_600_000;
  const end = midnight + shift.endHour * 3_600_000;
  const t = now.getTime();
  if (t >= end) return 1;
  if (t <= start) return 0;
  return (t - start) / (end - start);
}

/** Calls the day is heading for. Too early in the shift (<10%) to judge → calls so far. */
export function projectCalls(calls: number, elapsed: number): number {
  if (elapsed >= 1 || elapsed < 0.1) return calls;
  return Math.round(calls / elapsed);
}

export function portfolioVerdict(p: {
  numbers: number;
  projected: number;
  needed: number;
  numbersLoad: number;
  numbersCapacity: number;
  projectedLoad: number;
}): PortfolioVerdict {
  if (!p.numbers) return "no_numbers";
  if (!p.projected) return "idle";
  if (p.needed > p.numbers || p.projectedLoad > p.numbersCapacity) return "short";
  if (p.projectedLoad > p.numbersCapacity * 0.8) return "tight";
  return "ok";
}

export const VERDICT_LABEL: Record<PortfolioVerdict, string> = {
  ok: "Enough numbers",
  tight: "Close to the limit",
  short: "Needs more numbers",
  no_numbers: "No numbers — can't dial",
  idle: "No calls yet",
};

export function buildUsageReport(input: {
  numbers: UsageNumber[];
  portfolios: UsagePortfolio[];
  calls: UsageCall[];
  agentManager: AgentManager;
  defaultCap: number;
  elapsed: number;
}): UsageReport {
  const { numbers, portfolios, calls, agentManager, defaultCap, elapsed } = input;
  const byId = new Map(numbers.map((n) => [n.id, n]));
  const portById = new Map(portfolios.map((p) => [p.id, p]));
  const capOf = (n: UsageNumber) => n.dailyCap ?? defaultCap;

  const managerOf = (c: UsageCall) => {
    const p = c.portfolioId ? portById.get(c.portfolioId) : undefined;
    if (p?.managerId) return { managerId: p.managerId, managerName: p.managerName ?? "—" };
    return (c.agentId && agentManager.get(c.agentId)) || NO_MANAGER;
  };

  const perNumber = new Map<string, number>();
  const perNumberManager = new Map<string, Map<string, { managerName: string; calls: number }>>();
  const perPortfolio = new Map<string, number>();
  const managers = new Map<string, ManagerUsage>();
  let manualCalls = 0;
  let queueCalls = 0;
  let aiCalls = 0;

  for (const c of calls) {
    const n = byId.get(c.didId);
    if (!n) continue; // a number the company no longer holds
    perNumber.set(c.didId, (perNumber.get(c.didId) ?? 0) + 1);
    const m = managerOf(c);
    const nm = perNumberManager.get(c.didId) ?? new Map();
    const cur = nm.get(m.managerId) ?? { managerName: m.managerName, calls: 0 };
    cur.calls++;
    nm.set(m.managerId, cur);
    perNumberManager.set(c.didId, nm);
    const row = managers.get(m.managerId) ?? {
      ...m,
      manualCalls: 0,
      queueCalls: 0,
      aiCalls: 0,
      manualShare: 0,
      queueShare: 0,
    };
    if (n.ai) {
      row.aiCalls++;
      aiCalls++;
    } else if (n.manual) {
      row.manualCalls++;
      manualCalls++;
    } else {
      row.queueCalls++;
      queueCalls++;
      if (c.portfolioId)
        perPortfolio.set(c.portfolioId, (perPortfolio.get(c.portfolioId) ?? 0) + 1);
    }
    managers.set(m.managerId, row);
  }
  for (const m of managers.values()) {
    m.manualShare = manualCalls ? m.manualCalls / manualCalls : 0;
    m.queueShare = queueCalls ? m.queueCalls / queueCalls : 0;
  }

  const portfolioNames = new Map<string, string[]>();
  for (const p of portfolios)
    if (p.live)
      for (const id of p.numberIds) {
        const list = portfolioNames.get(id) ?? [];
        list.push(p.name);
        portfolioNames.set(id, list);
      }

  const portfolioRows: PortfolioUsage[] = portfolios
    .filter((p) => p.live)
    .map((p) => {
      const ids = p.numberIds.filter(
        (id) => byId.has(id) && !byId.get(id)!.manual && !byId.get(id)!.ai,
      );
      const callsHere = perPortfolio.get(p.id) ?? 0;
      const projected = projectCalls(callsHere, elapsed);
      const capSum = ids.reduce((s, id) => s + capOf(byId.get(id)!), 0);
      const avgCap = ids.length ? capSum / ids.length : defaultCap;
      const load = ids.reduce((s, id) => s + (perNumber.get(id) ?? 0), 0);
      const needed = projected ? Math.ceil(projected / avgCap) : 0;
      return {
        id: p.id,
        name: p.name,
        managerId: p.managerId,
        managerName: p.managerName,
        numbers: ids.length,
        calls: callsHere,
        projected,
        needed,
        numbersLoad: load,
        numbersCapacity: capSum,
        verdict: portfolioVerdict({
          numbers: ids.length,
          projected,
          needed,
          numbersLoad: load,
          numbersCapacity: capSum,
          projectedLoad: projectCalls(load, elapsed),
        }),
      };
    })
    .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));

  const numberRows: NumberUsage[] = numbers
    .map((n) => {
      const used = perNumber.get(n.id) ?? 0;
      const cap = capOf(n);
      return {
        id: n.id,
        number: n.number,
        manual: n.manual,
        ai: !!n.ai,
        resting: n.resting,
        cap,
        calls: used,
        level: capLevel(used, cap),
        portfolios: n.manual || n.ai ? [] : (portfolioNames.get(n.id) ?? []),
        byManager: [...(perNumberManager.get(n.id) ?? new Map())]
          .map(([managerId, v]) => ({ managerId, managerName: v.managerName, calls: v.calls }))
          .sort((a, b) => b.calls - a.calls),
      };
    })
    .sort(
      (a, b) =>
        Number(b.manual) - Number(a.manual) || Number(a.ai) - Number(b.ai) || b.calls - a.calls,
    );

  const manualNums = numbers.filter((n) => n.manual);
  const queueNums = numbers.filter((n) => !n.manual && !n.ai);
  const aiNums = numbers.filter((n) => n.ai);
  return {
    totals: {
      manualNumbers: manualNums.length,
      queueNumbers: queueNums.length,
      aiNumbers: aiNums.length,
      aiCalls,
      aiCapacity: aiNums.reduce((s, n) => s + capOf(n), 0),
      manualCalls,
      queueCalls,
      manualCapacity: manualNums.reduce((s, n) => s + capOf(n), 0),
      queueCapacity: queueNums.reduce((s, n) => s + capOf(n), 0),
      overCap: numberRows.filter((n) => n.calls >= n.cap).length,
      shiftElapsed: elapsed,
    },
    managers: [...managers.values()].sort(
      (a, b) =>
        b.manualCalls + b.queueCalls + b.aiCalls - (a.manualCalls + a.queueCalls + a.aiCalls),
    ),
    portfolios: portfolioRows,
    numbers: numberRows,
  };
}

/**
 * What a manager may see: their own row, everyone else folded into "Rest of the company" (so
 * they can compare their share without reading another team's figures), their own portfolios,
 * and the company's numbers (counts only, as on the number pickers — without other managers'
 * names in the per-number breakdown).
 */
export function scopeForManager(r: UsageReport, managerId: string): UsageReport {
  const mine = r.managers.filter((m) => m.managerId === managerId);
  const rest = r.managers.filter((m) => m.managerId !== managerId);
  const restRow: ManagerUsage | null = rest.length
    ? {
        managerId: "rest",
        managerName: "Rest of the company",
        manualCalls: rest.reduce((s, m) => s + m.manualCalls, 0),
        queueCalls: rest.reduce((s, m) => s + m.queueCalls, 0),
        aiCalls: rest.reduce((s, m) => s + m.aiCalls, 0),
        manualShare: rest.reduce((s, m) => s + m.manualShare, 0),
        queueShare: rest.reduce((s, m) => s + m.queueShare, 0),
      }
    : null;
  return {
    ...r,
    managers: [...mine, ...(restRow ? [restRow] : [])],
    portfolios: r.portfolios.filter((p) => p.managerId === managerId),
    numbers: r.numbers.map((n) => {
      const own = n.byManager.filter((b) => b.managerId === managerId);
      const others = n.byManager
        .filter((b) => b.managerId !== managerId)
        .reduce((s, b) => s + b.calls, 0);
      return {
        ...n,
        byManager: [
          ...own,
          ...(others ? [{ managerId: "rest", managerName: "Others", calls: others }] : []),
        ],
      };
    }),
  };
}

export const pct = (x: number) => `${Math.round(x * 100)}%`;
