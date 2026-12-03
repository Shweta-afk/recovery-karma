import { describe, expect, test } from "bun:test";
import {
  allocationChanged,
  allocationTemplate,
  isAllocation,
  ALLOCATION_TITLE,
} from "../src/lib/service-allocation";
import {
  fillTemplate,
  letterheadLine,
  parseTemplateBlocks,
  PLACEHOLDERS,
} from "../src/lib/contract-template";
import { indianMobile } from "../src/lib/indian-mobile";

const a = {
  numbers: ["7969263768", "7969263760"],
  lines: 10,
  extensions: [{ extension: "8622", name: "Asha | {{today}}", role: "Agent" }],
};

describe("calling services schedule", () => {
  test("lists every number, the lines and every extension", () => {
    const text = allocationTemplate(a);
    const tables = parseTemplateBlocks(text).filter((b) => b.type === "table");
    expect(tables).toHaveLength(3);
    expect(text).toContain("| 079 6926 3760 | 079 6926 3768 |");
    expect(text).toContain("| Calling lines (calls at the same time) | 10 |");
    expect(text).toContain("| 8622 | Asha");
  });
  test("only known placeholders, none smuggled in by a person's name", () => {
    const known = Object.fromEntries(PLACEHOLDERS.map((p) => [p.key.replace(/[{}]/g, ""), "x"]));
    const filled = fillTemplate(allocationTemplate(a), known);
    expect(filled.unknown).toEqual([]);
    expect(allocationTemplate(a)).not.toContain("{{today}}");
  });
  test("never names the vendor", () => {
    expect(allocationTemplate(a).toLowerCase()).not.toContain("skycrm");
  });
  test("out of date when something given changes, not when the order or party names do", () => {
    const saved = fillTemplate(allocationTemplate(a), {
      supplier_legal_name: "S",
      company_legal_name: "C",
      effective_date: "3 December 2026",
    }).text;
    expect(allocationChanged(saved, { ...a, numbers: [...a.numbers].reverse() })).toBe(false);
    expect(allocationChanged(saved, { ...a, lines: 12 })).toBe(true);
    expect(allocationChanged(saved, { ...a, numbers: a.numbers.slice(1) })).toBe(true);
    expect(allocationChanged(saved, { ...a, extensions: [] })).toBe(true);
  });
  test("told apart from other documents", () => {
    expect(isAllocation({ title: ALLOCATION_TITLE })).toBe(true);
    expect(isAllocation({ title: "Master Service Agreement" })).toBe(false);
  });
});

test("contact phone numbers", () => {
  for (const ok of ["9876543210", "+91 98765 43210", "098765-43210"])
    expect(indianMobile(ok)).toBe("9876543210");
  for (const bad of ["", "12345", "1234567890", "98765432101"])
    expect(indianMobile(bad)).toBeNull();
});

test("carries the letterhead in its own text, without counting as a change", () => {
  const supplier = {
    legalName: "Axiotta Communications Private Limited",
    gstin: null,
    address: "Office 209\nMumbai",
    stateCode: "27",
    email: null,
  };
  const body = `${allocationTemplate(a)}\n\n${letterheadLine(supplier)}`;
  const block = parseTemplateBlocks(body).find((b) => b.type === "letterhead");
  expect(block).toEqual({ type: "letterhead", supplier });
  expect(allocationChanged(body, a)).toBe(false);
});
