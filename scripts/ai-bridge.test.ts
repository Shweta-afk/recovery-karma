import { afterEach, describe, expect, test } from "bun:test";
import {
  bridgeBusy,
  callsOnTheWay,
  freeLines,
  heldAtRestart,
  lineFor,
  matchAiCall,
  parseBridgeEvent,
  readBridgeConfig,
  testCallOn,
  type BridgeCallRow,
} from "../src/lib/ai-agent/bridge-rules";
import { handleAiBridge, handleAiHeard } from "../src/lib/ai-agent/bridge";
import { isRecordedGreeting } from "../src/lib/ai-agent/transcript";

const now = Date.parse("2026-12-15T10:00:00Z");
const ago = (s: number) => new Date(now - s * 1000).toISOString();
const row = (p: Partial<BridgeCallRow> = {}): BridgeCallRow => ({
  id: "a",
  phone: "9876543210",
  status: "placed",
  created_at: ago(5),
  bridge_id: null,
  bridge_started_at: null,
  bridge_ended_at: null,
  ...p,
});
const secret = "s".repeat(32);

describe("the lists wait for a superadmin's test or demo call", () => {
  const on = (
    p: Partial<BridgeCallRow> & { debtor_id?: string | null; dial_mode?: string | null },
  ) => testCallOn([{ ...row(), debtor_id: null, dial_mode: "demo", ...p }], now);
  test("while it is on its way or talking", () => {
    expect(on({})).toBe(true);
    expect(on({ dial_mode: null })).toBe(true);
    expect(on({ bridge_id: "1.2", bridge_started_at: ago(90) })).toBe(true);
  });
  test("not once it is over, lost or refused, nor for borrowers' calls", () => {
    expect(on({ bridge_id: "1.2", bridge_started_at: ago(90), bridge_ended_at: ago(5) })).toBe(
      false,
    );
    expect(on({ created_at: ago(200) })).toBe(false);
    expect(on({ status: "error" })).toBe(false);
    expect(on({ debtor_id: "d" })).toBe(false);
    expect(on({ dial_mode: "productive" })).toBe(false);
  });
});

describe("which AI call may be dialled", () => {
  test("the one SamvadX just started to that number", () => {
    expect(matchAiCall([row()], "9876543210", now)?.id).toBe("a");
    // The service can ring us before our own "placed" update lands.
    expect(matchAiCall([row({ status: "requested" })], "9876543210", now)?.id).toBe("a");
  });
  test("never another number, an old, a finished or an already dialled call", () => {
    expect(matchAiCall([row()], "9123456780", now)).toBeNull();
    expect(matchAiCall([row({ created_at: ago(200) })], "9876543210", now)).toBeNull();
    expect(matchAiCall([row({ status: "connected" })], "9876543210", now)).toBeNull();
    expect(matchAiCall([row({ status: "error" })], "9876543210", now)).toBeNull();
    expect(matchAiCall([row({ bridge_id: "1.1" })], "9876543210", now)).toBeNull();
  });
});

const L1 = { extension: "8612", queue: "3106" };
const L2 = { extension: "8625", queue: "3108" };
const cfg = { secret, lines: [L1, L2] };

