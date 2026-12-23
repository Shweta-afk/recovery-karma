import { describe, expect, test } from "bun:test";
import {
  channelHeadroom,
  heldChannels,
  shareError,
  trunkError,
  type CompanyShare,
  type TrunkSettings,
} from "../src/lib/telephony/channel-plan";
import {
  didHealth,
  isAssignable,
  istDayStart,
  normaliseDid,
  parseDidList,
  capLevel,
  pickCallerNumber,
  didPickMessage,
  parseNumbersWithPrefixes,
  portfolioNumberChoices,
  type DidRow,
} from "../src/lib/telephony/did-rules";
import { groupMissedCalls } from "../src/lib/telephony/missed-calls";

const trunk: TrunkSettings = { totalChannels: 60, inboundReserve: 8 };
const co = (
  clientId: string,
  reserved: number,
  max: number,
  activeOutbound: number,
  enabled = true,
): CompanyShare => ({
  clientId,
  reserved,
  max,
  activeOutbound,
  enabled,
});

describe("channel headroom", () => {
  test("an idle platform: a company may use up to its ceiling", () => {
    const companies = [co("a", 10, 20, 0), co("b", 10, 20, 0)];
    expect(channelHeadroom({ trunk, companies, inboundActive: 0, clientId: "a" })).toBe(20);
  });

  test("its guarantee is always there even when others have taken the shared pool", () => {
    // held = 8 inbound + a:max(0,10) + b:max(42,10) = 60 → shared pool empty
    const companies = [co("a", 10, 20, 0), co("b", 10, 50, 42)];
    expect(heldChannels(trunk, companies, 0)).toBe(60);
    expect(channelHeadroom({ trunk, companies, inboundActive: 0, clientId: "a" })).toBe(10);
    expect(channelHeadroom({ trunk, companies, inboundActive: 0, clientId: "b" })).toBe(0);
  });

  test("above its guarantee a company only borrows what is free", () => {
    // held = 8 + a:12 + b:10 = 30 → 30 shared free; a's ceiling leaves 8
    const companies = [co("a", 10, 20, 12), co("b", 10, 20, 3)];
    expect(channelHeadroom({ trunk, companies, inboundActive: 0, clientId: "a" })).toBe(8);
  });

  test("inbound beyond its reserve eats the shared pool, not guarantees", () => {
    const companies = [co("a", 20, 40, 20), co("b", 20, 40, 0)];
    // held = max(15,8)=15 + 20 + 20 = 55 → 5 shared
    expect(channelHeadroom({ trunk, companies, inboundActive: 15, clientId: "a" })).toBe(5);
    expect(channelHeadroom({ trunk, companies, inboundActive: 15, clientId: "b" })).toBe(25);
  });

  test("a full trunk refuses everyone", () => {
    const companies = [co("a", 0, 60, 52)];
    expect(channelHeadroom({ trunk, companies, inboundActive: 8, clientId: "a" })).toBe(0);
  });

  test("a disabled company's guarantee is not held", () => {
    const companies = [co("a", 0, 52, 0), co("b", 30, 30, 0, false)];
    expect(channelHeadroom({ trunk, companies, inboundActive: 0, clientId: "a" })).toBe(52);
  });

  test("no settings row (simulator) falls back to the trunk", () => {
    expect(channelHeadroom({ trunk, companies: [], inboundActive: 0, clientId: "x" })).toBe(52);
  });
});

describe("share validation", () => {
  test("guarantee above ceiling", () => {
    expect(shareError({ trunk, reserved: 10, max: 5, othersReserved: 0 })).toContain("Guaranteed");
  });
  test("ceiling above the outbound part of the trunk", () => {
    expect(shareError({ trunk, reserved: 0, max: 53, othersReserved: 0 })).toContain("52");
  });
  test("guarantees can't add up past the trunk", () => {
    expect(shareError({ trunk, reserved: 10, max: 20, othersReserved: 45 })).toContain("Only 7");
    expect(shareError({ trunk, reserved: 7, max: 20, othersReserved: 45 })).toBeNull();
  });
  test("trunk can't shrink below what is guaranteed", () => {
    expect(trunkError({ totalChannels: 40, inboundReserve: 8 }, 40)).not.toBeNull();
    expect(trunkError({ totalChannels: 60, inboundReserve: 8 }, 52)).toBeNull();
  });
});

