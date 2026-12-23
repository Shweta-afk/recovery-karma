import { paymentReceivedAt } from "./paid-date";
import { supabase } from "./supabase";
import { fetchAllRows } from "./fetch-all-rows";
import { fetchDebtorsByIds } from "./debtors-fetch";
import { createJsonCache } from "./json-cache";
import {
  coalesced,
  isFreshEnough,
  mergeRecent,
  needsFullRefresh,
  noteListCalls,
  RECENT_WINDOW_MS,
} from "./refresh-coalesce";
import { refreshPayments } from "./payments-store";
// Type-only (erased) — the valid call_logs.outcome union, shared with fetch-debtors.
import type { CallLogOutcome } from "./fetch-debtors";
import type { CallOutcome, DialMode } from "./call-queue/types";
import { addDoNotCall, reportDisposition, syncCallLogTalkTime } from "./telephony-actions.server";
import { getAccessToken } from "./access-token";

export type { CallOutcome };

/** Manager-assigned call tone/QA tag — the actual point of Call Audit. Outcome says what
 * happened on the call; sentiment says how the debtor was treated and how it went. Manual only
 * (no transcription/sentiment pipeline wired up) — null until a manager reviews the call.
 * Requires migrations/20260811_call_logs_sentiment.sql. */
export type CallSentiment = "happy" | "neutral" | "frustrated" | "rude";

export interface DispositionRecord {
  id: string;
  /** Add this debtor's number to the company's do-not-call list on save */
  doNotCall?: boolean;
  debtorId: string;
  debtorName: string;
  phone: string;
  agentId: string; // email
  agentName: string;
  teamId?: string;
  portfolioId?: string;
  portfolioName?: string;
  outcome: CallOutcome;
  /** Sub-reason for the outcome (e.g. "Switched Off" for no_answer) — see OUTCOME_REASONS in
   * call-queue/types.ts. Requires migrations/20260811_call_logs_outcome_reason.sql. */
  reason?: string;
  notes: string;
  ptpAmount?: number;
  ptpDate?: string;
  /** HH:mm the agent committed to call the debtor back at on ptpDate. Requires
   * migrations/20260811_call_logs_promise_time.sql — absent until then. */
  ptpTime?: string;
  /** When a "callback" disposition agreed to ring back. Deliberately separate from
   * ptpDate/ptpTime: a callback is not a promise to pay, carries no promise_amount, and
   * overloading the promise columns would make every "rows with a promise_date" query start
   * counting callbacks. Requires migrations/20260827_case_escalations.sql. */
  callbackDate?: string;
  callbackTime?: string;
  /** A settlement agreed on the call; saved as a proposal for the manager (save-disposition.ts). */
  settlementAmount?: number;
  settlementDate?: string;
  paidAmount?: number;
  paidRef?: string; // already folded into `notes` by the caller before saving — not read back
  /** The day the borrower paid (YYYY-MM-DD). Undefined = the day of the call. */
  paidDate?: string;
  loanAmount?: number;
  dpd?: number;
  /** Provider-hosted recording of the call, when one is available. */
  recordingUrl?: string;
  durationSeconds?: number;
  /** Who handled the call — drives the channel shown in Activity History. */
  callType?: "human" | "ai" | "ivr" | "bot";
  /** How the call was PLACED (manual dock, queue click, multi-line, sequential) — orthogonal
   * to callType above, which is who handled it. Undefined for calls logged before
   * migrations/20260827_call_logs_dial_mode.sql; shown as "Before tracking", never guessed. */
  dialMode?: DialMode;
  /** Provider's id for the call, used to backfill the recording once it is published. */
  providerCallId?: string;
  /** Seconds from dial to answer/abandon. Real, captured by the dialer — this used to be
   * invented by a seeded RNG in agent-time-stats.ts. Undefined for calls logged before
   * migrations/20260830_agent_time_tracking.sql. */
  ringSeconds?: number;
  /** Seconds from call end to disposition submit — the agent's wrap time. Same provenance. */
  wrapSeconds?: number;
  /** Manager's QA tag for this call's tone — see CallSentiment. Absent on any call not yet
   * audited, and always absent until 20260811_call_logs_sentiment.sql has been applied. */
  sentiment?: CallSentiment;
  /** Name of the manager/admin who last set `sentiment`, for display next to the tag. */
  auditedByName?: string;
  auditedAt?: string; // ISO
  /** AI-suggested tone (Groq transcription + Gemini classification), triggered on-demand by a
   * manager from Call Audit — separate from the manual `sentiment` tag above, which it never
   * overwrites. Absent until analyzed, and always absent until
   * 20260814_call_logs_ai_sentiment.sql has been applied. See call-sentiment-actions.server.ts. */
  aiTranscript?: string;
  aiAgentTone?: CallSentiment;
  aiDebtorTone?: CallSentiment;
  aiSentiment?: CallSentiment;
  aiSentimentConfidence?: number;
  aiSentimentReasoning?: string;
  aiSentimentAnalyzedAt?: string; // ISO
  time: string; // ISO
  /** The loan this call is about: loan reference + borrower name, lowercased. The same loan
   * uploaded again (next month's file, a continued portfolio) is a NEW debtor row, so follow-ups
   * group calls by this rather than by debtorId — a PTP on last month's row is settled by a
   * "paid" logged on this month's row. Absent for ad-hoc calls and rows cached before 2026-11-11. */
  loanKey?: string;
  /** The account is no longer worked: paid (bank file), removed, or its portfolio was closed. Its
   * open PTPs and callbacks are not follow-ups any more. */
  accountClosed?: boolean;
}

