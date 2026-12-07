import { describe, expect, test } from "bun:test";
import { appError, errorText, isServerDown, SERVER_DOWN_MESSAGE } from "../src/lib/app-error";
import { PROVIDER_BALANCE_LOW } from "../src/lib/provider-balance";

// User, 2026-12-07: when SamvadX's own balance with the lookup provider is low, the company must
// be told the server is down — not shown a red error or the provider's reply.
describe("provider balance low → server down", () => {
  test("recognises the provider's low-balance replies", () => {
    for (const m of [
      "Insufficient Balance",
      "insufficient wallet balance",
      "Low balance in wallet",
      "Wallet balance is low",
      "Please recharge your wallet",
    ]) {
      expect(PROVIDER_BALANCE_LOW.test(m)).toBe(true);
    }
  });

  test("does not catch other failures", () => {
    for (const m of [
      "Error",
      "You Dont Have UAT Access!!!",
      "No Record Found",
      "Invalid Api token",
    ]) {
      expect(PROVIDER_BALANCE_LOW.test(m)).toBe(false);
    }
  });

  test("the message shown says server down and nothing about balance or the vendor", () => {
    const e = appError("SX-1908", SERVER_DOWN_MESSAGE);
    expect(isServerDown(e)).toBe(true);
    const shown = errorText(e, "Lookup failed");
    expect(shown).toContain("server is down");
    expect(shown).not.toMatch(/balance|recharge|profilex|payprime/i);
  });

  test("other lookup errors stay errors", () => {
    expect(isServerDown(appError("SX-1904", "This lookup could not be completed."))).toBe(false);
  });
});
