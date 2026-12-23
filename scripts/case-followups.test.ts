/**
 * Which commitments the escalation chain considers MISSED.
 *
 * This decides who gets paged, so the cases that matter are the ones where being wrong is
 * expensive in both directions: a superseded promise must NOT escalate (nagging a manager
 * about a debtor who already paid), and a genuinely overdue callback MUST (the whole point of
 * generalising the chain beyond PTPs).
 */
import { expect, test } from "bun:test";
import {
  computeCaseFollowups,
  computePtpFollowups,
  effectiveDisposition,
  loanKeyOf,
  ptpFollowupsInPortfolio,
  type DispositionRecord,
} from "../src/lib/disposition-store";

const DAY = 86_400_000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();
const dateOnly = (offsetDays: number) => iso(offsetDays).slice(0, 10);

function disp(p: Partial<DispositionRecord>): DispositionRecord {
  return {
    id: Math.random().toString(36).slice(2),
    debtorId: "11111111-1111-1111-1111-111111111111",
    debtorName: "Test Debtor",
    phone: "+919000000000",
    agentId: "a@x.com",
    agentName: "A",
    outcome: "promised",
    notes: "",
    time: iso(0),
    ...p,
  } as DispositionRecord;
}

test("an overdue PTP is a missed commitment", () => {
  const rows = computeCaseFollowups([
    disp({ outcome: "promised", ptpDate: dateOnly(-3), ptpAmount: 5000 }),
  ]);
  expect(rows).toHaveLength(1);
  expect(rows[0].kind).toBe("ptp");
  expect(rows[0].amount).toBe(5000);
  expect(rows[0].daysLeft).toBeLessThan(0);
});

test("an overdue callback is a missed commitment too, with no amount", () => {
  const rows = computeCaseFollowups([
    disp({ outcome: "callback", callbackDate: dateOnly(-2), callbackTime: "15:00" }),
  ]);
  expect(rows).toHaveLength(1);
  expect(rows[0].kind).toBe("callback");
  expect(rows[0].amount).toBeUndefined();
  expect(rows[0].dueTime).toBe("15:00");
  expect(rows[0].daysLeft).toBeLessThan(0);
});

test("a future commitment is open, not missed", () => {
  const rows = computeCaseFollowups([disp({ outcome: "callback", callbackDate: dateOnly(3) })]);
  expect(rows[0].daysLeft).toBeGreaterThan(0);
});

test("only the LATEST disposition counts — a superseded promise does not escalate", () => {
  const rows = computeCaseFollowups([
    disp({ outcome: "promised", ptpDate: dateOnly(-5), ptpAmount: 5000, time: iso(-5) }),
    disp({ outcome: "paid", paidAmount: 5000, time: iso(-1) }),
  ]);
  expect(rows).toHaveLength(0);
});

test("a callback superseded by a real conversation does not escalate", () => {
  const rows = computeCaseFollowups([
    disp({ outcome: "callback", callbackDate: dateOnly(-4), time: iso(-4) }),
    disp({ outcome: "refused", time: iso(-1) }),
  ]);
  expect(rows).toHaveLength(0);
});

test("a callback logged before the migration has no date and never escalates", () => {
  // callbackDate undefined — rather than escalating on a guessed or missing date.
  const rows = computeCaseFollowups([disp({ outcome: "callback" })]);
  expect(rows).toHaveLength(0);
});

test("a promise with no amount is not treated as a PTP", () => {
  const rows = computeCaseFollowups([disp({ outcome: "promised", ptpDate: dateOnly(-1) })]);
  expect(rows).toHaveLength(0);
});

test("each debtor yields at most one live commitment", () => {
  const other = "22222222-2222-2222-2222-222222222222";
  const rows = computeCaseFollowups([
    disp({ outcome: "promised", ptpDate: dateOnly(-2), ptpAmount: 1000, time: iso(-2) }),
    disp({ outcome: "callback", callbackDate: dateOnly(-1), time: iso(-1) }),
    disp({ debtorId: other, outcome: "callback", callbackDate: dateOnly(-1) }),
  ]);
  expect(rows).toHaveLength(2);
  // A PTP stays open until paid (2026-11-12): the later callback doesn't replace it.
  expect(rows.map((r) => r.kind).sort()).toEqual(["callback", "ptp"]);
});

// ── 2026-11-11: follow-ups are judged per LOAN, over everyone's calls ──────────────────────
const OLD_ROW = "22222222-2222-2222-2222-222222222222";
const NEW_ROW = "33333333-3333-3333-3333-333333333333";
const LOAN = loanKeyOf("A0001695019892804798", "JITESH ARUN PEDNEKAR");

test("a PTP on last month's upload is closed by Paid logged on this month's upload", () => {
  const ptp = disp({
    debtorId: OLD_ROW,
    loanKey: LOAN,
    ptpDate: dateOnly(-60),
    ptpAmount: 20000,
    time: iso(-6),
  });
  const paid = disp({
    debtorId: NEW_ROW,
    loanKey: LOAN,
    outcome: "paid",
    paidAmount: 20000,
    time: iso(-1),
  });
  expect(computePtpFollowups([ptp, paid])).toHaveLength(0);
  expect(computeCaseFollowups([ptp, paid])).toHaveLength(0);
});

test("a PTP on an account whose portfolio closed (or the bank marked paid) is not a follow-up", () => {
  const ptp = disp({ ptpDate: dateOnly(-78), ptpAmount: 2000, accountClosed: true });
  expect(computePtpFollowups([ptp])).toHaveLength(0);
  expect(computeCaseFollowups([ptp])).toHaveLength(0);
});

