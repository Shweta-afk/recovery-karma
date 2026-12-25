// The AI call bridge's SamvadX side (2026-12-15). infra/ai-bridge holds the AI service's call and
// asks us to dial: we dial the borrower on our own line into the AI's own queue, so the AI's
// extension rings only once the borrower has picked up. Same checks as any other call
// (prepareCall: pause, do-not-call, calling hours, free line, caller number, ledger row).

import { getSupabaseAdmin } from "../supabase-admin.server";
import { getTelephonyProvider } from "../telephony";
import {
  didPrefix,
  doNotCallSet,
  ledgerByProviderCallId,
  prepareCall,
  updateLedger,
  updateLedgerIfOpen,
} from "../telephony/guard.server";
import { pausedServices } from "../service-pause.server";
import { AI_REFUSAL_MESSAGE, aiCallRefusal } from "./sarvam-rules";
import { askVendor, recordHeardVoicemail, requireSarvamConfig } from "./sarvam.server";
import { isRecordedGreeting } from "./transcript";
import type { AiLanguage } from "./languages";
import { aiNumbers } from "./test-people.server";
import { aiSettings } from "./settings.server";
import {
  BRIDGE_STALE_SECONDS,
  bridgeBusy,
  freeLines,
  heldAtRestart,
  lineFor,
  matchAiCall,
  readBridgeConfig,
  testCallOn,
  type BridgeCallRow,
  type BridgeConfig,
  type BridgeEvent,
  type BridgeLine,
} from "./bridge-rules";
import { FORMER_AI_EXTENSIONS, PRODUCTIVE_EXTRA_EXTENSIONS } from "./productive-rules";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- table newer than generated types
const db = () => getSupabaseAdmin() as any;

/** The bridge gives up on us after 20 s; never dial a borrower later than this. */
const DIAL_DEADLINE_MS = 14_000;

const COLS =
  "id, phone, status, created_at, bridge_id, bridge_started_at, bridge_ended_at, bridge_line, client_id, debtor_id, dial_mode";
type Row = BridgeCallRow & {
  client_id: string;
  debtor_id: string | null;
  dial_mode?: string | null;
};

async function recentCalls(): Promise<Row[]> {
  const since = new Date(Date.now() - 2 * BRIDGE_STALE_SECONDS * 1000).toISOString();
  const { data, error } = await db()
    .from("ai_calls")
    .select(COLS)
    .gt("created_at", since)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(`AI calls could not be read: ${error.message}`);
  return (data ?? []) as Row[];
}

/** How many more AI calls may start now: one per free line (none set up = one at a time is the
 *  AI service's own business). */
export async function bridgeFreeLines(): Promise<number> {
  const cfg = readBridgeConfig(process.env);
  if (!cfg) return 1;
  return freeLines(await recentCalls(), Date.now(), cfg);
}

export async function testCallRunning(): Promise<boolean> {
  return testCallOn(await recentCalls(), Date.now());
}

/** For placeAiCall: don't ask the AI service for a call the bridge would refuse. */
export async function assertBridgeFree(): Promise<void> {
  if ((await bridgeFreeLines()) < 1)
    throw new Error("Every AI line is busy or has just ended a call. Try again in a minute.");
}

/** The AI's extension and queue must be nobody else's: a borrower answered in a team's queue
 *  could reach a person instead of the AI, or the team's borrower could reach the AI. */
async function assertExtensionIsTheAis(extension: string): Promise<void> {
  const { data, error } = await db()
    .from("agents")
    .select("id")
    .eq("agent_extension", extension)
    .limit(1);
  if (error) throw new Error("Could not check the AI's extensions.");
  if (data?.length) throw new Error(`Extension ${extension} belongs to a person.`);
}

/** The extensions that belong to the AI: never to be given to a person. */
export function aiExtensions(): Set<string> {
  const lines = readBridgeConfig(process.env)?.lines ?? [];
  return new Set([...lines.map((l) => l.extension), ...PRODUCTIVE_EXTRA_EXTENSIONS]);
}

const formerOut = new Set<string>();
let linesChecked = { at: 0, problem: null as string | null };

/** Why no AI call may start for any company, or null. Asked before an account is taken off the list:
 *  on 2026-12-23 four AI extensions were given to people and 380 accounts were used up as "failed". */
