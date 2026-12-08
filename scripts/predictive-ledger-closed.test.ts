// A run's borrower legs whose ledger row another run (or an event) already closed must end in
// this run too, or they count as pending and the run stops dialling (2026-12-08, ext 8601/8603).
import { describe, expect, test } from "bun:test";
import {
  LEDGER_CLOSED_GRACE_MS,
  legsClosedInLedger,
  pendingLegs,
  predictiveBatchSize,
} from "../src/lib/telephony/predictive-rules";
import type { CallRecord } from "../src/lib/telephony/types";

const NOW = 1_000_000_000;
const leg = (id: string, over: Partial<CallRecord> = {}): CallRecord =>
  ({
    id,
    debtorId: `d-${id}`,
    phone: "9800000000",
    direction: "outbound",
    participant: "agent",
    state: "dialing",
    attempt: 1,
    queuedAt: NOW - 60_000,
    vendorRouted: true,
    ...over,
  }) as CallRecord;

describe("legsClosedInLedger", () => {
  test("a ringing leg whose ledger row is closed is ended as no answer", () => {
    const legs = [leg("a"), leg("b"), leg("c", { state: "ringing" })];
    const r = legsClosedInLedger(legs, new Set(["b"]), NOW);
    expect(r.noAnswer.sort()).toEqual(["a", "c"]);
    expect(r.abandoned).toEqual([]);
  });

  test("an answered leg nobody took, now closed, is abandoned", () => {
    const r = legsClosedInLedger([leg("a", { state: "connected" })], new Set(), NOW);
    expect(r.abandoned).toEqual(["a"]);
  });

  test("legs with an agent, ended legs, click-to-call legs and new legs are left alone", () => {
    const legs = [
      leg("agent", { state: "connected", agentHandle: "8601" }),
      leg("done", { state: "no_answer" }),
      leg("c2c", { vendorRouted: false }),
      leg("new", { queuedAt: NOW - LEDGER_CLOSED_GRACE_MS + 1 }),
    ];
    expect(legsClosedInLedger(legs, new Set(), NOW)).toEqual({ noAnswer: [], abandoned: [] });
  });

  test("five orphaned legs no longer block the next batch once closed", () => {
    const legs = ["a", "b", "c", "d", "e"].map((id) => leg(id));
    const args = { freeAgents: 1, linesPerAgent: 5, callsPerCycle: 5, lines: 10, remaining: 50 };
    expect(predictiveBatchSize({ ...args, pending: pendingLegs(legs) })).toBe(0);
    const closed = new Set(legsClosedInLedger(legs, new Set(), NOW).noAnswer);
    const after = legs.map((l) => (closed.has(l.id) ? { ...l, state: "no_answer" as const } : l));
    expect(predictiveBatchSize({ ...args, pending: pendingLegs(after) })).toBeGreaterThan(0);
  });
});
