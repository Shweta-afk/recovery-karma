import { afterEach, describe, expect, test } from "bun:test";
import {
  bridgeBusy,
  matchAiCall,
  parseBridgeEvent,
  readBridgeConfig,
  type BridgeCallRow,
} from "../src/lib/ai-agent/bridge-rules";
import { handleAiBridge } from "../src/lib/ai-agent/bridge";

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

describe("one AI call at a time", () => {
  test("busy during a call and for a minute after it", () => {
    expect(bridgeBusy([row()], now)).toBe(false);
    expect(bridgeBusy([row({ bridge_started_at: ago(100) })], now)).toBe(true);
    const ended = (s: number) => row({ bridge_started_at: ago(300), bridge_ended_at: ago(s) });
    expect(bridgeBusy([ended(20)], now)).toBe(true);
    expect(bridgeBusy([ended(61)], now)).toBe(false);
  });
  test("a call whose end was never reported stops blocking after ten minutes", () => {
    expect(bridgeBusy([row({ bridge_started_at: ago(601) })], now)).toBe(false);
  });
});

test("only well-formed requests and full settings are accepted", () => {
  const q = (s: string) => parseBridgeEvent(new URLSearchParams(s));
  expect(q("event=dial&number=9876543210&bridge_id=17.5")?.number).toBe("9876543210");
  expect(q("event=other&number=9876543210&bridge_id=17.5")).toBeNull();
  expect(q("event=dial&number=1234567890&bridge_id=17.5")).toBeNull();
  expect(q("event=dial&number=9876543210&bridge_id=a;b")).toBeNull();
  const env = { AI_BRIDGE_SECRET: secret, AI_BRIDGE_EXTENSION: "8612", AI_BRIDGE_QUEUE: "3106" };
  expect(readBridgeConfig(env)?.queue).toBe("3106");
  expect(readBridgeConfig({ ...env, AI_BRIDGE_SECRET: "short" })).toBeNull();
  expect(readBridgeConfig({ ...env, AI_BRIDGE_QUEUE: "" })).toBeNull();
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