describe("numbers", () => {
  test("normalise: 0/91/+91/spaces collapse to the last 10 digits", () => {
    expect(normaliseDid("07971367665")).toBe("7971367665");
    expect(normaliseDid("+91 79713 67665")).toBe("7971367665");
    expect(normaliseDid("917971367665")).toBe("7971367665");
    expect(normaliseDid("1600123456")).toBe("1600123456");
    expect(normaliseDid("12345")).toBe("");
  });

  test("pasted lists: duplicates dropped, junk reported", () => {
    const r = parseDidList("07971367665\n+91 79713 67665, 7971367666; abc\n123");
    expect(r.numbers).toEqual(["7971367665", "7971367666"]);
    expect(r.bad).toEqual(["abc", "123"]);
  });

  test("cooling numbers become assignable once the date passes", () => {
    const now = new Date("2026-10-26T06:00:00Z");
    expect(isAssignable({ status: "available", cooling_until: null }, now)).toBe(true);
    expect(isAssignable({ status: "cooling", cooling_until: "2026-11-01T00:00:00Z" }, now)).toBe(
      false,
    );
    expect(isAssignable({ status: "cooling", cooling_until: "2026-10-01T00:00:00Z" }, now)).toBe(
      true,
    );
    expect(isAssignable({ status: "assigned", cooling_until: null }, now)).toBe(false);
    expect(isAssignable({ status: "blocked", cooling_until: null }, now)).toBe(false);
  });

  test("the daily cap resets at midnight IST", () => {
    // 2026-10-26 00:30 IST = 2026-10-25 19:00 UTC
    expect(istDayStart(new Date("2026-10-25T19:00:00Z")).toISOString()).toBe(
      "2026-10-25T18:30:00.000Z",
    );
    expect(istDayStart(new Date("2026-10-25T18:00:00Z")).toISOString()).toBe(
      "2026-10-24T18:30:00.000Z",
    );
  });
});

