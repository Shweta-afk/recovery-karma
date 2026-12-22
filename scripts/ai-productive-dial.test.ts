import { describe, expect, test } from "bun:test";
import {
  AI_AGENTS,
  RINGS_PER_AI,
  borrowerFromCaller,
  ringOver,
  teamsToDial,
  type TeamState,
} from "../src/lib/ai-agent/productive-rules";

const t = (teamId: string, o: Partial<TeamState> = {}): TeamState => ({
  teamId,
  talking: 0,
  ringing: 0,
  lastStartedAt: null,
  hasWaiting: true,
  ...o,
});

describe("AI Productive Dial pacing", () => {
  test("a talking team dials nobody more; a full team waits", () => {
    expect(teamsToDial([t("a", { talking: 1 }), t("b", { ringing: RINGS_PER_AI })])).toEqual([]);
  });
  test("at most AI_AGENTS teams work at once, longest-waiting first", () => {
    const teams = [
      t("busy1", { ringing: 1, lastStartedAt: "2026-12-22T11:00:00Z" }),
      ...Array.from({ length: 6 }, (_, i) =>
        t(`n${i}`, { lastStartedAt: `2026-12-22T10:0${i}:00Z` }),
      ),
    ];
    const out = teamsToDial(teams);
    // One extension is taken by busy1's ringing borrower: three more dials, oldest teams first.
    expect(out).toEqual(["n0", "n1", "n2"]);
    expect(out.length).toBe(AI_AGENTS - 1);
  });
  test("never more ringing or talking than AI extensions", () => {
    const teams = [t("a", { talking: 1 }), t("b", { ringing: 2 }), t("c"), t("d")];
    expect(teamsToDial(teams)).toEqual(["c"]);
    expect(
      teamsToDial([
        t("a", { talking: 1 }),
        t("b", { talking: 1 }),
        t("c", { talking: 1 }),
        t("d", { talking: 1 }),
        t("e"),
      ]),
    ).toEqual([]);
  });
  test("teams with nothing waiting are skipped", () => {
    expect(teamsToDial([t("a", { hasWaiting: false }), t("b")])).toEqual(["b"]);
  });
  test("ring timeout and caller number", () => {
    const now = Date.parse("2026-12-22T11:00:50Z");
    expect(ringOver("2026-12-22T11:00:00Z", now)).toBe(true);
    expect(ringOver("2026-12-22T11:00:20Z", now)).toBe(false);
    expect(borrowerFromCaller("37011234567890")).toBe("1234567890");
    expect(borrowerFromCaller("12345")).toBeNull();
  });
});
