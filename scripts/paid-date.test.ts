import { describe, expect, test } from "bun:test";
import { parsePaidDate } from "../src/lib/paid-date";

const T = "2026-11-29";
describe("parsePaidDate", () => {
  test("formats", () => {
    expect(parsePaidDate("05/11/2026", T)).toBe("2026-11-05");
    expect(parsePaidDate("5-11-26", T)).toBe("2026-11-05");
    expect(parsePaidDate("2026-11-05", T)).toBe("2026-11-05");
    expect(parsePaidDate("05-Nov-2026", T)).toBe("2026-11-05");
    expect(parsePaidDate("5 November 2026", T)).toBe("2026-11-05");
    expect(parsePaidDate("46331", T)).toBe("2026-11-05");
  });
  test("refused", () => {
    expect(parsePaidDate("", T)).toBeNull();
    expect(parsePaidDate(undefined, T)).toBeNull();
    expect(parsePaidDate("31/02/2026", T)).toBeNull();
    expect(parsePaidDate("01/12/2026", T)).toBeNull(); // future
    expect(parsePaidDate("paid", T)).toBeNull();
  });
});
