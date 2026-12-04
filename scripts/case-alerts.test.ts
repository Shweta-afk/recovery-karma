// Who is told about a missed promise, an escalation or a settlement, and that a call outcome which
// failed to save is kept (2026-12-04).
import { beforeEach, expect, test } from "bun:test";
import { caseRecipients, missedMessage, nextAlert } from "../src/lib/case-recipients";
import { commitmentDateProblem } from "../src/lib/commitment-date";
import { dropOutcome, keepOutcome, unsavedOutcomes } from "../src/lib/outcome-outbox";
import { reminderFor } from "../src/lib/reminder-store";
import type { DispositionRecord } from "../src/lib/disposition-store";

const people = { managers: new Set(["m1", "m2"]), admins: ["a1", "a2"] };

test("the account's manager is told; the admins when there is none to tell", () => {
  expect(caseRecipients(people, ["m1", "m2"])).toEqual(["m1"]);
  expect(caseRecipients(people, ["left", null, "m2"])).toEqual(["m2"]);
  expect(caseRecipients(people, ["left"])).toEqual(["a1", "a2"]);
  // A manager who raises something themselves goes to the admins, not to another manager.
  expect(caseRecipients(people, ["m1", "m2"], "m1")).toEqual(["a1", "a2"]);
});

test("a missed commitment goes to the manager first, the admins from the next day, once each", () => {
  const day = (iso: string) => iso.slice(0, 10);
  const at = (manager_alerted_at: string | null, admin_alerted = false) =>
    nextAlert({ manager_alerted_at, admin_alerted }, "2026-12-04", day);
  expect(at(null)).toBe("manager");
  expect(at("2026-12-04T05:00:00Z")).toBeNull();
  expect(at("2026-12-03T05:00:00Z")).toBe("admin");
  expect(at("2026-12-03T05:00:00Z", true)).toBeNull();
});

test("a callback's message never mentions money", () => {
  const m = {
    client_id: "c",
    debtor_id: "d",
    borrower: "Ravi",
    agent_id: "x",
    agent_name: "Asha",
    team_manager: null,
    portfolio_manager: null,
    due_date: "2026-12-03",
    amount: null,
    manager_alerted_at: null,
    admin_alerted: false,
  };
  expect(missedMessage({ ...m, kind: "callback" }, "manager")).not.toContain("₹");
  expect(missedMessage({ ...m, kind: "ptp", amount: "5000" }, "admin")).toContain("₹5,000");
});

test("a mistyped year is refused", () => {
  const today = "2026-12-04";
  expect(commitmentDateProblem("22026-10-04", today)).toContain("year");
  expect(commitmentDateProblem("2206-12-05", today)).toContain("year");
  expect(commitmentDateProblem("2026-12-03", today)).toContain("past");
  expect(commitmentDateProblem("2026-12-04", today)).toBeNull();
  expect(commitmentDateProblem("", today)).toBeNull();
});

const record = {
  id: "11111111-1111-4111-8111-111111111111",
  debtorId: "22222222-2222-4222-8222-222222222222",
  debtorName: "Ravi",
  phone: "9000000000",
  agentId: "a@x.com",
  agentName: "Asha",
  outcome: "callback",
  notes: "",
  callbackDate: "2026-12-05",
  callbackTime: "15:00",
  time: "2026-12-04T08:00:00Z",
} as DispositionRecord;

const store = new Map<string, string>();
let room = Infinity;
beforeEach(() => {
  store.clear();
  room = Infinity;
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    removeItem: (k: string) => store.delete(k),
    setItem: (k: string, v: string) => {
      const others = [...store].reduce((n, [key, val]) => n + (key === k ? 0 : val.length), 0);
      if (others + v.length > room) throw new Error("QuotaExceeded");
      store.set(k, v);
    },
  };
});

test("an unsaved outcome is kept until it is saved, even when the browser's storage is full", () => {
  store.set("recoveryai_dispositions_cache", "x".repeat(5000));
  room = 5000;
  expect(keepOutcome(record)).toBe(true);
  expect(keepOutcome(record)).toBe(true);
  expect(unsavedOutcomes().map((r) => r.id)).toEqual([record.id]);
  dropOutcome(record.id);
  expect(unsavedOutcomes()).toEqual([]);
});

test("a call's reminder has the call's id, so saving again can't add a second", () => {
  expect(reminderFor(record)).toMatchObject({
    id: record.id,
    kind: "callback",
    dueDate: "2026-12-05",
    dueTime: "15:00",
  });
  expect(reminderFor({ ...record, outcome: "paid" })).toBeNull();
  expect(
    reminderFor({ ...record, outcome: "partial_paid", ptpDate: "2026-12-09", ptpAmount: 500 }),
  ).toMatchObject({ kind: "ptp", amount: 500 });
});