const KEY = "recoveryai_dispositions_cache";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Distinguishes a real debtor/log id from Manual Dial's synthetic `manual-<timestamp>`.
 * Exported: any table with a UUID debtor_id FK needs this same ad-hoc-id guard —
 * reminders hit the identical bug (see reminder-store.saveReminder) from omitting it. */
export function isUuid(v: string | undefined | null): boolean {
  return typeof v === "string" && UUID_RE.test(v);
}

const cache = createJsonCache<DispositionRecord>(KEY);

export function getDispositions(): DispositionRecord[] {
  return cache.read();
}

/** Pulls call_logs (joined against debtors/portfolios/agents/team_agents for display fields
 * that aren't denormalized onto call_logs itself) and refreshes the local cache. `teamId` is
 * derived from team membership at read time — never stored — so it can't go stale like the
 * old localStorage version's manually-set `teamId` field did. */
// Incremental refresh state (refresh-coalesce.ts explains why): after one full read in this tab,
// refreshes re-read only the last RECENT_WINDOW_MS of calls, with a full read every
// FULL_REFRESH_MS or when asked ({ full: true }).
let lastFullAt: number | null = null;
let lastFullUser: string | null = null;
let fullRequested = false;
let lastReadAt: number | null = null;
// What the debtor lists last saw of each call, and whether this tab has just written one.
let listCalls: Map<string, string> | null = null;
let wroteCall = false;

/** `dispositions-updated` detail: false = no call changed in a way the debtor lists show. */
export interface DispositionsUpdatedDetail {
  listChanged: boolean;
}

const runRefresh = coalesced(refreshDispositionsNow);

/** Re-reads call_logs into the cache. Concurrent calls share one read; `full: true` for a change
 * to rows older than a few hours (they are otherwise picked up by the next 10-minute full read).
 * `wrote: true` after saving or changing a call: the debtor lists reload whatever the read finds.
 * `maxAgeMs`: skip the read if this tab did one more recently than that. */
export function refreshDispositions(
  opts: { full?: boolean; wrote?: boolean; maxAgeMs?: number } = {},
): Promise<void> {
  if (opts.full) fullRequested = true;
  if (opts.wrote) wroteCall = true;
  if (isFreshEnough(lastReadAt, opts.maxAgeMs, Date.now())) return Promise.resolve();
  return runRefresh();
}

