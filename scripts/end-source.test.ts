import { describe, expect, test } from "bun:test";
import { cleanEndSource } from "../src/lib/telephony/end-source";

describe("cleanEndSource", () => {
  test("keeps a button name", () => expect(cleanEndSource("take_now")).toBe("take_now"));
  test("keeps the BYE reason, drops quotes", () =>
    expect(cleanEndSource('phone_ended:remote_bye: Q.850;cause=16;text="Normal"')).toBe(
      "phone_ended:remote_bye: Q.850;cause=16;text=Normal",
    ));
  test("missing → unspecified", () => expect(cleanEndSource(undefined)).toBe("unspecified"));
  test("drops markup characters", () => expect(cleanEndSource("<script>")).toBe("script"));
  test("capped at 120", () => expect(cleanEndSource("x".repeat(300)).length).toBe(120));
  test("blank → unspecified", () => expect(cleanEndSource("   ")).toBe("unspecified"));
});
