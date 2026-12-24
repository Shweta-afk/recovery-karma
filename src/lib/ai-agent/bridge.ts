// The endpoint our own call bridge (infra/ai-bridge, on the gateway server) talks to: "dial" when
// the AI service's call is waiting, "ended" when it is over. Mounted in src/server.ts. 503 until
// AI_BRIDGE_SECRET (32+ characters), AI_BRIDGE_EXTENSION and AI_BRIDGE_QUEUE are set.

export const AI_BRIDGE_PATH = "/api/ai-agent/bridge";
/** The sound of the AI call going on, sent by the same bridge about once a second. */
export const AI_AUDIO_PATH = "/api/ai-agent/audio";
/** The first seconds of a pick-up, before the AI joins: is it a recorded message? (2026-12-24) */
export const AI_HEARD_PATH = "/api/ai-agent/heard";
const MAX_AUDIO = 500_000;

async function fromOurBridge(request: Request, secret: string): Promise<boolean> {
  const { createHash, timingSafeEqual } = await import("node:crypto");
  const digest = (s: string) => createHash("sha256").update(s).digest();
  const given = request.headers.get("authorization") ?? "";
  return timingSafeEqual(digest(given), digest(`Bearer ${secret}`));
}

export async function handleAiAudio(request: Request): Promise<Response> {
  if (request.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  const { readBridgeConfig } = await import("./bridge-rules");
  const cfg = readBridgeConfig(process.env);
  if (!cfg) return json({ ok: false, error: "not set up" }, 503);
  if (!(await fromOurBridge(request, cfg.secret)))
    return json({ ok: false, error: "unauthorized" }, 401);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_AUDIO)
    return json({ ok: false, error: "too large" }, 413);
  const body = Buffer.from(await request.arrayBuffer());
  const { parseAudioPost } = await import("./live-rules");
  const post = parseAudioPost(new URL(request.url).searchParams, body.length);
  if (!post) return json({ ok: false, error: "bad request" }, 400);
  try {
    const { receiveSound } = await import("./live.server");
    const barge = await receiveSound(post, body);
    return json(barge ? { ok: true, barge } : { ok: true });
  } catch (e) {
    console.warn(`[ai-live] ${e instanceof Error ? e.message : String(e)}`);
    return json({ ok: false }, 404);
  }
}

/** Answers {recorded: true} only when the words are a recorded message; the gateway then hangs up
 *  before the AI service is charged. Anything unclear is a person. */
export async function handleAiHeard(request: Request): Promise<Response> {
  if (request.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  const { parseBridgeEvent, readBridgeConfig } = await import("./bridge-rules");
  const cfg = readBridgeConfig(process.env);
  if (!cfg) return json({ ok: false, error: "not set up" }, 503);
  if (!(await fromOurBridge(request, cfg.secret)))
    return json({ ok: false, error: "unauthorized" }, 401);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_AUDIO)
    return json({ ok: false, error: "too large" }, 413);
  const q = new URL(request.url).searchParams;
  const e = parseBridgeEvent(
    new URLSearchParams({
      event: "answered",
      number: q.get("number") ?? "",
      bridge_id: q.get("bridge_id") ?? "",
    }),
  );
  const pcm = Buffer.from(await request.arrayBuffer());
  if (!e || !pcm.length || pcm.length > MAX_AUDIO)
    return json({ ok: false, error: "bad request" }, 400);
  try {
    const { bridgeHeard } = await import("./bridge.server");
    return json({ ok: true, recorded: await bridgeHeard(e, pcm) });
  } catch (err) {
    console.warn(`[ai-bridge] heard: ${err instanceof Error ? err.message : String(err)}`);
    return json({ ok: false, recorded: false }, 500);
  }
}

export async function handleAiBridge(request: Request): Promise<Response> {
  if (request.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  const { parseBridgeEvent, readBridgeConfig } = await import("./bridge-rules");
  const cfg = readBridgeConfig(process.env);
  if (!cfg) return json({ ok: false, error: "not set up" }, 503);

  if (!(await fromOurBridge(request, cfg.secret)))
    return json({ ok: false, error: "unauthorized" }, 401);

  const event = parseBridgeEvent(new URLSearchParams((await request.text()).slice(0, 2000)));
  if (!event) return json({ ok: false, error: "bad request" }, 400);
  try {
    const { bridgeAnswered, bridgeDial, bridgeWaiting, bridgeEnded, bridgeRestarted } =
      await import("./bridge.server");
    if (event.event === "restarted") await bridgeRestarted(cfg);
    else if (event.event === "answered") await bridgeAnswered(cfg, event);
    else if (event.event === "waiting") await bridgeWaiting(event);
    else await (event.event === "dial" ? bridgeDial(cfg, event) : bridgeEnded(cfg, event));
    return json({ ok: true });
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    console.error(`[ai-bridge] ${event.event} ${event.bridgeId}: ${reason}`);
    // "ended" is worth repeating; a refused dial is final.
    return json({ ok: false, error: reason.slice(0, 200) }, event.event === "dial" ? 409 : 500);
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