describe("picking the caller number (user, 2026-11-20)", () => {
  const now = new Date("2026-10-26T06:00:00Z");
  type Did = DidRow & { prefix: string | null; manual: boolean };
  const did = (id: string, patch: Partial<Did> = {}): Did => ({
    id,
    number: `90000000${id.padStart(2, "0")}`.slice(-10),
    status: "assigned",
    use: "both",
    client_id: "a",
    portfolio_id: null,
    vendor_queue: null,
    daily_cap: null,
    resting_until: null,
    cooling_until: null,
    prefix: `37${id.padStart(2, "0")}`,
    manual: false,
    ...patch,
  });
  const base = {
    clientId: "a",
    usedToday: new Map<string, number>(),
    defaultDailyCap: 150,
    now,
    requirePrefix: true,
  };
  const queue = (ids: string[], portfolioId: string | null = "p1") => ({
    kind: "queue" as const,
    portfolioId,
    portfolioNumberIds: new Set(ids),
  });

  test("a company without numbers uses the vendor default, for every kind of call", () => {
    const dids = [did("1", { client_id: "b" })];
    for (const kind of [{ kind: "manual" as const }, queue([])])
      expect(pickCallerNumber({ ...base, ...kind, dids })).toEqual({
        ok: true,
        did: null,
        reason: "company_has_no_numbers",
      });
  });

  test("AI calls use only the numbers kept for the AI, and stop at the daily limit (2026-12-23)", () => {
    const ai = did("4", { ai_only: true, daily_cap: 5 });
    const dids = [did("1"), did("2", { manual: true }), ai];
    const r = pickCallerNumber({ ...base, kind: "ai", dids });
    expect(r.ok && r.did?.id).toBe("4");
    expect(pickCallerNumber({ ...base, kind: "ai", dids, usedToday: new Map([["4", 5]]) })).toEqual(
      { ok: false, reason: "all_numbers_at_cap" },
    );
    // None given to the AI: it never borrows an agent's number.
    expect(pickCallerNumber({ ...base, kind: "ai", dids: dids.slice(0, 2) })).toEqual({
      ok: false,
      reason: "no_ai_numbers",
    });
    // Another company's AI number is not ours.
    expect(
      pickCallerNumber({
        ...base,
        kind: "ai",
        dids: [did("1"), did("5", { ai_only: true, client_id: "b" })],
      }),
    ).toEqual({ ok: false, reason: "no_ai_numbers" });
  });

  test("people never call from an AI number, even if asked for or left on a portfolio", () => {
    const dids = [did("1", { ai_only: true }), did("2", { manual: true }), did("3")];
    const manual = pickCallerNumber({ ...base, kind: "manual", dids, requestedId: "1" });
    expect(manual.ok && manual.did?.id).toBe("2");
    const q = pickCallerNumber({ ...base, ...queue(["1", "3"]), dids });
    expect(q.ok && q.did?.id).toBe("3");
    expect(portfolioNumberChoices(dids).map((d) => d.id)).toEqual(["3"]);
  });

  test("Manual Dial uses only the admin's manual numbers", () => {
    const dids = [did("1"), did("2", { manual: true }), did("3", { manual: true })];
    const r = pickCallerNumber({ ...base, kind: "manual", dids });
    expect(r.ok && r.did?.id).toBe("2");
    expect(pickCallerNumber({ ...base, kind: "manual", dids: [did("1")] })).toEqual({
      ok: false,
      reason: "no_manual_numbers",
    });
  });

  test("Manual Dial may ask for one of its numbers, never a portfolio number", () => {
    const dids = [did("1"), did("2", { manual: true }), did("3", { manual: true })];
    const asked = pickCallerNumber({ ...base, kind: "manual", dids, requestedId: "3" });
    expect(asked).toMatchObject({ ok: true, reason: "requested" });
    expect(asked.ok && asked.did?.id).toBe("3");
    const notManual = pickCallerNumber({ ...base, kind: "manual", dids, requestedId: "1" });
    expect(notManual.ok && notManual.did?.id).toBe("2");
  });

  test("queue calls use only the portfolio's chosen numbers, never a manual one", () => {
    const dids = [did("1"), did("2"), did("3", { manual: true })];
    const r = pickCallerNumber({ ...base, ...queue(["2", "3"]), dids });
    expect(r.ok && r.did?.id).toBe("2");
    // A manual number on the list (shouldn't happen — marking it manual removes it) is skipped.
    expect(pickCallerNumber({ ...base, ...queue(["3"]), dids })).toEqual({
      ok: false,
      reason: "no_portfolio_numbers",
    });
  });

  test("a portfolio with nothing chosen can't call; an account with no portfolio can't either", () => {
    const dids = [did("1")];
    expect(pickCallerNumber({ ...base, ...queue([]), dids })).toEqual({
      ok: false,
      reason: "no_portfolio_numbers",
    });
    expect(pickCallerNumber({ ...base, ...queue(["1"], null), dids })).toEqual({
      ok: false,
      reason: "no_portfolio",
    });
  });

  test("always rotates: the least used today, ties to the lowest number", () => {
    const dids = [did("3"), did("1"), did("2")];
    const fresh = pickCallerNumber({ ...base, ...queue(["1", "2", "3"]), dids });
    expect(fresh.ok && fresh.did?.id).toBe("1");
    const usedToday = new Map([
      ["1", 4],
      ["2", 3],
      ["3", 3],
    ]);
    const r = pickCallerNumber({ ...base, ...queue(["1", "2", "3"]), dids, usedToday });
    expect(r.ok && r.did?.id).toBe("2");
  });

  test("walks through every number as calls are placed", () => {
    const dids = [did("1"), did("2"), did("3")];
    const usedToday = new Map<string, number>();
    const seen: string[] = [];
    for (let i = 0; i < 6; i++) {
      const r = pickCallerNumber({ ...base, ...queue(["1", "2", "3"]), dids, usedToday });
      const id = (r.ok && r.did?.id) as string;
      seen.push(id);
      usedToday.set(id, (usedToday.get(id) ?? 0) + 1);
    }
    expect(seen).toEqual(["1", "2", "3", "1", "2", "3"]);
  });

  test("SkyCRM needs a prefix; the simulator doesn't", () => {
    const dids = [did("1", { prefix: null }), did("2")];
    const r = pickCallerNumber({ ...base, ...queue(["1", "2"]), dids });
    expect(r.ok && r.did?.id).toBe("2");
    expect(pickCallerNumber({ ...base, ...queue(["1"]), dids })).toEqual({
      ok: false,
      reason: "no_prefix",
    });
    const sim = pickCallerNumber({ ...base, ...queue(["1"]), dids, requirePrefix: false });
    expect(sim.ok && sim.did?.id).toBe("1");
  });

  test("never another company's number, never an inbound-only one", () => {
    const dids = [did("1", { client_id: "b" }), did("2", { use: "inbound" }), did("3")];
    const r = pickCallerNumber({ ...base, ...queue(["1", "2", "3"]), dids });
    expect(r.ok && r.did?.id).toBe("3");
  });

  test("cap is a warning: rotation prefers numbers under it, then keeps calling (2026-11-21)", () => {
    const dids = [did("1", { daily_cap: 5 }), did("2", { resting_until: "2026-10-27T00:00:00Z" })];
    const usedToday = new Map([["1", 5]]);
    // Every number over its cap → still calls, on the least-used one.
    const over = pickCallerNumber({ ...base, ...queue(["1"]), dids, usedToday });
    expect(over.ok && over.did?.id).toBe("1");
    // Resting still blocks.
    expect(pickCallerNumber({ ...base, ...queue(["2"]), dids })).toEqual({
      ok: false,
      reason: "all_numbers_resting",
    });
    // A number under its cap is preferred over one at it.
    const r = pickCallerNumber({
      ...base,
      ...queue(["1", "2", "3"]),
      dids: [...dids, did("3")],
      usedToday,
    });
    expect(r.ok && r.did?.id).toBe("3");
  });

  test("Manual Dial: a number the agent picks is used even at its cap", () => {
    const dids = [did("1", { manual: true, daily_cap: 5 }), did("2", { manual: true })];
    const r = pickCallerNumber({
      ...base,
      kind: "manual",
      dids,
      requestedId: "1",
      usedToday: new Map([["1", 9]]),
    });
    expect(r).toMatchObject({ ok: true, reason: "requested" });
    expect(r.ok && r.did?.id).toBe("1");
  });

  test("dot colours: green < 120, yellow 120–149, red ≥ 150", () => {
    expect(capLevel(0, 150)).toBe("green");
    expect(capLevel(119, 150)).toBe("green");
    expect(capLevel(120, 150)).toBe("yellow");
    expect(capLevel(149, 150)).toBe("yellow");
    expect(capLevel(150, 150)).toBe("red");
    expect(capLevel(200, 150)).toBe("red");
  });

  test("every refusal has a message for the agent", () => {
    for (const reason of [
      "no_manual_numbers",
      "no_portfolio",
      "no_portfolio_numbers",
      "no_prefix",
      "all_numbers_at_cap",
      "all_numbers_resting",
    ] as const)
      expect(didPickMessage(reason).length).toBeGreaterThan(20);
  });

  test("portfolios may choose the company's numbers except Manual Dial ones", () => {
    const dids = [did("1"), did("2", { manual: true }), did("3", { use: "inbound" })];
    expect(portfolioNumberChoices(dids).map((d) => d.id)).toEqual(["1"]);
  });
});

