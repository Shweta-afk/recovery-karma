import { describe, expect, test } from "bun:test";
import {
  companyState,
  dueForErase,
  eraseDate,
  isCompanyService,
  pausedMessage,
  signInAllowed,
  statusAfterMessage,
} from "../src/lib/company-controls";

const row = (o: Partial<{ blocked_at: string; closed_at: string; erased_at: string }> = {}) => ({
  blocked_at: o.blocked_at ?? null,
  closed_at: o.closed_at ?? null,
  erased_at: o.erased_at ?? null,
});

describe("company controls", () => {
  test("state: erased > closed > blocked > active", () => {
    expect(companyState(row())).toBe("active");
    expect(companyState(row({ blocked_at: "x" }))).toBe("blocked");
    expect(companyState(row({ blocked_at: "x", closed_at: "y" }))).toBe("closed");
    expect(companyState(row({ closed_at: "y", erased_at: "z" }))).toBe("erased");
  });
  test("only an active company signs in", () => {
    expect(signInAllowed(row())).toBe(true);
    expect(signInAllowed(row({ blocked_at: "x" }))).toBe(false);
    expect(signInAllowed(row({ closed_at: "x" }))).toBe(false);
  });
  test("erase date and when it is due", () => {
    expect(eraseDate("2026-12-01", 30)).toBe("2026-12-31");
    const closed = { ...row({ closed_at: "2026-12-01T10:00:00Z" }), erase_after: "2026-12-31" };
    expect(dueForErase(closed, "2026-12-30")).toBe(false);
    expect(dueForErase(closed, "2026-12-31")).toBe(true);
    // Restored (closed_at cleared) or already erased: never.
    expect(dueForErase({ ...row(), erase_after: "2026-12-31" }, "2027-01-01")).toBe(false);
    expect(dueForErase({ ...closed, erased_at: "z" }, "2027-01-01")).toBe(false);
  });
  test("question status follows who wrote last", () => {
    expect(statusAfterMessage("open", "company")).toBe("answered");
    expect(statusAfterMessage("answered", "samvadx")).toBe("open");
    expect(statusAfterMessage("closed", "samvadx")).toBe("open");
    expect(statusAfterMessage("closed", "company")).toBeNull();
  });
  test("services", () => {
    expect(isCompanyService("calling")).toBe(true);
    expect(isCompanyService("whatsapp")).toBe(false);
    expect(pausedMessage("uploads")).toContain("Uploads is paused");
  });
});
