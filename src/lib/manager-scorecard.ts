// Manager scorecard (Admin → Manager Scorecard, 2026-12-02). Pure rules: the database function
// manager_scorecard() (migrations/20261202_manager_scorecard.sql) gives raw counts per manager;
// this file turns them into rates, compares with the previous period and builds the Excel.
// Tested in scripts/manager-scorecard.test.ts.

export interface ScorecardRaw {
  managerId: string;
  managerName: string;
  isActive: boolean;
  portfolios: number;
  accounts: number;
  worked: number;
  calls: number;
  contacts: number;
  collected: number;
  ptpsMade: number;
  ptpsDue: number;
  ptpsKept: number;
  escManager: number;
  escAdmin: number;
  agents: number;
  signedInSeconds: number;
  idleSeconds: number;
  audits: number;
  auditAvg: number | null;
  auditsSeen: number;
  lookups: number;
  lookupCost: number;
  ownCalls: number;
  waiting: number;
  oldestWaiting: string | null;
}

export interface ScorecardRow extends ScorecardRaw {
  /** Share of the live book called at least once in the period. */
  coverage: number | null;
  contactRate: number | null;
  ptpKeptRate: number | null;
  /** Share of missed commitments that went on to an admin (not sorted out by the manager). */
  escalatedOnRate: number | null;
  idleRate: number | null;
  auditSeenRate: number | null;
  prev: {
    collected: number;
    contactRate: number | null;
    coverage: number | null;
    ptpKeptRate: number | null;
  } | null;
}

/** a / b, or null when there is nothing to divide by — shown as "—", never as 0%. */
export function rate(a: number, b: number): number | null {
  return b > 0 ? a / b : null;
}

function derive(r: ScorecardRaw) {
  return {
    coverage: rate(r.worked, r.accounts),
    contactRate: rate(r.contacts, r.calls),
    ptpKeptRate: rate(r.ptpsKept, r.ptpsDue),
    escalatedOnRate: rate(r.escAdmin, r.escManager),
    idleRate: rate(r.idleSeconds, r.signedInSeconds),
    auditSeenRate: rate(r.auditsSeen, r.audits),
  };
}

export function buildScorecard(current: ScorecardRaw[], previous: ScorecardRaw[]): ScorecardRow[] {
  const before = new Map(previous.map((p) => [p.managerId, p]));
  return current
    .map((r) => {
      const p = before.get(r.managerId);
      const pd = p ? derive(p) : null;
      return {
        ...r,
        ...derive(r),
        prev:
          p && pd
            ? {
                collected: p.collected,
                contactRate: pd.contactRate,
                coverage: pd.coverage,
                ptpKeptRate: pd.ptpKeptRate,
              }
            : null,
      };
    })
    .sort((a, b) => b.collected - a.collected || a.managerName.localeCompare(b.managerName));
}

const DAY = 86_400_000;
const toDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const fromDay = (d: string) => Date.parse(`${d}T00:00:00Z`);

/** The same number of days immediately before the range: 1–30 Nov → 2–31 Oct. */
export function previousRange(from: string, to: string): { from: string; to: string } {
  const len = Math.round((fromDay(to) - fromDay(from)) / DAY) + 1;
  return { from: toDay(fromDay(from) - len * DAY), to: toDay(fromDay(from) - DAY) };
}

/** Up/down against the previous period; null when either side is missing. */
export function change(now: number | null, before: number | null | undefined): number | null {
  if (now == null || before == null) return null;
  return now - before;
}

export const pct = (v: number | null): string => (v == null ? "—" : `${Math.round(v * 100)}%`);

export const hours = (s: number): string => (s > 0 ? `${Math.round(s / 3600)} h` : "—");

export function inr(v: number): string {
  return `₹${Math.round(v).toLocaleString("en-IN")}`;
}

/** Days since the oldest waiting request, at least 0. */
export function daysWaiting(oldest: string | null, now = Date.now()): number | null {
  if (!oldest) return null;
  return Math.max(0, Math.floor((now - Date.parse(oldest)) / DAY));
}

export const SCORECARD_HEADERS = [
  "Manager",
  "Active",
  "Live portfolios",
  "Accounts (live)",
  "Accounts called",
  "Coverage %",
  "Calls on their accounts",
  "Contacts",
  "Contact rate %",
  "Collected (₹)",
  "Collected previous period (₹)",
  "PTPs made",
  "PTPs due",
  "PTPs kept",
  "PTP kept %",
  "Missed → manager",
  "Missed → admin",
  "Agents",
  "Agent signed-in hours",
  "Agent idle hours",
  "Idle %",
  "Calls reviewed by auditor",
  "Avg audit score %",
  "Reviews opened by manager",
  "Insights lookups",
  "Insights cost (₹)",
  "Manager's own calls",
  "Retention requests waiting",
  "Oldest waiting (days)",
];

const xPct = (v: number | null) => (v == null ? null : Math.round(v * 1000) / 10);

export function scorecardXlsxRows(rows: ScorecardRow[], now = Date.now()) {
  return rows.map((r) => [
    r.managerName,
    r.isActive ? "Yes" : "No",
    r.portfolios,
    r.accounts,
    r.worked,
    xPct(r.coverage),
    r.calls,
    r.contacts,
    xPct(r.contactRate),
    Math.round(r.collected),
    r.prev ? Math.round(r.prev.collected) : null,
    r.ptpsMade,
    r.ptpsDue,
    r.ptpsKept,
    xPct(r.ptpKeptRate),
    r.escManager,
    r.escAdmin,
    r.agents,
    Math.round(r.signedInSeconds / 360) / 10,
    Math.round(r.idleSeconds / 360) / 10,
    xPct(r.idleRate),
    r.audits,
    r.auditAvg == null ? null : Math.round(r.auditAvg * 10) / 10,
    r.auditsSeen,
    r.lookups,
    Math.round(r.lookupCost * 100) / 100,
    r.ownCalls,
    r.waiting,
    daysWaiting(r.oldestWaiting, now),
  ]);
}
