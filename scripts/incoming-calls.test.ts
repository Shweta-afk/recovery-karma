import { describe, expect, test } from "bun:test";
import {
  buildIncomingCalls,
  firstCallbackAfter,
  INCOMING_HEADERS,
  incomingXlsxRows,
  inboundResult,
  isInboundAnswered,
  isOutboundAnswered,
  summarise,
  type InboundLedgerRow,
} from "../src/lib/telephony/incoming-calls";

const row = (p: Partial<InboundLedgerRow>): InboundLedgerRow => ({
  id: "1",
  phone: "+919146918685",
  startedAt: "2026-11-20T08:00:00Z",
  endedAt: "2026-11-20T08:00:20Z",
  answeredAt: null,
  status: "no_answer",
  durationSeconds: 20,
  didNumber: "7969263701",
  agentId: "a",
  agentName: "Aditi",
  debtorId: null,
  callbackDoneAt: null,
  ...p,
});

describe("incoming calls", () => {
  test("completed or connected counts as answered even with no answer time", () => {
    expect(isInboundAnswered({ status: "completed", answeredAt: null })).toBe(true);
    expect(isInboundAnswered({ status: "connected", answeredAt: null })).toBe(true);
    expect(isInboundAnswered({ status: "no_answer", answeredAt: null })).toBe(false);
    expect(isInboundAnswered({ status: null, answeredAt: "2026-11-20T08:00:05Z" })).toBe(true);
    expect(inboundResult(row({ endedAt: null }))).toBe("ringing");
    expect(inboundResult(row({}))).toBe("missed");
  });

  test("called back = first outbound to the same number after the miss", () => {
    const out = [
      { phone: "09146918685", startedAt: "2026-11-20T07:00:00Z" },
      { phone: "9146918685", startedAt: "2026-11-20T09:30:00Z" },
      { phone: "9146918685", startedAt: "2026-11-20T09:00:00Z" },
      { phone: "9999999999", startedAt: "2026-11-20T08:10:00Z" },
    ];
    expect(firstCallbackAfter("+919146918685", "2026-11-20T08:00:00Z", out)).toBe(
      "2026-11-20T09:00:00Z",
    );
    expect(firstCallbackAfter("9146918685", "2026-11-21T00:00:00Z", out)).toBeNull();
  });

  test("talk only on answered calls; summary counts callers still waiting", () => {
    const calls = buildIncomingCalls(
      [
        row({ id: "m1", startedAt: "2026-11-20T08:00:00Z" }),
        row({ id: "m2", phone: "8888888888", startedAt: "2026-11-20T08:05:00Z" }),
        row({
          id: "a1",
          phone: "8888888888",
          startedAt: "2026-11-20T08:30:00Z",
          status: "completed",
          debtorId: "d",
        }),
      ],
      [{ phone: "9146918685", startedAt: "2026-11-20T08:20:00Z" }],
      new Map([["d", { name: "Ravi", loanReference: "L1" }]]),
    );
    expect(calls.map((c) => c.id)).toEqual(["a1", "m2", "m1"]);
    expect(calls[0].talkSeconds).toBe(20);
    expect(calls[0].debtorName).toBe("Ravi");
    expect(calls[2].talkSeconds).toBeNull();
    expect(calls[2].calledBackAt).toBe("2026-11-20T08:20:00Z");
    const s = summarise(calls);
    expect(s).toMatchObject({ total: 3, answered: 1, missed: 2, calledBack: 1, waiting: 1 });
    expect(s.medianCallbackMinutes).toBe(20);
    // 8888… called again and was answered, so nobody is waiting on a call back.
    expect(s.callersWaiting).toBe(0);
    expect(incomingXlsxRows(calls)[0].length).toBe(INCOMING_HEADERS.length);
  });

  test("a cleared missed call counts as called back", () => {
    const [c] = buildIncomingCalls(
      [row({ callbackDoneAt: "2026-11-20T10:00:00Z" })],
      [],
      new Map(),
    );
    expect(c.calledBackAt).toBe("2026-11-20T10:00:00Z");
  });

  test("an unanswered call back is a try, not a call back", () => {
    expect(isOutboundAnswered({ status: "completed", answeredAt: null })).toBe(true);
    expect(isOutboundAnswered({ status: "no_answer", answeredAt: null })).toBe(false);
    const [c] = buildIncomingCalls(
      [row({ startedAt: "2026-11-20T08:00:00Z" })],
      [
        { phone: "9146918685", startedAt: "2026-11-20T08:10:00Z", answered: false },
        { phone: "9146918685", startedAt: "2026-11-20T09:00:00Z", answered: false },
      ],
      new Map(),
    );
    expect(c.calledBackAt).toBeNull();
    expect(c.triesNoAnswer).toBe(2);
    expect(c.lastTryAt).toBe("2026-11-20T09:00:00Z");
    expect(summarise([c]).callersWaiting).toBe(1);
    const [d] = buildIncomingCalls(
      [row({ startedAt: "2026-11-20T08:00:00Z" })],
      [
        { phone: "9146918685", startedAt: "2026-11-20T08:10:00Z", answered: false },
        { phone: "9146918685", startedAt: "2026-11-20T09:00:00Z", answered: true },
      ],
      new Map(),
    );
    expect(d.calledBackAt).toBe("2026-11-20T09:00:00Z");
    expect(d.triesNoAnswer).toBe(0);
  });
});
