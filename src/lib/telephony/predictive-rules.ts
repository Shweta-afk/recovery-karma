// Pure rules for vendor-side predictive dialling (SkyCRM API v1.2 §24): the borrower is dialled
// FIRST and the vendor connects whoever answers to a free extension logged into a queue. No I/O,
// so scripts/predictive-dial.test.ts covers every branch; telephony/server.ts calls these.
//
// Lifecycle of one batch ("Productive Dial", internally dialerMode "predictive"):
//   1. login_in_queue1(extension, queue) once per agent on the run
//   2. predictive_call(extension, prefix, queue, mobile_no) once per borrower — each still goes
//      through prepareCall (do-not-call, IST window, channel reservation, ledger row)
//   3. logout_queue1(extension, queue) once per agent when the run stops or is evicted
// The agent is unknown until the vendor's Answered event names the extension.

import { isTerminal } from "./call-machine";
import { normalisePhone } from "./guard-rules";
import type { CallRecord } from "./types";

/** A SkyCRM queue number: 3–6 digits (8601, 4003). */
const QUEUE_RE = /^\d{3,6}$/;

/** "8601" → "8601"; blank → null; anything else is refused with the reason. The setting holds ONE
 *  queue: predictive_call takes a single queue, so a list would leave which one ambiguous. */
export function parsePredictiveQueue(
  raw: string | null | undefined,
): { ok: true; queue: string | null } | { ok: false; message: string } {
  const s = (raw ?? "").trim();
  if (!s) return { ok: true, queue: null };
  if (!QUEUE_RE.test(s))
    return {
      ok: false,
      message: "The predictive queue must be one SkyCRM queue number (3–6 digits).",
    };
  return { ok: true, queue: s };
}

/** How a "Productive Dial" run places its calls.
 *  - "vendor": the provider dials borrowers and routes answers to the queue (true predictive).
 *  - "click_to_call": the old way — each line rings an agent first, so at most one line per agent.
 *  Vendor mode needs a provider that offers it and, for a real provider, a queue set on the
 *  company (Superadmin → company → Calling). The simulator gets a stand-in queue so the same flow
 *  runs in development without any setting. */
export function predictiveMode(args: {
  dialerMode: string;
  provider: string;
  providerSupportsPredictive: boolean;
  predictiveQueue: string | null | undefined;
}): { mode: "vendor"; queue: string } | { mode: "click_to_call" } {
  if (args.dialerMode !== "predictive" || !args.providerSupportsPredictive)
    return { mode: "click_to_call" };
  const parsed = parsePredictiveQueue(args.predictiveQueue);
  if (parsed.ok && parsed.queue) return { mode: "vendor", queue: parsed.queue };
  if (args.provider === "sim") return { mode: "vendor", queue: SIM_QUEUE };
  return { mode: "click_to_call" };
}

export const SIM_QUEUE = "9999";

/** How long after another run's last dial on a queue it stays unavailable: SkyCRM keeps ringing a
 *  borrower up to ~60 s, and whoever is in the queue when they pick up gets them. */
export const QUEUE_QUIET_SECONDS = 90;

/**
 * The calling queue a Productive Dial run may use (user, 2026-12-24: "they can't pass on calls
 * between agents"). SkyCRM hands an answered borrower to ANY free extension in the call's queue,
 * so a queue shared by two agents' runs gave Mangesh's borrower to Akash (Abhiyanta, 24 Dec: 5 of
 * 16 answers). A run gets a queue only for ONE agent, and only a queue no other run is in and no
 * other agent dialled on in the last QUEUE_QUIET_SECONDS — the team's queue first, then spares.
 * null = no such queue: the run dials one line at a time, ringing the agent first (never shared).
 */
export function pickRunQueue(args: {
  /** The agent extensions on this run. */
  handles: string[];
  teamQueue: string | null | undefined;
  spareQueues: string[];
  /** Queues other runs (not the ones this run replaces) are logged into. */
  heldByOthers: Set<string>;
  /** Queues another agent dialled on in the last QUEUE_QUIET_SECONDS. */
  recentByOthers: Set<string>;
}): string | null {
  if (args.handles.length !== 1) return null;
  const seen = new Set<string>();
  for (const raw of [args.teamQueue, ...args.spareQueues]) {
    const parsed = parsePredictiveQueue(raw);
    const q = parsed.ok ? parsed.queue : null;
    if (!q || seen.has(q)) continue;
    seen.add(q);
    if (args.heldByOthers.has(q) || args.recentByOthers.has(q)) continue;
    return q;
  }
  return null;
}

