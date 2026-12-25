// AI calls from Call Queue (pilot, 2026-12-16): accounts handed to the AI wait in ai_call_queue and
// are called from here, one per free AI line (several lines since 2026-12-22), so the page may be closed and a restart loses nothing. Every
// call goes through placeAiCall (company switched on, portfolio switched on, hours, do-not-call,
// pause). Every company shares the AI's lines; each has its own limit (client_ai_settings).
// Rules are pure in queue-rules.ts.

import { offerForAi } from "../settlement-offers";
import { getSupabaseAdmin } from "../supabase-admin.server";
import { todayIstKey } from "../date-filter";
import { aiLinesProblem, bridgeFreeLines, testCallRunning } from "./bridge.server";
import { aiHold, aiSettings, allAiSettings } from "./settings.server";
import { campaignStep } from "./campaigns.server";
import { placeAiCall, sarvamConfig } from "./sarvam.server";
import { AI_CALL_WINDOW, aiCallVariables, type AiOutcome, type SarvamResult } from "./sarvam-rules";
import { withinCallWindow } from "../telephony/guard-rules";
import {
  aiNumberRefusal,
  channelsFor,
  loadTelephonySettings,
  updateLedgerIfOpen,
} from "../telephony/guard.server";
import { getTelephonyProvider } from "../telephony";
import {
  accountInput,
  callLogFor,
  callState,
  enoughForToday,
  nextPortfolioTurn,
  AI_QUEUE_KEEP_DAYS,
  type QueueAccount,
  type RunningCall,
} from "./queue-rules";
import { recordingsOf } from "./access.server";
import { ringOver, teamsToDial, type CompanyRoom, type TeamState } from "./productive-rules";
import { recordAiCallResult } from "./sarvam.server";
import { brokePromise, callbackDueNow, followUp, historyWords, leaveToPeople } from "./history";
import { loadBorrowerHistory } from "./history.server";
import { loanDetailsAsOf, loanDetailsWords } from "./loan-details";
import { handoffReason } from "./handoff-rules";
import { openHandoff, proposeSettlement, remindAgent, type HandoffCall } from "./handoffs.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

interface Waiting {
  id: string;
  client_id: string;
  debtor_id: string;
  ai_call_id: string | null;
  started_at: string | null;
}

const IST_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
});

