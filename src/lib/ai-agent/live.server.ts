// The AI call going on now, kept in this process's memory only (one server instance, railway.json):
// its sound as the bridge sends it, for live listening, and its words, transcribed only while somebody
// has the live screen open. Nothing here is stored: the recording and the final words come from their
// usual places after the call. Rules are pure in live-rules.ts.
import { getSupabaseAdmin } from "../supabase-admin.server";
import {
  cutSpeech,
  LIVE_PARTS,
  LIVE_RATE,
  madeUpWords,
  wavOf,
  type AudioPost,
  type LivePart,
} from "./live-rules";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- table newer than generated types
const db = () => getSupabaseAdmin() as any;

export interface LiveLine {
  who: "ai" | "borrower";
  text: string;
  /** Seconds from the start of the conversation. */
  at: number;
}

interface LiveCall {
  aiCallId: string;
  clientId: string;
  debtorId: string | null;
  language: string;
  nextSeq: number;
  sound: Record<LivePart, Buffer>;
  /** Bytes used of each buffer, all in step. */
  used: number;
  read: { ai: number; borrower: number };
  reading: boolean;
  lines: LiveLine[];
  wordsFailed: boolean;
  watchedUntil: number;
  ended: boolean;
  touched: number;
  /** Barge (user, 2026-12-22): the manager's extension the gateway is to ring, until it asked. */
  barge?: string;
  bargeAsked?: boolean;
}

const g = globalThis as { __samvadxLiveAi?: Map<string, LiveCall> };
const calls = (g.__samvadxLiveAi ??= new Map());

const WATCH_MS = 12_000;
const KEEP_AFTER_MS = 3 * 60_000;
/** Longest call the bridge allows is 6 minutes. */
const MAX_BYTES = LIVE_RATE * 2 * 420;

function tidy(): void {
  for (const [k, c] of calls) if (Date.now() - c.touched > KEEP_AFTER_MS) calls.delete(k);
}

/** A manager asked to take the call over: the next sound the gateway sends is answered with their
 *  extension, which it rings; on answer it joins them to the borrower and drops the AI. */
export function requestBarge(
  aiCallId: string,
  clientId: string,
  debtorId: string,
  extension: string,
): boolean {
  const c = find(aiCallId);
  if (!c || c.ended || c.clientId !== clientId || c.debtorId !== debtorId) return false;
  c.barge = extension;
  c.bargeAsked = false;
  return true;
}

/** Stores a piece of sound. Returns the extension to ring when a manager asked to barge in. */
export async function receiveSound(post: AudioPost, body: Buffer): Promise<string | null> {
  tidy();
  let c = calls.get(post.bridgeId);
  if (!c) {
    const { data } = await db()
      .from("ai_calls")
      .select("id, client_id, debtor_id, language, ledger_id")
      .eq("bridge_id", post.bridgeId)
      .maybeSingle();
    if (!data) throw new Error("no such call");
    c = calls.get(post.bridgeId);
    if (!c) {
      c = {
        aiCallId: data.id,
        clientId: data.client_id,
        debtorId: data.debtor_id,
        language: data.language ?? "hi",
        nextSeq: post.seq,
        sound: { mix: Buffer.alloc(0), ai: Buffer.alloc(0), borrower: Buffer.alloc(0) },
        used: 0,
        read: { ai: 0, borrower: 0 },
        reading: false,
        lines: [],
        wordsFailed: false,
        watchedUntil: 0,
        ended: false,
        touched: Date.now(),
      } satisfies LiveCall;
      calls.set(post.bridgeId, c);
      // Sound means the two are joined: the surest sign the borrower picked up.
      if (data.ledger_id)
        await db()
          .from("telephony_calls")
          .update({ answered_at: new Date().toISOString() })
          .eq("id", data.ledger_id)
          .is("answered_at", null);
    }
  }
  if (post.seq < c.nextSeq) return null; // a repeat whose answer got lost
  c.nextSeq = post.seq + 1;
  c.touched = Date.now();
  if (post.end) c.ended = true;
  const size = post.sizes.mix;
  if (size && c.used + size <= MAX_BYTES) {
    let at = 0;
    for (const p of LIVE_PARTS) {
      let buf = c.sound[p];
      if (buf.length < c.used + size) {
        const bigger = Buffer.alloc(Math.min(MAX_BYTES, Math.max(buf.length * 2, 320_000)));
        buf.copy(bigger, 0, 0, c.used);
        buf = c.sound[p] = bigger;
      }
      body.copy(buf, c.used, at, at + Math.min(size, post.sizes[p]));
      at += post.sizes[p];
    }
    c.used += size;
  }
  void readWords(c);
  const call = calls.get(post.bridgeId);
  if (call?.barge && !call.bargeAsked) {
    call.bargeAsked = true;
    return call.barge;
  }
  return null;
}