describe("one AI call per line at a time", () => {
  const busy = (rows: BridgeCallRow[], line = L1) => bridgeBusy(rows, now, line, L1);
  test("busy during a call and for a minute after it", () => {
    expect(busy([row()])).toBe(false);
    expect(busy([row({ bridge_started_at: ago(100) })])).toBe(true);
    const ended = (s: number) => row({ bridge_started_at: ago(300), bridge_ended_at: ago(s) });
    expect(busy([ended(20)])).toBe(true);
    expect(busy([ended(61)])).toBe(false);
  });
  test("a call whose end was never reported stops blocking after ten minutes", () => {
    expect(busy([row({ bridge_started_at: ago(601) })])).toBe(false);
  });
  test("a call keeps only its own line busy; old calls were on the first line", () => {
    const on2 = row({ bridge_started_at: ago(30), bridge_line: "8625" });
    expect(busy([on2], L1)).toBe(false);
    expect(busy([on2], L2)).toBe(true);
    const old = row({ bridge_started_at: ago(30) });
    expect(busy([old], L1)).toBe(true);
    expect(busy([old], L2)).toBe(false);
  });
  test("free lines: less those busy and the calls still on their way to the bridge", () => {
    expect(freeLines([], now, cfg)).toBe(2);
    expect(
      freeLines(
        [row({ bridge_id: "1.1", bridge_started_at: ago(30), bridge_line: "8625" })],
        now,
        cfg,
      ),
    ).toBe(1);
    expect(callsOnTheWay([row(), row({ created_at: ago(200) })], now)).toBe(1);
    expect(freeLines([row()], now, cfg)).toBe(1);
    expect(freeLines([row(), row({ id: "b" }), row({ id: "c" })], now, cfg)).toBe(0);
  });
  test("the AI's call held for a ringing borrower is a 'waiting' event", () => {
    const e = parseBridgeEvent(
      new URLSearchParams("event=waiting&number=9876543210&bridge_id=17.4&joined=0&line=8612"),
    );
    expect(e).toMatchObject({ event: "waiting", number: "9876543210" });
  });
  test("a Productive Dial pick-up names the borrower and the line", () => {
    const e = parseBridgeEvent(
      new URLSearchParams("event=answered&number=9876543210&bridge_id=17.3&joined=0&line=8612"),
    );
    expect(e).toMatchObject({ event: "answered", number: "9876543210", line: "8612" });
  });
  test("a restart ends the calls the bridge held, not one begun just now", () => {
    const held = row({ id: "h", bridge_id: "1.1", bridge_started_at: ago(40) });
    const fresh = row({ id: "f", bridge_id: "2.0", bridge_started_at: ago(2) });
    const over = row({
      id: "o",
      bridge_id: "1.0",
      bridge_started_at: ago(300),
      bridge_ended_at: ago(200),
    });
    expect(heldAtRestart([held, fresh, over, row()], now).map((r) => r.id)).toEqual(["h"]);
    expect(parseBridgeEvent(new URLSearchParams("event=restarted"))?.event).toBe("restarted");
  });
  test("the line a request names", () => {
    expect(lineFor(cfg, "8625")).toEqual(L2);
    expect(lineFor(cfg, null)).toEqual(L1);
    expect(lineFor(cfg, "8601")).toBeNull();
  });
});

test("only well-formed requests and full settings are accepted", () => {
  const q = (s: string) => parseBridgeEvent(new URLSearchParams(s));
  expect(q("event=dial&number=9876543210&bridge_id=17.5")?.number).toBe("9876543210");
  expect(q("event=other&number=9876543210&bridge_id=17.5")).toBeNull();
  expect(q("event=dial&number=1234567890&bridge_id=17.5")).toBeNull();
  expect(q("event=dial&number=9876543210&bridge_id=a;b")).toBeNull();
  const env = { AI_BRIDGE_SECRET: secret, AI_BRIDGE_EXTENSION: "8612", AI_BRIDGE_QUEUE: "3106" };
  expect(q("event=dial&number=9876543210&bridge_id=17.5&line=8625")?.line).toBe("8625");
  expect(q("event=dial&number=9876543210&bridge_id=17.5")?.line).toBeNull();
  expect(q("event=dial&number=9876543210&bridge_id=17.5&line=86x")).toBeNull();
  expect(readBridgeConfig(env)?.lines).toEqual([L1]);
  expect(readBridgeConfig({ ...env, AI_BRIDGE_SECRET: "short" })).toBeNull();
  expect(readBridgeConfig({ ...env, AI_BRIDGE_QUEUE: "" })).toBeNull();
  const lines = { AI_BRIDGE_SECRET: secret, AI_BRIDGE_LINES: "8612:3106, 8625:3108" };
  expect(readBridgeConfig(lines)?.lines).toEqual([L1, L2]);
  // The list wins over the single line.
  expect(readBridgeConfig({ ...env, ...lines })?.lines).toHaveLength(2);
  // A shared extension or queue, or a malformed pair, is not set up.
  expect(readBridgeConfig({ ...lines, AI_BRIDGE_LINES: "8612:3106,8612:3108" })).toBeNull();
  expect(readBridgeConfig({ ...lines, AI_BRIDGE_LINES: "8612:3106,8625:3106" })).toBeNull();
  expect(readBridgeConfig({ ...lines, AI_BRIDGE_LINES: "8612:3106,8625" })).toBeNull();
});

