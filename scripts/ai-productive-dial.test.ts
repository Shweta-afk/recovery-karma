import { describe, expect, test } from "bun:test";
import {
  AI_AGENTS,
  AI_PER_TEAM,
  FORMER_AI_EXTENSIONS,
  PRODUCTIVE_EXTRA_EXTENSIONS,
  borrowerFromCaller,
  ringOver,
  teamsToDial,
  type TeamState,
} from "../src/lib/ai-agent/productive-rules";

const t = (teamId: string, o: Partial<TeamState> = {}): TeamState => ({
  teamId,
  clientId: "c1",
  talking: 0,
  ringing: 0,
  lastStartedAt: null,
  hasWaiting: true,
  ...o,
});

/** One company with nothing in its way, unless told otherwise. */
const dial = (teams: TeamState[], rooms: [string, number, number][] = [["c1", 99, 99]]) =>
  teamsToDial(teams, new Map(rooms.map(([id, maxCalls, lines]) => [id, { maxCalls, lines }])));

describe("AI Productive Dial pacing", () => {
  test("an extension given to a person is no longer one of the AI's", () => {
    expect(FORMER_AI_EXTENSIONS.filter((e) => PRODUCTIVE_EXTRA_EXTENSIONS.includes(e))).toEqual([]);
  });
  test("one team may use every AI agent, and then nobody else dials", () => {
    expect(dial([t("a", { talking: 1, ringing: AI_PER_TEAM - 2 })])).toEqual(["a"]);
    expect(dial([t("a", { talking: 1, ringing: AI_PER_TEAM - 1 }), t("b")])).toEqual([]);
  });
  test("never more ringing or talking than AI extensions", () => {
    const full = Array.from({ length: AI_AGENTS }, (_, i) => t(`f${i}`, { talking: 1 }));
    expect(dial([...full, t("x")])).toEqual([]);
    const nearly = [t("a", { talking: 1 }), t("b", { ringing: AI_AGENTS - 2 }), t("c")];
    expect(dial(nearly).length).toBe(1);
  });
  test("longest-waiting teams first, one dial each per step", () => {
    const teams = [
      t("late", { lastStartedAt: "2026-12-22T11:00:00Z" }),
      t("early", { lastStartedAt: "2026-12-22T10:00:00Z" }),
      t("never"),
    ];
    expect(dial(teams)).toEqual(["never", "early", "late"]);
  });
  test("teams with nothing waiting are skipped", () => {
    expect(dial([t("a", { hasWaiting: false }), t("b")])).toEqual(["b"]);
  });
  test("a company never goes over its own limit, counting all its teams", () => {
    const teams = [t("a", { talking: 1 }), t("b"), t("c")];
    expect(dial(teams, [["c1", 2, 99]])).toEqual(["a"]);
    expect(dial(teams, [["c1", 1, 99]])).toEqual([]);
  });
  test("a company takes no more lines than it has free", () => {
    expect(dial([t("a"), t("b"), t("c")], [["c1", 7, 2]])).toEqual(["a", "b"]);
  });
  test("companies that can't call now don't hold up the ones that can", () => {
    const stuck = Array.from({ length: 6 }, (_, i) => t(`s${i}`, { clientId: "stuck" }));
    const ok = t("ok", { clientId: "c2", lastStartedAt: "2026-12-23T10:00:00Z" });
    expect(dial([...stuck, ok], [["c2", 2, 5]])).toEqual(["ok"]);
  });
  test("ring timeout and caller number", () => {
    const now = Date.parse("2026-12-22T11:00:50Z");
    expect(ringOver("2026-12-22T11:00:00Z", now)).toBe(true);
    expect(ringOver("2026-12-22T11:00:20Z", now)).toBe(false);
    expect(borrowerFromCaller("37011234567890")).toBe("1234567890");
    expect(borrowerFromCaller("12345")).toBeNull();
  });
});