async function refreshDispositionsNow(): Promise<void> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const user = session?.user?.id ?? null;
  const now = Date.now();
  const full = needsFullRefresh({
    requested: fullRequested,
    lastFullAt,
    lastFullUser,
    user,
    cachedRows: cache.read().length,
    now,
  });
  fullRequested = false;
  const windowStart = now - RECENT_WINDOW_MS;
  const windowStartIso = new Date(windowStart).toISOString();

  // call_logs crosses PostgREST's 1000-row cap on any real client, so it's paginated. `debtors`
  // used to be too (fetchDebtorsShared) — a full-table read just to look up the name/portfolio
  // of whichever debtor each call log happens to reference, meaning every debtor the caller can
  // see (16,617+ and growing) got downloaded to look up the ones that actually have a call
  // logged. Fetched by id, once call_logs' own debtor_ids are known, instead — still every
  // referenced debtor regardless of row-1000 truncation, just not every debtor that exists.
  const [callLogs, portfolios, agents, teamAgents] = await Promise.all([
    fetchAllRows((from, to) => {
      const q = supabase
        .from("call_logs")
        // `*` rather than an explicit column list: naming contact_name/contact_phone here
        // makes the whole query 400 on any database where that migration has not been applied
        // yet, which silently empties every history view. Selecting all columns keeps reads
        // working across schema drift — the ad-hoc fields are simply absent until then.
        .select("*");
      return (full ? q : q.gte("created_at", windowStartIso))
        .order("created_at", { ascending: false })
        .range(from, to);
    }),
    supabase.from("portfolios").select("id, name, team_id, closed_at"),
    supabase.from("agents").select("id, email, name"),
    supabase.from("team_agents").select("team_id, agent_id"),
  ]);
  const debtors = callLogs.error
    ? { data: [] as Awaited<ReturnType<typeof fetchDebtorsByIds>>["data"], error: null }
    : await fetchDebtorsByIds(
        (callLogs.data as { debtor_id: string | null }[])
          .map((l) => l.debtor_id)
          .filter((id): id is string => !!id),
      );

  // Each query used to fail this whole function silently (a bare `return`, no log) — so a
  // single broken table meant Activity History just showed nothing with no way to tell why.
  // Log every failure individually, with which table it was, before bailing.
  const named = [
    ["call_logs", callLogs] as const,
    ["debtors", debtors] as const,
    ["portfolios", portfolios] as const,
    ["agents", agents] as const,
    ["team_agents", teamAgents] as const,
  ];
  let failed = false;
  for (const [table, res] of named) {
    if (res.error) {
      console.error(`[dispositions] ${table} query failed:`, res.error.message, res.error);
      failed = true;
    }
  }
  if (failed) return;

  const { data: logs } = callLogs;
  const { data: debtorRows } = debtors;
  const { data: portfolioRows } = portfolios;
  const { data: agentRows } = agents;
  const { data: teamAgentRows } = teamAgents;
  if (!logs || !debtorRows || !portfolioRows || !agentRows || !teamAgentRows) return;

  const debtorById = new Map(debtorRows.map((d) => [d.id, d]));
  const portfolioById = new Map(portfolioRows.map((p) => [p.id, p]));
  const agentById = new Map(agentRows.map((a) => [a.id, a]));
  // An agent can be on more than one team (one per manager whose portfolio they work), so a
  // call is credited to the team that owns the account's portfolio when the agent is on it,
  // else to the agent's first team (ad-hoc calls, or a portfolio with no team).
  const teamsByAgentId = new Map<string, string[]>();
  for (const ta of teamAgentRows) {
    const list = teamsByAgentId.get(ta.agent_id) ?? [];
    list.push(ta.team_id);
    teamsByAgentId.set(ta.agent_id, list);
  }
  const teamFor = (agentId: string, portfolioTeamId: string | null | undefined) => {
    const teams = teamsByAgentId.get(agentId);
    if (!teams?.length) return undefined;
    return portfolioTeamId && teams.includes(portfolioTeamId) ? portfolioTeamId : teams[0];
  };

  // The generated Supabase types don't cover these columns, so the rows widen to `never`
  // (as they already do throughout this file). Narrow to the shape we actually select.
  type CallLogRow = {
    id: string;
    debtor_id: string | null;
    agent_id: string;
    outcome: string;
    promise_amount: number | string | null;
    promise_date: string | null;
    // Optional: present only once 20261116_partial_paid_disposition.sql has been applied.
    balance_amount?: number | string | null;
    balance_date?: string | null;
    paid_date?: string | null;
    // Optional: present only once 20260811_call_logs_promise_time.sql has been applied.
    promise_time?: string | null;
    raw_notes: string | null;
    created_at: string;
    recording_url: string | null;
    call_type: string | null;
    provider_call_id?: string | null;
    duration_seconds?: number | null;
    // Optional: present only once 20260731_call_logs_adhoc_contacts.sql has been applied.
    contact_name?: string | null;
    contact_phone?: string | null;
    // Optional: present only once 20260811_call_logs_sentiment.sql has been applied.
    sentiment?: string | null;
    audited_by?: string | null;
    audited_at?: string | null;
    // Optional: present only once 20260811_call_logs_outcome_reason.sql has been applied.
    outcome_reason?: string | null;
    // Optional: present only once 20260827_call_logs_dial_mode.sql has been applied.
    dial_mode?: string | null;
    // Optional: present only once 20260827_case_escalations.sql has been applied.
    callback_date?: string | null;
    callback_time?: string | null;
    // Optional: present only once 20260830_agent_time_tracking.sql has been applied.
    ring_seconds?: number | null;
    wrap_seconds?: number | null;
    // Optional: present only once 20260814_call_logs_ai_sentiment.sql has been applied.
    ai_transcript?: string | null;
    ai_agent_tone?: string | null;
    ai_debtor_tone?: string | null;
    ai_sentiment?: string | null;
    ai_sentiment_confidence?: number | string | null;
    ai_sentiment_reasoning?: string | null;
    ai_sentiment_analyzed_at?: string | null;
  };

  const disps: DispositionRecord[] = (logs as unknown as CallLogRow[]).map((l) => {
    // debtor_id is null for an ad-hoc Manual Dial call, which has no debtor row.
    const debtor = l.debtor_id ? debtorById.get(l.debtor_id) : undefined;
    const portfolio = debtor?.portfolio_id ? portfolioById.get(debtor.portfolio_id) : undefined;
    const agent = agentById.get(l.agent_id);
    const amount = l.promise_amount != null ? Number(l.promise_amount) : undefined;
    return {
      id: l.id,
      // Empty for an ad-hoc Manual Dial call, which has no debtor row to point at.
      debtorId: l.debtor_id ?? "",
      // Manual Dial calls have no debtor row — fall back to the ad-hoc contact captured
      // on the log itself, so they still show a name and number in history.
      debtorName: debtor?.name ?? l.contact_name ?? "",
      phone: debtor?.phone_primary ?? l.contact_phone ?? "",
      agentId: agent?.email ?? "",
      agentName: agent?.name ?? "",
      teamId: teamFor(l.agent_id, portfolio?.team_id),
      portfolioId: debtor?.portfolio_id ?? undefined,
      portfolioName: portfolio?.name,
      outcome: l.outcome as CallOutcome,
      reason: l.outcome_reason ?? undefined,
      dialMode: (l.dial_mode as DialMode | null) ?? undefined,
      callbackDate: l.callback_date ?? undefined,
      callbackTime: l.callback_time ?? undefined,
      ringSeconds: l.ring_seconds ?? undefined,
      wrapSeconds: l.wrap_seconds ?? undefined,
      notes: l.raw_notes ?? "",
      // A Partially Paid call's PTP fields are its balance: what is still owed and when.
      ptpAmount:
        l.outcome === "promised"
          ? amount
          : l.outcome === "partial_paid" && l.balance_amount != null
            ? Number(l.balance_amount)
            : undefined,
      ptpDate:
        l.outcome === "promised"
          ? (l.promise_date ?? undefined)
          : l.outcome === "partial_paid"
            ? (l.balance_date ?? undefined)
            : undefined,
      ptpTime: l.outcome === "promised" ? (l.promise_time ?? undefined) : undefined,
      paidAmount: isPayment(l.outcome) ? amount : undefined,
      paidDate: isPayment(l.outcome) ? (l.paid_date ?? undefined) : undefined,
      loanAmount: debtor ? Number(debtor.loan_amount ?? 0) : undefined,
      dpd: debtor?.dpd ?? undefined,
      recordingUrl: l.recording_url ?? undefined,
      durationSeconds: l.duration_seconds ?? undefined,
      callType: (l.call_type as DispositionRecord["callType"]) ?? "human",
      providerCallId: l.provider_call_id ?? undefined,
      sentiment: (l.sentiment as CallSentiment | null) ?? undefined,
      auditedByName: l.audited_by ? agentById.get(l.audited_by)?.name : undefined,
      auditedAt: l.audited_at ?? undefined,
      aiTranscript: l.ai_transcript ?? undefined,
      aiAgentTone: (l.ai_agent_tone as CallSentiment | null) ?? undefined,
      aiDebtorTone: (l.ai_debtor_tone as CallSentiment | null) ?? undefined,
      aiSentiment: (l.ai_sentiment as CallSentiment | null) ?? undefined,
      aiSentimentConfidence:
        l.ai_sentiment_confidence != null ? Number(l.ai_sentiment_confidence) : undefined,
      aiSentimentReasoning: l.ai_sentiment_reasoning ?? undefined,
      aiSentimentAnalyzedAt: l.ai_sentiment_analyzed_at ?? undefined,
      time: l.created_at,
      loanKey: loanKeyOf(debtor?.loan_reference, debtor?.name),
      accountClosed: debtor
        ? debtor.status === "paid" ||
          debtor.status === "removed" ||
          !!(portfolio as { closed_at?: string | null } | undefined)?.closed_at
        : undefined,
    };
  });

  const next = full ? disps : mergeRecent(cache.read(), disps, windowStart);
  if (full) {
    lastFullAt = now;
    lastFullUser = user;
  }
  if (!cache.write(next)) {
    console.warn(
      "[dispositions] localStorage quota exceeded — serving dispositions from memory only for this tab",
    );
  }
  lastReadAt = now;
  const noted = noteListCalls(listCalls, disps, full);
  listCalls = noted.known;
  const detail: DispositionsUpdatedDetail = { listChanged: noted.changed || wroteCall };
  wroteCall = false;
  window.dispatchEvent(new CustomEvent("dispositions-updated", { detail }));
}

