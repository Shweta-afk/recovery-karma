// AI calls from Call Queue (pilot, 2026-12-16): accounts handed to the AI wait in ai_call_queue and
// are called one at a time from here, so the page may be closed and a restart loses nothing. Every
// call goes through placeAiCall (pilot company, pilot numbers, hours, do-not-call, pause).
// Rules are pure in queue-rules.ts.

import { getSupabaseAdmin } from "../supabase-admin.server";
import { todayIstKey } from "../date-filter";
import { assertBridgeFree } from "./bridge.server";
import { AI_PILOT_COMPANY_IDS } from "./pilot";
import { placeAiCall, sarvamConfig } from "./sarvam.server";
import { AI_CALL_WINDOW, aiCallVariables, type AiOutcome, type SarvamResult } from "./sarvam-rules";
import { withinCallWindow } from "../telephony/guard-rules";
import {
  accountInput,
  callLogFor,
  callState,
  derivedId,
  type QueueAccount,
  type RunningCall,
} from "./queue-rules";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

interface Waiting {
  id: string;
  client_id: string;
  debtor_id: string;
  ai_call_id: string | null;
  started_at: string | null;
}

async function finish(id: string, status: "done" | "failed", reason: string | null): Promise<void> {
  await db()
    .from("ai_call_queue")
    .update({ status, reason, finished_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "calling");
}

/** Closes the account being called once its result is in. True while the AI is still on it. */
async function stillCalling(): Promise<boolean> {
  const { data, error } = await db()
    .from("ai_call_queue")
    .select("id, client_id, debtor_id, ai_call_id, started_at")
    .eq("status", "calling")
    .limit(1);
  if (error) throw new Error(error.message);
  const row = (data as Waiting[])[0];
  if (!row) return false;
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

/** One step: wait for the running call, or start the next account. */
export async function aiQueueTick(): Promise<void> {
  if (!sarvamConfig().ok) return;
  if (await stillCalling()) return;
  const { data, error } = await db()
    .from("ai_call_queue")
    .select("id, client_id, debtor_id, ai_call_id, started_at")
    .eq("status", "waiting")
    .in("client_id", [...AI_PILOT_COMPANY_IDS])
    .order("created_at", { ascending: true })
    .order("position", { ascending: true })
    .limit(1);
  if (error) throw new Error(error.message);
  const next = (data as Waiting[])[0];
  if (!next) return;

  // Nobody is rung tomorrow morning from a list started this evening.
  if (!withinCallWindow(AI_CALL_WINDOW.start, AI_CALL_WINDOW.end, new Date())) {
    await db()
      .from("ai_call_queue")
      .update({
        status: "stopped",
        reason: "Calling hours ended (08:00 to 20:00).",
        finished_at: new Date().toISOString(),
      })
      .eq("status", "waiting");
    return;
  }
  try {
    await assertBridgeFree();
  } catch {
    return; // another AI call, or the gap after one: try again next tick
  }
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

async function callAccount(row: Waiting): Promise<string> {
  const { data: d } = await db()
    .from("debtors")
    .select(
      "id, client_id, portfolio_id, name, phone_primary, loan_reference, loan_amount, outstanding_balance, principal_amount, dpd, status, archived_at, extra",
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
      .select("bank_name")
      .eq("portfolio_id", d.portfolio_id)
      .maybeSingle(),
    db()
      .from("portfolios")
      .select("closed_at, deleted_at, end_date")
      .eq("id", d.portfolio_id)
      .maybeSingle(),
    db().from("clients").select("company_name").eq("id", row.client_id).maybeSingle(),
  ]);
  if (!on) throw new Error("AI calls are off for this portfolio.");
  const today = todayIstKey();
  if (!pf || pf.closed_at || pf.deleted_at || (pf.end_date && pf.end_date < today))
    throw new Error("This portfolio is closed.");
  if (!client) throw new Error("Company not found.");
  const input = accountInput(d as QueueAccount, on.bank_name, client.company_name);
  const { id } = await placeAiCall({
    clientId: row.client_id,
    phone: d.phone_primary,
    language: input.language,
    variables: aiCallVariables(input, today),
    debtorId: d.id,
    startedBy: "Call Queue",
  });
  return id;
}

/** Writes an AI call's result on its borrower: the call record, and a reminder for the agent whose
 *  account it is. No agent on the record, so nobody's own figures count the AI's calls. Safe to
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
    .select("name, assigned_agent_id")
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

  if (!d.assigned_agent_id) return;
  const reminder = { client_id: call.client_id, agent_id: d.assigned_agent_id };
  const rows: Record<string, unknown>[] = [];
  if (log.outcome === "promised" && log.promiseDate)
    rows.push({
      ...reminder,
      id: aiCallId,
      debtor_id: call.debtor_id,
      kind: "ptp",
      amount: log.promiseAmount,
      due_date: log.promiseDate,
      due_time: null,
      message: `PTP due — ${d.name} promised the AI ₹${Number(log.promiseAmount).toLocaleString("en-IN")} for ${log.promiseDate}`,
    });
  const [date, time] = o.callbackAt?.split(" ") ?? [];
  if (date)
    rows.push({
      ...reminder,
      id: derivedId(aiCallId, "callback"),
      debtor_id: call.debtor_id,
      kind: "callback",
      amount: null,
      due_date: date,
      due_time: time,
      message: `Callback due — ${d.name} on ${date} at ${time} (agreed with the AI)`,
    });
  if (!rows.length) return;
  const { error: remError } = await db()
    .from("reminders")
    .upsert(rows, { onConflict: "id", ignoreDuplicates: true });
  if (remError) throw new Error(`AI call's reminder not saved: ${remError.message}`);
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
