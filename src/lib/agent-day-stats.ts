// Daily per-agent summary (user, 2026-12-01: "save some data and just keep it static").
//
// One row per agent per IST day in `agent_day_stats`, written by the server
// (agent-day-stats.server.ts) from that day's call_logs + agent_status_log with the same
// getAgentTimeStats the screens use. Screens read the rows for finished days and calculate only
// today live, so picking "yesterday" or "last month" is a sum, not a recalculation over every call.
//
// Pure: no database, no browser. Tested in scripts/agent-day-stats.test.ts.
import type { AgentTimeStats } from "./agent-time-stats";
import { getAgentTimeStats } from "./agent-time-stats";
import type { DispositionRecord } from "./disposition-store";
import type { StatusInterval } from "./agent-presence-store";

/** A stored day, as the table holds it. Seconds are whole numbers; null = not recorded. */
export interface AgentDayRow {
  client_id: string;
  agent_id: string;
  day: string;
  calls: number;
  contacts: number;
  ptps: number;
  ptp_amount: number;
  paid: number;
  paid_amount: number;
  talk_seconds: number;
  ring_seconds: number | null;
  wrap_seconds: number | null;
  break_seconds: number | null;
  idle_seconds: number | null;
  signed_in_seconds: number | null;
  lunch_seconds: number | null;
  login_at: string | null;
  logout_at: string | null;
  presence_recorded: boolean;
}

const NON_CONTACT = ["no_answer", "voicemail"];
const isPayment = (o: string) => o === "paid" || o === "partial_paid";

/** Call counts exactly as calcStats (disposition-store.ts) counts them, plus contacts as a count
 *  (calcStats only gives a rounded rate, which can't be added across days). */
export function callCounts(disps: DispositionRecord[]) {
  let contacts = 0;
  let ptps = 0;
  let ptpAmount = 0;
  let paid = 0;
  let paidAmount = 0;
  for (const d of disps) {
    if (!NON_CONTACT.includes(d.outcome)) contacts++;
    if (d.outcome === "promised") {
      ptps++;
      ptpAmount += d.ptpAmount ?? 0;
    }
    if (isPayment(d.outcome)) {
      paid++;
      paidAmount += d.paidAmount ?? 0;
    }
  }
  return { calls: disps.length, contacts, ptps, ptpAmount, paid, paidAmount };
}

/**
 * One agent's row for one IST day. `disps` = that agent's call logs SAVED on that day (the
 * screens scope calls by the day they were saved, and so does this); `intervals` = their status
 * rows overlapping the day, keyed by the same agentId as the dispositions.
 */
export function buildAgentDayRow(
  clientId: string,
  agentUuid: string,
  agentKey: string,
  day: string,
  disps: DispositionRecord[],
  intervals: StatusInterval[],
): AgentDayRow {
  const t = getAgentTimeStats(agentKey, disps, day, intervals);
  const c = callCounts(disps);
  const r = (n: number | null) => (n == null ? null : Math.round(n));
  return {
    client_id: clientId,
    agent_id: agentUuid,
    day,
    calls: c.calls,
    contacts: c.contacts,
    ptps: c.ptps,
    ptp_amount: c.ptpAmount,
    paid: c.paid,
    paid_amount: c.paidAmount,
    talk_seconds: Math.round(t.callingSeconds),
    ring_seconds: r(t.ringingSeconds),
    wrap_seconds: r(t.dispositionSeconds),
    break_seconds: r(t.breakSeconds),
    idle_seconds: r(t.idleSeconds),
    signed_in_seconds: r(t.loggedInSeconds),
    lunch_seconds: r(t.lunchSeconds),
    login_at: t.loginTime ? t.loginTime.toISOString() : null,
    logout_at: t.logoutTime ? t.logoutTime.toISOString() : null,
    presence_recorded: t.presenceRecorded,
  };
}

/** A day worth storing: something happened. */
export function hasActivity(row: AgentDayRow): boolean {
  return row.calls > 0 || row.presence_recorded;
}