export async function saveDisposition(d: DispositionRecord): Promise<void> {
  const { data: agentRows } = await supabase.from("agents").select("id, email");
  const idByEmail = new Map((agentRows ?? []).map((a) => [a.email, a.id]));
  const agentUuid = idByEmail.get(d.agentId);
  if (!agentUuid) throw new Error(`No agent account found for ${d.agentId}`);

  // promise_amount is dual-purpose: the PTP amount for "promised", the amount paid for "paid" /
  // "partial_paid" — the outcomes are mutually exclusive so this needs no extra column. A
  // partial payment's balance goes in balance_amount / balance_date.
  const amount =
    d.outcome === "promised" ? d.ptpAmount : isPayment(d.outcome) ? d.paidAmount : undefined;
  const partial = d.outcome === "partial_paid";

  // Manual Dial invents an id like `manual-1785496287078` for a number that has no debtor
  // row. call_logs.debtor_id is a UUID FK, so passing that straight through was rejected
  // with a 400 and the call vanished. Store such calls with a NULL debtor_id and keep the
  // contact details on the log instead.
  const isAdHoc = !isUuid(d.debtorId);

  const logId = isUuid(d.id) ? d.id : crypto.randomUUID();

  // ONE insert with every field. Until 2026-11-05 only the core columns went in the insert, and
  // reason / call-back date+time / PTP time / dial type / ring+wrap time / dialled number were
  // written by a follow-up UPDATE. Agents have no UPDATE policy on call_logs (only managers and
  // admins, for audits), so that UPDATE silently changed 0 rows on EVERY agent call: callbacks
  // were saved with no date, reasons vanished, and dial type read blank. All of those columns
  // are live (checked 2026-11-05), so they now go in with the row.
  //
  // `created_at` is the moment the disposition was made (d.time), so the call is filed on the
  // day it was dispositioned — reports, history and the day filters all read this column.
  const core = {
    id: logId,
    debtor_id: isAdHoc ? null : d.debtorId,
    contact_name: isAdHoc ? d.debtorName || null : null,
    contact_phone: isAdHoc ? d.phone || null : null,
    agent_id: agentUuid,
    call_type: "human",
    outcome: d.outcome,
    promise_amount: amount ?? null,
    promise_date: d.outcome === "promised" ? (d.ptpDate ?? null) : null,
    raw_notes: d.notes,
    recording_url: d.recordingUrl ?? null,
    provider_call_id: d.providerCallId ?? null,
    created_at: d.time || new Date().toISOString(),
  };
  const full = {
    ...core,
    outcome_reason: d.reason || null,
    promise_time: d.outcome === "promised" ? d.ptpTime || null : null,
    dial_mode: d.dialMode ?? null,
    callback_date: d.outcome === "callback" ? d.callbackDate || null : null,
    callback_time: d.outcome === "callback" ? d.callbackTime || null : null,
    ring_seconds: d.ringSeconds ?? null,
    wrap_seconds: d.wrapSeconds ?? null,
    dialed_phone: d.phone || null,
    ...(isPayment(d.outcome) && d.paidDate ? { paid_date: d.paidDate } : {}),
    ...(partial ? { balance_amount: d.ptpAmount ?? null, balance_date: d.ptpDate || null } : {}),
  };
  let { error } = await supabase.from("call_logs").insert(full as never);
  if (error && /column|schema cache/i.test(error.message)) {
    // A database missing one of the newer columns must still keep the disposition itself.
    console.warn("[dispositions] full insert refused, saving core fields only:", error.message);
    ({ error } = await supabase.from("call_logs").insert(core as never));
  }
  // 23505 = this call log is already there (a retried save): carry on with the rest of it. The
  // payment below can't double either — payments_skip_duplicate_agent drops an identical one.
  if (error && error.code !== "23505") throw error;

  // Financial audit trail — separate from the call log so payments reporting has its own
  // real table, matching the schema's original intent.
  // payments.debtor_id is also a UUID FK. A payment that cannot be attributed to a debtor
  // has no place in the financial audit trail, so an ad-hoc call records the outcome on the
  // call log only — the amount still reaches reporting via promise_amount.
  if (isPayment(d.outcome) && d.paidAmount && !isAdHoc) {
    const { error: payErr } = await supabase.from("payments").insert({
      debtor_id: d.debtorId,
      agent_id: agentUuid,
      amount: d.paidAmount,
      status: "completed",
      payment_type: partial ? "partial" : "full",
      notes: d.paidRef ? `Ref: ${d.paidRef}` : null,
      received_at: paymentReceivedAt(d.paidDate, d.time),
    });
    if (payErr) throw payErr;
    // The call screen no longer re-reads payments every time it opens, so show this one now.
    void refreshPayments().catch(() => {});
  }

  // Every call, with or without an id: without one the server finds the agent's latest call to
  // this number.
  void mirrorToProvider(d);
  if (d.doNotCall) await markDoNotCall(d, isAdHoc);
  if (d.providerCallId) await copyTalkTime(d.providerCallId);
  await refreshDispositions({ wrote: true });
}