/**
 * Which predictive queue a Productive Dial run uses: the queue of the TEAM owning the portfolios
 * being dialled (user, 2026-11-23). SkyCRM gives an answered borrower to any free agent in the
 * call's queue, so a queue shared by two teams mixes their lenders' borrowers. Accounts of two
 * teams in one run are refused (pick one portfolio). No team, or a team with no queue, gives
 * `queue: null` — the caller falls back to one line per agent (agent rung first, never handed on).
 */
export function teamQueueForRun(
  portfolios: { portfolioId: string; teamId: string | null; teamName?: string | null }[],
  teamQueues: Map<string, string | null>,
): { ok: true; teamId: string | null; queue: string | null } | { ok: false; message: string } {
  const teams = new Map<string, string>();
  for (const p of portfolios) if (p.teamId) teams.set(p.teamId, p.teamName ?? "a team");
  if (teams.size > 1) {
    return {
      ok: false,
      message: `These accounts belong to different teams (${[...teams.values()].join(", ")}). Pick one portfolio before starting Productive Dial.`,
    };
  }
  const teamId = [...teams.keys()][0] ?? null;
  const queue = teamId ? (teamQueues.get(teamId) ?? null) : null;
  return { ok: true, teamId, queue };
}

/** Agents on the run who are not on a predictive call right now (their extension isn't on any
 *  connected leg). A leg whose answer named no extension doesn't hold anyone. */
export function freeAgentHandles(handles: string[], legs: CallRecord[]): string[] {
  const busy = new Set(
    legs.filter((l) => !isTerminal(l.state) && l.agentHandle).map((l) => l.agentHandle as string),
  );
  return handles.filter((h) => !busy.has(h));
}

/** Borrower calls that will still need an agent: ringing, or answered and waiting in the queue
 *  for a free extension (answered with no agent named yet). */
export function pendingLegs(legs: CallRecord[]): number {
  return legs.filter(
    (l) =>
      l.state === "queued" ||
      l.state === "dialing" ||
      l.state === "ringing" ||
      (l.vendorRouted && !l.agentHandle && (l.state === "connected" || l.state === "wrapup")),
  ).length;
}

export const DEFAULT_LINES_PER_AGENT = 5;
export const MAX_LINES_PER_AGENT = 10;

/** Borrowers Productive Dial rings at once for each free agent — set per portfolio by its manager
 *  or an admin (PortfolioSettings.linesPerAgent, user 2026-11-20: default 5). Portfolios saved
 *  before the setting existed get the default; anything outside 1–10 is clamped (the value comes
 *  from the browser). */
export function linesPerAgent(settings: { linesPerAgent?: number } | null | undefined): number {
  const n = Math.round(Number(settings?.linesPerAgent ?? DEFAULT_LINES_PER_AGENT));
  if (!Number.isFinite(n)) return DEFAULT_LINES_PER_AGENT;
  return Math.max(1, Math.min(MAX_LINES_PER_AGENT, n));
}

/** Settings for a run whose list spans several portfolios (a manager's whole-team view, user
 *  2026-12-23): the first portfolio's, with the lowest lines per agent and calls per cycle of them
 *  all, so no portfolio is dialled faster than its manager set. */
export function settingsForMixedRun<T extends { linesPerAgent?: number; callsPerCycle: number }>(
  primary: T,
  all: T[],
): T {
  const list = all.length ? all : [primary];
  return {
    ...primary,
    linesPerAgent: Math.min(...list.map(linesPerAgent)),
    callsPerCycle: Math.min(...list.map((s) => s.callsPerCycle)),
  };
}

/**
 * How many new borrowers to dial this tick.
 *   target = free agents × lines per agent − calls still waiting for an agent (pendingLegs)
 * capped by the portfolio's calls-per-cycle (how fast lines open, per tick), the company's free
 * lines and what is left to dial. So with 5 lines per agent and one free agent, five borrowers
 * ring at once; as each one ends, another is dialled.
 */
export function predictiveBatchSize(args: {
  freeAgents: number;
  pending: number;
  linesPerAgent: number;
  callsPerCycle: number;
  lines: number;
  remaining: number;
}): number {
  if (args.freeAgents <= 0) return 0;
  const target = args.freeAgents * args.linesPerAgent - args.pending;
  return Math.max(0, Math.min(target, args.callsPerCycle, args.lines, args.remaining));
}