export async function aiLinesProblem(): Promise<string | null> {
  if (Date.now() - linesChecked.at < 15_000) return linesChecked.problem;
  let problem: string | null = null;
  const line = readBridgeConfig(process.env)?.lines[0];
  try {
    if (line) {
      await Promise.all([
        assertLineIsTheAis(line),
        ...PRODUCTIVE_EXTRA_EXTENSIONS.map((e) => assertExtensionIsTheAis(e)),
      ]);
      const pd = getTelephonyProvider().predictive;
      for (const e of FORMER_AI_EXTENSIONS) {
        if (!pd || formerOut.has(e)) continue;
        await pd.logoutQueue(e, line.queue);
        formerOut.add(e);
        console.log(`[ai-bridge] ${e} is out of the AI's queue`);
      }
    }
  } catch (e) {
    console.warn(`[ai-bridge] AI calls held: ${e instanceof Error ? e.message : String(e)}`);
    problem = "The AI's phones are not ready. Contact SamvadX if this does not clear.";
  }
  linesChecked = { at: Date.now(), problem };
  return problem;
}

/** An ordinary AI call is one borrower for one extension: take Productive Dial's extra
 *  extensions out of the queue first, or the calling service could hand the borrower to one. */
async function leaveExtrasOut(queue: string): Promise<void> {
  const pd = getTelephonyProvider().predictive;
  if (!pd) return;
  await Promise.all(
    PRODUCTIVE_EXTRA_EXTENSIONS.map((extension) =>
      pd.logoutQueue(extension, queue).catch(() => undefined),
    ),
  );
}

async function assertLineIsTheAis(line: BridgeLine): Promise<void> {
  const [agent, team] = await Promise.all([
    db().from("agents").select("id").eq("agent_extension", line.extension).limit(1),
    db().from("teams").select("id").eq("predictive_queue", line.queue).limit(1),
  ]);
  if (agent.error || team.error) throw new Error("Could not check the AI's extension and queue.");
  if (agent.data?.length) throw new Error(`Extension ${line.extension} belongs to a person.`);
  if (team.data?.length) throw new Error(`Queue ${line.queue} belongs to a team.`);
}

