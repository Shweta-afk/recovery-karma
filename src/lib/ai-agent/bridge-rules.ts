// Pure rules for the AI call bridge (infra/ai-bridge, 2026-12-15). The bridge holds the AI
// service's call and asks SamvadX to dial the borrower on our own line; these decide whether it
// may. I/O is in bridge.server.ts. Tested in scripts/ai-bridge.test.ts.

export interface BridgeConfig {
  secret: string;
  /** The spare calling extension the AI answers on (belongs to no person). */
  extension: string;
  /** The AI's own calling queue (belongs to no team). */
  queue: string;
}

export function readBridgeConfig(env: Record<string, string | undefined>): BridgeConfig | null {
  const secret = env.AI_BRIDGE_SECRET?.trim() ?? "";
  const extension = env.AI_BRIDGE_EXTENSION?.trim() ?? "";
  const queue = env.AI_BRIDGE_QUEUE?.trim() ?? "";
  // A short secret would be guessable on a public address: treat it as not set up.
  if (secret.length < 32 || !/^\d{3,6}$/.test(extension) || !/^\d{3,6}$/.test(queue)) return null;
  return { secret, extension, queue };
}

export type BridgeEvent = {
  event: "dial" | "ended";
  number: string;
  bridgeId: string;
  /** "ended" only: the borrower and the AI were actually connected. */
  joined: boolean;
};

export function parseBridgeEvent(form: URLSearchParams): BridgeEvent | null {
  const event = form.get("event");
  const number = form.get("number") ?? "";
  const bridgeId = form.get("bridge_id") ?? "";
  if (event !== "dial" && event !== "ended") return null;
  if (!/^[6-9]\d{9}$/.test(number) || !/^[0-9.]{1,40}$/.test(bridgeId)) return null;
  return { event, number, bridgeId, joined: form.get("joined") === "1" };
}

export interface BridgeCallRow {
  id: string;
  phone: string;
  status: string;
  created_at: string;
  bridge_id: string | null;
  bridge_started_at: string | null;
  bridge_ended_at: string | null;
}

/** The AI service must ring the bridge within this long of SamvadX asking for the call. */
export const BRIDGE_MATCH_SECONDS = 180;
/** Longer than the bridge's own call limit: past this, a missing "ended" no longer blocks. */
export const BRIDGE_STALE_SECONDS = 600;
/** Gap after a call, so the last borrower can't pick up late into the next one's call. */
export const BRIDGE_GAP_SECONDS = 60;

const age = (iso: string, now: number) => (now - Date.parse(iso)) / 1000;

/** One AI call at a time, with a gap after each. */
export function bridgeBusy(rows: BridgeCallRow[], now: number): boolean {
  return rows.some((r) => {
    if (!r.bridge_started_at) return false;
    return r.bridge_ended_at
      ? age(r.bridge_ended_at, now) < BRIDGE_GAP_SECONDS
      : age(r.bridge_started_at, now) < BRIDGE_STALE_SECONDS;
  });
}

/** The AI call SamvadX itself started to this number and hasn't dialled yet, newest first. */
export function matchAiCall(
  rows: BridgeCallRow[],
  number: string,
  now: number,
): BridgeCallRow | null {
  return (
    rows
      .filter(
        (r) =>
          r.phone === number &&
          !r.bridge_id &&
          (r.status === "requested" || r.status === "placed") &&
          age(r.created_at, now) < BRIDGE_MATCH_SECONDS,
      )
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0] ?? null
  );
}
