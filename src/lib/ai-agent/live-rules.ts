// Pure rules for an AI call going on now (2026-12-18): cutting its sound into sentences for live
// words, and what the manager sees. I/O is in live.server.ts. Tested in scripts/ai-live.test.ts.

/** Sound from the bridge: 16-bit mono, 8 kHz. */
export const LIVE_RATE = 8000;
export const LIVE_PARTS = ["mix", "ai", "borrower"] as const;
export type LivePart = (typeof LIVE_PARTS)[number];

/** Loudness (RMS) above which 20 ms counts as speech on a phone line. */
const SPEECH_RMS = 260;
const FRAME = LIVE_RATE / 50;
/** A pause this long ends a sentence. */
const PAUSE = 30; // frames = 0.6 s
const MIN_SPEECH = 12; // frames = 0.24 s
const MAX_LENGTH = 50 * 12; // 12 s: a long answer still shows up while it is being given
const PAD = 8;

export interface Piece {
  /** Samples from the start of the call. */
  from: number;
  to: number;
}

/** The finished sentences in `pcm`, which starts at sample `start` of the call, and where to carry on
 *  from next time. `over` = the call has ended, so the last one is finished too. */
export function cutSpeech(
  pcm: Int16Array,
  start: number,
  over: boolean,
): { pieces: Piece[]; next: number } {
  const frames = Math.floor(pcm.length / FRAME);
  const pieces: Piece[] = [];
  let first = -1;
  let last = -1;
  let loud = 0;
  let next = start;
  let cut = 0; // where the last piece ended: the next never repeats it
  const close = (upTo: number) => {
    if (loud >= MIN_SPEECH)
      pieces.push({
        from: start + Math.max(cut, first - PAD) * FRAME,
        to: start + Math.min(upTo, last + 1 + PAD) * FRAME,
      });
    first = last = -1;
    loud = 0;
    cut = upTo;
    next = start + upTo * FRAME;
  };
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * FRAME; i < (f + 1) * FRAME; i++) sum += pcm[i] * pcm[i];
    if (Math.sqrt(sum / FRAME) > SPEECH_RMS) {
      if (first < 0) first = f;
      last = f;
      loud++;
    }
    if (first < 0) next = start + Math.max(cut, f - PAD) * FRAME;
    else if (f - last >= PAUSE || f - first >= MAX_LENGTH) close(f + 1);
  }
  if (over) {
    if (first >= 0) close(frames);
    next = start + pcm.length;
  }
  return { pieces, next };
}

