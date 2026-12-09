// What the browser does with a dialer run's tick reply (2026-12-08). Pure, tested in
// scripts/dialer-tick-outcome.test.ts.
//
// Before, a run ended by itself (nobody left in the list) and a run the server no longer had
// (a deploy restarted the one server, wiping runs held in memory) both looked like a dialler
// still running: agents saw nothing happen and took it for stuck.
import type { DialerRun } from "./engine";

/** Replies in a row with no run before the browser gives up on it. One can be a blip. */
export const MISSING_RUN_TICKS = 3;

export type TickOutcome =
  | { kind: "running"; misses: 0 }
  | { kind: "missing"; misses: number }
  | { kind: "lost" }
  | { kind: "list_done" }
  | { kind: "ended" };

export function tickOutcome(ticked: DialerRun | null | undefined, misses: number): TickOutcome {
  if (!ticked) {
    const n = misses + 1;
    return n >= MISSING_RUN_TICKS ? { kind: "lost" } : { kind: "missing", misses: n };
  }
  if (ticked.running) return { kind: "running", misses: 0 };
  return ticked.endReason === "list_done" ? { kind: "list_done" } : { kind: "ended" };
}

export const LIST_DONE_MESSAGE =
  "Productive Dial finished this round: everyone in this list has been called. Press Productive Dial again to start the next round, or pick another filter or portfolio.";
export const RUN_LOST_MESSAGE =
  "Productive Dial stopped because SamvadX restarted. Press Productive Dial again to carry on — people already called in this round are skipped.";