/** SkyCRM sends NO event for a predictive call the borrower doesn't pick up — no ringing, no
 *  end record; only an answer produces one (confirmed with SkyCRM, user 2026-11-21). So a
 *  predictive call with no callid and no event after this long is recorded as no answer and
 *  closed, freeing the agent's line for the next borrower. Before this, such calls held lines
 *  for up to 2 h (every dial said "lines busy"), then 120 s (agents sat waiting).
 *  Was 45 s until 2026-12-23: SkyCRM rings for up to ~60 s, and a borrower who picked up after
 *  45 s (1% of answers, up to 58 s) reached an agent SamvadX thought was free — the run dialled
 *  the next borrower, whose screen opened while the agent spoke to the late one (Abhiyanta,
 *  ext 8626, 23 Dec 14:59). */
export const SILENT_PREDICTIVE_SECONDS = 65;

/** An answered incoming call newer than this keeps its agent busy for Productive Dial pacing. */
export const INBOUND_BUSY_MINUTES = 20;

/** Agents (extensions) on an answered incoming call: a late predictive pick-up arrives as one. */
export function busyOnInbound(
  rows: { agent_handle: string | null; started_at: string }[],
  handles: string[],
  nowMs: number,
  idle?: { handle: string | null | undefined; phoneIdleSeconds: number | null | undefined },
): string[] {
  const mine = new Set(handles);
  const out = new Set<string>();
  for (const r of rows) {
    if (!r.agent_handle || !mine.has(r.agent_handle)) continue;
    if (nowMs - Date.parse(r.started_at) > INBOUND_BUSY_MINUTES * 60_000) continue;
    // The agent's own phone says it is idle: the call is over, whatever the ledger says.
    if (
      idle?.handle === r.agent_handle &&
      idle.phoneIdleSeconds != null &&
      idle.phoneIdleSeconds >= STUCK_CONNECTED_IDLE_SECONDS
    )
      continue;
    out.add(r.agent_handle);
  }
  return [...out];
}

export interface OpenPredictiveRow {
  id: string;
  request_extension: string | null;
  agent_handle: string | null;
  vendor_callid: string | null;
  vendor_events: string | null;
  started_at: string;
  answered_at?: string | null;
}

/**
 * The company's open predictive ledger rows, read for one batch. Pacing must count calls across
 * EVERY run on these agents, not just this run's legs: on 2026-11-21 one agent pressed Start five
 * times in 24 s, each run paced itself to 5 and ext 8603 had ~25 lines open.
 *   silent  — rows to close (never acknowledged by the vendor, older than SILENT_PREDICTIVE_SECONDS)
 *   waiting — rows requested for these agents still waiting for someone to take them
 *   busy    — these agents already on a predictive call (the answer named them)
 *   queued  — borrowers who picked up and are waiting in the vendor's queue for these agents
 */
export function sortOpenPredictive<T extends OpenPredictiveRow>(
  rows: T[],
  handles: string[],
  nowMs: number,
): { silent: T[]; waiting: number; busy: string[]; queued: T[] } {
  const mine = new Set(handles);
  const silent: T[] = [];
  const queued: T[] = [];
  const busy = new Set<string>();
  let waiting = 0;
  for (const r of rows) {
    const ageS = (nowMs - Date.parse(r.started_at)) / 1000;
    const heard = !!r.vendor_callid || !!(r.vendor_events ?? "").trim();
    if (!heard && ageS > SILENT_PREDICTIVE_SECONDS) {
      silent.push(r);
      continue;
    }
    if (r.agent_handle) {
      if (mine.has(r.agent_handle)) busy.add(r.agent_handle);
      continue;
    }
    if (r.request_extension && mine.has(r.request_extension)) {
      waiting++;
      // SkyCRM sends nothing while a borrower's phone rings; any event before an agent is named
      // means they picked up and are waiting in the queue for a free agent.
      if (heard) queued.push(r);
    }
  }
  return { silent, waiting, busy: [...busy], queued };
}

/** How long the agent's browser phone must have been idle, and how long ago the answer must
 *  have been, before a predictive call still marked "connected" to them is taken as over. */
export const STUCK_CONNECTED_IDLE_SECONDS = 20;
export const STUCK_CONNECTED_MIN_AGE_SECONDS = 30;

/**
 * Predictive calls still "connected" to an agent whose own browser phone has been idle for a
 * while. SkyCRM does not always send the end of such a call (2026-11-21: a borrower answered
 * while ext 8603 was on another call; no end record ever came), and an open connected call
 * keeps the agent "busy" so nobody else is dialled for up to 2 h. Only the agent's own phone can
 * say it is idle, so this applies to the calling agent's handle only.
 */
