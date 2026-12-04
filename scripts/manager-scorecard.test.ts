import { describe, expect, test } from "bun:test";
import {
  buildScorecard,
  change,
  daysWaiting,
  pct,
  previousRange,
  rate,
  SCORECARD_HEADERS,
  scorecardXlsxRows,
  type ScorecardRaw,
} from "../src/lib/manager-scorecard";

const raw = (p: Partial<ScorecardRaw>): ScorecardRaw => ({
  managerId: "m",
  managerName: "Nita",
  isActive: true,
  portfolios: 1,
  accounts: 0,
  worked: 0,
  calls: 0,
  contacts: 0,
  collected: 0,
  ptpsMade: 0,
  ptpsDue: 0,
  ptpsKept: 0,
  escManager: 0,
  escAdmin: 0,
  agents: 0,
  signedInSeconds: 0,
  idleSeconds: 0,
  audits: 0,
  auditAvg: null,
  auditsSeen: 0,
  lookups: 0,
  lookupCost: 0,
  ownCalls: 0,
  waiting: 0,
  oldestWaiting: null,
  ...p,
});

describe("manager scorecard", () => {
  test("previous period is the same number of days just before", () => {
    expect(previousRange("2026-11-01", "2026-11-30")).toEqual({
      from: "2026-10-02",
      to: "2026-10-31",
    });
    expect(previousRange("2026-03-01", "2026-03-01")).toEqual({
      from: "2026-02-28",
      to: "2026-02-28",
    });
  });

  test("nothing to divide by is unknown, not 0%", () => {
    expect(rate(0, 0)).toBeNull();
    expect(pct(null)).toBe("—");
    expect(pct(rate(1, 4))).toBe("25%");
    expect(change(0.5, null)).toBeNull();
    expect(change(0.5, 0.25)).toBe(0.25);
  });

  test("rates, comparison and order by collected", () => {
    const rows = buildScorecard(
      [
        raw({
          managerId: "a",
          managerName: "Asha",
          accounts: 10,
          worked: 5,
          calls: 20,
          contacts: 5,
          collected: 100,
        }),
        raw({
          managerId: "b",
          managerName: "Ben",
          collected: 500,
          ptpsDue: 4,
          ptpsKept: 1,
          escManager: 4,
          escAdmin: 3,
        }),
      ],
      [raw({ managerId: "a", calls: 10, contacts: 5, collected: 40 })],
    );
    expect(rows.map((r) => r.managerName)).toEqual(["Ben", "Asha"]);
    const asha = rows[1];
    expect(asha.coverage).toBe(0.5);
    expect(asha.contactRate).toBe(0.25);
    expect(asha.prev?.collected).toBe(40);
    expect(asha.prev?.contactRate).toBe(0.5);
    expect(rows[0].prev).toBeNull();
    expect(rows[0].ptpKeptRate).toBe(0.25);
    expect(rows[0].escalatedOnRate).toBe(0.75);
  });

  test("days waiting and Excel row width", () => {
    const now = Date.parse("2026-12-02T10:00:00Z");
    expect(daysWaiting("2026-11-28T09:00:00Z", now)).toBe(4);
    expect(daysWaiting(null, now)).toBeNull();
    const x = scorecardXlsxRows(buildScorecard([raw({})], []), now);
    expect(x[0].length).toBe(SCORECARD_HEADERS.length);
  });
});
