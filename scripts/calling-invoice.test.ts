// Calling invoices (user, 2026-12-12): seats, admins/managers, recording storage, calling
// numbers and daily fresh numbers, each quantity × monthly price.
import { describe, expect, test } from "bun:test";
import {
  EMPTY_PRICE_LIST,
  bytesToGb,
  callingInvoiceLines,
  invoiceDisclaimer,
  priceListChanges,
  sumLines,
  toCallingPrices,
} from "../src/lib/invoice-math";

const prices = {
  agentSeat: 500,
  staffSeat: 300,
  storagePerGb: 20,
  perNumber: 250,
  perFreshNumber: 400,
};

describe("callingInvoiceLines", () => {
  test("one line per item, quantity × rate, labelled with the month", () => {
    const lines = callingInvoiceLines(prices, "2026-11", {
      agents: 18,
      staff: 3,
      storageGb: 12.5,
      numbers: 20,
      freshNumbers: 10,
    });
    expect(lines.map((l) => [l.description, l.quantity, l.rate, l.amount])).toEqual([
      ["Agent seats — November 2026", 18, 500, 9000],
      ["Admin & manager seats — November 2026", 3, 300, 900],
      ["Call recording storage — November 2026", 12.5, 20, 250],
      ["Calling numbers (DIDs) — November 2026", 20, 250, 5000],
      ["Daily fresh numbers — November 2026", 10, 400, 4000],
    ]);
    expect(sumLines(lines)).toBe(19150);
  });
  test("a line with no quantity or no price is left off; seats are whole", () => {
    const lines = callingInvoiceLines({ ...prices, storagePerGb: 0 }, "2026-11", {
      agents: 4.7,
      staff: 0,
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
  expect(toCallingPrices({ agentSeat: "500", staffSeat: -3, perNumber: null })).toEqual({
    agentSeat: 500,
    staffSeat: 0,
    storagePerGb: 0,
    perNumber: 0,
    perFreshNumber: 0,
  });
  expect(toCallingPrices(null)).toEqual(EMPTY_PRICE_LIST.calling);
});

test("a calling price change is listed for the contract update", () => {
  const after = { ...EMPTY_PRICE_LIST, calling: { ...EMPTY_PRICE_LIST.calling, perNumber: 250 } };
  expect(priceListChanges(EMPTY_PRICE_LIST, after)).toEqual([
    "Calling — Calling numbers (DIDs) per number per month: ₹0 → ₹250",
  ]);
});

test("calling invoices carry their own terms", () => {
  expect(invoiceDisclaimer("calling", "X")[0]).toMatch(/^Calling charges are for the month/);
});
