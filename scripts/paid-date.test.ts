import { describe, expect, test } from "bun:test";
import { paidDateProblem, parsePaidDate, paymentReceivedAt } from "../src/lib/paid-date";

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

describe("the paid date on a disposition", () => {
  test("required, never in the future", () => {
    expect(paidDateProblem("", T)).toBeTruthy();
    expect(paidDateProblem("2026-11-30", T)).toContain("future");
    expect(paidDateProblem("0026-11-01", T)).toBeTruthy();
    expect(paidDateProblem(T, T)).toBeNull();
    expect(paidDateProblem("2026-11-01", T)).toBeNull();
  });
  test("the payment is filed on the paid day, in IST", () => {
    const call = "2026-11-28T19:00:00.000Z"; // 00:30 IST on the 29th
    expect(paymentReceivedAt("2026-11-29", call)).toBe(call);
    expect(paymentReceivedAt(undefined, call)).toBe(call);
    expect(paymentReceivedAt("2026-11-28", call)).toBe("2026-11-28T12:00:00+05:30");
  });
});
