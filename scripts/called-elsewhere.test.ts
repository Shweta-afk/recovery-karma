import { expect, test } from "bun:test";
import { calledElsewhere, type RecentCall } from "../src/lib/dialer/called-elsewhere";
import { settingsForMixedRun } from "../src/lib/telephony/predictive-rules";

const me = { agentId: "manager", handles: ["8643"] };
const call = (p: Partial<RecentCall>): RecentCall => ({
  agentId: "agent",
  handle: "8604",
  requestExtension: null,
  ended: true,
  isAi: false,
  ...p,
});

test("a borrower a teammate is calling, or just called, is left out", () => {
  expect(calledElsewhere([call({ ended: false })], me)).toBe(true);
  expect(calledElsewhere([call({})], me)).toBe(true);
  // A teammate's Productive Dial line nobody has answered yet: no agent on the row.
  expect(
    calledElsewhere([call({ agentId: null, handle: null, requestExtension: "8604" })], me),
  ).toBe(true);
});

test("our own calls never count", () => {
  expect(calledElsewhere([], me)).toBe(false);
  expect(calledElsewhere([call({ agentId: "manager" })], me)).toBe(false);
  expect(
    calledElsewhere([call({ agentId: null, handle: null, requestExtension: "8643" })], me),
  ).toBe(false);
});

test("the AI's call counts only while it is on", () => {
  const ai = { agentId: null, handle: "8612", isAi: true };
  expect(calledElsewhere([call({ ...ai, ended: false })], me)).toBe(true);
  expect(calledElsewhere([call(ai)], me)).toBe(false);
});

test("a whole-team run dials no faster than its slowest portfolio", () => {
  const s = (linesPerAgent: number | undefined, callsPerCycle: number) => ({
    linesPerAgent,
    callsPerCycle,
    callMode: "ivr_agent",
  });
  expect(settingsForMixedRun(s(8, 10), [s(8, 10), s(3, 6), s(undefined, 9)])).toEqual(s(3, 6));
  expect(settingsForMixedRun(s(4, 5), [])).toEqual(s(4, 5));
});
