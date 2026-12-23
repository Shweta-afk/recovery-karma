// Calling tracker (user, 2026-12-18): one page listing every calling resource the platform has —
// lines, queues, numbers and extensions — and who holds each. Pure rules; the server
// (calling-tracker.server.ts) reads the rows, this turns them into the page's lists.
//
// Extensions and queues have no table of their own: SkyCRM gives us blocks of them, so the
// blocks we hold are stored as ranges on telephony_platform (20261218_calling_tracker_ranges.sql)
// and every number in a range is listed, held or not.

export interface NumberRange {
  from: number;
  to: number;
}

/** What SkyCRM had given us on 2026-12-18 (user): extensions 8601–8669, queues 3101–3120. */
export const DEFAULT_EXTENSION_RANGE: NumberRange = { from: 8601, to: 8669 };
export const DEFAULT_QUEUE_RANGE: NumberRange = { from: 3101, to: 3120 };
/** A range longer than this is a typo, not a block from the vendor. */
export const MAX_RANGE_SIZE = 2000;

/** Why a range can't be saved, or null. */
export function rangeError(r: NumberRange, what: string): string | null {
  if (!Number.isInteger(r.from) || !Number.isInteger(r.to) || r.from < 1 || r.to < 1)
    return `${what}: enter whole numbers.`;
  if (r.from > r.to) return `${what}: the first number must not be after the last.`;
  if (r.to - r.from + 1 > MAX_RANGE_SIZE) return `${what}: at most ${MAX_RANGE_SIZE} in one range.`;
  return null;
}

export function rangeSize(r: NumberRange): number {
  return r.to - r.from + 1;
}

// ─── Extensions ──────────────────────────────────────────────────────────────────

export interface ExtensionHolder {
  ext: string;
  name: string;
  role: string;
  company: string;
  active: boolean;
}

/** A login SkyCRM has (skycrm_users). Its username is the extension for extension logins. */
export interface ExtensionLogin {
  username: string;
  /** The person the login was made for (may since have left or lost the extension). */
  personName: string | null;
  company: string | null;
}

export type ExtensionStatus = "in_use" | "free";

export interface ExtensionSlot {
  ext: string;
  status: ExtensionStatus;
  holder: string | null;
  role: string | null;
  company: string | null;
  /** In use by someone who is deactivated (shouldn't happen: deactivating frees it). */
  holderInactive: boolean;
  /** SkyCRM already has a login for this extension. */
  hasLogin: boolean;
  /** Free, but SkyCRM's login still carries the old person's name; it moves to the next holder. */
  oldLoginName: string | null;
  /** Held, but outside the ranges we have on record. */
  outOfRange: boolean;
}

const isExtension = (s: string) => /^\d{3,6}$/.test(s);

export function buildExtensionSlots(
  range: NumberRange,
  holders: ExtensionHolder[],
  logins: ExtensionLogin[],
): ExtensionSlot[] {
  const byExt = new Map(holders.filter((h) => isExtension(h.ext)).map((h) => [h.ext, h]));
  const loginByExt = new Map(
    logins.filter((l) => isExtension(l.username)).map((l) => [l.username, l]),
  );
  const slot = (ext: string, outOfRange: boolean): ExtensionSlot => {
    const h = byExt.get(ext);
    const login = loginByExt.get(ext) ?? null;
    return {
      ext,
      status: h ? "in_use" : "free",
      holder: h?.name ?? null,
      role: h?.role ?? null,
      company: h?.company ?? null,
      holderInactive: !!h && !h.active,
      hasLogin: !!login,
      oldLoginName: !h && login?.personName ? login.personName : null,
      outOfRange,
    };
  };
  const slots: ExtensionSlot[] = [];
  for (let n = range.from; n <= range.to; n++) slots.push(slot(String(n), false));
  const inRange = (ext: string) => Number(ext) >= range.from && Number(ext) <= range.to;
  const extra = [...byExt.keys()].filter((e) => !inRange(e)).sort((a, b) => Number(a) - Number(b));
  for (const e of extra) slots.push(slot(e, true));
  return slots;
}

// ─── Queues ──────────────────────────────────────────────────────────────────────

export interface TeamQueue {
  queue: string;
  team: string;
  company: string;
}

export interface CompanyQueues {
  company: string;
  /** telephony_settings.predictive_queue — only a fallback now that queues are per team. */
  predictiveQueue: string | null;
  inboundQueue: string | null;
}

export type QueueUse = "team" | "company" | "inbound";

export interface QueueSlot {
  queue: string;
  status: "in_use" | "free";
  uses: Array<{ kind: QueueUse; company: string; team: string | null }>;
  outOfRange: boolean;
}

