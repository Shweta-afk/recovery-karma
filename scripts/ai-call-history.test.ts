// What the AI reads about a borrower before it calls.
import { describe, expect, test } from "bun:test";
import {
  brokePromise,
  historyWords,
  safeNote,
  type BorrowerHistory,
  type HistoryCall,
} from "../src/lib/ai-agent/history";

const TODAY = "2026-12-18";
const call = (o: Partial<HistoryCall>): HistoryCall => ({
  created_at: "2026-12-10T06:00:00Z",
  outcome: "no_answer",
  outcome_reason: null,
  raw_notes: null,
  promise_amount: null,
  promise_date: null,
  callback_date: null,
  ...o,
});
const h = (o: Partial<BorrowerHistory>): BorrowerHistory => ({
  product: "personal_loan",
  dpd: 40,
  emi: 4200,
  calls: [],
  payments: [],
  ...o,
});
const ptp = call({ outcome: "promised", promise_amount: 5000, promise_date: "2026-12-14" });
const pay = (received_at: string) => ({ amount: 5000, received_at, created_at: received_at });

describe("borrower history for the AI", () => {
  test("a first call says so", () => {
    expect(historyWords(h({}), TODAY)).toBe(
      "Type: personal loan. 40 days late. EMI Rupees 4,200. This is the first call to them. No payment recorded by us yet.",
    );
  });
  test("a card's dpd is days since the bill date, so it is never called days late", () => {
    const t = historyWords(h({ product: "credit_card", dpd: 1, emi: null }), TODAY);
    expect(t).toStartWith("Type: credit card. This is the first call");
  });
  test("calls nobody answered are not a conversation", () => {
    expect(historyWords(h({ calls: [call({}), call({ outcome: "voicemail" })] }), TODAY)).toContain(
      "Called 2 times before, never answered.",
    );
  });
  test("a missed promise is told with its amount and date, and is the reason for the call", () => {
    const x = h({ calls: [ptp] });
    expect(historyWords(x, TODAY)).toContain(
      "Missed 1 promise; the last was Rupees 5,000 by 14 December (made on 10 December).",
    );
    expect(brokePromise(x, TODAY)).toBe(true);
  });
  test("a promise that was paid, or is not due yet, is never called broken", () => {
    const kept = h({ calls: [ptp], payments: [pay("2026-12-13T06:00:00Z")] });
    expect(historyWords(kept, TODAY)).toContain("Kept 1 promise.");
    expect(brokePromise(kept, TODAY)).toBe(false);
    const late = h({ calls: [ptp], payments: [pay("2026-12-16T06:00:00Z")] });
    expect(brokePromise(late, TODAY)).toBe(false);
    const open = h({ calls: [{ ...ptp, promise_date: TODAY }] });
    expect(brokePromise(open, TODAY)).toBe(false);
    expect(historyWords(open, TODAY)).toContain("already promised Rupees 5,000 by 18 December");
  });
  test("notes lose phone and account numbers, links and emails, and are cut short", () => {
    expect(safeNote("Call wife on 98765 43210, acc 123456789012 a@b.co https://x.y ok 5000")).toBe(
      "Call wife on , acc ok 5000",
    );
    expect(safeNote("word ".repeat(100)).length).toBeLessThanOrEqual(161);
  });
  test("only the last three conversations are told", () => {
    const calls = [1, 2, 3, 4].map((n) =>
      call({
        outcome: "refused",
        raw_notes: `reason ${n}`,
        created_at: `2026-12-0${9 - n}T06:00:00Z`,
      }),
    );
    const t = historyWords(h({ calls }), TODAY);
    expect(t).toContain("reason 3");
    expect(t).not.toContain("reason 4");
  });
});
