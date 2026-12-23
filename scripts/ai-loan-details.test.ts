import { describe, expect, test } from "bun:test";
import { fileDate, loanDetailsAsOf, loanDetailsWords } from "../src/lib/ai-agent/loan-details";
import { lenderNameProblem } from "../src/lib/ai-agent/settings";
import { aiCallVariables } from "../src/lib/ai-agent/sarvam-rules";

const f = { product: "personal_loan", emi: "3345.00", amountDue: 20737, extra: {} };

describe("loan facts the AI may tell the borrower", () => {
  test("a loan: amount, EMIs, dates and a break-up that adds up", () => {
    const t = loanDetailsWords({
      ...f,
      extra: {
        "Loan Amt": "100000",
        "Dealer Name": "Sharma Electronics",
        "Disbursement Date": "1-Dec-23",
        "Total Tenure": "12",
        "PAID EMI #": "0",
        "Count of EMis Due": "3",
        "Maturity Date": "1-Dec-24",
        "Emi OS": "10035",
        "Dues OS": "10702",
      },
    });
    expect(t).toBe(
      "Loan amount taken: Rupees 1,00,000. Taken through: Sharma Electronics. Loan given on: 1 December 2023. EMI: Rupees 3,345. Total number of EMIs: 12. EMIs paid so far: 0. EMIs pending now: 3. Last EMI date: 1 December 2024. Break up of the amount due: Rupees 10,035 EMIs and Rupees 10,702 charges.",
    );
  });
  test("a break-up that does not add up to the amount due is not told", () => {
    const extra = { "Emi OS": "10035", "Dues OS": "500" };
    expect(loanDetailsWords({ ...f, extra })).not.toContain("Break up");
  });
  test("a card has a limit and purchases, never an EMI", () => {
    const t = loanDetailsWords({
      ...f,
      product: "credit_card",
      extra: { "Credit Limit": "106000.000000000", "Last Payment Date": "13-06-2026" },
    });
    expect(t).toBe("Card limit: Rupees 1,06,000. Last payment on: 13 June 2026.");
  });
  test("private and internal columns never reach the AI", () => {
    const t = loanDetailsWords({
      ...f,
      emi: null,
      extra: {
        PAN: "ABCDE1234F",
        address: "12 Some Road",
        dob: "1990-01-01",
        employer: "Acme",
        "Reference Name 1": "Ravi",
        "Reference Number 1": "9812345678",
        FEEDBACK: "abusive, brother picked up",
        "TC NAME": "Aditi",
        Risk: "High",
        "Dealer Name": "9812345678",
      },
    });
    expect(t).toBe("");
  });
  test("what a treatment loan was for is not told", () => {
    const extra = { "Merchant Name": "Nova Centre", Segment: "IVF and Fertility Treatments" };
    expect(loanDetailsWords({ ...f, extra })).not.toContain("Nova");
  });
  test("dates that could be read two ways are left out", () => {
    expect(fileDate("12/5/2026")).toBe("");
    expect(fileDate("1/18/2024")).toBe("18 January 2024");
    expect(fileDate("18/1/2024")).toBe("18 January 2024");
    expect(fileDate("05.01.2027")).toBe("5 January 2027");
    expect(fileDate("00-Jan-00")).toBe("");
    expect(fileDate("31-Feb-24")).toBe("");
  });
  test("says how old the file is, in Indian time", () => {
    expect(loanDetailsAsOf("EMI: Rupees 5.", "2026-12-10T20:00:00Z")).toBe(
      "As of 11 December 2026. EMI: Rupees 5.",
    );
    expect(loanDetailsAsOf("", "2026-12-10T20:00:00Z")).toBe("");
  });
  test("sent only when asked for, and never blank", () => {
    const v = {
      borrowerName: "A",
      lenderName: "B",
      agencyName: "C",
      amountDue: null,
      dueDate: null,
      settlementOffer: null,
      principalOutstanding: null,
      loanReference: null,
      language: "hi",
      purpose: "reminder",
      humanAvailable: false,
    } as const;
    expect(aiCallVariables(v, "2026-12-23")).not.toHaveProperty("loan_details");
    expect(aiCallVariables({ ...v, loanDetails: "" }, "2026-12-23").loan_details).toBe(
      "not available",
    );
  });
  test("the lender name is one the voice can read", () => {
    expect(lenderNameProblem("AU Small Finance Bank")).toBeNull();
    expect(lenderNameProblem(" ")).not.toBeNull();
    expect(lenderNameProblem("एयू बैंक")).not.toBeNull();
  });
});