/** Fill duration_seconds from the call ledger. The saved row must already exist. Never fails the
 *  save: if the ledger has no figure yet, the provider's final event fills it in later. */
async function copyTalkTime(providerCallId: string): Promise<void> {
  try {
    await syncCallLogTalkTime({ data: { accessToken: await getAccessToken(), providerCallId } });
  } catch (err) {
    console.warn("[dispositions] talk time sync failed:", err);
  }
}

async function markDoNotCall(d: DispositionRecord, isAdHoc: boolean): Promise<void> {
  await addDoNotCall({
    data: {
      accessToken: await getAccessToken(),
      ...(isAdHoc ? { phone: d.phone } : { debtorId: d.debtorId }),
      reason: "Borrower asked not to be called",
    },
  });
}

/** Copy the outcome into the telephony vendor's own records (SkyCRM disposition_api). No-op
 *  for other providers; never blocks or fails the save. */
async function mirrorToProvider(d: DispositionRecord): Promise<void> {
  try {
    const followUp =
      d.outcome === "callback"
        ? { date: d.callbackDate, time: d.callbackTime }
        : d.outcome === "promised"
          ? { date: d.ptpDate, time: d.ptpTime }
          : null;
    await reportDisposition({
      data: {
        accessToken: await getAccessToken(),
        providerCallId: d.providerCallId || undefined,
        phone: d.phone || undefined,
        outcome: d.outcome,
        reason: d.reason || undefined,
        remark: d.notes,
        followUpDate: followUp?.date || undefined,
        followUpTime: followUp?.time || undefined,
      },
    });
  } catch (err) {
    console.warn("[dispositions] provider disposition sync failed:", err);
  }
}

/** Insert a call outcome into call_logs directly (no disposition form). Used to auto-log
 * dialer legs a human never dispositioned — AI and IVR calls. `agentEmail` is optional;
 * AI/IVR legs persist with a null agent_id. */
export async function saveCallLog(r: {
  debtorId: string;
  agentEmail?: string;
  callType: "human" | "ai" | "ivr";
  outcome: CallLogOutcome;
  durationSeconds?: number;
  notes?: string;
}): Promise<void> {
  let agentUuid: string | null = null;
  if (r.agentEmail) {
    const { data: agentRows } = await supabase.from("agents").select("id, email");
    agentUuid = (agentRows ?? []).find((a) => a.email === r.agentEmail)?.id ?? null;
  }
  const { error } = await supabase.from("call_logs").insert({
    id: crypto.randomUUID(),
    debtor_id: r.debtorId,
    agent_id: agentUuid,
    call_type: r.callType,
    outcome: r.outcome,
    duration_seconds: r.durationSeconds ?? null,
    raw_notes: r.notes ?? null,
  });
  if (error) throw error;
  await refreshDispositions({ wrote: true });
}

export function getAgentDispositions(agentId: string): DispositionRecord[] {
  return getDispositions().filter((d) => d.agentId === agentId);
}

