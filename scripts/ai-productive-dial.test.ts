import { describe, expect, test } from "bun:test";
import {
  AI_AGENTS,
  AI_PER_TEAM,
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
  test("a team at its limit waits; one below it dials", () => {
    expect(
      teamsToDial([t("a", { talking: 1, ringing: AI_PER_TEAM - 1 }), t("b", { talking: 1 })]),
    ).toEqual(["b"]);
  });
  test("never more ringing or talking than AI extensions", () => {
    const full = Array.from({ length: AI_AGENTS }, (_, i) => t(`f${i}`, { talking: 1 }));
    expect(teamsToDial([...full, t("x")])).toEqual([]);
    const nearly = [
      t("a", { talking: AI_PER_TEAM }),
      t("b", { ringing: AI_AGENTS - AI_PER_TEAM - 1 }),
      t("c"),
    ];
    expect(teamsToDial(nearly).length).toBe(1);
  });
  test("longest-waiting teams first, one dial each per step", () => {
    const teams = [
      t("late", { lastStartedAt: "2026-12-22T11:00:00Z" }),
      t("early", { lastStartedAt: "2026-12-22T10:00:00Z" }),
      t("never"),
    ];
    expect(teamsToDial(teams)).toEqual(["never", "early", "late"]);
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
