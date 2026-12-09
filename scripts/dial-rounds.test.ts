// Productive Dial rounds (2026-12-09): one pass over a list per round; the next round re-rings everyone.
import { describe, expect, test } from "bun:test";
import {
  ROUND_DONE_MESSAGE,
  currentRound,
  isRoundDone,
  nextRound,
  roundStorageKey,
  skipSince,
} from "../src/lib/dialer/dial-rounds";

const DAY_START = "2026-12-08T18:30:00.000Z"; // 9 Dec 00:00 IST
const NOW = Date.parse("2026-12-09T10:00:00.000Z");

describe("rounds", () => {
  test("no round stored, or yesterday's, means round 1 from midnight", () => {
    expect(currentRound(null, "2026-12-09")).toBeNull();
    expect(currentRound({ day: "2026-12-08", n: 2, since: DAY_START }, "2026-12-09")).toBeNull();
    expect(skipSince(undefined, DAY_START, NOW)).toBe(DAY_START);
  });

  test("the next round starts now and counts up", () => {
    const r2 = nextRound(null, "2026-12-09", "2026-12-09T09:00:00.000Z");
    expect(r2).toEqual({ day: "2026-12-09", n: 2, since: "2026-12-09T09:00:00.000Z" });
    expect(nextRound(r2, "2026-12-09", "2026-12-09T09:30:00.000Z").n).toBe(3);
    expect(currentRound(r2, "2026-12-09")).toEqual(r2);
  });

  test("the server skips from the round's start, never before midnight or after now", () => {
    expect(skipSince("2026-12-09T09:00:00.000Z", DAY_START, NOW)).toBe("2026-12-09T09:00:00.000Z");
    expect(skipSince("2026-12-07T09:00:00.000Z", DAY_START, NOW)).toBe(DAY_START);
    expect(skipSince("2026-12-10T09:00:00.000Z", DAY_START, NOW)).toBe(DAY_START);
    expect(skipSince("garbage", DAY_START, NOW)).toBe(DAY_START);
  });

  test("the round-done refusal is recognised, other errors are not", () => {
    expect(isRoundDone(new Error(ROUND_DONE_MESSAGE))).toBe(true);
    expect(isRoundDone(new Error("All calling lines for your company are busy."))).toBe(false);
    expect(roundStorageKey("a1", "")).toBe("samvadx:dial-round:a1:all");
  });
});
