// Public endpoint the voice-agent vendor posts each AI call's result to (pilot, 2026-12-07).
// Mounted in src/server.ts like the telephony webhook. Each call's URL carries its own HMAC
// token (webhookToken in sarvam-rules.ts), so a result can only land on the call it was made for.
// 503 while SARVAM_WEBHOOK_SECRET is unset.

export const AI_AGENT_WEBHOOK_PATH = "/api/ai-agent/webhook";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function handleAiAgentWebhook(request: Request): Promise<Response> {
  if (request.method !== "POST") return json({ error: "POST only" }, 405);
  const secret = process.env.SARVAM_WEBHOOK_SECRET?.trim();
  if (!secret) return json({ error: "Webhook is not configured" }, 503);

  const url = new URL(request.url);
  const callId = url.searchParams.get("call") ?? "";
  const { webhookTokenValid } = await import("./sarvam-rules");
  if (!UUID.test(callId) || !webhookTokenValid(secret, callId, url.searchParams.get("t"))) {
    return json({ error: "Unauthorized" }, 401);
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Body is not valid JSON" }, 400);
  }
  try {
    const { recordAiCallResult } = await import("./sarvam.server");
    const ok = await recordAiCallResult(callId, body);
    return ok ? json({ ok: true }) : json({ ok: true, ignored: "not a call result" });
  } catch (e) {
    console.error(`[ai-call] webhook for ${callId} not saved:`, e);
    return json({ error: "Not saved" }, 500);
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
