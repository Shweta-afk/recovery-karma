import { describe, expect, test } from "bun:test";
import {
  AI_RESULT_FILTERS,
  countResultFilters,
  inPeriod,
  inResultFilter,
  latestByBorrower,
  matchesSearch,
  type AiResultCall,
  type AiResultRow,
} from "../src/lib/ai-agent/results-queue";

const call = (over: Partial<AiResultCall>): AiResultCall => ({
  debtorId: "d1",
  at: "2026-12-22T06:00:00Z",
  status: "connected",
  outcome: "ptp",
  summary: null,
  seconds: 60,
  promiseAmount: null,
  promiseDate: null,
  callbackAt: null,
  needsHuman: false,
  ...over,
});
const row = (over: Partial<AiResultCall>): AiResultRow => ({
  ...call(over),
  name: "Asha",
  loan: "LN-1",
  amount: null,
  agent: null,
  calls: 1,
  everTalked: false,
});

describe("AI results queue", () => {
  test("keeps each borrower's latest AI call and counts the rest", () => {
    const m = latestByBorrower([
      call({ at: "2026-12-20T06:00:00Z", outcome: "callback" }),
      call({ at: "2026-12-22T06:00:00Z", status: "no_answer", outcome: null }),
      call({ at: "2026-12-21T06:00:00Z", status: "no_answer", outcome: null }),
      call({ debtorId: "d2" }),
    ]);
    expect(m.get("d1")).toMatchObject({ status: "no_answer", calls: 3, everTalked: true });
    expect(m.get("d2")).toMatchObject({ outcome: "ptp", calls: 1, everTalked: true });
  });

  test("every account is in exactly one of the four call groups", () => {
    const groups = AI_RESULT_FILTERS.slice(0, 4).map((f) => f.key);
    for (const r of [
      row({}),
      row({ outcome: "voicemail" }),
      row({ outcome: "call_screening" }),
      row({ outcome: "no_conversation" }),
      row({ status: "no_answer", outcome: null }),
      row({ status: "busy", outcome: null }),
    ])
      expect(groups.filter((g) => inResultFilter(r, g))).toHaveLength(1);
  });

  test("the AI's dispositions", () => {
    expect(inResultFilter(row({ outcome: "ptp" }), "promised")).toBe(true);
    expect(inResultFilter(row({ outcome: "settlement_unclear" }), "settlement")).toBe(true);
    expect(inResultFilter(row({ outcome: "wrong_number_unclear" }), "paid")).toBe(true);
    expect(inResultFilter(row({ outcome: "wrong_number_unclear" }), "wrong_number")).toBe(false);
    expect(inResultFilter(row({ outcome: "ended_early" }), "callback")).toBe(true);
    expect(inResultFilter(row({ outcome: "voicemail" }), "callback")).toBe(false);
    expect(inResultFilter(row({ needsHuman: true, outcome: "dispute" }), "person")).toBe(true);
    expect(inResultFilter(row({}), null)).toBe(true);
    const n = countResultFilters([row({}), row({ outcome: "refused", needsHuman: true })]);
    expect(n).toMatchObject({ talked: 2, promised: 1, refused: 1, person: 1, voicemail: 0 });
  });

  test("period and search", () => {
    expect(inPeriod({ at: "2026-12-21T19:00:00Z" }, "today", "2026-12-22")).toBe(true); // 00:30 IST
    expect(inPeriod({ at: "2026-12-21T18:00:00Z" }, "today", "2026-12-22")).toBe(false);
    expect(inPeriod({ at: "2026-12-16T00:00:00Z" }, "7d", "2026-12-22")).toBe(true);
    expect(inPeriod({ at: "2026-12-15T00:00:00Z" }, "7d", "2026-12-22")).toBe(false);
    expect(matchesSearch({ name: "Asha Rao", loan: "RBL-77" }, "rbl asha")).toBe(true);
    expect(matchesSearch({ name: "Asha Rao", loan: "RBL-77" }, "kumar")).toBe(false);
  });
});
