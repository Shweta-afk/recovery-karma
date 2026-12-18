import { describe, expect, test } from "bun:test";
import { madeUpLoan, parseTestPeople, TEST_CASES } from "../src/lib/ai-agent/test-people";
import { accountInput } from "../src/lib/ai-agent/queue-rules";

describe("the pasted list of our own team's phones", () => {
  test("commas, Excel cells, +91, spaces and any column order", () => {
    const { people, problems } = parseTestPeople(
      "Name\tMobile\tLanguage\nAsha Rao, 98765 43210, Marathi\n+91 91234-56780\tRavi\n09988776655,Meena,tamil\n\n",
    );
    expect(problems).toEqual([]);
    expect(people).toEqual([
      { name: "Asha Rao", phone: "9876543210", language: "mr" },
      { name: "Ravi", phone: "9123456780", language: "hi" },
      { name: "Meena", phone: "9988776655", language: "ta" },
    ]);
  });
  test("a bad line is named, never guessed at", () => {
    const { people, problems } = parseTestPeople(
      "Asha, 98765\nRavi, 1234567890\n9876543210\nMeena, 9988776655\nMeena again, 9988776655",
    );
    expect(people.map((p) => p.name)).toEqual(["Meena"]);
    expect(problems.map((p) => p.split(":")[0])).toEqual(["Line 1", "Line 2", "Line 3", "Line 5"]);
  });
});

describe("the made-up loan", () => {
  const p = { name: "Asha", phone: "9876543210", language: "mr" } as const;
  test("is what the AI is told, in the person's language", () => {
    const i = accountInput(madeUpLoan(1, p, "2026-12-17"), "Axis Bank", "Agency");
    expect(i).toMatchObject({
      amountDue: 35000,
      dueDate: "2026-11-02",
      settlementOffer: 10000,
      principalOutstanding: null, // less than the amount due: one figure only
      language: "mr",
      purpose: "overdue",
      loanReference: "AITEST0002",
    });
  });
  test("cases repeat, loan numbers don't; a loan not yet due has a coming date", () => {
    const again = madeUpLoan(1 + TEST_CASES.length, p, "2026-12-17");
    expect(again.loan_amount).toBe(35000);
    expect(again.loan_reference).toBe("AITEST0012");
    expect(madeUpLoan(4, p, "2026-12-30").extra["Due Date"]).toBe("2027-01-02");
  });
});
