import { describe, expect, test } from "bun:test";
import { listDone, newDialerRun, openLegs, stopDialerRun } from "../src/lib/dialer/engine";
import { tickOutcome, MISSING_RUN_TICKS } from "../src/lib/dialer/tick-outcome";
import type { PortfolioSettings } from "../src/lib/portfolio-store";

const settings = { dialerMode: "predictive" } as unknown as PortfolioSettings;
const t = (id: string) => ({ id, name: id, phone: "9800000000" });

describe("tickOutcome", () => {
  test("a run the server no longer has is given up after a few replies", () => {
    let misses = 0;
    for (let i = 1; i < MISSING_RUN_TICKS; i++) {
      const o = tickOutcome(null, misses);
      expect(o.kind).toBe("missing");
      misses = (o as { misses: number }).misses;
    }
    expect(tickOutcome(null, misses).kind).toBe("lost");
  });
  test("a reply with the run resets the count", () => {
    const run = newDialerRun({ id: "r", settings });
    expect(tickOutcome(run, 2)).toEqual({ kind: "running", misses: 0 });
  });
  test("a run that ran out of borrowers says so", () => {
    const run = {
      ...stopDialerRun(newDialerRun({ id: "r", settings })),
      endReason: "list_done" as const,
    };
    expect(tickOutcome(run, 0).kind).toBe("list_done");
    expect(tickOutcome(stopDialerRun(newDialerRun({ id: "r", settings })), 0).kind).toBe("ended");
  });
});

describe("listDone", () => {
  test("not while someone in the list is unrung or a call is open", () => {
    const run = newDialerRun({ id: "r", settings });
    expect(listDone(run, [t("a"), t("b")])).toBe(false);
    const { run: withA } = openLegs(run, [t("a")], { idPrefix: "r", vendorRouted: true });
    expect(listDone(withA, [t("a")])).toBe(false); // a's call still ringing
    const { run: both } = openLegs(withA, [t("b")], { idPrefix: "r", vendorRouted: true });
    expect(listDone(stopDialerRun(both), [t("a"), t("b")])).toBe(true);
    expect(listDone(stopDialerRun(withA), [t("a"), t("b")])).toBe(false);
  });
});