/** Same as getAgentDispositions, for a set of agents at once — the manager combined-queue view
 * seeds its logged-outcomes map from this instead of one agent's dispositions. */
export function getAgentsDispositions(agentIds: string[]): DispositionRecord[] {
  const ids = new Set(agentIds);
  return getDispositions().filter((d) => ids.has(d.agentId));
}

export interface PtpFollowup {
  id: string;
  debtorId: string;
  debtorName: string;
  phone: string;
  ptpAmount: number;
  /** ISO date the debtor promised to pay by. */
  ptpDateIso: string;
  /** HH:mm the agent committed to call back at, if one was captured. */
  ptpTime?: string;
  /** Negative when overdue. */
  daysLeft: number;
  /** Times this debtor was dispositioned before the promise that's currently active. */
  prevAttempts: number;
  notes: string;
  dpd?: number;
  /** Portfolio of the account the promise was made on; Call Queue's portfolio tabs filter by it. */
  portfolioId?: string;
}

/** A commitment the debtor or agent made that has a due date and can therefore be MISSED —
 * the unit the escalation chain works in. Kept separate from PtpFollowup (which the PTP
 * tracker UI is built on, and whose fields are all PTP-specific) so a callback never has to
 * masquerade as a promise with a zero amount. */
export interface CaseFollowup {
  kind: "ptp" | "callback";
  id: string;
  debtorId: string;
  debtorName: string;
  phone: string;
  /** ISO date the commitment was due. */
  dueDateIso: string;
  /** HH:mm, when one was captured. */
  dueTime?: string;
  /** ₹ promised — PTPs only; a callback commits to a conversation, not a payment. */
  amount?: number;
  /** Negative when overdue. */
  daysLeft: number;
  notes: string;
}

/** See DispositionRecord.loanKey. */
export function loanKeyOf(
  loanReference: string | null | undefined,
  name: string | null | undefined,
): string | undefined {
  const loan = loanReference?.trim().toLowerCase();
  if (!loan) return undefined;
  return `${loan}|${(name ?? "").trim().toLowerCase().replace(/\s+/g, " ")}`;
}

/** Outcomes that mean nobody spoke to the borrower. */
const NO_CONTACT_OUTCOMES: ReadonlySet<string> = new Set(["no_answer", "voicemail"]);

/**
 * What an account is "currently marked as", from its calls (2026-11-12, user's rule):
 *  - a PTP stays the account's state until a Paid or Settlement is logged after it — later no-answers,
 *    callbacks or other outcomes don't take it out of PTP;
 *  - otherwise a Callback or Settlement stays through later no-answers / voicemails (a call that just rang
 *    doesn't undo an agreed call-back); a real conversation with another outcome replaces it;
 *  - otherwise the latest call.
 * The database's debtor_list (queue status) applies the same rule — change them together
 * (migrations/20261112_sticky_ptp_callback_status.sql).
 */
/** "paid" and "partial_paid" both record money received now. */
export function isPayment(outcome: string): boolean {
  return outcome === "paid" || outcome === "partial_paid";
}

/** A promise to pay by a date: a PTP, or a partial payment with a date for the balance. */
export function isOpenPromise(d: DispositionRecord): boolean {
  return d.outcome === "promised" || (d.outcome === "partial_paid" && !!d.ptpDate);
}

export function effectiveDisposition(records: DispositionRecord[]): DispositionRecord | undefined {
  if (!records.length) return undefined;
  const sorted = [...records].sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  const ptp = sorted.find(isOpenPromise);
  // Paid, Partially Paid or a Settlement AFTER the PTP ends it (a settlement shows in the
  // Settlement queue; a partial payment with a balance date is itself the new PTP).
  const ended =
    !!ptp &&
    sorted.some(
      (r) =>
        r !== ptp &&
        (isPayment(r.outcome) || r.outcome === "settlement") &&
        Date.parse(r.time) > Date.parse(ptp.time),
    );
  if (ptp && !ended) return ptp;
  const contact = sorted.find((r) => !NO_CONTACT_OUTCOMES.has(r.outcome));
  if (contact?.outcome === "callback" || contact?.outcome === "settlement") return contact;
  return sorted[0];
}

/** Calls on the account logged BEFORE this one (user, 2026-12-07: the PTP Tracker's
 * "Attempts" counts only calls before the promise — no-answers after it don't count). */
export function callsBefore(records: DispositionRecord[], call: DispositionRecord): number {
  const at = Date.parse(call.time);
  return records.filter((r) => r.id !== call.id && Date.parse(r.time) < at).length;
}

function accountKey(d: DispositionRecord): string {
  return d.loanKey ? `loan:${d.loanKey}` : `debtor:${d.debtorId}`;
}

/**
 * The latest call on each account that `scope` (one agent's or one team's calls) has touched,
 * judged over EVERY call visible (`all`), kept only when that latest call is itself in scope and
 * the account is still live. Two bugs this fixes (2026-11-11):
 *  - a PTP on an earlier upload of a loan stayed "overdue" after the borrower paid and the agent
 *    logged Paid on the new upload's row — calls were grouped by debtor row, not by loan;
 *  - a PTP on an account whose portfolio had since been closed (or that the bank's paid file had
 *    marked paid) stayed on the tracker and kept escalating, although nobody works it any more;
 *    and a later call by someone outside the scope (another agent, the manager) was ignored.
 * Returns each account's latest call plus how many in-scope calls it has.
 */
