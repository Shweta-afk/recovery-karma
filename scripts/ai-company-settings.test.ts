import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  agentsFree,
  aiHoldReason,
  hoursProblem,
  type AiSettings,
} from "../src/lib/ai-agent/settings";

const s: AiSettings = {
  clientId: "c1",
  on: true,
  maxCalls: 2,
  monthlyMinutes: 100,
  paused: false,
  windowStart: "10:00",
  windowEnd: "18:00",
  offerSettlement: true,
};
const now = { time: "12:00", minutesUsed: 0, callingPaused: false, callingSetUp: true };

describe("AI calling per company", () => {
  test("calls only when switched on, not paused, in hours and with minutes left", () => {
    expect(aiHoldReason(s, now)).toBeNull();
    expect(aiHoldReason(null, now)).toContain("off");
    expect(aiHoldReason({ ...s, on: false }, now)).toContain("off");
    expect(aiHoldReason({ ...s, paused: true }, now)).toContain("paused");
    expect(aiHoldReason(s, { ...now, callingPaused: true })).toContain("paused");
    expect(aiHoldReason(s, { ...now, callingSetUp: false })).toContain("not set up");
    expect(aiHoldReason(s, { ...now, time: "09:59" })).toContain("10:00");
    expect(aiHoldReason(s, { ...now, time: "18:00" })).toContain("18:00");
    expect(aiHoldReason(s, { ...now, minutesUsed: 100 })).toContain("minutes");
    expect(aiHoldReason({ ...s, monthlyMinutes: null }, { ...now, minutesUsed: 9e9 })).toBeNull();
  });
  test("assigned AI agents never add up to more than there are", () => {
    const all = [
      { ...s, clientId: "a", maxCalls: 4 },
      { ...s, clientId: "b", maxCalls: 2 },
      { ...s, clientId: "off", maxCalls: 5, on: false },
    ];
    expect(agentsFree(7, all)).toBe(1);
    expect(agentsFree(7, all, "a")).toBe(5); // a may keep its 4 or take the free one
    expect(agentsFree(5, all)).toBe(0);
  });
  test("hours stay inside 8 am-8 pm", () => {
    expect(hoursProblem("08:00", "20:00")).toBeNull();
    expect(hoursProblem("07:59", "20:00")).not.toBeNull();
    expect(hoursProblem("08:00", "20:01")).not.toBeNull();
    expect(hoursProblem("12:00", "12:00")).not.toBeNull();
    expect(hoursProblem("", "12:00")).not.toBeNull();
  });
  test("no company is written into the code any more", () => {
    const files = (d: string): string[] =>
      readdirSync(d).flatMap((f) => {
        const p = join(d, f);
        return statSync(p).isDirectory() ? files(p) : [p];
      });
    for (const f of files("src/lib/ai-agent"))
      expect(readFileSync(f, "utf8")).not.toMatch(/AI_PILOT_COMPANY_IDS|0a3aedc6/);
  });
});