export async function bridgeDial(cfg: BridgeConfig, e: BridgeEvent): Promise<void> {
  const began = Date.now();
  const line = lineFor(cfg, e.line);
  if (!line) throw new Error(`Line ${e.line} is not one of the AI's lines.`);
  const rows = await recentCalls();
  if (bridgeBusy(rows, began, line, cfg.lines[0]))
    throw new Error(`AI line ${line.extension} is on a call or has just ended one.`);
  // A Productive Dial call is never dialled from here: its borrower is already ringing.
  const call = matchAiCall(
    rows.filter((r) => r.dial_mode !== "productive"),
    e.number,
    began,
  ) as Row | null;
  if (!call) throw new Error("SamvadX did not start an AI call to this number.");

  // Claimed once: a repeated request can't dial the borrower twice.
  const { data: claimed, error: claimError } = await db()
    .from("ai_calls")
    .update({
      bridge_id: e.bridgeId,
      bridge_started_at: new Date().toISOString(),
      bridge_line: line.extension,
    })
    .eq("id", call.id)
    .is("bridge_id", null)
    .select("id");
  if (claimError || !claimed?.length) throw new Error("This AI call is already being dialled.");

  let ledgerId = "";
  let inQueue = false;
  const prov = getTelephonyProvider();
  try {
    const pd = prov.predictive;
    if (!pd) throw new Error("This calling service can't ring the borrower first.");
    const [dnc, paused, pilotNumbers, company] = await Promise.all([
      doNotCallSet(call.client_id, [call.phone]),
      pausedServices(call.client_id),
      aiNumbers(call.client_id, requireSarvamConfig().pilotNumbers, call.debtor_id),
      aiSettings(call.client_id),
      assertLineIsTheAis(line),
    ]);
    const refusal = aiCallRefusal({
      company,
      phone: call.phone,
      pilotNumbers,
      onDoNotCall: dnc.size > 0,
      callingPaused: paused.has("calling"),
      demo: call.dial_mode === "demo",
      now: new Date(),
    });
    if (refusal) throw new Error(AI_REFUSAL_MESSAGE[refusal]);

    const prepared = await prepareCall({
      clientId: call.client_id,
      provider: prov.name,
      agent: { id: "", phone: "", extension: line.extension },
      debtorPhone: call.phone,
      refId: call.id,
      debtorId: call.debtor_id,
      // Only the numbers kept for the AI (user, 2026-12-23): agents' numbers are never used.
      kind: "ai",
      predictive: { queue: line.queue },
    });
    ledgerId = prepared.ledgerId;
    await db()
      .from("ai_calls")
      .update({ ledger_id: ledgerId || null })
      .eq("id", call.id);
    await updateLedger(ledgerId, { provider_call_id: ledgerId });

    await leaveExtrasOut(line.queue);
    await pd.loginQueue(line.extension, line.queue);
    inQueue = true;
    if (Date.now() - began > DIAL_DEADLINE_MS || (await hasEnded(call.id)))
      throw new Error("Too late: the AI's side has already gone.");
    await pd.startCall({
      extension: line.extension,
      queue: line.queue,
      debtorNumber: call.phone,
      requestId: ledgerId || call.id,
      callerId: prepared.callerId,
      callerPrefix: prepared.callerPrefix,
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    await updateLedgerIfOpen(ledgerId, {
      ended_at: new Date().toISOString(),
      status: "failed",
      vendor_events: `start refused: ${reason}`.slice(0, 500),
    });
    if (inQueue) await leaveQueue(line);
    await db()
      .from("ai_calls")
      .update({ failure_reason: reason.slice(0, 500), bridge_ended_at: new Date().toISOString() })
      .eq("id", call.id);
    throw err;
  }
  // The AI's side went away while the borrower was being dialled: its "ended" found nothing to hang
  // up yet, so do it here. Outside the try: the call was placed.
  if (await hasEnded(call.id)) await dropLine(line, ledgerId, false);
}

/** AI Productive Dial: ring the borrower now, into the AI's own queue on its first line. The AI
 *  call itself starts only when they pick up (bridgeAnswered). Same checks as any call. */
export async function productiveDial(aiCallId: string): Promise<void> {
  const cfg = readBridgeConfig(process.env);
  const line = cfg?.lines[0];
  if (!line) throw new Error("The AI line is not set up on the server.");
  const { data } = await db().from("ai_calls").select(COLS).eq("id", aiCallId).maybeSingle();
  const call = data as Row | null;
  if (!call) throw new Error("The AI call's record is missing.");
  const prov = getTelephonyProvider();
  const pd = prov.predictive;
  if (!pd) throw new Error("This calling service can't ring the borrower first.");
  const [dnc, paused, pilotNumbers, company] = await Promise.all([
    doNotCallSet(call.client_id, [call.phone]),
    pausedServices(call.client_id),
    aiNumbers(call.client_id, requireSarvamConfig().pilotNumbers, call.debtor_id),
    aiSettings(call.client_id),
    assertLineIsTheAis(line),
    ...PRODUCTIVE_EXTRA_EXTENSIONS.map((extension) => assertExtensionIsTheAis(extension)),
  ]);
  const refusal = aiCallRefusal({
    company,
    phone: call.phone,
    pilotNumbers,
    onDoNotCall: dnc.size > 0,
    callingPaused: paused.has("calling"),
    now: new Date(),
  });
  if (refusal) throw new Error(AI_REFUSAL_MESSAGE[refusal]);
  const prepared = await prepareCall({
    clientId: call.client_id,
    provider: prov.name,
    agent: { id: "", phone: "", extension: line.extension },
    debtorPhone: call.phone,
    refId: call.id,
    debtorId: call.debtor_id,
    kind: "ai",
    predictive: { queue: line.queue },
  });
  const ledgerId = prepared.ledgerId;
  await db()
    .from("ai_calls")
    .update({ ledger_id: ledgerId || null, bridge_line: line.extension })
    .eq("id", call.id);
  await updateLedger(ledgerId, { provider_call_id: ledgerId });
  try {
    // Every AI extension stays in the queue between calls, like agents on Productive Dial: whoever
    // picks up goes to a free one.
    await pd.loginQueue(line.extension, line.queue);
    await Promise.all(
      PRODUCTIVE_EXTRA_EXTENSIONS.map((extension) =>
        pd
          .loginQueue(extension, line.queue)
          .catch((e: unknown) =>
            console.warn(
              `[ai-bridge] ${extension} not in queue: ${e instanceof Error ? e.message : String(e)}`,
            ),
          ),
      ),
    );
    await pd.startCall({
      extension: line.extension,
      queue: line.queue,
      debtorNumber: call.phone,
      requestId: ledgerId || call.id,
      callerId: prepared.callerId,
      callerPrefix: prepared.callerPrefix,
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    await updateLedgerIfOpen(ledgerId, {
      ended_at: new Date().toISOString(),
      status: "failed",
      vendor_events: `start refused: ${reason}`.slice(0, 500),
    });
    throw err;
  }
}

/** The gateway has a Productive Dial borrower on the line: start the AI call for them. Only a
 *  borrower SamvadX is ringing right now is accepted, so nobody else hears an account's details. */
type ProductiveRow = {
  id: string;
  phone: string;
  status: string;
  language: AiLanguage;
  variables: Record<string, string>;
  ledger_id: string | null;
};

/** The Productive Dial call SamvadX is ringing this number for, not yet picked up. */
async function ringingFor(number: string): Promise<ProductiveRow | null> {
  const { data, error } = await db()
    .from("ai_calls")
    .select("id, phone, status, language, variables, ledger_id")
    .eq("phone", number)
    .eq("dial_mode", "productive")
    .is("bridge_id", null)
    .in("status", ["dialling", "requested", "placed"])
    .gt("created_at", new Date(Date.now() - 3 * 60_000).toISOString())
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);
  return ((data ?? []) as ProductiveRow[])[0] ?? null;
}

/** The AI service's call for a Productive Dial borrower reached the gateway before they picked
 *  up: the gateway holds it unanswered while this says yes. */
export async function bridgeWaiting(e: BridgeEvent): Promise<void> {
  const call = await ringingFor(e.number);
  if (!call || call.status === "dialling")
    throw new Error("SamvadX is not ringing this number for the AI.");
}

/** The gateway has a Productive Dial borrower on the line. The AI's call was asked for when they
 *  started ringing; only if that failed is it asked for now. Only a borrower SamvadX is ringing
 *  right now is accepted, so nobody else hears an account's details. */
export async function bridgeAnswered(cfg: BridgeConfig, e: BridgeEvent): Promise<void> {
  if (!lineFor(cfg, e.line) && !PRODUCTIVE_EXTRA_EXTENSIONS.includes(e.line ?? ""))
    throw new Error(`Line ${e.line} is not one of the AI's lines.`);
  const call = await ringingFor(e.number);
  if (!call) throw new Error("SamvadX is not ringing this number for the AI.");
  const { data: claimed, error } = await db()
    .from("ai_calls")
    .update({
      bridge_id: e.bridgeId,
      bridge_started_at: new Date().toISOString(),
      ...(call.status === "dialling" ? { status: "requested" } : {}),
    })
    .eq("id", call.id)
    .is("bridge_id", null)
    .select("id");
  if (error) throw new Error(error.message);
  if (!claimed?.length) throw new Error("This pick-up is already joined.");
  if (call.ledger_id)
    await updateLedgerIfOpen(call.ledger_id, {
      status: "connected",
      answered_at: new Date().toISOString(),
    }).catch(() => undefined);
  if (call.status === "dialling") await askVendor(call.id, call);
}

/** The first seconds of a long greeting, before the AI joins. True: a recorded message, saved as a
 *  voicemail, and the gateway hangs up. The gateway waits 4 s at most, then lets the AI join. */
export async function bridgeHeard(e: BridgeEvent, pcm: Buffer): Promise<boolean> {
  if (!process.env.GROQ_API_KEY) return false;
  const began = Date.now();
  const { data } = await db()
    .from("ai_calls")
    .select("id")
    .eq("bridge_id", e.bridgeId)
    .eq("phone", e.number)
    .is("bridge_ended_at", null)
    .maybeSingle();
  const call = data as { id: string } | null;
  if (!call) return false;
  const { transcribe } = await import("./live.server");
  const heard = await transcribe(pcm, null, 2_500);
  const recorded = isRecordedGreeting(heard);
  const took = Date.now() - began;
  console.info(`[ai-bridge] heard ${call.id}: ${recorded ? "recorded" : "person"} in ${took} ms`);
  // Too slow: the gateway may already have let the AI join, which then records the call itself.
  if (!recorded || took > 3_000) return false;
  // 8 kHz, two bytes a sample.
  await recordHeardVoicemail(call.id, heard.slice(0, 500), Math.round(pcm.length / 16_000));
  return true;
}

export async function bridgeEnded(cfg: BridgeConfig, e: BridgeEvent): Promise<void> {
  // First "ended" only; the bridge repeats it when our answer gets lost.
  const { data, error } = await db()
    .from("ai_calls")
    .update({ bridge_ended_at: new Date().toISOString() })
    .eq("bridge_id", e.bridgeId)
    .eq("phone", e.number)
    .is("bridge_ended_at", null)
    .select("ledger_id, bridge_line, dial_mode");
  if (error) throw new Error(error.message);
  const row = (
    data as
      { ledger_id: string | null; bridge_line: string | null; dial_mode: string | null }[] | null
  )?.[0];
  if (!row) return;
  // The line the call was dialled on, as recorded; else the one the bridge names.
  const line = lineFor(cfg, row.bridge_line ?? e.line);
  // On Productive Dial the line stays in its queue: other borrowers are still ringing for it.
  if (line) await dropLine(line, row.ledger_id, e.joined, row.dial_mode !== "productive");
}

/** The bridge has just restarted: every call it held is over, but their "ended" never came. Close
 *  them, end the borrower's side if it is still up and free their lines (restart at 14:57 on
 *  2026-12-22 held line 8612 for ten minutes and three accounts were never rung). */
export async function bridgeRestarted(cfg: BridgeConfig): Promise<number> {
  const rows = heldAtRestart(await recentCalls(), Date.now());
  let closed = 0;
  for (const r of rows) {
    const { data } = await db()
      .from("ai_calls")
      .update({ bridge_ended_at: new Date().toISOString() })
      .eq("id", r.id)
      .is("bridge_ended_at", null)
      .select("ledger_id");
    const row = (data as { ledger_id: string | null }[] | null)?.[0];
    if (!row) continue;
    closed++;
    const line = lineFor(cfg, r.bridge_line ?? null);
    if (line)
      await dropLine(line, row.ledger_id, false).catch((e: unknown) =>
        console.warn(`[ai-bridge] restart clean-up: ${e instanceof Error ? e.message : String(e)}`),
      );
  }
  if (closed) console.warn(`[ai-bridge] bridge restarted: closed ${closed} AI call(s) it held`);
  return closed;
}

async function hasEnded(aiCallId: string): Promise<boolean> {
  const { data } = await db()
    .from("ai_calls")
    .select("bridge_ended_at")
    .eq("id", aiCallId)
    .maybeSingle();
  return !!(data as { bridge_ended_at: string | null } | null)?.bridge_ended_at;
}

/** Stop the borrower's phone ringing (or end a call still up) and take the AI out of its queue. */
async function dropLine(
  line: BridgeLine,
  ledgerId: string | null,
  joined: boolean,
  leave = true,
): Promise<void> {
  const ledger = ledgerId ? await ledgerByProviderCallId(ledgerId).catch(() => null) : null;
  // A row closed with no vendor call id was closed by our own 45 s clean-up (openPredictiveCalls),
  // not by the provider: the phone may still be ringing.
  if (ledger && (!ledger.ended_at || !ledger.vendor_callid)) {
    // Never answered: our side gave up, so the provider's "failed" is recorded as cancelled.
    const answered = joined || !!ledger.answered_at;
    if (!answered && !ledger.ended_at) await updateLedger(ledger.id, { ended_by: "agent" });
    await getTelephonyProvider().hangup(ledger.id, {
      agentHandle: line.extension,
      remotePhone: ledger.remote_phone,
      direction: "outbound",
      prefix: await didPrefix(ledger.did_id).catch(() => null),
    });
    await updateLedgerIfOpen(ledger.id, {
      ended_at: new Date().toISOString(),
      status: answered ? "completed" : "canceled",
    });
  }
  if (leave) await leaveQueue(line);
}

async function leaveQueue(line: BridgeLine): Promise<void> {
  await getTelephonyProvider()
    .predictive?.logoutQueue(line.extension, line.queue)
    .catch((e: unknown) =>
      console.warn(`[ai-bridge] queue logout: ${e instanceof Error ? e.message : String(e)}`),
    );
}
