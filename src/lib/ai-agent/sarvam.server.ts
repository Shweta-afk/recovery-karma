// AI calls through the voice-agent vendor (Sarvam Voice Agents) — pilot, 2026-12-07.
// Places a call (Instant Outbound) and records the vendor's result webhook in `ai_calls`
// (migrations/20261207_ai_calls.sql, server-only). Rules are pure in sarvam-rules.ts.
// Nothing here runs unless SARVAM_* is set on the server; see docs/AI_AGENT_INSTRUCTIONS.md.

import type { AiLanguage } from "./languages";
import { getSupabaseAdmin } from "../supabase-admin.server";
import { doNotCallSet } from "../telephony/guard.server";
import { pausedServices } from "../service-pause.server";
import { normalisePhone } from "../telephony/guard-rules";
import { todayIstKey } from "../date-filter";
import { aiNumbers } from "./test-people.server";
import { aiSettings } from "./settings.server";
import {
  AI_REFUSAL_MESSAGE,
  aiCallRefusal,
  aiOutcome,
  billedMinutes,
  outboundRequest,
  parseSarvamWebhook,
  readSarvamConfig,
  type SarvamConfig,
  HEARD_FIRST,
  type SarvamResult,
  type AiOutcome,
} from "./sarvam-rules";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- table newer than generated types
const db = () => getSupabaseAdmin() as any;

export function sarvamConfig(): ReturnType<typeof readSarvamConfig> {
  return readSarvamConfig(process.env);
}

export function requireSarvamConfig(): SarvamConfig {
  const c = sarvamConfig();
  if (!c.ok)
    throw new Error(`AI calling is not set up on the server (missing ${c.missing.join(", ")}).`);
  return c.config;
}

export interface PlaceAiCallInput {
  clientId: string;
  phone: string;
  language: AiLanguage;
  variables: Record<string, string>;
  debtorId?: string | null;
  startedBy: string;
  /** AI Productive Dial: ring the borrower first, start the AI only once they pick up. */
  productive?: boolean;
  /** Placed by a superadmin, who has checked the number: any phone (sarvam-rules.ts). */
  demo?: boolean;
}

/** The AI service refused the call because its prepaid credit has run out. */
export class NoAiCredit extends Error {}

/** The gateway knows a borrower who picks up only by their phone number, so one number may be on one
 *  AI call at a time across ALL companies: two companies with the same borrower would otherwise mix
 *  up whose loan the AI talks about. */
async function assertNotBeingCalled(phone: string): Promise<void> {
  const { data, error } = await db()
    .from("ai_calls")
    .select("id")
    .eq("phone", phone)
    .in("status", ["dialling", "requested", "placed"])
    .is("bridge_ended_at", null)
    .gt("created_at", new Date(Date.now() - 5 * 60_000).toISOString())
    .limit(1);
  if (error) throw new Error("Could not check whether this number is already being called.");
  // Says nothing about who: it may be another company's call.
  if (data?.length) throw new Error("This number was busy with another call. Add it again later.");
}

/** Checks the company's switch, the numbers it may ring, pause, do-not-call and the 08:00–20:00 window, writes the ledger row,
 *  then asks the vendor to dial. Throws a readable reason when the call may not go out. */
export async function placeAiCall(
  input: PlaceAiCallInput,
): Promise<{ id: string; attemptId: string | null }> {
  const cfg = requireSarvamConfig();
  const bridge = await import("./bridge.server");
  if (!input.productive) await bridge.assertBridgeFree();
  const phone = normalisePhone(input.phone);
  const [dnc, paused, pilotNumbers, company] = await Promise.all([
    doNotCallSet(input.clientId, [phone]),
    pausedServices(input.clientId),
    aiNumbers(input.clientId, cfg.pilotNumbers, input.debtorId),
    aiSettings(input.clientId),
    assertNotBeingCalled(phone),
  ]);
  const refusal = aiCallRefusal({
    company,
    phone,
    pilotNumbers,
    onDoNotCall: dnc.size > 0,
    callingPaused: paused.has("calling"),
    demo: input.demo,
    now: new Date(),
  });
  if (refusal) throw new Error(AI_REFUSAL_MESSAGE[refusal]);

  const { data: row, error } = await db()
    .from("ai_calls")
    .insert({
      client_id: input.clientId,
      debtor_id: input.debtorId ?? null,
      phone,
      language: input.language,
      variables: input.variables,
      started_by: input.startedBy,
      ...(input.productive ? { status: "dialling", dial_mode: "productive" } : {}),
      ...(input.demo ? { dial_mode: "demo" } : {}),
    })
    .select("id")
    .single();
  if (error) {
    throw new Error(
      /ai_calls/.test(error.message)
        ? "AI calls table is missing — apply migrations/20261207_ai_calls.sql first."
        : `Could not record the AI call: ${error.message}`,
    );
  }
  const id = (row as { id: string }).id;

  if (input.productive) {
    try {
      await bridge.productiveDial(id);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      await db()
        .from("ai_calls")
        .update({
          status: "error",
          failure_reason: reason.slice(0, 500),
          ended_at: new Date().toISOString(),
        })
        .eq("id", id);
      throw e;
    }
    // The AI's call is asked for now, while the borrower's phone rings: the gateway holds it
    // unanswered and joins the borrower the instant they pick up, so they hear the AI at once
    // (2026-12-22: asking only after the pick-up left 3-6 s of silence and most hung up).
    await db()
      .from("ai_calls")
      .update({ status: "requested" })
      .eq("id", id)
      .eq("status", "dialling");
    return askVendor(id, { phone, language: input.language, variables: input.variables });
  }
  return askVendor(id, { phone, language: input.language, variables: input.variables });
}