export async function transcribe(
  pcm: Buffer,
  language: string | null,
  timeoutMs = 10_000,
): Promise<string> {
  const form = new FormData();
  form.append("file", new Blob([wavOf(pcm) as BlobPart], { type: "audio/wav" }), "a.wav");
  form.append("model", "whisper-large-v3-turbo");
  if (language) form.append("language", language);
  form.append("response_format", "json");
  const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`live words: ${res.status}`);
  return ((await res.json()) as { text: string }).text.trim();
}

/** Turns finished sentences into words, one pass at a time, only while someone is watching. */
async function readWords(c: LiveCall): Promise<void> {
  if (c.reading || Date.now() > c.watchedUntil || !process.env.GROQ_API_KEY) return;
  c.reading = true;
  try {
    const todo: { who: "ai" | "borrower"; from: number; to: number }[] = [];
    for (const who of ["ai", "borrower"] as const) {
      const from = c.read[who];
      const raw = c.sound[who].subarray(from * 2, c.used);
      const pcm = new Int16Array(raw.length >> 1);
      for (let i = 0; i < pcm.length; i++) pcm[i] = raw.readInt16LE(i * 2);
      const { pieces, next } = cutSpeech(pcm, from, c.ended);
      c.read[who] = next;
      for (const p of pieces) todo.push({ who, ...p });
    }
    todo.sort((a, b) => a.from - b.from);
    // Opening the screen mid-call has the whole call so far to read: a few at once.
    for (let i = 0; i < todo.length; i += 4)
      await Promise.all(
        todo.slice(i, i + 4).map(async (p) => {
          try {
            const text = await transcribe(
              c.sound[p.who].subarray(p.from * 2, p.to * 2),
              c.language,
            );
            if (madeUpWords(text)) return;
            c.lines.push({ who: p.who, text, at: Math.round(p.from / LIVE_RATE) });
            c.lines.sort((a, b) => a.at - b.at);
            c.wordsFailed = false;
          } catch (e) {
            c.wordsFailed = true;
            console.warn(`[ai-live] ${e instanceof Error ? e.message : String(e)}`);
          }
        }),
      );
  } finally {
    c.reading = false;
  }
}

const find = (aiCallId: string): LiveCall | undefined =>
  [...calls.values()].find((c) => c.aiCallId === aiCallId);

export const hasLiveSound = (aiCallId: string): boolean => !!find(aiCallId);

/** Sound from byte `from` on (at most 10 s; -1 = start 2 s back from now) and every line so far. */
export function watchCall(
  aiCallId: string,
  clientId: string,
  debtorId: string,
  from: number | null,
): {
  sound: string;
  next: number;
  seconds: number;
  lines: LiveLine[];
  ended: boolean;
  wordsOff: boolean;
} | null {
  const c = find(aiCallId);
  if (!c || c.clientId !== clientId || c.debtorId !== debtorId) return null;
  c.watchedUntil = Date.now() + WATCH_MS;
  void readWords(c);
  let start = from ?? c.used;
  if (start < 0) start = Math.max(0, c.used - LIVE_RATE * 2 * 2);
  start = Math.min(start - (start % 2), c.used);
  const next = Math.min(c.used, start + LIVE_RATE * 2 * 10);
  return {
    sound: from === null ? "" : c.sound.mix.subarray(start, next).toString("base64"),
    next,
    seconds: Math.round(c.used / 2 / LIVE_RATE),
    lines: c.lines,
    ended: c.ended,
    wordsOff: c.wordsFailed || !process.env.GROQ_API_KEY,
  };
}
