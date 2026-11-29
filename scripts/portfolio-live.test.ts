import { describe, expect, test } from "bun:test";
import { isLivePortfolio } from "../src/lib/portfolio-live";

describe("live portfolio", () => {
  const today = "2026-11-29";
  test("open with no end date is live", () => {
    expect(isLivePortfolio({ closed_at: null, end_date: null }, today)).toBe(true);
  });
  test("closed is not live (either field spelling)", () => {
    expect(isLivePortfolio({ closed_at: "2026-11-01T00:00:00Z" }, today)).toBe(false);
    expect(isLivePortfolio({ closedAt: "2026-11-01" }, today)).toBe(false);
  });
  test("past end date is not live; ending today still is", () => {
    expect(isLivePortfolio({ end_date: "2026-11-28" }, today)).toBe(false);
    expect(isLivePortfolio({ endDate: "2026-11-29" }, today)).toBe(true);
  });
});
