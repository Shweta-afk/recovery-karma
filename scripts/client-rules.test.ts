import { describe, expect, test } from "bun:test";
import {
  buildAudience,
  campaignProblem,
  invoiceRequestProblem,
  invoiceState,
  personalise,
  updateEmailText,
  usageForSales,
  visibleClientIds,
} from "../src/lib/sales/client-rules";

describe("which clients a salesperson sees", () => {
  const links = [
    { client_id: "c1", owner_id: "asha" },
    { client_id: "c2", owner_id: "ravi" },
    { client_id: null, owner_id: "asha" },
    { client_id: "c3", owner_id: null },
  ];
  test("only companies linked to their own leads", () => {
    expect(visibleClientIds({ kind: "sales", salesUserId: "asha" }, links)).toEqual(
      new Set(["c1"]),
    );
  });
  test("superadmin sees all", () => {
    expect(visibleClientIds({ kind: "superadmin" }, links)).toBe("all");
  });
});

describe("usage without money", () => {
  test("wallet, charges and costs are dropped", () => {
    const out = usageForSales({
      calls: 10,
      contacts: 4,
      talkSeconds: 600,
      activeCallers: 2,
      lookups: 5,
      lookupsFound: 3,
      insightsCharged: 999,
      insightsActualCost: 500,
      walletBalance: 1234,
    });
    expect(out).toEqual({
      calls: 10,
      contacts: 4,
      talkSeconds: 600,
      activeCallers: 2,
      lookups: 5,
      lookupsFound: 3,
    });
    expect(JSON.stringify(out)).not.toContain("999");
  });
});

describe("invoice state", () => {
  const today = "2026-11-29";
  const inv = (status: string, due = "2026-12-10") => ({ status, total: 1000, due_date: due });
  test("cancelled", () => {
    expect(invoiceState(inv("cancelled"), { net: 0, paid: 0, balance: 0 }, today)).toBe(
      "cancelled",
    );
  });
  test("fully credited", () => {
    expect(invoiceState(inv("issued"), { net: 0, paid: 0, balance: 0 }, today)).toBe("credited");
  });
  test("paid by payments, and marked paid before payments existed", () => {
    expect(invoiceState(inv("issued"), { net: 1000, paid: 1000, balance: 0 }, today)).toBe("paid");
    expect(invoiceState(inv("paid"), { net: 1000, paid: 1000, balance: 0 }, today)).toBe("paid");
  });
  test("part paid, overdue, unpaid", () => {
    expect(invoiceState(inv("issued"), { net: 1000, paid: 400, balance: 600 }, today)).toBe(
      "part_paid",
    );
    expect(
      invoiceState(inv("issued", "2026-11-01"), { net: 1000, paid: 0, balance: 1000 }, today),
    ).toBe("overdue");
    expect(invoiceState(inv("issued"), { net: 1000, paid: 0, balance: 1000 }, today)).toBe(
      "unpaid",
    );
  });
});

describe("invoice requests", () => {
  test("monthly needs a month; setup and recharge need an amount; other needs a note", () => {
    expect(
      invoiceRequestProblem({ kind: "monthly", amount: null, periodMonth: null, note: null }),
    ).toBe("Pick the month the invoice is for.");
    expect(
      invoiceRequestProblem({ kind: "monthly", amount: null, periodMonth: "2026-13", note: null }),
    ).not.toBeNull();
    expect(
      invoiceRequestProblem({ kind: "monthly", amount: null, periodMonth: "2026-11", note: null }),
    ).toBeNull();
    expect(
      invoiceRequestProblem({ kind: "setup", amount: null, periodMonth: null, note: null }),
    ).toBe("Enter the amount.");
    expect(
      invoiceRequestProblem({
        kind: "insights_topup",
        amount: 5000,
        periodMonth: null,
        note: null,
      }),
    ).toBeNull();
    expect(
      invoiceRequestProblem({ kind: "other", amount: 100, periodMonth: null, note: " " }),
    ).toBe("Say what the invoice is for.");
    expect(invoiceRequestProblem({ kind: "bogus", amount: 1, periodMonth: null, note: null })).toBe(
      "Pick what the invoice is for.",
    );
  });
});

describe("product-update audience", () => {
  test("de-duplicated, lower-cased, invalid and unsubscribed removed", () => {
    const r = buildAudience(
      [
        { email: "A@x.in", name: "A", company: "X" },
        { email: "a@x.in", name: "A again", company: "X" },
        { email: "nope", name: null, company: null },
        { email: "gone@y.in", name: "G", company: "Y" },
        { email: "b@z.in", name: null, company: "Z" },
      ],
      new Set(["gone@y.in"]),
    );
    expect(r.recipients.map((x) => x.email)).toEqual(["a@x.in", "b@z.in"]);
    expect(r.skippedUnsubscribed).toBe(1);
    expect(r.skippedInvalid).toBe(1);
  });
});

describe("personalising", () => {
  test("placeholders, with natural fallbacks", () => {
    expect(
      personalise("Hi {{name}} at {{ company }}", {
        email: "a@b.in",
        name: "Priya",
        company: "Sunrise",
      }),
    ).toBe("Hi Priya at Sunrise");
    expect(
      personalise("Hi {{name}} at {{company}}", { email: "a@b.in", name: null, company: "" }),
    ).toBe("Hi there at your team");
  });
  test("every email ends with the unsubscribe link", () => {
    const t = updateEmailText(
      "Hello {{name}}",
      { email: "a@b.in", name: "P", company: null },
      "https://u/1",
    );
    expect(t.startsWith("Hello P")).toBe(true);
    expect(t).toContain("Unsubscribe: https://u/1");
  });
  test("campaign checks", () => {
    expect(campaignProblem("", "x")).toBe("Write a subject.");
    expect(campaignProblem("Hi", " ")).toBe("Write the message.");
    expect(campaignProblem("Hi {{first}}", "x")).toBe(
      "Unknown placeholder: {{first}}. Use {{name}} or {{company}}.",
    );
    expect(campaignProblem("Hi {{name}}", "From {{company}}")).toBeNull();
  });
});