test("a later Paid by someone outside the scope closes the PTP", () => {
  const mine = disp({
    agentId: "agent@x.com",
    ptpDate: dateOnly(-5),
    ptpAmount: 500,
    time: iso(-10),
  });
  const paid = disp({ agentId: "manager@x.com", outcome: "paid", paidAmount: 500, time: iso(-2) });
  expect(computePtpFollowups([mine], [mine, paid])).toHaveLength(0);
});

// ── 2026-11-12: PTP stays until paid; callback stays through no-answers ───────────────────
test("a PTP stays open through later no-answers, callbacks and refusals until paid", () => {
  const ptp = disp({ ptpDate: dateOnly(-3), ptpAmount: 700, time: iso(-5) });
  const later = [
    disp({ outcome: "no_answer", time: iso(-4) }),
    disp({ outcome: "callback", callbackDate: dateOnly(1), time: iso(-3) }),
    disp({ outcome: "refused", time: iso(-2) }),
  ];
  expect(computePtpFollowups([ptp, ...later])).toHaveLength(1);
  // Attempts count only calls BEFORE the promise (user, 2026-12-07).
  expect(computePtpFollowups([ptp, ...later])[0].prevAttempts).toBe(0);
  const before = disp({ outcome: "no_answer", time: iso(-6) });
  expect(computePtpFollowups([before, ptp, ...later])[0].prevAttempts).toBe(1);
  expect(effectiveDisposition([ptp, ...later])?.id).toBe(ptp.id);
  const paid = disp({ outcome: "paid", paidAmount: 700, time: iso(-1) });
  expect(effectiveDisposition([ptp, ...later, paid])?.outcome).toBe("paid");
});

test("a callback stays through no-answers but a real conversation replaces it", () => {
  const cb = disp({ outcome: "callback", callbackDate: dateOnly(1), time: iso(-3) });
  const ring = disp({ outcome: "no_answer", time: iso(-2) });
  const vm = disp({ outcome: "voicemail", time: iso(-1) });
  expect(effectiveDisposition([cb, ring, vm])?.id).toBe(cb.id);
  expect(computeCaseFollowups([cb, ring, vm])).toHaveLength(1);
  const refused = disp({ outcome: "refused", time: iso(0) });
  expect(effectiveDisposition([cb, ring, refused])?.outcome).toBe("refused");
});

test("an open PTP on a live account still shows, with its attempts counted per loan", () => {
  const first = disp({ debtorId: OLD_ROW, loanKey: LOAN, outcome: "no_answer", time: iso(-3) });
  const ptp = disp({
    debtorId: NEW_ROW,
    loanKey: LOAN,
    ptpDate: dateOnly(2),
    ptpAmount: 900,
    time: iso(-1),
  });
  const rows = computePtpFollowups([first, ptp]);
  expect(rows).toHaveLength(1);
  expect(rows[0].debtorId).toBe(NEW_ROW);
  expect(rows[0].prevAttempts).toBe(1);
});

test("a Settlement after a PTP ends it, and a settlement stays through no-answers", () => {
  const ptp = disp({ ptpDate: dateOnly(-3), ptpAmount: 700, time: iso(-5) });
  const settle = disp({ outcome: "settlement", time: iso(-3) });
  const ring = disp({ outcome: "no_answer", time: iso(-1) });
  expect(effectiveDisposition([ptp, settle, ring])?.id).toBe(settle.id);
  expect(computePtpFollowups([ptp, settle, ring])).toHaveLength(0);
});

// ── 2026-11-16: Partially Paid ─────────────────────────────────────────────────────────────
test("a partial payment with a balance date is a PTP for the balance, until paid", () => {
  const part = disp({
    outcome: "partial_paid",
    paidAmount: 3000,
    ptpAmount: 5000,
    ptpDate: dateOnly(-2),
    time: iso(-4),
  });
  const ring = disp({ outcome: "no_answer", time: iso(-3) });
  expect(effectiveDisposition([part, ring])?.id).toBe(part.id);
  const ptps = computePtpFollowups([part, ring]);
  expect(ptps).toHaveLength(1);
  expect(ptps[0].ptpAmount).toBe(5000);
  expect(computeCaseFollowups([part, ring])[0].kind).toBe("ptp");
  const paid = disp({ outcome: "paid", paidAmount: 5000, time: iso(-1) });
  expect(computePtpFollowups([part, ring, paid])).toHaveLength(0);
});

test("a partial payment ends an earlier PTP; without a balance date it promises nothing", () => {
  const ptp = disp({ ptpDate: dateOnly(-3), ptpAmount: 8000, time: iso(-5) });
  const part = disp({ outcome: "partial_paid", paidAmount: 3000, time: iso(-2) });
  expect(effectiveDisposition([ptp, part])?.id).toBe(part.id);
  expect(computePtpFollowups([ptp, part])).toHaveLength(0);
  expect(computeCaseFollowups([ptp, part])).toHaveLength(0);
});

test("with a portfolio picked, only that portfolio's PTPs are listed", () => {
  const promise = { outcome: "promised" as const, ptpDate: dateOnly(1), ptpAmount: 5000 };
  const rows = computePtpFollowups([
    disp({ ...promise, debtorId: "d1", portfolioId: "p1" }),
    disp({ ...promise, debtorId: "d2", portfolioId: "p2" }),
    disp({ ...promise, debtorId: "d3" }), // portfolio unknown: only under "all"
  ]);
  expect(ptpFollowupsInPortfolio(rows, "p1").map((r) => r.debtorId)).toEqual(["d1"]);
  expect(ptpFollowupsInPortfolio(rows, "p2").map((r) => r.debtorId)).toEqual(["d2"]);
  expect(ptpFollowupsInPortfolio(rows, "all")).toHaveLength(3);
});
