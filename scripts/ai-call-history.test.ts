// What the AI reads about a borrower before it calls.
import { describe, expect, test } from "bun:test";
import {
  brokePromise,
  callbackDueNow,
  followUp,
  historyWords,
  leaveToPeople,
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

describe("calling again because the borrower asked", () => {
  const cb = (o: Partial<HistoryCall>) =>
    h({ calls: [call({}), call({ outcome: "callback", outcome_reason: "Call Back", ...o })] });
  const due = cb({ callback_date: TODAY, callback_time: "16:30" });

  test("a call back they asked for is the first thing the AI reads", () => {
    const f = followUp(due, TODAY, "16:35");
    expect(f?.purpose).toBe("callback_requested");
    expect(f?.words).toBe(
      "They themselves asked us, when we spoke on 10 December, to call them back today at 4:30 pm.",
    );
    expect(historyWords(due, TODAY, "16:35")).toStartWith(
      "WHY WE ARE CALLING AGAIN: They themselves",
    );
  });
  test("too early, or late, is said", () => {
    expect(followUp(due, TODAY, "11:00")?.words).toContain("That time has not come yet");
    expect(followUp(cb({ callback_date: "2026-12-15" }), TODAY, "11:00")?.words).toContain(
      "later than",
    );
  });
  test("it may be made on the day they were already spoken to, once its time has come", () => {
    expect(callbackDueNow(due, TODAY, "16:30")).toBe(true);
    expect(callbackDueNow(due, TODAY, "16:29")).toBe(false);
    expect(callbackDueNow(cb({ callback_date: null }), TODAY, "16:30")).toBe(false);
  });
  test("never claimed when somebody else answered or the call was cut", () => {
    for (const reason of ["Third Party Call Back", "Left Message", "Language Barrier"]) {
      const x = cb({ outcome_reason: reason, callback_date: TODAY });
      expect(followUp(x, TODAY, "12:00")).toBeNull();
      expect(historyWords(x, TODAY)).not.toContain("asked for a call back");
    }
    expect(followUp(cb({ outcome_reason: null }), TODAY, "12:00")).toBeNull();
  });
  test("a settlement says where it stands, and never sounds approved when it isn't", () => {
    const s = call({ outcome: "settlement", promise_amount: 20000, promise_date: "2026-12-20" });
    const words = (status?: string, created_at = s.created_at) =>
      followUp(
        h({ calls: [s], settlement: status ? { amount: 20000, status, created_at } : null }),
        TODAY,
        "12:00",
      )?.words;
    expect(words()).toBe(
      "They asked for a settlement when we spoke on 10 December, for Rupees 20,000 to be paid by 20 December. It is not approved yet.",
    );
    expect(words("pending_manager")).toContain("not approved yet");
    expect(words("approved")).toEndWith("It is approved.");
    expect(words("approved", "2026-11-01T06:00:00Z")).toContain("not approved yet");
    expect(words("rejected")).toContain("was not approved");
  });
  test("a later conversation, or money since, makes it an ordinary call", () => {
    const x = h({ calls: [call({ outcome: "refused" }), ...due.calls] });
    expect(followUp(x, TODAY, "17:00")).toBeNull();
    expect(
      followUp({ ...due, payments: [pay("2026-12-16T06:00:00Z")] }, TODAY, "17:00"),
    ).toBeNull();
  });
});

describe("who the AI leaves to a person", () => {
  const settle = call({ outcome: "settlement", created_at: "2026-12-08T10:00:00Z" });
  const paidNote = call({
    outcome: "paid",
    created_at: "2026-12-14T09:45:00Z",
    raw_notes: "Customer paid the settlement amount 15k",
  });
  test("someone who paid on a settlement, from the payment, the call or the note", () => {
    const said = "Paid on a settlement: a person should call.";
    expect(leaveToPeople(h({ calls: [paidNote, settle] }), TODAY)).toBe(said);
    expect(leaveToPeople(h({ calls: [paidNote] }), TODAY)).toBe(said);
    expect(leaveToPeople(h({ calls: [call({ outcome: "deceased" })] }), TODAY)).toContain("died");
    const ill = call({ outcome: "callback", outcome_reason: "Medical – Cannot Talk" });
    expect(leaveToPeople(h({ calls: [ill] }), TODAY)).toContain("ill");
    // A person has spoken to them since.
    expect(leaveToPeople(h({ calls: [call({ outcome: "refused" }), ill] }), TODAY)).toBeNull();
    const p = [pay("2026-12-14T06:00:00Z")];
    expect(leaveToPeople(h({ calls: [settle], payments: p }), TODAY)).toBe(said);
  });
  test("asking for a settlement, or an ordinary payment, doesn't stop the call", () => {
    const before = [pay("2026-12-01T06:00:00Z")];
    expect(leaveToPeople(h({ calls: [settle], payments: before }), TODAY)).toBeNull();
    expect(leaveToPeople(h({ calls: [call({ outcome: "paid" })] }), TODAY)).toBeNull();
  });
  test("a promise is left alone until its day, unless they asked for a call", () => {
    const p = (promise_date: string) =>
      call({ outcome: "promised", promise_amount: 500, promise_date });
    expect(leaveToPeople(h({ calls: [p("2026-12-20")] }), TODAY)).toBe(
      "Promised to pay by 20 December: not due yet.",
    );
    expect(leaveToPeople(h({ calls: [p(TODAY)] }), TODAY)).toBeNull();
    expect(leaveToPeople(h({ calls: [p("2026-12-14")] }), TODAY)).toBeNull();
    const asked = call({ outcome: "callback", outcome_reason: "Call Back", callback_date: TODAY });
    expect(leaveToPeople(h({ calls: [asked, p("2026-12-20")] }), TODAY)).toBeNull();
  });
});