describe("pasting numbers with their prefixes", () => {
  test("SkyCRM's email: DID and prefix on alternating lines, with headings", () => {
    const text = "DID\nPrefix\n00917969263701\n3701\n00917969263703\n3703\n";
    expect(parseNumbersWithPrefixes(text)).toEqual({
      rows: [
        { number: "7969263701", prefix: "3701" },
        { number: "7969263703", prefix: "3703" },
      ],
      bad: [],
    });
  });

  test("two columns, tabs or spaces; a number without a prefix is kept without one", () => {
    const r = parseNumbersWithPrefixes("00917969263701\t3701\n07969263705 3705\n+917969263706");
    expect(r.rows).toEqual([
      { number: "7969263701", prefix: "3701" },
      { number: "7969263705", prefix: "3705" },
      { number: "7969263706", prefix: null },
    ]);
  });

  test("anything else is reported, not guessed", () => {
    const r = parseNumbersWithPrefixes("3701 00917969263701 abc 12");
    expect(r.rows).toEqual([{ number: "7969263701", prefix: null }]);
    expect(r.bad).toEqual(["3701", "abc", "12"]);
  });
});

describe("number health", () => {
  test("too few calls to judge", () => {
    expect(didHealth({ calls7d: 10, answered7d: 0, companyRate: 0.3 })).toBe("too_few_calls");
  });
  test("well below the company's pick-up rate → rest it", () => {
    expect(didHealth({ calls7d: 100, answered7d: 10, companyRate: 0.3 })).toBe("rest");
    expect(didHealth({ calls7d: 100, answered7d: 20, companyRate: 0.3 })).toBe("watch");
    expect(didHealth({ calls7d: 100, answered7d: 30, companyRate: 0.3 })).toBe("ok");
  });
});

