// Whether the agent's browser phone is connected to SkyCRM, shared so a dial can wait for it
// (2026-11-12). SkyCRM rings the agent's phone first; when it isn't registered SkyCRM refuses the
// call with "Unavailable" (SX-3106) — 19 times on 12 Nov, mostly agents dialling right after a
// reload, before the phone had connected.
//
// "none": no browser phone on this page (another provider, or no extension) — never block.
export type PhoneState = "none" | "connecting" | "ready";

let state: PhoneState = "none";
let myExtension: string | null = null;

/** This browser phone's own extension, so the Call Queue opens only calls SkyCRM put through to
 *  THIS agent — not one it gave a teammate from the same queue (2026-11-21). */
export function setPhoneExtension(ext: string | null): void {
  myExtension = ext?.trim() || null;
}
export function getPhoneExtension(): string | null {
  return myExtension;
}
const listeners = new Set<() => void>();

export function setPhoneState(next: PhoneState): void {
  if (next === state) return;
  state = next;
  for (const l of listeners) l();
}

export function getPhoneState(): PhoneState {
  return state;
}

/** Ask the browser phone to reconnect (SkyCRM said it isn't registered although it looked ready).
 *  The phone reports its own state as it reconnects, so waitForPhone then waits for it. */
export const PHONE_REREGISTER_EVENT = "samvadx:phone-reregister";
export function requestPhoneReconnect(): void {
  if (state === "none") return;
  window.dispatchEvent(new CustomEvent(PHONE_REREGISTER_EVENT));
}

/** Resolves true once the phone is ready (or there is no browser phone), false after `ms`. */
export function waitForPhone(ms: number): Promise<boolean> {
  if (state !== "connecting") return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      listeners.delete(check);
      resolve(ok);
    };
    const check = () => {
      if (state !== "connecting") done(true);
    };
    const timer = setTimeout(() => done(false), ms);
    listeners.add(check);
  });
}

/** Whether the browser phone is in a connected call right now (2026-11-20). SkyCRM sometimes sends
 *  a "no answer" end-of-call record seconds into a call that then carries on (Babu Gurava Vaidya,
 *  ext 8616, 20 Nov: "no answer" at 13 s, then a 5-minute conversation). The call screen closed
 *  and the agent had no End button while still talking. While this phone is still connected, the
 *  call is not over, whatever the server says; the phone's own end closes the screen
 *  (PHONE_CALL_ENDED_EVENT in call-session.tsx). */
let inCall = false;
let idleSince = Date.now();
export function setPhoneInCall(next: boolean): void {
  if (next === inCall) return;
  if (!next) idleSince = Date.now();
  inCall = next;
  for (const l of listeners) l();
}
export function isPhoneInCall(): boolean {
  return inCall;
}
/** True while the phone has stayed on one call since `since` (ms) — i.e. it has not been idle in
 *  between, so it is the same call and not the next one. */
export function phoneStillOnCallSince(since: number): boolean {
  return inCall && idleSince < since;
}

/** Muting happens on this computer's microphone, in the browser phone. Until 2026-12-04 the call
 *  screen's Mute asked the calling service to mute, turned red on its "success", and the borrower
 *  went on hearing the agent. Every mute button now goes through here and shows what the phone
 *  reports, so "muted" always means the microphone is off. */
let muted = false;
export interface PhoneControls {
  setMuted: (muted: boolean) => boolean;
  setHeld: (held: boolean) => boolean;
  sendDtmf: (key: string) => boolean;
}
let controls: PhoneControls | null = null;

/** The browser phone registers how to work it (null when it goes away). */
export function setPhoneControls(next: PhoneControls | null): void {
  controls = next;
}
/** The browser phone reports its real microphone state. */
export function setPhoneMuted(next: boolean): void {
  if (next === muted) return;
  muted = next;
  for (const l of listeners) l();
}
export function isPhoneMuted(): boolean {
  return muted;
}
/** Mute or unmute the microphone. False: nothing was changed (no call on this browser's phone). */
export function mutePhone(next: boolean): boolean {
  return controls?.setMuted(next) ?? false;
}
/** Hold, as the browser phone reports it. */
let held = false;
export function setPhoneHeld(next: boolean): void {
  if (next === held) return;
  held = next;
  for (const l of listeners) l();
}
export function isPhoneHeld(): boolean {
  return held;
}
/** Hold or resume the call on this computer. False: there was no call to hold. */
export function holdPhone(next: boolean): boolean {
  return controls?.setHeld(next) ?? false;
}
/** Press a keypad key on the live call. False: it was not sent. */
export function sendPhoneKey(key: string): boolean {
  return controls?.sendDtmf(key) ?? false;
}
/** Called whenever the phone's state, call or mute changes. Returns the unsubscribe. */
export function subscribePhone(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Seconds the browser phone has been out of a call, or null when there is no ready phone on
 *  this page (then nothing can be said about it). Productive Dial sends this so a call SkyCRM
 *  never ends doesn't keep the agent "busy" (2026-11-21). */
export function phoneIdleSeconds(): number | null {
  if (state !== "ready") return null;
  if (inCall) return 0;
  return Math.floor((Date.now() - idleSince) / 1000);
}