export function stuckConnectedRows<T extends OpenPredictiveRow>(
  rows: T[],
  handle: string | null | undefined,
  phoneIdleSeconds: number | null | undefined,
  nowMs: number,
): T[] {
  if (!handle || phoneIdleSeconds == null || phoneIdleSeconds < STUCK_CONNECTED_IDLE_SECONDS)
    return [];
  return rows.filter((r) => {
    if (r.agent_handle !== handle) return false;
    const since = Date.parse(r.answered_at ?? r.started_at);
    return (nowMs - since) / 1000 >= STUCK_CONNECTED_MIN_AGE_SECONDS;
  });
}

/** Other predictive runs of this company that share an agent with a run being started. The new
 *  run replaces them, so one agent never has two runs dialling for them at once. */
export function runsSharingAgents(
  sessions: { runId: string; clientId: string; handles: string[] }[],
  args: { runId: string; clientId: string; handles: string[] },
): string[] {
  const want = new Set(args.handles);
  return sessions
    .filter(
      (s) =>
        s.runId !== args.runId &&
        s.clientId === args.clientId &&
        s.handles.some((h) => want.has(h)),
    )
    .map((s) => s.runId);
}

/** Which agent's extension goes in predictive_call's `extension` field. The vendor connects the
 *  answer to any free extension in the queue, so this only spreads requests (and the token's
 *  extension) across the run's agents; free agents first, round robin by call number. */
export function requestExtension(free: string[], all: string[], callNumber: number): string | null {
  const pool = free.length ? free : all;
  if (!pool.length) return null;
  return pool[callNumber % pool.length];
}

export interface PredictiveLedgerCandidate {
  id: string;
  remote_phone: string | null;
  predictive_queue?: string | null;
  ended_at: string | null;
  started_at?: string | null;
}

/** The open predictive call a webhook event belongs to, by the borrower's number. The ledger row
 *  has no agent until the Answered event names one, so the extension can't find it; the number
 *  can, because one company never has two open predictive calls to the same borrower (the dialer
 *  dials each borrower once per tick and the same number is not re-dialled while a call is open).
 *  Most recent first if that ever fails. */
export function pickPredictiveLedger<T extends PredictiveLedgerCandidate>(
  rows: T[],
  remotePhone: string | undefined,
): T | null {
  const want = remotePhone ? normalisePhone(remotePhone) : "";
  if (want.length !== 10) return null;
  const hits = rows
    .filter(
      (r) =>
        !!r.predictive_queue &&
        !r.ended_at &&
        r.remote_phone != null &&
        normalisePhone(r.remote_phone) === want,
    )
    .sort((a, b) => (b.started_at ?? "").localeCompare(a.started_at ?? ""));
  return hits[0] ?? null;
}

/** Whether an event on a predictive call tells us which agent took it. A ringing event may carry
 *  the extension WE sent in the request, which is not who answers; only an answer (or a final
 *  event after one) names the agent. */
export function predictiveAgentFromEvent(args: {
  status: string;
  agentHandle?: string;
  alreadyAssigned: boolean;
}): string | null {
  if (args.alreadyAssigned || !args.agentHandle) return null;
  return args.status === "connected" ? args.agentHandle : null;
}

/** A leg younger than this may not have its ledger row yet (the row is written while the tick
 *  that opened the leg is still placing calls), so it is never judged closed. */
export const LEDGER_CLOSED_GRACE_MS = 15_000;

/**
 * This run's borrower legs that never reached an agent and whose ledger row is no longer open.
 * Another run's tick closes EVERY silent call of the company (openPredictiveCalls), and a
 * no-answer can also end a row without reaching this run; the leg then stayed "dialing" in this
 * run for good, counted as pending, and once pending reached free agents × lines per agent the
 * run never dialled again (2026-12-08: ext 8601 and 8603 dialling at once stopped after 34 and
 * 41 calls). `noAnswer` = still ringing as far as the run knew; `abandoned` = answered and
 * waiting in the vendor's queue with nobody named.
 */
export function legsClosedInLedger(
  legs: CallRecord[],
  openRefIds: ReadonlySet<string>,
  nowMs: number,
): { noAnswer: string[]; abandoned: string[] } {
  const noAnswer: string[] = [];
  const abandoned: string[] = [];
  for (const l of legs) {
    if (!l.vendorRouted || l.agentHandle || isTerminal(l.state)) continue;
    if (openRefIds.has(l.id)) continue;
    if (nowMs - l.queuedAt < LEDGER_CLOSED_GRACE_MS) continue;
    if (l.state === "connected" || l.state === "wrapup") abandoned.push(l.id);
    else noAnswer.push(l.id);
  }
  return { noAnswer, abandoned };
}