/** A stored row turned back into the shapes the screens use. */
export function rowToStats(agentKey: string, row: AgentDayRow): AgentTimeStats {
  return {
    agentId: agentKey,
    callingSeconds: row.talk_seconds,
    ringingSeconds: row.ring_seconds,
    dispositionSeconds: row.wrap_seconds,
    breakSeconds: row.break_seconds,
    idleSeconds: row.idle_seconds,
    loggedInSeconds: row.signed_in_seconds,
    loginTime: row.login_at ? new Date(row.login_at) : null,
    logoutTime: row.logout_at ? new Date(row.logout_at) : null,
    presenceRecorded: row.presence_recorded,
    lunchSeconds: row.lunch_seconds,
  };
}

export interface DayCounts {
  calls: number;
  contacts: number;
  ptps: number;
  ptpAmount: number;
  paid: number;
  paidAmount: number;
}

export const EMPTY_COUNTS: DayCounts = {
  calls: 0,
  contacts: 0,
  ptps: 0,
  ptpAmount: 0,
  paid: 0,
  paidAmount: 0,
};

export function rowToCounts(row: AgentDayRow): DayCounts {
  return {
    calls: row.calls,
    contacts: row.contacts,
    ptps: row.ptps,
    ptpAmount: Number(row.ptp_amount),
    paid: row.paid,
    paidAmount: Number(row.paid_amount),
  };
}

export function addCounts(a: DayCounts, b: DayCounts): DayCounts {
  return {
    calls: a.calls + b.calls,
    contacts: a.contacts + b.contacts,
    ptps: a.ptps + b.ptps,
    ptpAmount: a.ptpAmount + b.ptpAmount,
    paid: a.paid + b.paid,
    paidAmount: a.paidAmount + b.paidAmount,
  };
}

/** calcStats' shape (total, ptps, paid, amounts, contactRate %) from summed counts. */
export function countsToCalcStats(c: DayCounts) {
  return {
    total: c.calls,
    ptps: c.ptps,
    paid: c.paid,
    ptpAmount: c.ptpAmount,
    paidAmount: c.paidAmount,
    contactRate: c.calls > 0 ? Math.round((c.contacts / c.calls) * 100) : 0,
  };
}

/**
 * Days added up the way getAgentTimeStatsRange adds them: seconds summed over the days that
 * carry them (null when none do), login from the first tracked day, logout from the last.
 * `per` must be in day order.
 */
export function sumStats(agentKey: string, per: AgentTimeStats[]): AgentTimeStats {
  const add = (f: (s: AgentTimeStats) => number | null) => {
    const vals = per.map(f).filter((v): v is number => v != null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  };
  const tracked = per.filter((s) => s.presenceRecorded);
  return {
    agentId: agentKey,
    callingSeconds: per.reduce((a, s) => a + s.callingSeconds, 0),
    ringingSeconds: add((s) => s.ringingSeconds),
    dispositionSeconds: add((s) => s.dispositionSeconds),
    breakSeconds: add((s) => s.breakSeconds),
    idleSeconds: add((s) => s.idleSeconds),
    loggedInSeconds: add((s) => s.loggedInSeconds),
    loginTime: tracked[0]?.loginTime ?? null,
    logoutTime: tracked.at(-1)?.logoutTime ?? null,
    presenceRecorded: tracked.length > 0,
    lunchSeconds: add((s) => s.lunchSeconds),
  };
}

/** A stored-but-empty day for an agent with no row on a built day: nothing happened. */
export function emptyDayStats(agentKey: string): AgentTimeStats {
  return {
    agentId: agentKey,
    callingSeconds: 0,
    ringingSeconds: null,
    dispositionSeconds: null,
    breakSeconds: null,
    idleSeconds: null,
    loggedInSeconds: null,
    loginTime: null,
    logoutTime: null,
    presenceRecorded: false,
    lunchSeconds: null,
  };
}

/** The IST day `n` days before `day` ("YYYY-MM-DD"). */
export function dayMinus(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
}

/** Today's IST day key. */
export function istToday(now = Date.now()): string {
  return new Date(now + 5.5 * 3_600_000).toISOString().slice(0, 10);
}

/** Minutes past IST midnight. */
export function istMinutes(now = Date.now()): number {
  const d = new Date(now + 5.5 * 3_600_000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/** Days the nightly job rebuilds: the three before today (late talk time, late forms). */
export const NIGHTLY_DAYS = 3;
/** Earliest day built on first run (measured time began 2026-08-30). */
export const BACKFILL_FROM = "2026-08-30";