async function finish(id: string, status: "done" | "failed", reason: string | null): Promise<void> {
  await db()
    .from("ai_call_queue")
    .update({ status, reason, finished_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "calling");
}

/** Agents' calling comes first (user, 2026-12-22): the AI starts a call only while this many of the
 *  company's lines would still be free for its people afterwards. */
export const LINES_KEPT_FOR_AGENTS = 4;

/** Why the AI isn't calling for this company now (switched off, paused, hours, minutes, numbers),
 *  or null. The list waits. */
export async function whyWaiting(clientId: string): Promise<string | null> {
  return (
    (await aiHold(clientId)) ??
    (await aiLinesProblem()) ??
    (await aiNumberRefusal(clientId, getTelephonyProvider().name === "skycrm"))
  );
}

/** What each of these companies may dial now; one that can't call at all is left out. */
async function companyRooms(clientIds: Iterable<string>): Promise<Map<string, CompanyRoom>> {
  const rooms = new Map<string, CompanyRoom>();
  await Promise.all(
    [...new Set(clientIds)].map(async (clientId) => {
      try {
        const s = await aiSettings(clientId);
        if (!s?.on || (await whyWaiting(clientId))) return;
        // Agents first: never take the company's last free lines.
        const { lines } = await channelsFor(clientId, await loadTelephonySettings(clientId));
        const room = lines - LINES_KEPT_FOR_AGENTS;
        if (room > 0) rooms.set(clientId, { maxCalls: s.maxCalls, lines: room });
      } catch (e) {
        // One company's trouble must not stop the others.
        console.warn(`[ai-queue] ${clientId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }),
  );
  return rooms;
}

const shownReason = new Map<string, { at: number; reason: string | null }>();

/** The same for the AI Queue screen, which asks every few seconds: worked out twice a minute. */
export async function whyWaitingForScreen(clientId: string): Promise<string | null> {
  const known = shownReason.get(clientId);
  if (known && Date.now() - known.at < 30_000) return known.reason;
  const reason = await whyWaiting(clientId).catch(() => null);
  shownReason.set(clientId, { at: Date.now(), reason });
  return reason;
}

/** Most accounts "calling" at once: a call stays "calling" until the AI service reports, which for
 *  an unanswered call is ~1.5 min after its line is free again. */
const MAX_CALLING = 20;

/** Closes each account being called once its result is in. Returns how many are still going. */
async function stillCalling(): Promise<number> {
  const { data, error } = await db()
    .from("ai_call_queue")
    .select("id, client_id, debtor_id, ai_call_id, started_at")
    .eq("status", "calling")
    .limit(50);
  if (error) throw new Error(error.message);
  let going = 0;
  for (const row of data as Waiting[]) if (await stillOn(row)) going++;
  return going;
}

/** True while the AI is still on this account. */
async function stillOn(row: Waiting): Promise<boolean> {
  if (!row.ai_call_id) {
    // Placing takes seconds; longer means the server restarted in between.
    if (Date.now() - Date.parse(row.started_at ?? "") < 2 * 60_000) return true;
    await finish(row.id, "failed", "The call was interrupted before it went out.");
    return false;
  }
  const { data: call } = await db()
    .from("ai_calls")
    .select("status, outcome, failure_reason, created_at, bridge_started_at, bridge_ended_at")
    .eq("id", row.ai_call_id)
    .maybeSingle();
  if (!call) {
    await finish(row.id, "failed", "The call's record is missing.");
    return false;
  }
  const state = callState(call as RunningCall, Date.now());
  if (state === "going") return true;
  const status = (call as RunningCall).status;
  if (state === "lost") await finish(row.id, "failed", "No result came back for this call.");
  else if (status === "failed" || status === "error")
    await finish(row.id, "failed", "The call could not be connected.");
  else await finish(row.id, "done", null);
  return false;
}

/** True while an account of a portfolio NOT on Productive Dial is being called. */
async function ordinaryCalling(): Promise<boolean> {
  const { data: prod } = await db()
    .from("ai_call_portfolios")
    .select("portfolio_id")
    .eq("productive", true);
  const skip = ((prod ?? []) as { portfolio_id: string }[]).map((p) => p.portfolio_id);
  let q = db().from("ai_call_queue").select("id").eq("status", "calling").limit(1);
  if (skip.length) q = q.not("portfolio_id", "in", `(${skip.join(",")})`);
  const { data } = await q;
  return !!data?.length;
}

/** The next account to call: teams (portfolios) take turns, and within one the list keeps its order. */
async function nextWaiting(): Promise<Waiting | null> {
  const on = [...(await allAiSettings()).values()].filter((s) => s.on).map((s) => s.clientId);
  if (!on.length) return null;
  const { data: ports, error } = await db()
    .from("ai_call_portfolios")
    .select("portfolio_id")
    .eq("productive", false)
    .eq("enabled", true)
    .in("client_id", on);
  if (error) throw new Error(error.message);
  const candidates: { portfolioId: string; lastStartedAt: string | null; first: Waiting }[] = [];
  for (const { portfolio_id } of (ports ?? []) as { portfolio_id: string }[]) {
    const [first, last] = await Promise.all([
      db()
        .from("ai_call_queue")
        .select("id, client_id, debtor_id, ai_call_id, started_at")
        .eq("status", "waiting")
        .eq("portfolio_id", portfolio_id)
        .order("created_at", { ascending: true })
        .order("position", { ascending: true })
        .limit(1),
      db()
        .from("ai_call_queue")
        .select("started_at")
        .eq("portfolio_id", portfolio_id)
        .not("started_at", "is", null)
        .order("started_at", { ascending: false })
        .limit(1),
    ]);
    if (first.error) throw new Error(first.error.message);
    const row = (first.data as Waiting[] | null)?.[0];
    if (!row) continue;
    const lastStartedAt = (last.data as { started_at: string }[] | null)?.[0]?.started_at ?? null;
    candidates.push({ portfolioId: portfolio_id, lastStartedAt, first: row });
  }
  // A company that can't call now gives its turn away.
  const rooms = await companyRooms(candidates.map((c) => c.first.client_id));
  const turn = nextPortfolioTurn(candidates.filter((c) => rooms.has(c.first.client_id)));
  return candidates.find((c) => c.portfolioId === turn)?.first ?? null;
}

/** One step: close finished calls, and start the next account if an AI line is free. */
export async function aiQueueTick(): Promise<void> {
  if (!sarvamConfig().ok) return;
  // Scheduled campaigns first, also after hours: theirs may just have ended.
  await campaignStep();
  if ((await stillCalling()) >= MAX_CALLING) return;
  // Outside 8 am–8 pm nobody is rung; the list simply waits for the morning (user, 2026-12-22).
  if (!withinCallWindow(AI_CALL_WINDOW.start, AI_CALL_WINDOW.end, new Date())) return;
  // A list nobody stopped doesn't run on for ever.
  await db()
    .from("ai_call_queue")
    .update({
      status: "stopped",
      reason: `Waited more than ${AI_QUEUE_KEEP_DAYS} days.`,
      finished_at: new Date().toISOString(),
    })
    .eq("status", "waiting")
    .lt("created_at", new Date(Date.now() - AI_QUEUE_KEEP_DAYS * 86_400_000).toISOString());
  // Both flows share the AI's line and queue, so they take turns: Productive Dial dials nobody new
  // while an ordinary call is on, and the ordinary flow (one account at a time) waits while any
  // Productive Dial borrower is ringing or talking.
  // A superadmin's test or demo call is an ordinary call too.
  const ordinary = (await ordinaryCalling()) || (await testCallRunning());
  if ((await productiveStep(!ordinary)) || ordinary) return;
  const next = await nextWaiting();
  if (!next) return;

  // Every line on a call, or in the gap after one: try again next tick.
  if ((await bridgeFreeLines()) < 1) return;
  const { data: claimed, error: claimError } = await db()
    .from("ai_call_queue")
    .update({ status: "calling", started_at: new Date().toISOString() })
    .eq("id", next.id)
    .eq("status", "waiting")
    .select("id");
  if (claimError || !claimed?.length) return;

  try {
    const id = await callAccount(next);
    await db().from("ai_call_queue").update({ ai_call_id: id }).eq("id", next.id);
  } catch (e) {
    await finish(next.id, "failed", e instanceof Error ? e.message : "The call was not placed.");
  }
}

/** AI Productive Dial (user, 2026-12-22): for portfolios switched to it, ring a few borrowers per
 *  team and let the AI talk to whoever picks up. Rules in productive-rules.ts. */
async function productiveStep(mayDial: boolean): Promise<boolean> {
  const { data: ports, error } = await db()
    .from("ai_call_portfolios")
    .select("portfolio_id, client_id, enabled, portfolios(team_id)")
    .eq("productive", true);
  if (error || !ports?.length) return false;
  // Portfolios just switched off stay in here: their calls still under way must be closed.
  const teamOf = new Map<string, string>();
  const clientOf = new Map<string, string>();
  const enabled = new Set<string>();
  for (const p of ports as {
    portfolio_id: string;
    client_id: string;
    enabled: boolean;
    portfolios: { team_id: string | null } | null;
  }[]) {
    const teamId = p.portfolios?.team_id ?? p.portfolio_id;
    teamOf.set(p.portfolio_id, teamId);
    clientOf.set(teamId, p.client_id);
    if (p.enabled) enabled.add(p.portfolio_id);
  }
  const ids = [...teamOf.keys()];

  // Accounts being called now, with their AI call's state.
  const { data: open } = await db()
    .from("ai_call_queue")
    .select(
      "id, portfolio_id, started_at, ai_call_id, ai_calls(status, created_at, ledger_id, bridge_started_at)",
    )
    .eq("status", "calling")
    .in("portfolio_id", ids);
  const teams = new Map<string, TeamState>();
  const team = (id: string) => {
    let t = teams.get(id);
    if (!t) {
      t = {
        teamId: id,
        clientId: clientOf.get(id)!,
        talking: 0,
        ringing: 0,
        lastStartedAt: null,
        hasWaiting: false,
      };
      teams.set(id, t);
    }
    return t;
  };
  for (const o of (open ?? []) as {
    portfolio_id: string;
    started_at: string | null;
    ai_call_id: string | null;
    ai_calls: {
      status: string;
      created_at: string;
      ledger_id: string | null;
      bridge_started_at: string | null;
    } | null;
  }[]) {
    const t = team(teamOf.get(o.portfolio_id)!);
    const c = o.ai_calls;
    if (!c) {
      if (o.started_at && Date.now() - Date.parse(o.started_at) < 60_000) t.ringing++;
      continue;
    }
    const open = c.status === "dialling" || c.status === "requested" || c.status === "placed";
    if (open && !c.bridge_started_at) {
      if (ringOver(c.created_at, Date.now())) {
        // Nobody picked up: the calling service sends nothing for this, so close it ourselves.
        if (c.ledger_id)
          await updateLedgerIfOpen(c.ledger_id, {
            ended_at: new Date().toISOString(),
            status: "no_answer",
          }).catch(() => undefined);
        await recordAiCallResult(o.ai_call_id!, { status: "no_answer" }).catch((e: unknown) =>
          console.warn(`[ai-queue] no-answer not saved: ${e instanceof Error ? e.message : e}`),
        );
      } else t.ringing++;
    } else if (open) t.talking++;
  }
  for (const [pid, tid] of teamOf) {
    const t = team(tid);
    const [{ data: w }, { data: last }] = await Promise.all([
      db()
        .from("ai_call_queue")
        .select("id")
        .eq("status", "waiting")
        .eq("portfolio_id", pid)
        .limit(1),
      db()
        .from("ai_call_queue")
        .select("started_at")
        .eq("portfolio_id", pid)
        .not("started_at", "is", null)
        .order("started_at", { ascending: false })
        .limit(1),
    ]);
    if (w?.length && enabled.has(pid)) t.hasWaiting = true;
    const at = (last as { started_at: string }[] | null)?.[0]?.started_at ?? null;
    if (at && (!t.lastStartedAt || at > t.lastStartedAt)) t.lastStartedAt = at;
  }

  const busy = [...teams.values()].some((t) => t.talking + t.ringing > 0);
  if (!mayDial) return busy;
  let started = false;
  const all = [...teams.values()];
  const rooms = await companyRooms(all.filter((t) => t.hasWaiting).map((t) => t.clientId));
  for (const tid of teamsToDial(all, rooms)) {
    const pids = [...teamOf].filter(([p, t]) => t === tid && enabled.has(p)).map(([p]) => p);
    const { data } = await db()
      .from("ai_call_queue")
      .select("id, client_id, debtor_id, ai_call_id, started_at")
      .eq("status", "waiting")
      .in("portfolio_id", pids)
      .order("created_at", { ascending: true })
      .order("position", { ascending: true })
      .limit(1);
    const next = (data as Waiting[] | null)?.[0];
    if (!next) continue;
    const { data: claimed } = await db()
      .from("ai_call_queue")
      .update({ status: "calling", started_at: new Date().toISOString() })
      .eq("id", next.id)
      .eq("status", "waiting")
      .select("id");
    if (!claimed?.length) continue;
    try {
      const id = await callAccount(next, true);
      await db().from("ai_call_queue").update({ ai_call_id: id }).eq("id", next.id);
    } catch (e) {
      await finish(next.id, "failed", e instanceof Error ? e.message : "The call was not placed.");
      continue;
    }
    started = true;
  }
  return busy || started;
}

async function callAccount(row: Waiting, productive = false): Promise<string> {
  const { data: d } = await db()
    .from("debtors")
    .select(
      "id, client_id, portfolio_id, name, phone_primary, loan_reference, loan_amount, outstanding_balance, principal_amount, emi_amount, dpd, status, archived_at, extra",
    )
    .eq("id", row.debtor_id)
    .eq("client_id", row.client_id)
    .maybeSingle();
  if (!d || d.archived_at || d.status === "removed") throw new Error("This account is closed.");
  if (d.status === "paid") throw new Error("This account is already paid.");
  // Read again here: the portfolio may have been switched off or closed while this waited.
  const [{ data: on }, { data: pf }, { data: client }] = await Promise.all([
    db()
      .from("ai_call_portfolios")
      .select("bank_name, is_test")
      .eq("portfolio_id", d.portfolio_id)
      .eq("enabled", true)
      .maybeSingle(),
    db()
      .from("portfolios")
      .select("closed_at, deleted_at, end_date, uploaded_at")
      .eq("id", d.portfolio_id)
      .maybeSingle(),
    db().from("clients").select("company_name").eq("id", row.client_id).maybeSingle(),
  ]);
  if (!on) throw new Error("AI calls are off for this portfolio.");
  const today = todayIstKey();
  if (!pf || pf.closed_at || pf.deleted_at || (pf.end_date && pf.end_date < today))
    throw new Error("This portfolio is closed.");
  if (!client) throw new Error("Company not found.");
  // The manager works the same accounts by hand meanwhile: never ring someone who is on a call.
  const { data: busy } = await db()
    .from("telephony_calls")
    .select("id")
    .eq("client_id", row.client_id)
    .eq("debtor_id", d.id)
    .is("ended_at", null)
    .gte("started_at", new Date(Date.now() - 30 * 60_000).toISOString())
    .limit(1);
  if (busy?.length) throw new Error("Someone is on a call with them.");
  const history = await loadBorrowerHistory(d);
  const now = IST_TIME.format(new Date());
  if (!on.is_test) {
    const { data: calls, error } = await db()
      .from("call_logs")
      .select("outcome, call_type")
      .eq("debtor_id", d.id)
      .gte("created_at", new Date(`${today}T00:00:00+05:30`).toISOString());
    if (error) throw new Error("Could not check today's calls to them.");
    const enough = enoughForToday(calls, callbackDueNow(history, today, now));
    if (enough) throw new Error(enough);
    const leave = leaveToPeople(history, today);
    if (leave) throw new Error(leave);
  }
  const input = accountInput(d as QueueAccount, on.bank_name, client.company_name);
  if ((await aiSettings(row.client_id))?.offerSettlement) {
    // An amount set in SamvadX (user, 2026-12-24) wins over the bank file's.
    const { data: saved, error } = await db()
      .from("ai_settlement_offers")
      .select("amount")
      .eq("debtor_id", d.id)
      .maybeSingle();
    // Unreadable: name no amount, since the file's may have been taken back.
    input.settlementOffer = error
      ? null
      : offerForAi(saved, input.settlementOffer, input.amountDue);
  } else input.settlementOffer = null;
  input.history = historyWords(history, today, now);
  // Only with agent version 15 or later, whose instructions use it (docs/AI_AGENT_INSTRUCTIONS.md).
  if (process.env.SARVAM_LOAN_DETAILS === "on")
    input.loanDetails = loanDetailsAsOf(
      loanDetailsWords({
        product: history.product,
        emi: d.emi_amount,
        amountDue: input.amountDue,
        extra: d.extra,
      }),
      pf.uploaded_at,
    );
  if (brokePromise(history, today)) input.purpose = "broken_ptp";
  // What the borrower asked for in the last conversation comes before an older missed promise.
  input.purpose = followUp(history, today, now)?.purpose ?? input.purpose;
  const { id } = await placeAiCall({
    clientId: row.client_id,
    phone: d.phone_primary,
    language: input.language,
    variables: aiCallVariables(input, today),
    debtorId: d.id,
    startedBy: "Call Queue",
    productive,
  });
  return id;
}

/** Writes an AI call's result on its borrower: the call record, a reminder for the agent whose
 *  account it is, a settlement to approve, and the hand-over to a person. No agent on the record, so nobody's own figures count the AI's calls. Safe to
 *  repeat: every row's id comes from the AI call's. */
export async function saveOnBorrower(
  aiCallId: string,
  r: SarvamResult,
  o: AiOutcome,
): Promise<void> {
  const { data: call } = await db()
    .from("ai_calls")
    .select("client_id, debtor_id, phone, ledger_id")
    .eq("id", aiCallId)
    .maybeSingle();
  if (!call?.debtor_id) return; // a superadmin test call belongs to no borrower
  const log = callLogFor(r.status, o);
  if (!log) return;
  const { data: d } = await db()
    .from("debtors")
    .select(
      "name, loan_reference, portfolio_id, assigned_agent_id, outstanding_balance, loan_amount",
    )
    .eq("id", call.debtor_id)
    .maybeSingle();
  if (!d) return;
  const { error } = await db()
    .from("call_logs")
    .upsert(
      {
        id: aiCallId,
        debtor_id: call.debtor_id,
        agent_id: null,
        call_type: "bot",
        outcome: log.outcome,
        outcome_reason: log.reason,
        promise_amount: log.promiseAmount,
        promise_date: log.promiseDate,
        callback_date: log.callbackDate,
        callback_time: log.callbackTime,
        duration_seconds: r.status === "connected" ? r.durationSeconds : null,
        raw_notes: log.notes,
        dialed_phone: call.phone,
        provider_call_id: call.ledger_id,
      },
      { onConflict: "id", ignoreDuplicates: true },
    );
  if (error) throw new Error(`AI result not saved on the borrower: ${error.message}`);
  // The importer links a recording to the call log; when it ran first there was no log to link.
  const recording = (await recordingsOf([call.ledger_id], call.client_id)).get(call.ledger_id);
  if (recording)
    await db()
      .from("call_logs")
      .update({ recording_url: recording })
      .eq("id", aiCallId)
      .is("recording_url", null);

  const result: HandoffCall = {
    id: aiCallId,
    client_id: call.client_id,
    debtor_id: call.debtor_id,
    outcome: o.outcome,
    promise_amount: o.promiseAmount,
    promise_date: o.promiseDate,
    callback_at: o.callbackAt,
  };
  if (d.assigned_agent_id) await remindAgent(result, d.name, d.assigned_agent_id);
  await proposeSettlement(result, d);
  const reason = handoffReason(r.status, o, r.transcript);
  if (reason) await openHandoff(result, d, reason);
}

const g = globalThis as { __samvadxAiQueue?: unknown };

/** Every 10 s, on the live server only: a developer's copy must never ring anyone. */
export function startAiCallQueue(): void {
  if (g.__samvadxAiQueue || typeof setInterval === "undefined" || import.meta.env?.DEV) return;
  let running = false;
  let lastError = "";
  const t = setInterval(() => {
    if (running) return;
    running = true;
    void aiQueueTick()
      .then(() => (lastError = ""))
      .catch((e) => {
        const m = e instanceof Error ? e.message : String(e);
        if (m !== lastError) console.warn(`[ai-queue] ${m}`);
        lastError = m;
      })
      .finally(() => (running = false));
  }, 10_000);
  g.__samvadxAiQueue = t;
  (t as { unref?: () => void }).unref?.();
}
