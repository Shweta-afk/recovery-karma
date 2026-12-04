import { describe, expect, test } from "bun:test";
import {
  buildSalesReport,
  istDay,
  type ReportInput,
  type ReportLead,
} from "../src/lib/sales/sales-report";
import { furthestAfter, reached } from "../src/lib/sales/sales-rules";

const lead = (p: Partial<ReportLead> & { id: string }): ReportLead => ({
  company_name: p.id,
  owner_id: "asha",
  source: "website",
  stage: "new",
  furthest_stage: "new",
  created_at: "2026-11-10T06:00:00Z",
  stage_changed_at: "2026-11-10T06:00:00Z",
  deal_monthly: null,
  lost_reason: null,
  ...p,
});

const base = (over: Partial<ReportInput> = {}): ReportInput => ({
  leads: [],
  activities: [],
  demos: [],
  feedback: [],
  tasks: [],
  people: [
    { id: "asha", name: "Asha", is_active: true },
    { id: "ravi", name: "Ravi", is_active: true },
  ],
  range: { from: "2026-11-01", to: "2026-11-30" },
  today: "2026-11-29",
  ...over,
});

describe("furthest stage", () => {
  test("never goes backwards; lost keeps what was reached", () => {
    expect(furthestAfter("new", "demo_done")).toBe("demo_done");
    expect(furthestAfter("proposal", "contacted")).toBe("proposal");
    expect(furthestAfter("demo_done", "lost")).toBe("demo_done");
    expect(furthestAfter(null, "won")).toBe("won");
  });
  test("reached", () => {
    expect(reached("demo_done", "demo_booked")).toBe(true);
    expect(reached("demo_done", "proposal")).toBe(false);
    expect(reached("won", "new")).toBe(true);
  });
});

describe("IST days", () => {
  test("late-night UTC is the next IST day", () => {
    expect(istDay("2026-11-30T19:00:00Z")).toBe("2026-12-01");
    expect(istDay("2026-11-30T18:00:00Z")).toBe("2026-11-30");
  });
});

describe("summary", () => {
  test("won/lost by the day the stage changed, win rate, values, open pipeline", () => {
    const r = buildSalesReport(
      base({
        leads: [
          lead({
            id: "a",
            stage: "won",
            furthest_stage: "won",
            deal_monthly: 50000,
            created_at: "2026-11-01T06:00:00Z",
            stage_changed_at: "2026-11-11T06:00:00Z",
          }),
          lead({
            id: "b",
            stage: "lost",
            furthest_stage: "demo_done",
            lost_reason: "Price",
            stage_changed_at: "2026-11-12T06:00:00Z",
          }),
          lead({
            id: "c",
            stage: "won",
            furthest_stage: "won",
            deal_monthly: 1,
            stage_changed_at: "2026-10-12T06:00:00Z",
            created_at: "2026-10-01T06:00:00Z",
          }),
          lead({ id: "d", stage: "proposal", furthest_stage: "proposal", deal_monthly: 20000 }),
        ],
      }),
    );
    expect(r.summary.won).toBe(1);
    expect(r.summary.lost).toBe(1);
    expect(r.summary.winRate).toBe(0.5);
    expect(r.summary.wonValue).toBe(50000);
    expect(r.summary.openLeads).toBe(1);
    expect(r.summary.openValue).toBe(20000);
    expect(r.summary.newLeads).toBe(3); // a, b, d (c is October)
    expect(r.summary.avgDaysToWin).toBe(10);
  });
});

describe("funnel", () => {
  test("a lead lost after its demo still counts as reaching the demo", () => {
    const r = buildSalesReport(
      base({
        leads: [
          lead({ id: "a", stage: "lost", furthest_stage: "demo_done" }),
          lead({ id: "b", stage: "contacted", furthest_stage: "contacted" }),
          lead({ id: "c", stage: "won", furthest_stage: "won" }),
        ],
      }),
    );
    const at = (s: string) => r.funnel.find((f) => f.stage === s)!;
    expect(at("new").count).toBe(3);
    expect(at("contacted").count).toBe(3);
    expect(at("demo_done").count).toBe(2);
    expect(at("won").count).toBe(1);
    expect(at("won").share).toBeCloseTo(1 / 3);
  });
});

describe("by source", () => {
  test("only sources with leads, with conversion", () => {
    const r = buildSalesReport(
      base({
        leads: [
          lead({ id: "a", source: "website", stage: "won", furthest_stage: "won" }),
          lead({ id: "b", source: "website" }),
          lead({ id: "c", source: "referral", furthest_stage: "demo_done", stage: "demo_done" }),
        ],
      }),
    );
    expect(r.bySource.map((s) => s.source)).toEqual(["website", "referral"]);
    expect(r.bySource[0]).toMatchObject({ created: 2, won: 1, conversion: 0.5 });
    expect(r.bySource[1]).toMatchObject({ created: 1, reachedDemo: 1, won: 0, conversion: 0 });
  });
});

