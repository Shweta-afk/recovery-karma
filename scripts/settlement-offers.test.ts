import { describe, expect, test } from "bun:test";
import { offerAmount, offerForAi, planOffers, readOffers } from "../src/lib/settlement-offers";
import { readSheet } from "../src/lib/read-sheet";
import { xlsxBytes } from "../src/lib/xlsx-export";

const H = ["Loan ID", "Name", "Amount due", "Settlement Offer"];

describe("settlement offers", () => {
  test("amounts as people type them", () => {
    expect(["12000", "₹12,500", "Rs. 9,000", "1,20,000.40"].map(offerAmount)).toEqual([
      12000, 12500, 9000, 120000,
    ]);
    for (const bad of ["", "0", "-500", "50%", "10k", "1.2.3", "9000 or 8000"])
      expect([bad, offerAmount(bad)]).toEqual([bad, null]);
  });

  test("the sheet: blank means no change, a wrong cell is reported", () => {
    const r = readOffers([
      H,
      ["L1", "A", "50000", "₹12,000"],
      ["L2", "B", "9", ""],
      ["L3", "C", "9", "ask"],
      ["", "", "", ""],
    ]);
    expect(r).toEqual({
      rows: [{ loan: "L1", amount: 12000 }],
      blank: 1,
      unreadable: ["L3"],
      error: null,
    });
    expect(readOffers([["Loan ID", "Amount"]]).error).toContain("Settlement Offer");
    expect(readOffers([["Name", "Settlement Offer"]]).error).toContain("Loan ID");
    expect(readOffers([]).error).toBeTruthy();
  });

  test("only a known loan, one amount, less than what is due", () => {
    const accounts = [
      { id: "a", loan: " l1 ", due: 50000 },
      { id: "b", loan: "L2", due: 10000 },
      { id: "c", loan: "L3", due: null },
      { id: "d", loan: null, due: 1 },
    ];
    const rows = [
      { loan: "L1", amount: 12000 },
      { loan: "l1", amount: 12000 },
      { loan: "L2", amount: 10000 },
      { loan: "L3", amount: 5 },
      { loan: "L3", amount: 6 },
      { loan: "L9", amount: 5 },
    ];
    expect(planOffers(rows, accounts)).toEqual({
      save: [{ debtorId: "a", amount: 12000 }],
      tooHigh: ["L2"],
      conflicting: ["L3"],
      notFound: ["L9"],
    });
  });

  test("what the AI is told", () => {
    expect(offerForAi(null, 9000, 20000)).toBe(9000); // the bank file's
    expect(offerForAi({ amount: "8000.00" }, 9000, 20000)).toBe(8000); // ours wins
    expect(offerForAi({ amount: null }, 9000, 20000)).toBeNull(); // removed
    expect(offerForAi({ amount: 8000 }, null, 8000)).toBeNull(); // no longer a settlement
    expect(offerForAi(null, null, 20000)).toBeNull();
  });

  test("a downloaded list, filled in, reads back", async () => {
    const bytes = await xlsxBytes([
      {
        name: "Settlement offers",
        headers: H,
        rows: [
          ["0012345678901234567", "A", 50000, 12000],
          ["L2", "B", 100, null],
        ],
      },
    ]);
    const table = await readSheet(new File([bytes], "x.xlsx"));
    expect(readOffers(table)).toMatchObject({
      rows: [{ loan: "0012345678901234567", amount: 12000 }],
      blank: 1,
    });
    const csv = await readSheet(
      new File(['\uFEFFLoan ID,Settlement Offer\nL1,"12,000"\n'], "x.CSV"),
    );
    expect(readOffers(csv).rows).toEqual([{ loan: "L1", amount: 12000 }]);
  });
});
