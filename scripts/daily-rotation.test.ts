// Daily fresh number (user, 2026-12-08): each company's own set of rotation numbers; one a day is
// its Manual Dial fresh number, the rest make no outgoing calls. Rules in telephony/did-rules.ts.
import { describe, expect, test } from "bun:test";
import {
  istDayKeyOf,
  isFreshToday,
  pickCallerNumber,
  pickRotationNumber,
  portfolioNumberChoices,
  type DidHealth,
  type DidRow,
} from "../src/lib/telephony/did-rules";

const CO = "co-1";
// 10:00 IST on 8 Dec 2026.
const NOW = new Date("2026-12-08T04:30:00Z");

let seq = 0;
function did(over: Partial<DidRow & { prefix: string | null; manual: boolean }> = {}) {
  seq++;
  return {
    id: `d${seq}`,
    number: `79692637${String(seq).padStart(2, "0")}`,
    status: "assigned" as const,
    use: "both" as const,
    client_id: CO,
    portfolio_id: null,
    vendor_queue: null,
    daily_cap: null,
    resting_until: null,
    cooling_until: null,
    prefix: `37${String(seq).padStart(2, "0")}`,
    manual: false,
    rotation: false,
    rotation_active_on: null,
    ...over,
  };
}

const noHealth = new Map<string, DidHealth>();
const pick = (dids: DidRow[], health = noHealth, now = NOW) =>
  pickRotationNumber({ dids, clientId: CO, health, requirePrefix: true, now });

describe("istDayKeyOf", () => {
  test("is the IST day, not the UTC day", () => {
    // 00:30 IST on 9 Dec is still 8 Dec in UTC.
    expect(istDayKeyOf(new Date("2026-12-08T19:00:00Z"))).toBe("2026-12-09");
    expect(istDayKeyOf(new Date("2026-12-08T18:29:00Z"))).toBe("2026-12-08");
  });
});

describe("pickRotationNumber", () => {
  test("no rotation numbers → nothing to pick", () => {
    expect(pick([did(), did({ manual: true })]).reason).toBe("no_rotation_numbers");
  });

  test("never-used numbers go first, then the one rested longest", () => {
    const a = did({ rotation: true, rotation_active_on: "2026-12-05" });
    const b = did({ rotation: true, rotation_active_on: "2026-12-01" });
    const c = did({ rotation: true, rotation_active_on: null });
    expect(pick([a, b, c]).did?.id).toBe(c.id);
    expect(pick([a, b]).did?.id).toBe(b.id);
  });

  test("keeps today's number once picked", () => {
    const a = did({ rotation: true, rotation_active_on: "2026-12-08" });
    const b = did({ rotation: true, rotation_active_on: null });
    const r = pick([a, b]);
    expect(r.reason).toBe("already_today");
    expect(r.did?.id).toBe(a.id);
  });

  test("today's number rested by hand → another one, never the rested one again", () => {
    const a = did({
      rotation: true,
      rotation_active_on: "2026-12-08",
      resting_until: "2026-12-15T00:00:00Z",
    });
    const b = did({ rotation: true, rotation_active_on: "2026-12-02" });
    expect(pick([a, b]).did?.id).toBe(b.id);
    expect(pick([a]).reason).toBe("none_ready");
  });

  test("skips spam-flagged, rested, prefix-less and other companies' numbers", () => {
    const flagged = did({ rotation: true });
    const rested = did({ rotation: true, resting_until: "2026-12-20T00:00:00Z" });
    const noPrefix = did({ rotation: true, prefix: null });
    const other = did({ rotation: true, client_id: "co-2" });
    const ok = did({ rotation: true, rotation_active_on: "2026-12-07" });
    const health = new Map<string, DidHealth>([[flagged.id, "rest"]]);
    expect(pick([flagged, rested, noPrefix, other, ok], health).did?.id).toBe(ok.id);
    expect(pick([flagged, rested, noPrefix, other], health).reason).toBe("none_ready");
  });

  test("ten numbers take turns: each used once in ten days", () => {
    const set = Array.from({ length: 10 }, () => did({ rotation: true }));
    const used: string[] = [];
    for (let day = 0; day < 20; day++) {
      const now = new Date(NOW.getTime() + day * 86_400_000);
      const r = pick(set, noHealth, now);
      expect(r.reason).toBe("picked");
      r.did!.rotation_active_on = istDayKeyOf(now);
      used.push(r.did!.id);
    }
    expect(new Set(used.slice(0, 10)).size).toBe(10);
    expect(used.slice(10)).toEqual(used.slice(0, 10));
  });
});

describe("Manual Dial and portfolios with rotation numbers", () => {
  const usedToday = new Map<string, number>();
  const callArgs = (dids: DidRow[], kind: "manual" | "queue", ids?: Set<string>) => ({
    dids,
    clientId: CO,
    kind,
    portfolioId: kind === "queue" ? "p1" : null,
    portfolioNumberIds: ids,
    requirePrefix: true,
    usedToday,
    defaultDailyCap: 150,
    now: NOW,
  });

  test("the fresh number is used when the agent asks for it, never a resting one", () => {
    const kept = did({ manual: true });
    const fresh = did({ rotation: true, rotation_active_on: "2026-12-08" });
    const idle = did({ rotation: true, rotation_active_on: "2026-12-07" });
    const asked = pickCallerNumber({
      ...callArgs([kept, idle, fresh], "manual"),
      requestedId: fresh.id,
    });
    expect(asked.ok && asked.did?.id).toBe(fresh.id);
    const askedIdle = pickCallerNumber({
      ...callArgs([kept, idle, fresh], "manual"),
      requestedId: idle.id,
    });
    expect(askedIdle.ok && askedIdle.did?.id).toBe(kept.id);
    expect(isFreshToday(fresh, NOW)).toBe(true);
    expect(isFreshToday(idle, NOW)).toBe(false);
  });

  test("not asked for → never picked, even with the fewest calls today", () => {
    const kept = did({ manual: true });
    const fresh = did({ rotation: true, rotation_active_on: "2026-12-08" });
    usedToday.set(kept.id, 140);
    const r = pickCallerNumber(callArgs([kept, fresh], "manual"));
    expect(r.ok && r.did?.id).toBe(kept.id);
    usedToday.clear();
    const only = pickCallerNumber(callArgs([fresh], "manual"));
    expect(only.ok).toBe(false);
  });

  test("no fresh number today and nothing kept → Manual Dial refused", () => {
    const idle = did({ rotation: true, rotation_active_on: "2026-12-07" });
    const r = pickCallerNumber(callArgs([idle], "manual"));
    expect(r.ok).toBe(false);
  });

  test("rotation numbers are never on a portfolio or used for queue calls", () => {
    const fresh = did({ rotation: true, rotation_active_on: "2026-12-08" });
    const normal = did();
    expect(portfolioNumberChoices([fresh, normal]).map((d) => d.id)).toEqual([normal.id]);
    const r = pickCallerNumber(callArgs([fresh], "queue", new Set([fresh.id])));
    expect(r.ok).toBe(false);
  });
});
