import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DIALLER_MODES,
  SIZER_DEFAULTS,
  estimate,
  formatDuration,
  normaliseInputs,
  secondsPerDial,
  size,
  type SizerInputs,
} from "../src/lib/sales/toolkit/capacity-rules";
import { DEFAULT_LINES_PER_AGENT } from "../src/lib/telephony/predictive-rules";
import { WORK_END_HOUR, WORK_START_HOUR } from "../src/lib/agent-time-stats";

// Tested in scripts/sales-toolkit-capacity.test.ts — sales toolkit, idea 1 (capacity sizer).
// Expected numbers below are worked by hand from the formulas in capacity-rules.ts.

const base = (over: Partial<SizerInputs> = {}): SizerInputs =>
  normaliseInputs({ ...SIZER_DEFAULTS, accounts: 1000, mode: "productive", ...over });

describe("defaults are pinned to the platform's own rules", () => {
  test("lines per agent match the Productive Dial default", () => {
    expect(SIZER_DEFAULTS.linesPerAgent).toBe(DEFAULT_LINES_PER_AGENT);
  });
  test("calling window matches the agent time window (08:00–20:00)", () => {
    expect(WORK_START_HOUR).toBe(8);
    expect(WORK_END_HOUR).toBe(20);
  });
  test("number daily cap matches the platform default in guard.server.ts", () => {
    const src = readFileSync(join(import.meta.dir, "../src/lib/telephony/guard.server.ts"), "utf8");
    expect(src).toMatch(/default_did_daily_cap \?\? 150/);
    expect(SIZER_DEFAULTS.numberDailyCap).toBe(150);
  });
  test("planning ceiling sits below the number cap and under the yellow line (120)", () => {
    expect(SIZER_DEFAULTS.numberPlanningCeiling).toBeLessThanOrEqual(SIZER_DEFAULTS.numberDailyCap);
    expect(SIZER_DEFAULTS.numberPlanningCeiling).toBe(120);
  });
});

describe("normaliseInputs", () => {
  test("missing or garbage values fall back to defaults, never throw", () => {
    const i = normaliseInputs({ accounts: "abc", contactRate: undefined, mode: "nonsense" });
    expect(i.accounts).toBe(0);
    expect(i.contactRate).toBe(SIZER_DEFAULTS.contactRate);
    expect(i.mode).toBe("productive");
  });
  test("values are clamped to sane ranges", () => {
    const i = normaliseInputs({
      accounts: -5,
      contactRate: 3,
      shiftHours: 40,
      utilisation: 0.01,
      linesPerAgent: 99,
      workingDaysPerMonth: 0,
    });
    expect(i.accounts).toBe(0);
    expect(i.contactRate).toBe(1);
    expect(i.shiftHours).toBe(12);
    expect(i.utilisation).toBe(0.3);
    expect(i.linesPerAgent).toBe(10);
    expect(i.workingDaysPerMonth).toBe(1);
  });
  test("modes are the two dialler modes only", () => {
    expect([...DIALLER_MODES]).toEqual(["productive", "progressive"]);
    expect(normaliseInputs({ mode: "progressive" }).mode).toBe("progressive");
  });
});

describe("agent time per dial", () => {
  test("Progressive adds ring time; Productive does not", () => {
    const i = base({
      contactRate: 0.25,
      talkSecondsPerContact: 150,
      wrapSecondsPerCall: 30,
      ringSecondsPerCall: 20,
    });
    expect(secondsPerDial({ ...i, mode: "productive" })).toBe(67.5);
    expect(secondsPerDial({ ...i, mode: "progressive" })).toBe(87.5);
  });
});

describe("estimate, worked by hand", () => {
  test("1,000 accounts, Productive Dial: one agent, five lines, two numbers", () => {
    const r = estimate(base());
    expect(r.dialsPerMonth).toBe(4000);
    expect(r.dialsPerDay).toBe(154); // ceil(4000 / 26)
    expect(r.productiveSecondsPerAgentDay).toBe(39600); // 12h − 60m
    expect(r.dialsPerAgentDay).toBe(410); // floor(39600 × 0.7 / 67.5)
    expect(r.agents).toBe(1);
    expect(r.lines).toBe(5);
    expect(r.numbers).toBe(2); // ceil(154 / 120)
  });

  test("same book in Progressive Dial: agents rise, lines stay zero", () => {
    const r = estimate(base({ mode: "progressive" }));
    expect(r.dialsPerAgentDay).toBe(316); // floor(27720 / 87.5)
    expect(r.agents).toBe(1);
    expect(r.lines).toBe(0);
  });

  test("10,000 accounts, Productive Dial: four agents, twenty lines, thirteen numbers", () => {
    const r = estimate(base({ accounts: 10000 }));
    expect(r.dialsPerDay).toBe(1539);
    expect(r.agents).toBe(4); // ceil(1539 / 410)
    expect(r.lines).toBe(20);
    expect(r.numbers).toBe(13); // ceil(1539 / 120)
  });

  test("no accounts means no agents, lines or numbers", () => {
    const r = estimate(base({ accounts: 0 }));
    expect(r.agents).toBe(0);
    expect(r.lines).toBe(0);
    expect(r.numbers).toBe(0);
  });

  test("seat revenue is agents × proposed price, and zero when unpriced", () => {
    expect(
      estimate(base({ accounts: 10000, pricePerSeatPerMonth: 5000 })).seatRevenuePerMonth,
    ).toBe(20000);
    expect(estimate(base({ accounts: 10000 })).seatRevenuePerMonth).toBe(0);
  });

  test("a bigger share of contacts never needs fewer agents", () => {
    const lo = size(base({ accounts: 10000, mode: "progressive", contactRate: 0.05 }));
    const mid = size(base({ accounts: 10000, mode: "progressive", contactRate: 0.25 }));
    const hi = size(base({ accounts: 10000, mode: "progressive", contactRate: 0.6 }));
    expect(lo.base.agents).toBeLessThanOrEqual(mid.base.agents);
    expect(hi.base.agents).toBeGreaterThanOrEqual(mid.base.agents);
    expect(mid.agentsIfContactLower).toBeLessThanOrEqual(mid.base.agents);
    expect(mid.agentsIfContactHigher).toBeGreaterThanOrEqual(mid.base.agents);
  });
});

describe("size() warnings", () => {
  test("warns when no accounts are entered", () => {
    expect(size(base({ accounts: 0 })).warnings).toContain("Enter the number of accounts to work.");
  });
  test("warns when the break is as long as the shift", () => {
    const w = size(base({ shiftHours: 1, breakMinutes: 60 })).warnings;
    expect(w).toContain("The break is as long as the shift.");
  });
  test("a clean plan has no warnings", () => {
    expect(size(base()).warnings).toEqual([]);
  });
});

describe("formatDuration", () => {
  test("hours, minutes and seconds", () => {
    expect(formatDuration(3900)).toBe("1h 05m");
    expect(formatDuration(150)).toBe("2m");
    expect(formatDuration(30)).toBe("30s");
    expect(formatDuration(-4)).toBe("0s");
  });
});
