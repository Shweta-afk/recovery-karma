import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  callingDays,
  campaignPhase,
  fits,
  inHours,
  nextRun,
  planProblem,
  planWords,
  type CampaignPlan,
} from "../src/lib/ai-agent/campaign-rules";
import { NO_TALK } from "../src/lib/ai-agent/live-rules";

// 24 Dec 2026 is a Thursday.
const plan: CampaignPlan = {
  startDate: "2026-12-24",
  endDate: "2026-12-30",
  weekdays: [1, 2, 3, 4, 5, 6],
  windowStart: "10:00",
  windowEnd: "13:00",
  maxTries: 3,
  triesPerDay: 1,
};
const ist = (s: string) => new Date(`${s}:00+05:30`);
const before = ist("2026-12-23T16:00");

describe("AI call campaigns", () => {
  test("runs only on its days and in its hours, in India's time", () => {
    expect(inHours(plan, ist("2026-12-24T10:00"))).toBe(true);
    expect(inHours(plan, ist("2026-12-24T12:59"))).toBe(true);
    expect(inHours(plan, ist("2026-12-24T09:59"))).toBe(false);
    expect(inHours(plan, ist("2026-12-24T13:00"))).toBe(false);
    expect(inHours(plan, ist("2026-12-27T11:00"))).toBe(false); // Sunday
    expect(inHours(plan, ist("2026-12-23T11:00"))).toBe(false);
    expect(inHours(plan, ist("2026-12-31T11:00"))).toBe(false);
  });
  test("the next run skips days that are off, and ends after the last hours", () => {
    expect(callingDays(plan)).not.toContain("2026-12-27");
    expect(callingDays(plan)).toHaveLength(6);
    expect(nextRun(plan, before)).toEqual({ day: "2026-12-24", time: "10:00" });
    expect(nextRun(plan, ist("2026-12-26T13:00"))?.day).toBe("2026-12-28");
    expect(nextRun(plan, ist("2026-12-30T12:59"))?.day).toBe("2026-12-30");
    expect(nextRun(plan, ist("2026-12-30T13:00"))).toBeNull();
  });
  test("what the screen calls it", () => {
    const at = (s: string, status: "active" | "paused" | "stopped" = "active") =>
      campaignPhase({ ...plan, status }, ist(s));
    expect(at("2026-12-23T16:00")).toBe("scheduled");
    expect(at("2026-12-24T11:00")).toBe("calling");
    expect(at("2026-12-24T15:00")).toBe("between");
    expect(at("2026-12-30T15:00")).toBe("done");
    expect(at("2026-12-24T11:00", "paused")).toBe("paused");
  });
  test("refuses plans that could never call, or would call at the wrong time", () => {
    const p = (x: Partial<CampaignPlan>, now = before) => planProblem({ ...plan, ...x }, now);
    expect(p({})).toBeNull();
    expect(p({ endDate: "2026-12-20" })).toContain("before");
    expect(p({ endDate: "2027-06-01" })).toContain("60 days");
    expect(p({ startDate: "2026-02-31" })).toContain("Choose the first");
    expect(p({ weekdays: [] })).toContain("day of the week");
    expect(p({ windowStart: "07:00" })).toContain("8 am");
    expect(p({ windowEnd: "20:30" })).toContain("8 pm");
    expect(p({ maxTries: 0 })).toContain("between 1");
    expect(p({ triesPerDay: 3 })).toContain("one or two");
    // Only a Sunday in the dates, and Sunday is off.
    expect(p({ startDate: "2026-12-27", endDate: "2026-12-27" })).toContain("No calling time");
    expect(p({}, ist("2026-12-30T14:00"))).toContain("No calling time");
    expect(planProblem(plan, before, { windowStart: "11:00", windowEnd: "18:00" })).toContain(
      "11:00 to 18:00",
    );
  });
  test("says whether everybody can be called in the hours chosen", () => {
    expect(fits(plan, 900, 3, before)).toEqual({ hours: 18, needed: 6, enough: true });
    expect(fits(plan, 5000, 3, before).enough).toBe(false);
    expect(fits(plan, 100, 3, ist("2026-12-30T12:00")).hours).toBe(1);
  });
  test("the plan in words", () => {
    expect(planWords(plan)).toBe("24 Dec to 30 Dec, Mon to Sat, 10 am to 1 pm");
    expect(planWords({ ...plan, endDate: plan.startDate, windowEnd: "13:30" })).toBe(
      "24 Dec, 10 am to 1:30 pm",
    );
  });
  test("SQL and the screens agree on what is not a conversation", () => {
    const sql = readFileSync("src/supabase/migrations/20261225_ai_campaigns.sql", "utf8");
    const list = /ai_outcome NOT IN\s*\(([^)]*)\)/.exec(sql)![1];
    expect(new Set([...list.matchAll(/'(\w+)'/g)].map((m) => m[1]))).toEqual(NO_TALK);
  });
  test("campaigns are looked after before anything is dialled", () => {
    const q = readFileSync("src/lib/ai-agent/queue.server.ts", "utf8");
    const tick = q.slice(q.indexOf("export async function aiQueueTick"));
    expect(tick.indexOf("await campaignStep()")).toBeGreaterThan(0);
    expect(tick.indexOf("await campaignStep()")).toBeLessThan(tick.indexOf("withinCallWindow("));
    expect(tick.indexOf("await campaignStep()")).toBeLessThan(tick.indexOf("productiveStep("));
  });
});