describe("by salesperson", () => {
  test("their leads, their logged activity, their demos, overdue tasks, demo rating", () => {
    const r = buildSalesReport(
      base({
        leads: [
          lead({
            id: "a",
            owner_id: "asha",
            stage: "won",
            furthest_stage: "won",
            deal_monthly: 30000,
            stage_changed_at: "2026-11-20T06:00:00Z",
          }),
          lead({ id: "b", owner_id: "asha", stage: "proposal", deal_monthly: 10000 }),
          lead({ id: "c", owner_id: "ravi" }),
        ],
        activities: [
          { kind: "call", actor_sales_id: "asha", occurred_at: "2026-11-05T06:00:00Z" },
          { kind: "call", actor_sales_id: "asha", occurred_at: "2026-10-05T06:00:00Z" }, // outside
          { kind: "email", actor_sales_id: "asha", occurred_at: "2026-11-06T06:00:00Z" },
          { kind: "call", actor_sales_id: "ravi", occurred_at: "2026-11-06T06:00:00Z" },
          { kind: "note", actor_sales_id: null, occurred_at: "2026-11-06T06:00:00Z" },
        ],
        demos: [
          {
            id: "d1",
            lead_id: "a",
            presenter_id: "asha",
            status: "done",
            done_at: "2026-11-15T06:00:00Z",
          },
        ],
        feedback: [
          {
            demo_id: "d1",
            submitted_at: "2026-11-16T06:00:00Z",
            overall_rating: 4,
            clarity_rating: 5,
            buy_likelihood: 8,
            features_of_interest: ["Call Queue"],
            concerns: null,
            next_step: "proposal",
          },
          {
            demo_id: "d1",
            submitted_at: "2026-11-16T07:00:00Z",
            overall_rating: 2,
            clarity_rating: null,
            buy_likelihood: null,
            features_of_interest: ["Call Queue", "Insights (skip tracing)"],
            concerns: "Price",
            next_step: "not_now",
          },
        ],
        tasks: [
          { assigned_to: "asha", due_date: "2026-11-20", done_at: null },
          { assigned_to: "asha", due_date: "2026-12-05", done_at: null },
          { assigned_to: "asha", due_date: "2026-11-01", done_at: "2026-11-01T06:00:00Z" },
        ],
      }),
    );
    const asha = r.byPerson.find((p) => p.id === "asha")!;
    expect(asha).toMatchObject({
      openLeads: 1,
      openValue: 10000,
      calls: 1,
      emails: 1,
      demosHeld: 1,
      won: 1,
      wonValue: 30000,
      winRate: 1,
      overdueTasks: 1,
      avgDemoRating: 3,
    });
    expect(r.byPerson.find((p) => p.id === "ravi")!.calls).toBe(1);

    expect(r.demoFeedback.responses).toBe(2);
    expect(r.demoFeedback.avgOverall).toBe(3);
    expect(r.demoFeedback.avgClarity).toBe(5);
    expect(r.demoFeedback.features[0]).toEqual({ name: "Call Queue", count: 2 });
    expect(r.demoFeedback.concerns).toEqual([
      { company: "a", concern: "Price", day: "2026-11-16" },
    ]);
  });
});

describe("loss reasons", () => {
  test("grouped regardless of case, spacing and full stops; blanks are counted", () => {
    const r = buildSalesReport(
      base({
        leads: [
          lead({ id: "a", stage: "lost", lost_reason: "Price" }),
          lead({ id: "b", stage: "lost", lost_reason: "price." }),
          lead({ id: "c", stage: "lost", lost_reason: "  Went  with competitor" }),
          lead({ id: "d", stage: "lost", lost_reason: null }),
        ],
      }),
    );
    expect(r.lossReasons[0]).toEqual({ reason: "Price", count: 2 });
    expect(r.lossReasons.map((x) => x.count)).toEqual([2, 1, 1]);
  });
});

describe("monthly", () => {
  test("12 months ending in the period's month", () => {
    const r = buildSalesReport(
      base({
        leads: [
          lead({
            id: "a",
            stage: "won",
            furthest_stage: "won",
            deal_monthly: 5,
            stage_changed_at: "2026-11-02T06:00:00Z",
          }),
        ],
      }),
    );
    expect(r.monthly.length).toBe(12);
    expect(r.monthly[0].month).toBe("2025-12");
    expect(r.monthly[11]).toMatchObject({ month: "2026-11", newLeads: 1, won: 1, wonValue: 5 });
  });
});