export function buildQueueSlots(
  range: NumberRange,
  teams: TeamQueue[],
  companies: CompanyQueues[],
): QueueSlot[] {
  const uses = new Map<string, QueueSlot["uses"]>();
  const add = (q: string | null, u: QueueSlot["uses"][number]) => {
    const key = (q ?? "").trim();
    if (!key) return;
    uses.set(key, [...(uses.get(key) ?? []), u]);
  };
  for (const t of teams) add(t.queue, { kind: "team", company: t.company, team: t.team });
  for (const c of companies) {
    add(c.predictiveQueue, { kind: "company", company: c.company, team: null });
    add(c.inboundQueue, { kind: "inbound", company: c.company, team: null });
  }
  const slot = (q: string, outOfRange: boolean): QueueSlot => {
    const u = uses.get(q) ?? [];
    return { queue: q, status: u.length ? "in_use" : "free", uses: u, outOfRange };
  };
  const slots: QueueSlot[] = [];
  for (let n = range.from; n <= range.to; n++) slots.push(slot(String(n), false));
  const inRange = (q: string) =>
    /^\d+$/.test(q) && Number(q) >= range.from && Number(q) <= range.to;
  const extra = [...uses.keys()]
    .filter((q) => !inRange(q))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (const q of extra) slots.push(slot(q, true));
  return slots;
}

/** "Team queue — RBL Bank (Axiotta)" etc., for a table cell or Excel. */
export function describeQueueUse(u: QueueSlot["uses"][number]): string {
  if (u.kind === "team") return `Team queue — ${u.team} (${u.company})`;
  if (u.kind === "inbound") return `Incoming queue — ${u.company}`;
  return `Company queue (fallback) — ${u.company}`;
}

// ─── Lines ───────────────────────────────────────────────────────────────────────

export interface CompanyLineShare {
  company: string;
  enabled: boolean;
  /** Most outgoing lines at once (channel_limit). */
  max: number;
  /** Guaranteed lines (channel_reserved). */
  reserved: number;
  activeOutbound: number;
}

export interface LineSummary {
  total: number;
  inboundReserve: number;
  /** Lines outgoing calls may use at all: total − kept for incoming. */
  outgoing: number;
  /** Sum of every calling-on company's cap. */
  capsGiven: number;
  guaranteed: number;
  /** Outgoing lines no company's cap covers yet (0 when caps already add up past it). */
  notGiven: number;
  activeOutbound: number;
}

export function lineSummary(
  trunk: { totalChannels: number; inboundReserve: number },
  companies: CompanyLineShare[],
): LineSummary {
  const on = companies.filter((c) => c.enabled);
  const outgoing = Math.max(0, trunk.totalChannels - trunk.inboundReserve);
  const capsGiven = on.reduce((s, c) => s + c.max, 0);
  return {
    total: trunk.totalChannels,
    inboundReserve: trunk.inboundReserve,
    outgoing,
    capsGiven,
    guaranteed: on.reduce((s, c) => s + c.reserved, 0),
    notGiven: Math.max(0, outgoing - capsGiven),
    activeOutbound: companies.reduce((s, c) => s + c.activeOutbound, 0),
  };
}

// ─── Numbers ─────────────────────────────────────────────────────────────────────

export interface TrackerNumber {
  number: string;
  prefix: string | null;
  label: string | null;
  status: string;
  company: string | null;
  manual: boolean;
  rotation: boolean;
  /** Kept for the company's AI calls alone. */
  aiOnly?: boolean;
  /** Free to give now (available, or cooling that has ended). */
  assignable: boolean;
  coolingUntil: string | null;
}

export type NumberKind = "manual" | "queue" | "rotation" | "ai";

/** How a held number is used: Manual Dial, Call Queue (portfolios), the daily fresh set or the AI. */
export function numberKind(n: Pick<TrackerNumber, "manual" | "rotation" | "aiOnly">): NumberKind {
  if (n.aiOnly) return "ai";
  if (n.rotation) return "rotation";
  return n.manual ? "manual" : "queue";
}

export const NUMBER_KIND_LABEL: Record<NumberKind, string> = {
  manual: "Manual Dial",
  queue: "Call Queue",
  rotation: "Daily fresh",
  ai: "AI only",
};

export interface CompanyNumbers {
  company: string;
  manual: number;
  queue: number;
  rotation: number;
  ai: number;
  total: number;
}

export interface NumberSummary {
  total: number;
  held: number;
  free: number;
  /** Taken back from a company and still resting before anyone else may have it. */
  resting: number;
  blocked: number;
  retired: number;
  byCompany: CompanyNumbers[];
}

export function numberSummary(numbers: TrackerNumber[]): NumberSummary {
  const byCompany = new Map<string, CompanyNumbers>();
  let held = 0;
  let free = 0;
  let resting = 0;
  let blocked = 0;
  let retired = 0;
  for (const n of numbers) {
    if (n.status === "assigned" && n.company) {
      held++;
      const c = byCompany.get(n.company) ?? {
        company: n.company,
        manual: 0,
        queue: 0,
        rotation: 0,
        ai: 0,
        total: 0,
      };
      c[numberKind(n)]++;
      c.total++;
      byCompany.set(n.company, c);
    } else if (n.status === "blocked") blocked++;
    else if (n.status === "retired") retired++;
    else if (n.assignable) free++;
    else resting++;
  }
  return {
    total: numbers.length,
    held,
    free,
    resting,
    blocked,
    retired,
    byCompany: [...byCompany.values()].sort(
      (a, b) => b.total - a.total || a.company.localeCompare(b.company),
    ),
  };
}

/** One word for the numbers list's status column. */
export function numberState(n: TrackerNumber): string {
  if (n.status === "assigned" && n.company) return `In use — ${NUMBER_KIND_LABEL[numberKind(n)]}`;
  if (n.status === "blocked") return "Blocked";
  if (n.status === "retired") return "Retired";
  return n.assignable ? "Free" : "Resting after release";
}