describe("the endpoint", () => {
  const keys = ["AI_BRIDGE_SECRET", "AI_BRIDGE_EXTENSION", "AI_BRIDGE_QUEUE"] as const;
  const before = keys.map((k) => process.env[k]);
  afterEach(() =>
    keys.forEach((k, i) => {
      if (before[i] === undefined) delete process.env[k];
      else process.env[k] = before[i];
    }),
  );
  const send = (auth?: string, body = "event=dial") =>
    handleAiBridge(
      new Request("http://x/api/ai-agent/bridge", {
        method: "POST",
        body,
        headers: auth ? { authorization: auth } : {},
      }),
    );
  test("closed until set up, then only with the secret", async () => {
    keys.forEach((k) => delete process.env[k]);
    expect((await send()).status).toBe(503);
    process.env.AI_BRIDGE_SECRET = secret;
    process.env.AI_BRIDGE_EXTENSION = "8612";
    process.env.AI_BRIDGE_QUEUE = "3106";
    expect((await send()).status).toBe(401);
    expect((await send("Bearer wrong")).status).toBe(401);
    expect((await send(`Bearer ${secret}`)).status).toBe(400);
  });
});

describe("listening before the AI joins", () => {
  test("only a recorded message is one", () => {
    // What the AI heard on real voicemails, 18-23 Dec 2026.
    for (const t of [
      "The person you are trying to reach is not available.",
      "trying to reach is not available. At the tone",
      "is not available. At the tone, please record your",
      "Please record your message. When you have finished recording",
      "Please leave a message at the tone.",
      "is not available at the top.",
      "The number you have dialed is currently switched off",
      "Your call has been forwarded to an automated voice messaging system",
    ])
      expect([t, isRecordedGreeting(t)]).toEqual([t, true]);
    for (const t of [
      "",
      "Hello, yes, who is speaking please, tell me",
      "हेलो हाँ जी कौन बोल रहा है",
      "Hello, who are you trying to reach?",
      "He is not available right now, call later",
      "Sir is not available, I am his wife",
      // Call screening: the AI gives its name and gets through.
      "Hi, if you record your name and reason for calling, I'll see if this person is available",
      "Please stay on the line",
    ])
      expect([t, isRecordedGreeting(t)]).toEqual([t, false]);
  });

  test("the gateway's address is closed without the secret", async () => {
    const before = { ...process.env };
    Object.assign(process.env, {
      AI_BRIDGE_SECRET: secret,
      AI_BRIDGE_EXTENSION: "8612",
      AI_BRIDGE_QUEUE: "3106",
    });
    const send = (auth: string, q: string) =>
      handleAiHeard(
        new Request(`http://x/api/ai-agent/heard?${q}`, {
          method: "POST",
          body: new Uint8Array(10),
          headers: { authorization: auth },
        }),
      ).then((r) => r.status);
    try {
      expect(await send("Bearer wrong", "")).toBe(401);
      expect(await send(`Bearer ${secret}`, "number=1&bridge_id=x")).toBe(400);
    } finally {
      process.env = before;
    }
  });
});