describe("missed calls", () => {
  const m = (id: string, phone: string, at: string) => ({
    id,
    phone,
    startedAt: at,
    debtorId: null,
    didNumber: "7971367665",
  });

  test("one entry per caller, counting repeats", () => {
    const r = groupMissedCalls(
      [
        m("1", "+919800000001", "2026-10-26T05:00:00Z"),
        m("2", "09800000001", "2026-10-26T06:00:00Z"),
        m("3", "9800000002", "2026-10-26T05:30:00Z"),
      ],
      [],
    );
    expect(r.map((g) => [g.phone, g.count])).toEqual([
      ["+919800000001", 2],
      ["9800000002", 1],
    ]);
    expect(r[0].lastAt).toBe("2026-10-26T06:00:00Z");
  });

  test("called back → gone; called again after that → back", () => {
    const missed = [m("1", "9800000001", "2026-10-26T05:00:00Z")];
    expect(
      groupMissedCalls(missed, [{ phone: "+919800000001", startedAt: "2026-10-26T05:10:00Z" }]),
    ).toEqual([]);
    expect(
      groupMissedCalls(missed, [{ phone: "9800000001", startedAt: "2026-10-26T04:00:00Z" }]),
    ).toHaveLength(1);
    const again = [...missed, m("2", "9800000001", "2026-10-26T07:00:00Z")];
    expect(
      groupMissedCalls(again, [{ phone: "9800000001", startedAt: "2026-10-26T05:10:00Z" }]),
    ).toHaveLength(1);
  });

  test("a call back nobody picked up keeps the caller on the list", () => {
    const missed = [m("1", "9800000001", "2026-10-26T05:00:00Z")];
    expect(
      groupMissedCalls(missed, [
        { phone: "9800000001", startedAt: "2026-10-26T05:10:00Z", answered: false },
      ]),
    ).toHaveLength(1);
    expect(
      groupMissedCalls(missed, [
        { phone: "9800000001", startedAt: "2026-10-26T05:10:00Z", answered: true },
      ]),
    ).toEqual([]);
  });
});

describe("DID Used in reports", () => {
  test("written as the company's export writes it: 0 + 10 digits", async () => {
    const { formatDidUsed } = await import("../src/lib/telephony/did-rules");
    expect(formatDidUsed("7969263743")).toBe("07969263743");
    expect(formatDidUsed("+917969263743")).toBe("07969263743");
    expect(formatDidUsed("07969263743")).toBe("07969263743");
    expect(formatDidUsed(null)).toBe("");
    expect(formatDidUsed("")).toBe("");
  });
});
