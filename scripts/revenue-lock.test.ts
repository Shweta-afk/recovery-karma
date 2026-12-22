import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  checkPassword,
  hashPassword,
  makeUnlockToken,
  passwordProblem,
  unlockTokenValid,
} from "../src/lib/page-lock-crypto.server";

describe("Revenue password", () => {
  const stored = hashPassword("correct horse battery");

  test("only the right password opens it", () => {
    expect(checkPassword("correct horse battery", stored)).toBe(true);
    expect(checkPassword("correct horse batter", stored)).toBe(false);
    expect(checkPassword("", stored)).toBe(false);
    expect(checkPassword("x", "garbage")).toBe(false);
    expect(hashPassword("same")).not.toBe(hashPassword("same")); // salted
  });

  test("an unlock belongs to one superadmin, expires, and dies with a password change", () => {
    const now = 1_000_000;
    const { token } = makeUnlockToken(stored, "sa-1", now);
    expect(unlockTokenValid(token, stored, "sa-1", now + 1000)).toBe(true);
    expect(unlockTokenValid(token, stored, "sa-2", now + 1000)).toBe(false);
    expect(unlockTokenValid(token, stored, "sa-1", now + 3 * 3600_000)).toBe(false);
    expect(unlockTokenValid(token, hashPassword("new password!"), "sa-1", now + 1000)).toBe(false);
    expect(unlockTokenValid(undefined, stored, "sa-1", now)).toBe(false);
    expect(unlockTokenValid(`${now + 9e9}.forged`, stored, "sa-1", now)).toBe(false);
  });

  test("short passwords are refused", () => {
    expect(passwordProblem("short")).not.toBeNull();
    expect(passwordProblem("long enough pw")).toBeNull();
  });

  test("the revenue report checks the unlock on the server", () => {
    const src = readFileSync("src/lib/revenue-report.server.ts", "utf8");
    expect(src).toContain("await requireRevenueUnlock(data.revenueToken, caller.superadminId)");
  });
});
