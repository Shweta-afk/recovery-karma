import { describe, expect, test } from "bun:test";
import {
  SETUP_FEE_LABEL,
  setupLine,
  setupPackage,
  amountInWords,
  financialYear,
  formatIsoDate,
  formatInvoiceNumber,
  gstBreakdown,
  invoiceDisclaimer,
  stateFromGstin,
  sumLines,
  toInvoiceRecord,
  walletCreditOf,
} from "../src/lib/invoice-math";

describe("gstBreakdown", () => {
  test("supplier without a GSTIN → no GST at all (Bill of Supply)", () => {
    expect(gstBreakdown(10000, "27", "27", false)).toEqual({
      taxable: 10000,
      intraState: true,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: 10000,
    });
    expect(gstBreakdown(10000, "27", "29", false).total).toBe(10000);
  });
  test("same state → 9% CGST + 9% SGST", () => {
    expect(gstBreakdown(10000, "27", "27")).toEqual({
      taxable: 10000,
      intraState: true,
      cgst: 900,
      sgst: 900,
      igst: 0,
      total: 11800,
    });
  });
  test("different state → 18% IGST", () => {
    expect(gstBreakdown(10000, "27", "29")).toEqual({
      taxable: 10000,
      intraState: false,
      cgst: 0,
      sgst: 0,
      igst: 1800,
      total: 11800,
    });
  });
  test("paise round per line and the total is the sum of printed lines", () => {
    const b = gstBreakdown(1234.57, "27", "27");
    expect(b.cgst).toBe(111.11);
    expect(b.sgst).toBe(111.11);
    expect(b.total).toBe(1456.79);
    const i = gstBreakdown(1234.57, "27", "07");
    expect(i.igst).toBe(222.22);
    expect(i.total).toBe(1456.79);
  });
});

describe("stateFromGstin", () => {
  test("reads the state from a well-formed GSTIN, ignoring case and spaces", () => {
    expect(stateFromGstin("27aapfu0939f1zv")).toBe("27");
    expect(stateFromGstin(" 29AAPFU0939F1ZV ")).toBe("29");
  });
  test("rejects malformed or unknown-state GSTINs", () => {
    expect(stateFromGstin("27AAPFU0939F1Z")).toBeNull();
    expect(stateFromGstin("99AAPFU0939F1ZV")).toBeNull();
    expect(stateFromGstin("")).toBeNull();
    expect(stateFromGstin(null)).toBeNull();
  });
});

describe("financialYear / formatInvoiceNumber", () => {
  test("April starts a new FY", () => {
    expect(financialYear("2026-03-31")).toBe("2025-26");
    expect(financialYear("2026-04-01")).toBe("2026-27");
    expect(financialYear("2027-01-15")).toBe("2026-27");
    expect(financialYear("2099-12-01")).toBe("2099-00");
  });
  test("number fits GST's 16-character limit", () => {
    expect(formatInvoiceNumber("SX", "2026-27", 7)).toBe("SX/2627/0007");
    expect(formatInvoiceNumber("AXTPL", "2026-27", 12345)).toBe("AXTPL/2627/12345");
    expect(() => formatInvoiceNumber("AXTPL", "2026-27", 123456)).toThrow();
  });
});

describe("amountInWords", () => {
  test("Indian numbering with paise", () => {
    expect(amountInWords(11800)).toBe("Rupees Eleven Thousand Eight Hundred Only");
    expect(amountInWords(1456.79)).toBe(
      "Rupees One Thousand Four Hundred Fifty Six and Seventy Nine Paise Only",
    );
    expect(amountInWords(12345678)).toBe(
      "Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight Only",
    );
    expect(amountInWords(0.5)).toBe("Rupees Zero and Fifty Paise Only");
  });
});

describe("sumLines", () => {
  test("setup lines add up to the taxable value, to the paisa", () => {
    expect(
      sumLines([
        { description: "Domain Setup", amount: 5000 },
        { description: "API Configuration", amount: 10000.1 },
        { description: "Administrator Configuration", amount: 4999.95 },
        { description: "Cloud Storage", amount: 0.005 },
      ]),
    ).toBe(20000.06);
  });
});

