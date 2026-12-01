import { describe, expect, test } from "bun:test";
import { isSameCall } from "../src/lib/dialer/same-call";

describe("a dial's status lands only on its own call", () => {
  test("matched by call id once the screen has one", () => {
    expect(isSameCall({ debtor: { id: "A" }, providerCallId: "p1" }, "A", "p1")).toBe(true);
    expect(isSameCall({ debtor: { id: "A" }, providerCallId: "p2" }, "A", "p1")).toBe(false);
  });
  test("a screen still waiting for its id is matched by borrower, not taken over", () => {
    // 1 Dec: borrower 5995's late "no answer" ended 7501's screen because 7501 had no id yet.
    expect(isSameCall({ debtor: { id: "7501" } }, "5995", "p-5995")).toBe(false);
    expect(isSameCall({ debtor: { id: "5995" } }, "5995", "p-5995")).toBe(true);
  });
});