function latestOpenPerAccount(
  scope: DispositionRecord[],
  all: DispositionRecord[],
): Array<{ latest: DispositionRecord; scopeRecords: DispositionRecord[] }> {
  const scopeIds = new Set(scope.map((d) => d.id));
  const scopeByAccount = new Map<string, DispositionRecord[]>();
  for (const d of scope) {
    if (!d.debtorId) continue;
    const k = accountKey(d);
    const list = scopeByAccount.get(k);
    if (list) list.push(d);
    else scopeByAccount.set(k, [d]);
  }
  const byAccount = new Map<string, DispositionRecord[]>();
  const seen = new Set<string>();
  for (const d of [...scope, ...all]) {
    if (!d.debtorId || seen.has(d.id)) continue;
    seen.add(d.id);
    const k = accountKey(d);
    if (!scopeByAccount.has(k)) continue;
    const list = byAccount.get(k);
    if (list) list.push(d);
    else byAccount.set(k, [d]);
  }
  const out: Array<{ latest: DispositionRecord; scopeRecords: DispositionRecord[] }> = [];
  for (const [k, records] of byAccount) {
    // Not simply the latest call: a PTP stays open until paid (see effectiveDisposition).
    const d = effectiveDisposition(records);
    if (!d || !scopeIds.has(d.id) || d.accountClosed) continue;
    out.push({ latest: d, scopeRecords: scopeByAccount.get(k) ?? [d] });
  }
  return out;
}

/**
 * Every open, dated commitment across these dispositions — PTPs and callbacks alike.
 *
 * "Open" means the same thing it means for PTPs: only the LATEST disposition per debtor
 * counts. A debtor who promised on Monday and was marked refused on Tuesday has no live
 * commitment, and a callback superseded by an actual conversation is not still owed.
 */
export function computeCaseFollowups(
  disps: DispositionRecord[],
  all: DispositionRecord[] = disps,
): CaseFollowup[] {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const rows: CaseFollowup[] = [];
  for (const { latest } of latestOpenPerAccount(disps, all)) {
    const debtorId = latest.debtorId;

    let kind: CaseFollowup["kind"];
    let dueDate: string | undefined;
    let dueTime: string | undefined;
    let amount: number | undefined;

    if (isOpenPromise(latest) && latest.ptpDate && latest.ptpAmount != null) {
      kind = "ptp";
      dueDate = latest.ptpDate;
      dueTime = latest.ptpTime;
      amount = latest.ptpAmount;
    } else if (latest.outcome === "callback" && latest.callbackDate) {
      // callbackDate is absent on any call logged before 20260827_case_escalations.sql, so
      // older callbacks simply never escalate rather than escalating with a wrong date.
      kind = "callback";
      dueDate = latest.callbackDate;
      dueTime = latest.callbackTime;
    } else {
      continue;
    }

    rows.push({
      kind,
      id: latest.id,
      debtorId,
      debtorName: latest.debtorName,
      phone: latest.phone,
      dueDateIso: dueDate,
      dueTime,
      amount,
      daysLeft: Math.round((new Date(dueDate).getTime() - today.getTime()) / 86_400_000),
      notes: latest.notes,
    });
  }

  return rows.sort((a, b) => a.daysLeft - b.daysLeft);
}

/** Shared by getPtpFollowups (one agent) and getTeamPtpFollowups (a manager's whole team) —
 * the "still open" logic (only the latest disposition per debtor counts) doesn't change based
 * on whose calls are being looked at. */
export function computePtpFollowups(
  disps: DispositionRecord[],
  all: DispositionRecord[] = disps,
): PtpFollowup[] {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const rows: PtpFollowup[] = [];
  for (const { latest, scopeRecords } of latestOpenPerAccount(disps, all)) {
    const debtorId = latest.debtorId;
    if (!isOpenPromise(latest) || !latest.ptpDate || latest.ptpAmount == null) continue;

    const daysLeft = Math.round(
      (new Date(latest.ptpDate).getTime() - today.getTime()) / 86_400_000,
    );
    rows.push({
      id: latest.id,
      debtorId,
      debtorName: latest.debtorName,
      phone: latest.phone,
      ptpAmount: latest.ptpAmount,
      ptpDateIso: latest.ptpDate,
      ptpTime: latest.ptpTime,
      daysLeft,
      prevAttempts: callsBefore(scopeRecords, latest),
      notes: latest.notes,
      dpd: latest.dpd,
      portfolioId: latest.portfolioId,
    });
  }

  return rows.sort((a, b) => a.daysLeft - b.daysLeft);
}

/**
 * Debtors whose most recent logged call is still an open promise-to-pay — i.e. no later
 * disposition (paid, refused, another promise, ...) has superseded it. Replaces the
 * PTP_FOLLOWUPS mock fixture that used to feed the Call Queue's "PTP Follow-up Tracker".
 */
export function getPtpFollowups(agentId: string): PtpFollowup[] {
  return computePtpFollowups(getAgentDispositions(agentId), getDispositions());
}

/** Same as getPtpFollowups but across every agent on a manager's team — feeds the manager-side
 * half of the PTP miss-escalation chain, which needs to know
 * about overdue PTPs regardless of which of the manager's agents logged them. */