/** A WAV file of 8 kHz mono sound. */
export function wavOf(pcm: Uint8Array): Uint8Array {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const text = (at: number, s: string) =>
    [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + pcm.length, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, LIVE_RATE, true);
  v.setUint32(28, LIVE_RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

export interface AudioPost {
  bridgeId: string;
  seq: number;
  end: boolean;
  sizes: Record<LivePart, number>;
}

/** Most sound in one send: 10 s of each part. */
const MAX_PART = LIVE_RATE * 2 * 10;

export function parseAudioPost(q: URLSearchParams, bodyLength: number): AudioPost | null {
  const bridgeId = q.get("bridge_id") ?? "";
  const seq = Number(q.get("seq"));
  const sizes = Object.fromEntries(LIVE_PARTS.map((p) => [p, Number(q.get(p) ?? NaN)])) as Record<
    LivePart,
    number
  >;
  if (!/^[0-9.]{1,40}$/.test(bridgeId) || !Number.isInteger(seq) || seq < 0) return null;
  const all = LIVE_PARTS.map((p) => sizes[p]);
  if (all.some((n) => !Number.isInteger(n) || n < 0 || n > MAX_PART || n % 2)) return null;
  if (all.reduce((a, b) => a + b, 0) !== bodyLength) return null;
  return { bridgeId, seq, end: q.get("end") === "1", sizes };
}

export type AiCallPhase = "starting" | "ringing" | "talking" | "saving";

/** What the call is doing, from the moments recorded on it. */
export function aiCallPhase(c: {
  bridgeStartedAt: string | null;
  answeredAt: string | null;
  endedAt: string | null;
}): AiCallPhase {
  if (c.endedAt) return "saving";
  if (c.answeredAt) return "talking";
  return c.bridgeStartedAt ? "ringing" : "starting";
}

/** Words Whisper makes up from silence or line noise. */
export function madeUpWords(text: string): boolean {
  const t = text
    .replace(/[\s.,!?।|"'-]+/g, " ")
    .trim()
    .toLowerCase();
  return (
    !t ||
    /^(thank you( for watching)?|thanks for watching|you|bye|subscribe.*|प्रस्तुत्र.*|सब्सक्राइब.*)$/.test(
      t,
    )
  );
}

export interface AiDayItem {
  status: "waiting" | "calling" | "done" | "failed" | "stopped";
  answered: boolean;
  outcome: string | null;
  promiseAmount: number | null;
  callbackAt: string | null;
  needsHuman: boolean;
}

/** Results of a picked-up call where the borrower never talked the loan through. */
export const NO_TALK = new Set([
  "not_borrower",
  "wrong_number",
  "ended_early",
  "no_conversation",
  "call_screening",
  "no_answer",
  "voicemail",
]);

/** The four things a finished AI call can be. Every screen that counts or filters uses these. */
export const AI_CALL_GROUPS = [
  ["talked", "Conversation"],
  ["no_talk", "Picked up, no conversation"],
  ["voicemail", "Voicemail"],
  ["no_answer", "No answer"],
] as const;
export type AiCallGroup = (typeof AI_CALL_GROUPS)[number][0];

export function aiCallGroup(answered: boolean, outcome: string | null): AiCallGroup {
  if (!answered) return "no_answer";
  if (outcome === "voicemail") return "voicemail";
  return !outcome || NO_TALK.has(outcome) ? "no_talk" : "talked";
}

/** Why a finished call came to what it did, in words. The AI writes a summary only when somebody
 *  spoke, so the others are explained here. */
export function whyResult(i: {
  answered: boolean;
  outcome: string | null;
  summary: string | null;
  seconds: number | null;
}): string {
  if (!i.answered) return "";
  const after = i.seconds != null ? ` The call ended after ${i.seconds} s.` : "";
  if (i.outcome === "voicemail") return `Voicemail answered, not a person.${after}`;
  // The greeting takes about 4 s, and the AI never ends a call before finishing it.
  if (!i.outcome || i.outcome === "no_conversation" || i.outcome === "no_answer")
    return i.seconds != null && i.seconds < 4
      ? `Picked up, then hung up before the greeting finished (${i.seconds} s).`
      : `Picked up, but the AI heard no reply.${after}`;
  return i.summary ?? "";
}

export const AI_PILLS = [
  ["waiting", "Waiting"],
  ["calling", "On call"],
  ...AI_CALL_GROUPS,
  ["promised", "Promised"],
  ["callback", "Call back"],
  ["person", "Needs a person"],
  ["not_called", "Not called"],
] as const;
export type AiPill = (typeof AI_PILLS)[number][0];

export function inAiPill(i: AiDayItem, p: AiPill): boolean {
  switch (p) {
    case "waiting":
    case "calling":
      return i.status === p;
    case "talked":
    case "no_talk":
    case "voicemail":
    case "no_answer":
      return i.status === "done" && aiCallGroup(i.answered, i.outcome) === p;
    case "promised":
      return i.status === "done" && !!i.promiseAmount;
    case "callback":
      return i.status === "done" && !!i.callbackAt;
    case "person":
      return i.status === "done" && i.needsHuman;
    case "not_called":
      return i.status === "failed" || i.status === "stopped";
  }
}

/** Today's AI work in numbers. */
export function countAiDay(items: AiDayItem[]) {
  const n = (p: AiPill) => items.filter((i) => inAiPill(i, p)).length;
  const called = items.filter((i) => i.status === "done").length;
  return {
    called,
    waiting: n("waiting"),
    talked: n("talked"),
    noTalk: n("no_talk"),
    voicemail: n("voicemail"),
    promised: n("promised"),
    promisedAmount: items.reduce(
      (s, i) => s + (i.status === "done" ? (i.promiseAmount ?? 0) : 0),
      0,
    ),
    callback: n("callback"),
    person: n("person"),
    noAnswer: n("no_answer"),
    notCalled: n("not_called"),
    /** Of the accounts given today and not taken back, how many are finished (0 to 100). */
    percent: (() => {
      const all = items.filter((i) => i.status !== "stopped");
      const over = all.filter((i) => i.status === "done" || i.status === "failed").length;
      return all.length ? Math.round((over / all.length) * 100) : 0;
    })(),
  };
}

/** Most accounts handed over at once: a whole filtered Call Queue (user, 2026-12-22). */
export const AI_QUEUE_MAX = 5000;
/** Accounts still waiting at 8 pm carry on at 8 am (user, 2026-12-22), for at most this many days. */
export const AI_QUEUE_KEEP_DAYS = 7;
/** About how many accounts the one AI line gets through in an hour (measured 2026-12-22). */
export const AI_CALLS_PER_HOUR = 27;

/** "about 3 hours", "about 2 calling days (8 am to 8 pm)": how long a list will take. */
export function aiQueueDuration(accounts: number): string {
  const hours = accounts / AI_CALLS_PER_HOUR;
  if (hours < 1) return "under an hour";
  if (hours <= 12) return `about ${Math.ceil(hours)} ${Math.ceil(hours) === 1 ? "hour" : "hours"}`;
  return `about ${Math.ceil(hours / 12)} calling days (8 am to 8 pm)`;
}
