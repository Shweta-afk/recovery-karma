// Drives a single agent-initiated call through the real engine machinery: a simulated
// provider emits ring → answer events, the call-machine advances the state, and each state
// maps to the coarse ActiveCall phase (ringing/connected/ended) the UI already renders.
//
// This replaces the old blind `setTimeout(() => phase = "connected", 3000)`. When a real SIP
// provider is wired, the same flow carries real ring/answer/no-answer events with no UI change.
// Manual dials use the sim's `manual` hint (always connect, no auto-hangup — the agent ends it).
//
// Supports both "local" (simulator) and "server" (real provider) modes.
import { useCallback, useEffect, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import { useTransition } from "react";
import { toast } from "sonner";
import { useAuth } from "@/lib/auth";
import {
  isPhoneInCall,
  phoneStillOnCallSince,
  requestPhoneReconnect,
  waitForPhone,
} from "@/lib/telephony/phone-status";
import { getAccessToken } from "@/lib/access-token";
import { applyEvent, isTerminal } from "@/lib/telephony/call-machine";
import { createSimProvider, type SimProvider } from "@/lib/telephony/sim-provider";
import type { CallState, TelephonyEvent } from "@/lib/telephony/types";
import { toCallPhase } from "./live-adapter";
import { isSameCall } from "./same-call";
import {
  startCall as serverStartCall,
  hangupCall as serverHangupCall,
  abandonDial as serverAbandonDial,
  getCallStatus as serverGetCallStatus,
} from "@/lib/telephony/server";
import type { CallStatus } from "@/lib/telephony/types";
// Type-only (erased) — avoids a runtime cycle with the route module that imports this hook.
import type { ActiveCall, QueueDebtor } from "@/routes/dashboard.call-queue";

const TICK_MS = 500;
/** How often the browser asks the server what the provider last said about this call. */
const STATUS_POLL_MS = 4000;
/** Stop asking after this long with no status at all: status only arrives through the provider's
 *  webhook, and polling a call nobody reports on just loads the database (2026-11-03). */
const STATUS_POLL_GIVE_UP_MS = 3 * 60_000;
/** The provider's own fetchWithTimeout bounds server→provider; this bounds browser→our
 * server, so a stall anywhere in the chain (not just at the provider) still surfaces as an
 * error instead of leaving the call stuck on "ringing" with no explanation. */
const START_CALL_TIMEOUT_MS = 20_000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms / 1000}s`)), ms),
    ),
  ]);
}

/** The coarse provider status maps onto the call-machine's state vocabulary. */
function callStateFor(status: CallStatus): CallState {
  switch (status) {
    case "ringing":
      return "ringing";
    case "connected":
      return "connected";
    case "no_answer":
      return "no_answer";
    case "busy":
      return "busy";
    case "completed":
      return "completed";
    default:
      return "failed";
  }
}

export interface DialOptions {
  /** Override the agent leg (the number the provider rings first). Defaults to the signed-in agent. */
  agentPhone?: string;
  /** DID shown to the debtor as caller ID. Only honoured for Manual Dial, and only if it is one of
   *  the company's Manual Dial numbers; other calls rotate over their portfolio's numbers. */
  callerId?: string;
  /** Placed from the Manual Dial dock (uses the Manual Dial numbers even with a loan ID). */
  manual?: boolean;
}

export interface UseSingleCall {
  /** Begin a fresh outbound dial: rings, then connects, driven by provider events. */
  dial: (debtor: QueueDebtor, opts?: DialOptions) => void;
  /** Agent ends the call → phase "ended" (also tells the provider to drop the leg).
   * `providerCallId` lets a hook instance that did not place the call (e.g. the floating call
   * bar, or Call Queue ending a call dialled from the Manual Dial dock) still drop it. */
  /** `source` says what ended the call (recorded on the ledger as end_source, 2026-12-22). */
  hangup: (providerCallId?: string, source?: string) => void;
  /** Tear down any in-flight sim/timer without touching the ActiveCall UI state. */
  reset: () => void;
}

export interface UseSingleCallArgs {
  mode?: "local" | "server";
  agentPhone?: string;
}

/** Sentinel used when the signed-in agent has no `agents.agent_phone` configured. Never a
 * real number the provider can ring — dial() refuses to place a server-mode call with this,
 * rather than silently sending a placeholder every unconfigured agent would otherwise share. */
const NO_AGENT_PHONE = "agent-self";

/**
 * The provider id of the most recent server-mode call placed from ANY instance of this hook.
 *
 * Several components each own a useSingleCall (Call Queue, the Manual Dial dock, the floating
 * call bar). A call started on Call Queue keeps being polled after the agent minimises it and
 * leaves the page (see the unmount note below), so the poll must know when a newer call has
 * replaced it — otherwise it would write the old call's status onto the new one.
 */
let latestServerCallId: string | null = null;

/**
 * Cancel-before-the-call-id-exists, across hook instances. A call placed from the Manual Dial
 * dock and ended from Call Queue or the floating bar while it was still starting (no provider id
 * yet) used to flag only the ENDING instance, which never dials — so the screen said "ended"
 * while the call went on ringing, connected, and could no longer be hung up from the app.
 * `dialSeq` numbers each server dial; `cancelledSeq` is the one the agent asked to stop.
 */
let dialSeq = 0;
let cancelledSeq = 0;

/**
 * The server request of the last dial placed from ANY instance. A new dial waits for it to finish
 * before asking the server for its own call (2026-12-01). Starting a call takes several seconds;
 * agents on Progressive Dial saved "No answer" and moved on before it came back, so the next
 * borrower's request overtook it and the previous borrower's phone rang while the screen showed
 * the next one (Aditi, 1 Dec 15:39–15:41: every dial landed 5–14 s after its form was saved).
 */
let inflightDial: Promise<unknown> = Promise.resolve();

/** One-time token per server dial (telephony/server.ts abandonDial). */
function newDialToken(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Tell the server this dial must never ring (refused if not placed yet, ended if it was). */
function abandon(dialToken: string): void {
  void (async () => {
    try {
      await serverAbandonDial({ data: { accessToken: await getAccessToken(), dialToken } });
    } catch (err) {
      console.warn("[single-call] could not abandon a late dial:", err);
    }
  })();
}

/** Tells the browser phone (browser-phone.tsx HANG_UP_EVENT) to drop the agent's own leg. */
function hangUpBrowserPhone(reason = "app_end") {
  if (typeof window === "undefined") return;
  const pressedAt = Date.now();
  window.dispatchEvent(new CustomEvent("samvadx:hang-up", { detail: { reason } }));
  // The screen says "ended" at once; make sure the phone really let go. If it is still on the
  // call a moment later (a hang-up that lost a race with the answer), ask once more, and tell
  // the agent rather than leave the borrower in their ear unnoticed (2026-12-07).
  setTimeout(() => {
    // Only the call End was pressed on — never the next one Progressive Dial may already have up.
    if (!phoneStillOnCallSince(pressedAt)) return;
    window.dispatchEvent(new CustomEvent("samvadx:hang-up"));
    setTimeout(() => {
      if (phoneStillOnCallSince(pressedAt)) {
        toast.error(
          "Your phone is still on the call. Press the red button on the phone (bottom right) to hang up.",
          { duration: 10_000 },
        );
      }
    }, 3000);
  }, 2500);
}

export function useSingleCall(
  setActiveCall: Dispatch<SetStateAction<ActiveCall | null>>,
  args?: UseSingleCallArgs,
): UseSingleCall {
  const { user } = useAuth();
  const mode = args?.mode ?? "local";
  const agentPhone = args?.agentPhone ?? user?.agentPhone ?? NO_AGENT_PHONE;
  const simRef = useRef<SimProvider | null>(null);
  const unsubRef = useRef<(() => void) | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stateRef = useRef<CallState>("queued");
  const pidRef = useRef<string | null>(null);
  const [isPending, startTransition] = useTransition();
  // clearInterval only stops FUTURE ticks — it does nothing to a poll that's already mid-await
  // when hangup() fires. That poll still resolves afterward and calls setActiveCall with
  // whatever status it already had in flight, silently reasserting "connected" right after the
  // user just ended the call. Checked right after every await in the poll loop, before any
  // state update; reset() raises it, dial() lowers it for the call it's about to start.
  const stoppedRef = useRef(true);
  // Set when hangup() is clicked (Cancel or End Call) before pidRef exists yet — dial() is
  // still awaiting serverStartCall/sim.startCall, so there's no provider leg to drop. Without
  // this, hangup() used to just return and do nothing, which read as "the button doesn't
  // work" whenever an agent cancelled quickly (the ringing screen's Cancel button is the most
  // common way to hit this — it appears the instant dial() fires, well before the network
  // round-trip that assigns pidRef.current resolves). Checked once dial() actually gets a
  // provider id, so the leg is hung up the moment it exists instead of ringing on unattended.
  const cancelPendingRef = useRef(false);

  const reset = useCallback(() => {
    stoppedRef.current = true;
    cancelPendingRef.current = false;
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    unsubRef.current?.();
    unsubRef.current = null;
    simRef.current = null;
    pidRef.current = null;
    stateRef.current = "queued";
  }, []);

  const dial = useCallback(
    (debtor: QueueDebtor, opts?: DialOptions) => {
      // Use provided phone (manual dial) or fall back to auth context phone
      const phoneToUse = opts?.agentPhone ?? agentPhone;

      if (mode === "server" && phoneToUse === NO_AGENT_PHONE) {
        toast.error(
          "You don't have a phone number on file — ask an admin to set your Agent Number under Admin → Users before you can dial.",
        );
        return;
      }

      reset();

      if (mode === "server") {
        // Server mode: call real provider via server function
        stateRef.current = "dialing";
        const seq = ++dialSeq;
        const dialToken = newDialToken();
        // The caller (startCall in the route) always seeds ActiveCall before dialling, so
        // `c` is non-null here. The old fallback built a differently-shaped object that was
        // not an ActiveCall at all — leave the state alone rather than corrupt it.
        setActiveCall((c) => (c ? { ...c, phase: "ringing" } : c));
        // SkyCRM rings the agent's own extension first; the browser phone (browser-phone.tsx)
        // answers that ring by itself when it follows this event.
        window.dispatchEvent(new CustomEvent("samvadx:dial-started"));

        startTransition(async () => {
          try {
            // SkyCRM rings the agent's browser phone first and refuses the call (SX-3106) while
            // it isn't connected — e.g. right after a reload. Give it a few seconds to connect.
            if (!(await waitForPhone(8000))) {
              throw new Error(
                'Your phone isn\'t connected yet — wait until the green "Phone … ready" shows at the bottom right, then call again.',
              );
            }
            const accessToken = await getAccessToken();
            // One dial at a time, across every screen (see inflightDial).
            const previous = inflightDial;
            let release: () => void = () => {};
            inflightDial = new Promise<void>((r) => (release = r));
            await withTimeout(
              previous.catch(() => {}),
              START_CALL_TIMEOUT_MS,
              "Waiting for the last call",
            ).catch(() => {});
            // The agent moved on (a newer dial, or Cancel) while this one waited: don't place it.
            if (seq !== dialSeq || cancelPendingRef.current || cancelledSeq === seq) {
              release();
              if (seq === dialSeq) {
                cancelPendingRef.current = false;
                reset();
              }
              return;
            }
            const place = async () =>
              withTimeout(
                serverStartCall({
                  data: {
                    accessToken: await getAccessToken(),
                    callLogId: debtor.id,
                    agentNumber: phoneToUse,
                    debtorNumber: debtor.phone,
                    callerId: opts?.callerId,
                    manual: opts?.manual,
                    aiScore: debtor.aiScore,
                    dialToken,
                  },
                }),
                START_CALL_TIMEOUT_MS,
                "Starting the call",
              );
            let result: Awaited<ReturnType<typeof place>>;
            try {
              try {
                result = await place();
              } finally {
                release();
              }
            } catch (first) {
              // SkyCRM says the phone isn't registered although it looked ready here (a
              // registration lost on their side, 2026-11-16): reconnect the phone and try once
              // more before telling the agent.
              const text = first instanceof Error ? first.message : String(first);
              if (!/SX-3106/.test(text) || cancelPendingRef.current || cancelledSeq === seq) {
                throw first;
              }
              toast("Reconnecting your phone…", { duration: 4000 });
              requestPhoneReconnect();
              await new Promise((r) => setTimeout(r, 1500));
              if (!(await waitForPhone(12000))) throw first;
              result = await place();
            }
            void accessToken;
            // A newer call was started (here or on another screen) while this one was being
            // placed: this borrower is no longer on screen, so end the call at once instead of
            // letting it ring through to the agent under someone else's name.
            if (seq !== dialSeq) {
              console.warn(
                `[single-call] call to ${debtor.id} came back after the agent moved on — ending it`,
              );
              // Through abandon, not a plain hang-up: the server won't hang up by extension while
              // the agent is already on the newer call (that would cut the live conversation).
              abandon(dialToken);
              return;
            }
            pidRef.current = result.providerCallId;
            latestServerCallId = result.providerCallId;
            // Recorded on the call straight away (not only once a status arrives) so any
            // other screen can hang this call up by id.
            setActiveCall((c) =>
              c && c.debtor.id === debtor.id && !c.providerCallId
                ? { ...c, providerCallId: result.providerCallId }
                : c,
            );
            if (cancelPendingRef.current || cancelledSeq === seq) {
              // The agent hit Cancel/End Call while this was still in flight — drop the leg
              // now that it actually exists instead of leaving it ringing unattended, and
              // never start polling a call we've already told the UI is over.
              cancelPendingRef.current = false;
              stoppedRef.current = true;
              serverHangupCall({
                data: {
                  accessToken,
                  providerCallId: result.providerCallId,
                  source: "cancelled_before_connect",
                },
              }).catch((err) => {
                const msg = err instanceof Error ? err.message : String(err);
                console.error("Failed to hang up call cancelled before it connected:", msg);
              });
              reset();
              return;
            }
            stoppedRef.current = false;
            // The provider reports progress out-of-band (webhook, or the server's fallback
            // poll of the call-records API). A single agent call belongs to no DialerRun, so
            // nothing pushes those events at this component — poll the server for the latest
            // status instead, matching on either id the provider might report back.
            const pollStartedAt = Date.now();
            let sawStatus = false;
            let sawConnected = false;
            timerRef.current = setInterval(async () => {
              // A newer call has been placed (possibly from another screen): this one is no
              // longer what the agent is looking at.
              if (latestServerCallId !== result.providerCallId || seq !== dialSeq) {
                reset();
                return;
              }
              if (!sawStatus && Date.now() - pollStartedAt > STATUS_POLL_GIVE_UP_MS) {
                if (timerRef.current) clearInterval(timerRef.current);
                timerRef.current = null;
                return;
              }
              // Fresh token every poll: the interval can outlive the one the call started with.
              const status = await serverGetCallStatus({
                data: {
                  accessToken: await getAccessToken(),
                  keys: [result.providerCallId, debtor.id],
                },
              }).catch(() => null);
              // hangup() (or a fresh dial) may have run while this request was in flight —
              // stoppedRef catches that even though clearInterval already fired, since
              // clearInterval only prevents the NEXT tick, not this one finishing late.
              if (stoppedRef.current || !status) return;
              if (latestServerCallId !== result.providerCallId || seq !== dialSeq) return;
              sawStatus = true;
              if (status.status === "connected") sawConnected = true;
              // The server says the call ended, but the agent's browser phone is still connected:
              // SkyCRM sent an early end record for a call that is still going (phone-status.ts).
              // Keep the call screen open with its End button; the phone's own hang-up ends it.
              if (status.status !== "ringing" && status.status !== "connected" && isPhoneInCall()) {
                console.warn(
                  `[single-call] server says "${status.status}" but the browser phone is still in the call — keeping it open`,
                );
                setActiveCall((c) =>
                  c && isSameCall(c, debtor.id, result.providerCallId)
                    ? {
                        ...c,
                        phase: c.phase === "ended" ? "ended" : "connected",
                        providerCallId: result.providerCallId,
                      }
                    : c,
                );
                reset();
                return;
              }
              const phase = toCallPhase(callStateFor(status.status));
              setActiveCall((c) =>
                c && isSameCall(c, debtor.id, result.providerCallId)
                  ? {
                      ...c,
                      // An ended call never comes back to life: a late "ringing"/"connected"
                      // answer (or the agent having already pressed End) must not reopen it.
                      // …and a call the agent marked Answered isn't put back to "ringing":
                      // SkyCRM keeps reporting ringing until the call ends.
                      phase:
                        c.phase === "ended"
                          ? "ended"
                          : c.phase === "connected" && phase === "ringing"
                            ? "connected"
                            : phase,
                      providerCallId: result.providerCallId,
                      // Keep any URL we already have: the provider publishes recordings
                      // asynchronously, so a later poll can report none.
                      recordingUrl: status.recordingUrl ?? c.recordingUrl,
                    }
                  : c,
              );
              if (status.status === "failed" && !sawConnected) {
                // Provider accepted the dial (no throw above, a call id was issued) but the
                // call never actually connected — the "200 OK, agent leg never rings" pattern:
                // silent without this, since the poll loop otherwise just reset()s with no
                // feedback.
                toast.error(
                  "Call didn't connect — the provider accepted the request but the line never rang. Check the agent's number matches the telephony account exactly.",
                );
              }
              if (status.status !== "ringing" && status.status !== "connected") reset();
            }, STATUS_POLL_MS);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("Failed to start call:", msg);
            // We stopped waiting, but the request may still reach the server — during a server
            // restart dials were held up to 2 minutes and then rang a borrower the agent had moved
            // past (2026-12-01, Gaurav 17:13 → 17:15). Abandon it so it is never placed late.
            const timedOut = /timed out after/i.test(msg);
            if (timedOut) abandon(dialToken);
            // The agent has already moved on to another call: this failure isn't theirs to see,
            // and closing "the call on screen" here would close the NEW one.
            if (seq !== dialSeq) return;
            // The caller's own toast (e.g. "Calling X…") fires synchronously, right after
            // dial() is invoked — well before this async API call has resolved either way,
            // so it can never actually report failure. This is the ONLY place that learns
            // the real outcome, so it has to be the one to tell the agent, or a failed dial
            // silently looks identical to a successful one until the call just ends itself.
            // A timeout may still have placed the call, so that one ends normally and the
            // agent records what happened. Anything else is the server REFUSING the dial
            // (do-not-call, calling hours, lines busy…): nothing was dialled, so close the call
            // instead of opening a disposition. Agents were saving "No answer" for calls that
            // never happened (5 in a row to a do-not-call number, 2026-11-11).
            // A timed-out dial has just been abandoned above, so it was not (or no longer) placed:
            // close it like a refused one rather than asking for a disposition.
            if (timedOut) {
              toast.error("The call took too long to start and was cancelled — call again.", {
                duration: 8000,
              });
              setActiveCall((c) => (c && !c.providerCallId ? null : c));
            } else {
              toast.error(`Call not placed: ${msg}`, { duration: 8000 });
              setActiveCall((c) => (c && !c.providerCallId ? null : c));
            }
            reset();
          }
        });
      } else {
        // Local mode: use simulator (current behavior)
        const sim = createSimProvider();
        simRef.current = sim;
        stateRef.current = "dialing";
        unsubRef.current =
          sim.subscribe?.((e: TelephonyEvent) => {
            stateRef.current = applyEvent(stateRef.current, e);
            const phase = toCallPhase(stateRef.current);
            setActiveCall((c) => (c ? { ...c, phase } : c));
            if (isTerminal(stateRef.current)) reset();
          }) ?? null;
        sim
          .startCall({
            agentNumber: phoneToUse,
            debtorNumber: debtor.phone,
            callLogId: debtor.id,
            hints: { manual: true, aiScore: debtor.aiScore },
          })
          .then(({ providerCallId }) => {
            pidRef.current = providerCallId;
            if (cancelPendingRef.current) {
              cancelPendingRef.current = false;
              simRef.current?.hangup(providerCallId);
              reset();
            }
          });
        timerRef.current = setInterval(() => simRef.current?.flushDue(Date.now()), TICK_MS);
      }
    },
    [reset, setActiveCall, mode, agentPhone],
  );

  const hangup = useCallback(
    (providerCallId?: string, source = "end_button") => {
      if (mode === "server") hangUpBrowserPhone(source);
      if (!pidRef.current && providerCallId && mode === "server") {
        // This instance did not place the call — drop it by the id the call carries.
        void (async () => {
          try {
            await serverHangupCall({
              data: { accessToken: await getAccessToken(), providerCallId, source },
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("Failed to hangup call:", msg);
            toast.error(`Couldn't end the call on the line: ${msg}`);
          }
        })();
        setActiveCall((c) => (c ? { ...c, phase: "ended" } : c));
        return;
      }
      if (!pidRef.current) {
        // dial() hasn't gotten a provider id back yet (server round-trip or the sim's own
        // startCall promise still in flight) — there's no leg to drop. Used to silently return
        // here and do nothing at all, which is what made Cancel/End Call look broken: the click
        // registered, the button state didn't change, and the call kept ringing. Reflect the
        // cancel immediately and let it finish through dial()'s cancelPendingRef check above.
        cancelPendingRef.current = true;
        // Seen by whichever instance is actually placing the call (possibly another screen's).
        cancelledSeq = dialSeq;
        setActiveCall((c) => (c ? { ...c, phase: "ended" } : c));
        return;
      }

      if (mode === "server") {
        // Server mode: call hangup via server function
        startTransition(async () => {
          try {
            await serverHangupCall({
              data: {
                accessToken: await getAccessToken(),
                providerCallId: pidRef.current!,
                source,
              },
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("Failed to hangup call:", msg);
            toast.error(`Couldn't end the call on the line: ${msg}`);
          }
        });
      } else {
        // Local mode: call sim hangup
        simRef.current?.hangup(pidRef.current);
      }

      setActiveCall((c) => (c ? { ...c, phase: "ended" } : c));
      reset();
    },
    [reset, setActiveCall, mode],
  );

  // On unmount, stop a SIMULATED call, but leave a real call's status poll running. The agent
  // minimising a call and moving off Call Queue unmounts this hook; stopping the poll there
  // meant the app never learned the call had ended (the floating bar kept counting and the
  // disposition never opened). The poll writes to the layout-level call session, which is
  // still mounted, and stops itself on a final status, a newer call, or its give-up timer.
  useEffect(
    () => () => {
      if (mode !== "server") reset();
    },
    [reset, mode],
  );

  return { dial, hangup, reset };
}