export function getTeamPtpFollowups(agentIds: string[]): PtpFollowup[] {
  const idSet = new Set(agentIds);
  const all = getDispositions();
  return computePtpFollowups(
    all.filter((d) => idSet.has(d.agentId)),
    all,
  );
}

/** The PTPs of one portfolio, or every one for "all" (user, 2026-12-23: with a portfolio picked,
 * the Call Queue's PTP tracker shows only that portfolio's). */
export function ptpFollowupsInPortfolio(rows: PtpFollowup[], portfolioId: string): PtpFollowup[] {
  return portfolioId === "all" ? rows : rows.filter((p) => p.portfolioId === portfolioId);
}

export function getTeamDispositions(teamId: string): DispositionRecord[] {
  return getDispositions().filter((d) => d.teamId === teamId);
}

/** Most recent disposition per debtor, across every agent — "what is this account currently
 * marked as". Deliberately not filtered by agent: an account's state is whatever the last
 * person to call it recorded, not only what the signed-in user did with it.
 *
 * Shared by buildAssignedQueue (which derives the call queue's status pills from it) and the
 * Accounts table on the manager/admin portfolio dashboards, so the two can never disagree
 * about what an account is marked as. */
export function getLatestDispositionByDebtor(): Map<string, DispositionRecord> {
  const byDebtor = new Map<string, DispositionRecord[]>();
  for (const d of getDispositions()) {
    if (!d.debtorId) continue;
    const list = byDebtor.get(d.debtorId);
    if (list) list.push(d);
    else byDebtor.set(d.debtorId, [d]);
  }
  // The account's current state, by the same rule as the queue (PTP until paid, callback through
  // no-answers) — see effectiveDisposition.
  const latest = new Map<string, DispositionRecord>();
  for (const [id, records] of byDebtor) {
    const d = effectiveDisposition(records);
    if (d) latest.set(id, d);
  }
  return latest;
}

export function getDispositionsByPortfolio(portfolioId: string): DispositionRecord[] {
  return getDispositions().filter((d) => d.portfolioId === portfolioId);
}

// Aggregated stats for a list of dispositions
export function calcStats(disps: DispositionRecord[]) {
  const total = disps.length;
  const ptps = disps.filter((d) => d.outcome === "promised");
  const paid = disps.filter((d) => isPayment(d.outcome));
  const ptpAmount = ptps.reduce((s, d) => s + (d.ptpAmount ?? 0), 0);
  const paidAmount = paid.reduce((s, d) => s + (d.paidAmount ?? 0), 0);
  const contactRate =
    total > 0
      ? Math.round(
          (disps.filter((d) => !["no_answer", "voicemail"].includes(d.outcome)).length / total) *
            100,
        )
      : 0;
  return { total, ptps: ptps.length, paid: paid.length, ptpAmount, paidAmount, contactRate };
}

/**
 * Attach recordings that the provider published after the call was logged.
 *
 * Some providers publish recordings asynchronously, arriving after the row is already saved
 * with no recording. The lookup
 * runs server-side (it needs the provider API token); the UPDATE runs here under the user's
 * own session, so RLS covers it and no service-role key is involved.
 *
 * Returns how many rows were filled in.
 */
/** Recording backfill (2026-12-08). Most old calls will never get a recording (63k of 72k rows
 * on the live database had none), so every Activity History open used to ask the server about
 * all of them — up to thousands of ids a time. Now only calls from the last 30 days are asked
 * about, at most 200 per run, and a call is not asked again for 10 minutes. */
const RECORDING_LOOKBACK_MS = 30 * 86400_000;
const RECORDING_RETRY_MS = 10 * 60_000;
const RECORDING_BATCH = 200;
const recordingAskedAt = new Map<string, number>();

export async function backfillRecordings(records: DispositionRecord[]): Promise<number> {
  const now = Date.now();
  const pending = records
    .filter(
      (r) =>
        r.providerCallId &&
        !r.recordingUrl &&
        now - Date.parse(r.time) <= RECORDING_LOOKBACK_MS &&
        now - (recordingAskedAt.get(r.id) ?? 0) >= RECORDING_RETRY_MS,
    )
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
    .slice(0, RECORDING_BATCH);
  if (!pending.length) return 0;
  for (const r of pending) recordingAskedAt.set(r.id, now);

  const { fetchRecordings } = await import("@/lib/telephony/server");
  const { getAccessToken } = await import("@/lib/access-token");
  const found = await fetchRecordings({
    data: {
      accessToken: await getAccessToken(),
      providerCallIds: pending.map((r) => r.providerCallId!),
    },
  });

  let filled = 0;
  for (const rec of pending) {
    const url = found[rec.providerCallId!];
    if (!url) continue;
    const { error } = await supabase
      .from("call_logs")
      // Cast for the same reason as the reads above: the generated Supabase types don't
      // cover this table's columns, so writes widen to `never`.
      .update({ recording_url: url })
      .eq("id", rec.id);
    if (error) {
      console.warn(`[dispositions] could not attach recording to ${rec.id}: ${error.message}`);
      continue;
    }
    filled++;
  }

  // Recent calls show their recording at once; older ones at the next hourly full read
  // (a full read here, on every Activity History visit, was a heavy query — 14 Dec 2026).
  if (filled) await refreshDispositions();
  return filled;
}