/** Asks the AI service to make the call recorded as `id` (now, or once a Productive Dial borrower
 *  picked up). */
export async function askVendor(
  id: string,
  input: { phone: string; language: AiLanguage; variables: Record<string, string> },
): Promise<{ id: string; attemptId: string | null }> {
  const cfg = requireSarvamConfig();
  const phone = input.phone;
  const req = outboundRequest(cfg, {
    aiCallId: id,
    phone,
    language: input.language,
    variables: input.variables,
  });
  let attemptId: string | null = null;
  try {
    const res = await fetch(req.url, {
      method: "POST",
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`vendor answered ${res.status}: ${text.slice(0, 300)}`);
    try {
      attemptId = (JSON.parse(text) as { attempt_id?: string }).attempt_id ?? null;
    } catch {
      attemptId = null;
    }
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    await db()
      .from("ai_calls")
      .update({
        status: "error",
        failure_reason: reason.slice(0, 500),
        ended_at: new Date().toISOString(),
      })
      .eq("id", id);
    console.error(`[ai-call] ${id} not placed: ${reason}`);
    if (/^vendor answered 402\b/.test(reason))
      throw new NoAiCredit("The AI's calling credit has run out.");
    throw new Error(
      "The AI calling service did not accept the call. Details are on the AI calls list.",
    );
  }
  await db()
    .from("ai_calls")
    .update({ status: "placed", vendor_attempt_id: attemptId })
    .eq("id", id)
    // A very short call's result can arrive first; don't put it back to "placed".
    .eq("status", "requested");
  return { id, attemptId };
}

/** Applies a verified webhook to its ledger row. Idempotent: a repeat with the same result
 *  rewrites the same values. Returns false when the body isn't a result we understand. */
export async function recordAiCallResult(aiCallId: string, body: unknown): Promise<boolean> {
  const r = parseSarvamWebhook(body);
  if (!r) return false;
  const { data: seen } = await db()
    .from("ai_calls")
    .select("failure_reason")
    .eq("id", aiCallId)
    .maybeSingle();
  if ((seen as { failure_reason: string | null } | null)?.failure_reason === HEARD_FIRST)
    return true;
  const o = aiOutcome(r, todayIstKey());
  const { error } = await db()
    .from("ai_calls")
    .update({
      status: r.status,
      vendor_attempt_id: r.attemptId ?? undefined,
      vendor_interaction_id: r.interactionId,
      failure_reason: r.failureReason,
      duration_seconds: r.durationSeconds,
      billed_minutes: billedMinutes(r),
      outcome: o.outcome,
      ai_outcome: o.aiOutcome,
      promise_amount: o.promiseAmount,
      promise_date: o.promiseDate,
      callback_at: o.callbackAt,
      needs_human: o.needsHuman,
      summary: o.summary || null,
      final_variables: r.variables,
      transcript: r.transcript,
      ended_at: new Date().toISOString(),
    })
    .eq("id", aiCallId);
  if (error) throw new Error(error.message);
  // Imported here: queue.server.ts places its calls through this file.
  const { saveOnBorrower } = await import("./queue.server");
  await saveOnBorrower(aiCallId, r, o);
  return true;
}

/** A voicemail caught before the AI joined: saved like any AI voicemail, at 0 minutes. */
export async function recordHeardVoicemail(
  aiCallId: string,
  heard: string,
  seconds: number,
): Promise<void> {
  const r: SarvamResult = {
    attemptId: null,
    status: "connected",
    durationSeconds: seconds,
    interactionId: null,
    failureReason: HEARD_FIRST,
    variables: {},
    transcript: [{ role: "user", en_text: heard, indic_text: heard }],
  };
  const o: AiOutcome = {
    outcome: "no_answer",
    aiOutcome: "voicemail",
    promiseAmount: null,
    promiseDate: null,
    callbackAt: null,
    needsHuman: false,
    summary: "A voicemail picked up. The call ended before the AI joined.",
  };
  const { error } = await db()
    .from("ai_calls")
    .update({
      status: r.status,
      failure_reason: HEARD_FIRST,
      duration_seconds: seconds,
      billed_minutes: 0,
      outcome: o.outcome,
      ai_outcome: o.aiOutcome,
      needs_human: false,
      summary: o.summary,
      final_variables: {},
      transcript: r.transcript,
      ended_at: new Date().toISOString(),
    })
    .eq("id", aiCallId);
  if (error) throw new Error(error.message);
  const { saveOnBorrower } = await import("./queue.server");
  await saveOnBorrower(aiCallId, r, o);
}

export interface AiCallRow {
  id: string;
  client_id: string;
  phone: string;
  language: string;
  status: string;
  outcome: string | null;
  ai_outcome: string | null;
  promise_amount: number | null;
  promise_date: string | null;
  callback_at: string | null;
  needs_human: boolean;
  summary: string | null;
  duration_seconds: number | null;
  billed_minutes: number | null;
  failure_reason: string | null;
  started_by: string | null;
  created_at: string;
  ended_at: string | null;
}

export async function listAiCalls(
  limit = 100,
): Promise<{ rows: AiCallRow[]; tableMissing: boolean }> {
  const { data, error } = await db()
    .from("ai_calls")
    .select(
      "id, client_id, phone, language, status, outcome, ai_outcome, promise_amount, promise_date, callback_at, needs_human, summary, duration_seconds, billed_minutes, failure_reason, started_by, created_at, ended_at",
    )
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) return { rows: [], tableMissing: true };
  return { rows: (data ?? []) as AiCallRow[], tableMissing: false };
}
