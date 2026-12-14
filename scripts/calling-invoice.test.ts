// Calling invoices (user, 2026-12-12; managers priced by whether they call, 2026-12-14): seats, admins/managers, recording storage, calling
// numbers and daily fresh numbers, each quantity × monthly price. Each agent seat includes a set
// number of DIDs (2–3, we decide); only numbers beyond that are billed, as "Extra DIDs" (2026-12-14).
import { describe, expect, test } from "bun:test";
import {
  EMPTY_PRICE_LIST,
  billingPeriodOf,
  billingPeriodProblem,
  bytesToGb,
  extraDids,
  monthRange,
  callingInvoiceLines,
  invoiceDisclaimer,
  priceListChanges,
  sumLines,
  toCallingPrices,
} from "../src/lib/invoice-math";

const prices = {
  agentSeat: 500,
  adminSeat: 300,
  managerReportsSeat: 200,
  managerCallingSeat: 600,
  storagePerGb: 20,
  perNumber: 250,
  perFreshNumber: 400,
  didsPerAgent: 0,
  didsPerManager: 0,
};
const P = { from: "2026-11-01", to: "2026-11-30" };

describe("callingInvoiceLines", () => {
  const counts = {
    agents: 18,
    admins: 1,
    managers: 2,
    storageGb: 12.5,
    numbers: 20,
    freshNumbers: 10,
  };
  test("one line per item, quantity × rate; managers at the reports-only price by default", () => {
    const lines = callingInvoiceLines(prices, "2026-11", counts);
    expect(lines.map((l) => [l.description, l.quantity, l.rate, l.amount])).toEqual([
      ["Agent seats — 01 Nov 2026 to 30 Nov 2026", 18, 500, 9000],
      ["Admin seats — 01 Nov 2026 to 30 Nov 2026", 1, 300, 300],
      ["Manager seats (reports only) — 01 Nov 2026 to 30 Nov 2026", 2, 200, 400],
      ["Call recording storage — 01 Nov 2026 to 30 Nov 2026", 12.5, 20, 250],
      ["Extra DIDs — 01 Nov 2026 to 30 Nov 2026", 20, 250, 5000],
      ["Daily fresh numbers — 01 Nov 2026 to 30 Nov 2026", 10, 400, 4000],
    ]);
    expect(sumLines(lines)).toBe(18950);
  });
  test("when the company's managers can call, managers are at the calling price", () => {
    const m = callingInvoiceLines(prices, "2026-11", counts, P, true).find((l) =>
      l.description.startsWith("Manager"),
    );
    expect([m?.description, m?.rate, m?.amount]).toEqual([
      "Manager seats (calling + reports) — 01 Nov 2026 to 30 Nov 2026",
      600,
      1200,
    ]);
  });
  test("a line with no quantity or no price is left off; seats are whole", () => {
    const lines = callingInvoiceLines({ ...prices, storagePerGb: 0 }, "2026-11", {
      agents: 4.7,
      admins: 0,
      managers: 0,
      storageGb: 3,
      numbers: 2,
      freshNumbers: 0,
    });
    expect(lines.map((l) => [l.quantity, l.amount])).toEqual([
      [4, 2000],
      [2, 500],
    ]);
  });
});

test("bytesToGb rounds up to the next hundredth", () => {
  expect(bytesToGb(0)).toBe(0);
  expect(bytesToGb(1)).toBe(0.01);
  expect(bytesToGb(1024 ** 3)).toBe(1);
  expect(bytesToGb(1.5 * 1024 ** 3)).toBe(1.5);
});

test("toCallingPrices reads missing or bad values as 0", () => {
  expect(toCallingPrices({ agentSeat: "500", adminSeat: -3, perNumber: null })).toEqual({
    ...EMPTY_PRICE_LIST.calling,
    agentSeat: 500,
  });
  expect(toCallingPrices(null)).toEqual(EMPTY_PRICE_LIST.calling);
});

test("an old single admin & manager price fills the three seats not yet set", () => {
  expect(toCallingPrices({ staffSeat: 300, managerCallingSeat: 700 })).toMatchObject({
    adminSeat: 300,
    managerReportsSeat: 300,
    managerCallingSeat: 700,
  });
});

test("a calling price change is listed for the contract update", () => {
  const after = { ...EMPTY_PRICE_LIST, calling: { ...EMPTY_PRICE_LIST.calling, perNumber: 250 } };
  expect(priceListChanges(EMPTY_PRICE_LIST, after)).toEqual([
    "Calling — Extra DID per number per month: ₹0 → ₹250",
  ]);
  const three = { ...EMPTY_PRICE_LIST, calling: { ...EMPTY_PRICE_LIST.calling, didsPerAgent: 3 } };
  expect(priceListChanges(EMPTY_PRICE_LIST, three)).toEqual([
    "Calling — DIDs included per agent seat: 0 → 3",
  ]);
});

