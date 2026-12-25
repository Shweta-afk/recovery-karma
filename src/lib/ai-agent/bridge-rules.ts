// Pure rules for the AI call bridge (infra/ai-bridge, 2026-12-15). The bridge holds the AI
// service's call and asks SamvadX to dial the borrower on our own line; these decide whether it
// may. I/O is in bridge.server.ts. Tested in scripts/ai-bridge.test.ts.

/** One AI line: a spare calling extension the AI answers on (belongs to no person) and its own
 *  calling queue (belongs to no team). A borrower answered in the queue rings only that extension. */
export interface BridgeLine {
  extension: string;
  queue: string;
}

export interface BridgeConfig {
  secret: string;
  /** Several AI calls run at once, one per line (user, 2026-12-22: four lines). */
  lines: BridgeLine[];
}

/** AI_BRIDGE_LINES="8612:3106,8625:3108" — else the single AI_BRIDGE_EXTENSION + AI_BRIDGE_QUEUE. */
export function readBridgeConfig(env: Record<string, string | undefined>): BridgeConfig | null {
  const secret = env.AI_BRIDGE_SECRET?.trim() ?? "";
  // A short secret would be guessable on a public address: treat it as not set up.
  if (secret.length < 32) return null;
  const listed = env.AI_BRIDGE_LINES?.trim();
  const pairs = listed
    ? listed.split(",").map((p) => p.trim().split(":"))
    : [[env.AI_BRIDGE_EXTENSION?.trim() ?? "", env.AI_BRIDGE_QUEUE?.trim() ?? ""]];
  const lines: BridgeLine[] = [];
  for (const [extension = "", queue = "", ...rest] of pairs) {
    if (rest.length || !/^\d{3,6}$/.test(extension) || !/^\d{3,6}$/.test(queue)) return null;
    lines.push({ extension, queue });
  }
  // Two lines sharing an extension or a queue would hand one borrower to the wrong AI call.
  const ext = new Set(lines.map((l) => l.extension));
  const q = new Set(lines.map((l) => l.queue));
  if (!lines.length || ext.size !== lines.length || q.size !== lines.length) return null;
  return { secret, lines };
}

/** The line a bridge request names; an old bridge names none and has only the first line. */
export function lineFor(cfg: BridgeConfig, extension: string | null): BridgeLine | null {
  if (!extension) return cfg.lines[0] ?? null;
  return cfg.lines.find((l) => l.extension === extension) ?? null;
}

export type BridgeEvent = {
  /** "restarted": the bridge has just started, so every call it held is over (2026-12-22). */
  event: "dial" | "waiting" | "answered" | "ended" | "restarted";
  number: string;
  bridgeId: string;
  /** "ended" only: the borrower and the AI were actually connected. */
  joined: boolean;
  /** The extension of the line the bridge put this call on; null from a one-line bridge. */
  line: string | null;
};

export function parseBridgeEvent(form: URLSearchParams): BridgeEvent | null {
  const event = form.get("event");
  if (event === "restarted") return { event, number: "", bridgeId: "", joined: false, line: null };
  const number = form.get("number") ?? "";
  const bridgeId = form.get("bridge_id") ?? "";
  if (event !== "dial" && event !== "ended" && event !== "answered" && event !== "waiting")
    return null;
  if (!/^[6-9]\d{9}$/.test(number) || !/^[0-9.]{1,40}$/.test(bridgeId)) return null;
  const line = form.get("line") || null;
  if (line !== null && !/^\d{3,6}$/.test(line)) return null;
  return { event, number, bridgeId, joined: form.get("joined") === "1", line };
}

export interface BridgeCallRow {
  id: string;
  phone: string;
  status: string;
  created_at: string;
  bridge_id: string | null;
  bridge_started_at: string | null;
  bridge_ended_at: string | null;
  /** The extension of the line it went out on; null on calls from before there were lines. */
  bridge_line?: string | null;
}

/** The AI service must ring the bridge within this long of SamvadX asking for the call. */
export const BRIDGE_MATCH_SECONDS = 180;
/** Longer than the bridge's own call limit: past this, a missing "ended" no longer blocks. */
export const BRIDGE_STALE_SECONDS = 600;
/** Gap after a call, so the last borrower can't pick up late into the next one's call. */
export const BRIDGE_GAP_SECONDS = 60;

const age = (iso: string, now: number) => (now - Date.parse(iso)) / 1000;

const lineBusy = (r: BridgeCallRow, now: number) =>
  !!r.bridge_started_at &&
  (r.bridge_ended_at
    ? age(r.bridge_ended_at, now) < BRIDGE_GAP_SECONDS
    : age(r.bridge_started_at, now) < BRIDGE_STALE_SECONDS);

/** One AI call per line at a time, with a gap after each. A call from before there were lines was
 *  on the first line. */
export function bridgeBusy(
  rows: BridgeCallRow[],
  now: number,
  line: BridgeLine,
  first: BridgeLine,
): boolean {
  return rows.some(
    (r) => (r.bridge_line ?? first.extension) === line.extension && lineBusy(r, now),
  );
}

/** Calls the AI service was asked for and hasn't brought to the bridge yet: each will need a line. */
export function callsOnTheWay(rows: BridgeCallRow[], now: number): number {
  return rows.filter(
    (r) =>
      !r.bridge_id &&
      (r.status === "requested" || r.status === "placed") &&
      age(r.created_at, now) < BRIDGE_MATCH_SECONDS,
  ).length;
}

/** A superadmin's test or demo call is on its way or talking. The companies' lists wait for it: all
 *  share one queue, so a borrower picking up meanwhile could be given to the demo's line. */
export function testCallOn(
  rows: (BridgeCallRow & { debtor_id: string | null; dial_mode?: string | null })[],
  now: number,
): boolean {
  const own = rows.filter((r) => !r.debtor_id && r.dial_mode !== "productive");
  return (
    callsOnTheWay(own, now) > 0 ||
    own.some(
      (r) =>
        !!r.bridge_started_at &&
        !r.bridge_ended_at &&
        age(r.bridge_started_at, now) < BRIDGE_STALE_SECONDS,
    )
  );
}

/** Lines free for another AI call now: not busy, less the calls already on their way. */
export function freeLines(rows: BridgeCallRow[], now: number, cfg: BridgeConfig): number {
  const first = cfg.lines[0];
  const free = cfg.lines.filter((l) => !bridgeBusy(rows, now, l, first)).length;
  return Math.max(0, free - callsOnTheWay(rows, now));
}

/** A call the bridge still held when it restarted: begun before the restart, never ended. Calls
 *  begun in the last few seconds may already be on the restarted bridge and are left alone. */
export const RESTART_GRACE_SECONDS = 5;
export function heldAtRestart(rows: BridgeCallRow[], now: number): BridgeCallRow[] {
  return rows.filter(
    (r) =>
      !!r.bridge_started_at &&
      !r.bridge_ended_at &&
      age(r.bridge_started_at, now) > RESTART_GRACE_SECONDS,
  );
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
