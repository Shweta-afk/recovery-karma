import { describe, expect, test } from "bun:test";
import { abandonAction, validDialToken } from "../src/lib/telephony/abandon-rules";

describe("a dial the browser gave up on", () => {
  test("tokens", () => {
    expect(validDialToken("0b9f6c1e-2a3b-4c5d-8e9f-001122334455")).toBe(true);
    expect(validDialToken("short")).toBe(false);
    expect(validDialToken("x'; drop table")).toBe(false);
    expect(validDialToken(undefined)).toBe(false);
  });
  test("ended calls are left alone", () => {
    expect(abandonAction({ ended_at: "2026-12-01T12:00:00Z" }, false)).toBe("none");
  });
  test("never hang up while the agent is on a newer call (hang-up is by extension)", () => {
    expect(abandonAction({ ended_at: null }, true)).toBe("mark");
    expect(abandonAction({ ended_at: null }, false)).toBe("hangup");
  });
});
