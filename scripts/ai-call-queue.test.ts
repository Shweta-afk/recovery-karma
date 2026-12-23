// AI calls from Call Queue: what the AI is told, and how its result lands on the borrower.
import { describe, expect, test } from "bun:test";
import {
  accountInput,
  callLogFor,
  callState,
  derivedId,
  enoughForToday,
  dueDateOf,
  languageOf,
  nextPortfolioTurn,
} from "../src/lib/ai-agent/queue-rules";
import type { AiOutcome } from "../src/lib/ai-agent/sarvam-rules";
import { OUTCOME_REASONS } from "../src/lib/call-queue/types";

const account = {
  name: "Test One",
  loan_reference: "AITEST0001",
  loan_amount: 50000,
  outstanding_balance: 50000,
  principal_amount: null,
  dpd: 40,
  extra: {},
};
const outcome = (o: Partial<AiOutcome>): AiOutcome => ({
  outcome: "no_answer",
  aiOutcome: "",
  promiseAmount: null,
  promiseDate: null,
  callbackAt: null,
  needsHuman: false,
  summary: "",
  ...o,
});

describe("what the AI is told about an account", () => {
  test("the bank file's own amount due wins over the loan balance", () => {
    const extra = { "Amount Due": "₹12,500", "Due Date": "05/12/2026", POS: "42000" };
    expect(accountInput({ ...account, extra }, "Axis Bank", "Agency")).toMatchObject({
      lenderName: "Axis Bank",
      amountDue: 12500,
      dueDate: "2026-12-05",
      principalOutstanding: 42000,
      settlementOffer: null,
      purpose: "overdue",
      humanAvailable: false,
    });
  });
  test("without one it is the outstanding; a settlement is never made up", () => {
    const i = accountInput(account, "Axis Bank", "Agency");
    expect(i.amountDue).toBe(50000);
    expect(i.settlementOffer).toBeNull();
    expect(i.principalOutstanding).toBeNull();
    expect(i.dueDate).toBeNull();
  });
  test("a principal smaller than the amount due is never a second figure", () => {
    const extra = { "Amount Due": "35000", POS: "20000" };
    expect(accountInput({ ...account, extra }, "Axis Bank", "Agency")).toMatchObject({
      amountDue: 35000,
      principalOutstanding: null,
    });
  });
  test("a real borrower is left alone after a conversation, or two AI calls, in a day", () => {
    const no = (call_type: string) => ({ outcome: "no_answer", call_type });
    expect(enoughForToday([])).toBeNull();
    expect(enoughForToday([no("human"), no("human"), no("bot")])).toBeNull();
    expect(enoughForToday([no("bot"), no("bot")])).toContain("2 times");
    expect(enoughForToday([{ outcome: "callback", call_type: "human" }])).toContain("spoken to");
    expect(enoughForToday([{ outcome: "callback", call_type: "human" }], true)).toBeNull();
  });
  test("an old settlement column in a bank file is not our offer", () => {
    const extra = { "Settlement Amt.": "18065" };
    expect(accountInput({ ...account, extra }, "RBL Bank", "Agency").settlementOffer).toBeNull();
  });
  test("dates: day first, and an impossible one is unknown", () => {
    expect(dueDateOf("2026-12-05")).toBe("2026-12-05");
    expect(dueDateOf("5-1-2027")).toBe("2027-01-05");
    expect(dueDateOf("31/02/2026")).toBeNull();
    expect(dueDateOf("12/25/2026")).toBeNull();
    expect(dueDateOf("soon")).toBeNull();
  });
  test("language by name or code, else Hindi", () => {
    expect(languageOf({ Language: "Tamil" })).toBe("ta");
    expect(languageOf({ "preferred language": "mr" })).toBe("mr");
    expect(languageOf({ Language: "French" })).toBe("hi");
    expect(languageOf(null)).toBe("hi");
  });
});

