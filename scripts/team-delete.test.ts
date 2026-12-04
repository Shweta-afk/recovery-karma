import { describe, expect, test } from "bun:test";
import { teamDeleteBlocker } from "../src/lib/team-delete";

describe("deleting a team", () => {
  test("a team with no portfolios can go", () => {
    expect(teamDeleteBlocker(0)).toBeNull();
  });
  test("a team with portfolios says how many and what to do", () => {
    expect(teamDeleteBlocker(1)).toContain("1 portfolio (open or closed). Move it");
    expect(teamDeleteBlocker(3)).toContain("3 portfolios (open or closed). Move them");
  });
});