describe("DIDs included with agent seats", () => {
  test("extra DIDs = numbers held beyond agents × DIDs per agent, never below 0", () => {
    expect(extraDids(50, 18, 2)).toBe(14);
    expect(extraDids(50, 18, 3)).toBe(0);
    expect(extraDids(50, 0, 3)).toBe(50);
    expect(extraDids(50, 18, 0)).toBe(50);
  });
  test("the agent line says how many DIDs each seat includes; the DIDs line says extra", () => {
    const lines = callingInvoiceLines(
      prices,
      "2026-11",
      { agents: 18, admins: 0, managers: 0, storageGb: 0, numbers: 14, freshNumbers: 0 },
      P,
      false,
      { perAgent: 2, perManager: 2 },
    );
    expect(lines.map((l) => [l.description, l.quantity])).toEqual([
      ["Agent seats (2 DIDs included per agent, 36 DIDs in all) — 01 Nov 2026 to 30 Nov 2026", 18],
      ["Extra DIDs (beyond 2 per agent seat) — 01 Nov 2026 to 30 Nov 2026", 14],
    ]);
  });
  test("managers who call also include DIDs; reports-only managers don't", () => {
    expect(extraDids(50, 18, 2, 3, 2, true)).toBe(8);
    expect(extraDids(50, 18, 2, 3, 2, false)).toBe(14);
    const lines = callingInvoiceLines(
      prices,
      "2026-11",
      { agents: 18, admins: 0, managers: 3, storageGb: 0, numbers: 8, freshNumbers: 0 },
      P,
      true,
      { perAgent: 2, perManager: 2 },
    );
    expect(lines.map((l) => l.description)).toEqual([
      "Agent seats (2 DIDs included per agent, 36 DIDs in all) — 01 Nov 2026 to 30 Nov 2026",
      "Manager seats (calling + reports, 2 DIDs included per manager, 6 DIDs in all) — 01 Nov 2026 to 30 Nov 2026",
      "Extra DIDs (beyond 2 per agent and 2 per manager seat) — 01 Nov 2026 to 30 Nov 2026",
    ]);
    // Reports only: the manager line says nothing about DIDs, even with a per-manager number set.
    const reports = callingInvoiceLines(
      prices,
      "2026-11",
      { agents: 0, admins: 0, managers: 3, storageGb: 0, numbers: 0, freshNumbers: 0 },
      P,
      false,
      { perManager: 2 },
    );
    expect(reports[0].description).toBe(
      "Manager seats (reports only) — 01 Nov 2026 to 30 Nov 2026",
    );
  });
  test("DIDs per manager starts as the per-agent number until set", () => {
    expect(toCallingPrices({ didsPerAgent: 3 }).didsPerManager).toBe(3);
    expect(toCallingPrices({ didsPerAgent: 3, didsPerManager: 1 }).didsPerManager).toBe(1);
  });
  test("DIDs per agent is read as a whole number, 0–20", () => {
    expect(toCallingPrices({ didsPerAgent: 3 }).didsPerAgent).toBe(3);
    expect(toCallingPrices({ didsPerAgent: 2.7 }).didsPerAgent).toBe(2);
    expect(toCallingPrices({ didsPerAgent: 99 }).didsPerAgent).toBe(20);
    expect(toCallingPrices({}).didsPerAgent).toBe(0);
  });
});

test("calling invoices carry their own terms", () => {
  expect(invoiceDisclaimer("calling", "X")[0]).toMatch(
    /^Calling charges are for the billing period/,
  );
});

describe("billing period", () => {
  test("defaults to the whole month and is kept on every line", () => {
    expect(monthRange("2026-11")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(monthRange("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    const lines = callingInvoiceLines(
      prices,
      "2026-11",
      { agents: 2, staff: 0, storageGb: 0, numbers: 0, freshNumbers: 0 },
      { from: "2026-11-15", to: "2026-11-30" },
    );
    expect(lines[0].description).toBe("Agent seats — 15 Nov 2026 to 30 Nov 2026");
    expect(billingPeriodOf(lines)).toEqual({ from: "2026-11-15", to: "2026-11-30" });
    expect(billingPeriodOf([{ description: "x", amount: 1 }])).toBeNull();
  });
  test("start after end, or over a year, is refused", () => {
    expect(billingPeriodProblem("2026-11-01", "2026-11-30")).toBeNull();
    expect(billingPeriodProblem("2026-11-30", "2026-11-01")).toMatch(/after its end/);
    expect(billingPeriodProblem("2026-01-01", "2027-06-01")).toMatch(/longer than a year/);
    expect(billingPeriodProblem("", "2026-11-01")).toMatch(/both dates/);
  });
});
