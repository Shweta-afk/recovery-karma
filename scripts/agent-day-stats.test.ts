import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { getAgentTimeStats, setFixedBreak } from "../src/lib/agent-time-stats";
import {
  buildAgentDayRow,
  callCounts,
  countsToCalcStats,
  addCounts,
  rowToCounts,
  rowToStats,
  sumStats,
  hasActivity,
  istToday,
  dayMinus,
} from "../src/lib/agent-day-stats";
import type { StatusInterval } from "../src/lib/agent-presence-store";
import type { DispositionRecord } from "../src/lib/disposition-store";

const A = "a@x.com";
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:30`;
const iv = (day: string, from: string, to: string, status = "available"): StatusInterval =>
  ({
    agentId: A,
    status,
    startedAt: at(day, from),
    endedAt: at(day, to),
    lastSeenAt: at(day, to),
  }) as StatusInterval;
const call = (day: string, time: string, outcome: string, amount?: number) =>
  ({
    agentId: A,
    time: at(day, time),
    outcome,
    durationSeconds: 120,
    ringSeconds: 15,
    wrapSeconds: 30,
    ptpAmount: outcome === "promised" ? amount : undefined,
    paidAmount: outcome === "paid" ? amount : undefined,
  }) as unknown as DispositionRecord;

const D1 = "2026-11-20";
const D2 = "2026-11-21";
const d1 = [
  call(D1, "10:00", "promised", 5000),
  call(D1, "11:00", "no_answer"),
  call(D1, "12:00", "paid", 2000),
];
const d2 = [call(D2, "15:00", "callback"), call(D2, "21:30", "voicemail")];
const ivs = [iv(D1, "09:00", "18:00"), iv(D1, "15:00", "15:30", "break"), iv(D2, "09:30", "19:00")];

describe("a stored day gives the same figures as the live calculation", () => {
  // Module state: set for these tests only, or it leaks into every test file run after this one.
  beforeAll(() => setFixedBreak({ start: "13:10", end: "14:30" }));
  afterAll(() => setFixedBreak(null));
  test("time", () => {
    for (const [day, disps] of [
      [D1, d1],
      [D2, d2],
    ] as const) {
      const live = getAgentTimeStats(A, [...disps], day, ivs);
      const row = buildAgentDayRow("c", "u", A, day, [...disps], ivs);
      expect(rowToStats(A, row)).toEqual(live);
    }
  });
  test("calls, contacts, PTPs, collected", () => {
    const row = buildAgentDayRow("c", "u", A, D1, d1, ivs);
    expect(rowToCounts(row)).toEqual({
      calls: 3,
      contacts: 2,
      ptps: 1,
      ptpAmount: 5000,
      paid: 1,
      paidAmount: 2000,
    });
    expect(countsToCalcStats(rowToCounts(row)).contactRate).toBe(67);
  });
  test("summed days = calcStats over all the calls", () => {
    const sum = addCounts(callCounts(d1), callCounts(d2));
    expect(countsToCalcStats(sum)).toEqual({
      total: 5,
      ptps: 1,
      paid: 1,
      ptpAmount: 5000,
      paidAmount: 2000,
      contactRate: 60,
    });
  });
  test("range: seconds add up, login from the first day, logout from the last", () => {
    const a = getAgentTimeStats(A, d1, D1, ivs);
    const b = getAgentTimeStats(A, d2, D2, ivs);
    const s = sumStats(A, [a, b]);
    expect(s.callingSeconds).toBe(a.callingSeconds + b.callingSeconds);
    expect(s.idleSeconds).toBe((a.idleSeconds ?? 0) + (b.idleSeconds ?? 0));
    expect(s.loginTime).toEqual(a.loginTime);
    expect(s.logoutTime).toEqual(b.logoutTime);
  });
  test("a day with nothing in it is not stored", () => {
    expect(hasActivity(buildAgentDayRow("c", "u", A, "2026-11-22", [], []))).toBe(false);
  });
  test("IST day keys", () => {
    expect(istToday(Date.parse("2026-11-30T19:00:00Z"))).toBe("2026-12-01");
    expect(dayMinus("2026-12-01", 1)).toBe("2026-11-30");
  });
});