describe("the AI's result on the borrower", () => {
  test("a promise keeps its amount, date and any agreed call back", () => {
    const log = callLogFor(
      "connected",
      outcome({
        outcome: "promised",
        aiOutcome: "ptp",
        promiseAmount: 5000,
        promiseDate: "2026-12-18",
        callbackAt: "2026-12-17 14:00",
      }),
    );
    expect(log).toMatchObject({
      outcome: "promised",
      promiseAmount: 5000,
      promiseDate: "2026-12-18",
      callbackDate: null,
    });
    expect(log?.notes).toContain("2026-12-17 14:00");
  });
  test("'I have paid' is a call back to check, never Paid", () => {
    const log = callLogFor("connected", outcome({ outcome: "paid", aiOutcome: "paid" }));
    expect(log?.outcome).toBe("callback");
    expect(log?.notes).toContain("already paid");
  });
  test("a settlement says it needs approval and is not a promise", () => {
    const log = callLogFor(
      "connected",
      outcome({ outcome: "settlement", promiseAmount: 10000, promiseDate: "2026-12-20" }),
    );
    expect(log).toMatchObject({ outcome: "settlement", promiseAmount: null, promiseDate: null });
    expect(log?.notes).toContain("needs approval");
  });
  test("someone else, a wrong number, busy and never connected", () => {
    expect(
      callLogFor(
        "connected",
        outcome({ aiOutcome: "not_borrower", callbackAt: "2026-12-17 19:00" }),
      ),
    ).toMatchObject({
      outcome: "callback",
      reason: "Third Party Call Back",
      callbackDate: "2026-12-17",
      callbackTime: "19:00",
    });
    expect(callLogFor("connected", outcome({ aiOutcome: "wrong_number" }))?.outcome).toBe(
      "wrong_number",
    );
    expect(callLogFor("busy", outcome({}))).toMatchObject({ outcome: "no_answer", reason: "Busy" });
    expect(callLogFor("failed", outcome({}))).toBeNull();
  });
  test("every reason is one the disposition form offers", () => {
    const cases = [
      callLogFor("busy", outcome({})),
      callLogFor("no_answer", outcome({})),
      callLogFor("connected", outcome({ outcome: "promised" })),
      callLogFor("connected", outcome({ outcome: "paid" })),
      callLogFor("connected", outcome({ outcome: "settlement" })),
      callLogFor("connected", outcome({ outcome: "callback" })),
      callLogFor("connected", outcome({ outcome: "callback", aiOutcome: "ended_early" })),
      callLogFor("connected", outcome({ aiOutcome: "not_borrower" })),
    ];
    for (const c of cases)
      expect(OUTCOME_REASONS[c!.outcome as keyof typeof OUTCOME_REASONS]).toContain(c!.reason!);
  });
});

describe("the running call", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();
  const c = {
    status: "placed",
    created_at: ago(2),
    bridge_started_at: null,
    bridge_ended_at: null,
  };
  test("waits while it may still be going, and gives up when no result can come", () => {
    expect(callState(c, now)).toBe("going");
    expect(callState({ ...c, status: "connected" }, now)).toBe("over");
    expect(callState({ ...c, created_at: ago(5) }, now)).toBe("lost");
    expect(callState({ ...c, created_at: ago(8), bridge_started_at: ago(8) }, now)).toBe("going");
    expect(callState({ ...c, bridge_started_at: ago(6), bridge_ended_at: ago(1) }, now)).toBe(
      "going",
    );
    expect(callState({ ...c, bridge_started_at: ago(6), bridge_ended_at: ago(4) }, now)).toBe(
      "lost",
    );
  });
  test("the second reminder's id is steady and a real uuid", () => {
    const id = derivedId("53c752da-b544-49bf-811d-65582f080576", "callback");
    expect(id).toBe(derivedId("53c752da-b544-49bf-811d-65582f080576", "callback"));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("teams take turns on the AI lines", () => {
  test("never-called team first, then the one waiting longest", () => {
    const w = (portfolioId: string, lastStartedAt: string | null) => ({
      portfolioId,
      lastStartedAt,
    });
    expect(nextPortfolioTurn([w("rbl", "2026-12-22T10:40:00Z"), w("au", null)])).toBe("au");
    expect(
      nextPortfolioTurn([w("rbl", "2026-12-22T10:40:00Z"), w("au", "2026-12-22T10:41:00Z")]),
    ).toBe("rbl");
    expect(nextPortfolioTurn([])).toBeNull();
  });
});