describe("invoiceDisclaimer", () => {
  test("each invoice type carries its own MSA terms plus the shared data terms", () => {
    const topup = invoiceDisclaimer("insights_topup", "Axiotta Communication").join(" ");
    const setup = invoiceDisclaimer("setup", "Axiotta Communication").join(" ");
    expect(topup).toContain("including lookups that return no result");
    expect(topup).not.toContain("Setup fees");
    expect(setup).toContain("Setup fees are non-refundable");
    expect(setup).not.toContain("Insights results");
    for (const t of [topup, setup]) {
      expect(t).toContain("Axiotta Communication acts as Data Processor");
      expect(t).toContain("Master Service Agreement");
    }
  });
});

describe("setup fee = one total plus what it includes (2026-10-12)", () => {
  test("one line carrying the items, blanks dropped", () => {
    expect(setupLine(50000, ["Domain setup", " ", "Cloud storage"])).toEqual({
      description: SETUP_FEE_LABEL,
      amount: 50000,
      includes: ["Domain setup", "Cloud storage"],
    });
  });
  test("a price list saved the old way (a price per item) reads as its total", () => {
    expect(
      setupPackage([
        { description: "Domain Setup", amount: 10000 },
        { description: "Cloud Storage", amount: 5000 },
        { description: "Training", amount: 0 },
      ]),
    ).toEqual({ amount: 15000, includes: ["Domain Setup", "Cloud Storage", "Training"] });
  });
  test("a new-style line round-trips", () => {
    const line = setupLine(25000, ["A", "B"]);
    expect(setupPackage([line])).toEqual({ amount: 25000, includes: ["A", "B"] });
  });
});

describe("charge date on a line (2026-10-20)", () => {
  test("formatIsoDate prints the calendar day with no time-zone shift", () => {
    expect(formatIsoDate("2026-10-01")).toBe("01 Oct 2026");
  });

  test("chargedOn survives the round trip through the stored row", () => {
    const row = {
      id: "i",
      client_id: "c",
      invoice_number: "SX/2627/0001",
      kind: "setup",
      issue_date: "2026-10-20",
      due_date: "2026-11-04",
      description: "SamvadX platform setup (charged 01 Oct 2026)",
      lines: [{ description: SETUP_FEE_LABEL, amount: "25000", chargedOn: "2026-10-01" }],
      sac: null,
      place_of_supply: "27",
      taxable_amount: 25000,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: 25000,
      supplier: {},
      recipient: {},
      wallet_ledger_id: null,
      status: "unpaid",
      paid_at: null,
      notes: null,
      created_at: "2026-10-20T00:00:00Z",
    };
    expect(toInvoiceRecord(row).lines[0].chargedOn).toBe("2026-10-01");
    // Invoices issued before the field existed simply have none.
    const old = toInvoiceRecord({ ...row, lines: [{ description: "x", amount: 1 }] });
    expect(old.lines[0].chargedOn).toBeUndefined();
  });
});

describe("walletCreditOf", () => {
  test("top-up: the wallet gets the amount before GST; GST is on top", () => {
    expect(walletCreditOf({ kind: "insights_topup", taxable: 11000, total: 12980 })).toEqual({
      credited: 11000,
      gst: 1980,
      extra: 0,
      totalCredited: 11000,
    });
  });
  test("Bill of Supply top-up: no GST", () => {
    expect(walletCreditOf({ kind: "insights_topup", taxable: 5000, total: 5000 })).toEqual({
      credited: 5000,
      gst: 0,
      extra: 0,
      totalCredited: 5000,
    });
  });
  test("a paid recharge with extra credit given free: the extra is added, never taxed", () => {
    const lines = [{ description: "Top-up", amount: 10000, extraCredit: 2000 }];
    expect(walletCreditOf({ kind: "insights_topup", taxable: 10000, total: 11800, lines })).toEqual(
      { credited: 10000, gst: 1800, extra: 2000, totalCredited: 12000 },
    );
  });
  test("the extra-credit invoice itself does not count its extra twice", () => {
    const lines = [
      { description: "Extra", amount: 2000, part: "extra_credit" as const, extraCredit: 2000 },
    ];
    expect(
      walletCreditOf({ kind: "insights_topup", taxable: 2000, total: 2360, lines })?.extra,
    ).toBe(0);
  });
  test("setup and monthly invoices credit no wallet", () => {
    expect(walletCreditOf({ kind: "setup", taxable: 10000, total: 11800 })).toBeNull();
    expect(walletCreditOf({ kind: "monthly", taxable: 10000, total: 11800 })).toBeNull();
  });
});
