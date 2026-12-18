// Plays the sound of the AI call going on, as it arrives in short pieces (16-bit mono, 8 kHz), one
// piece after another without gaps (2026-12-18). About three seconds behind the call itself.
import { LIVE_RATE } from "./ai-agent/live-rules";

export class LiveSound {
  private ctx: AudioContext;
  private playTo = 0;

  /** Must be made inside a click: browsers keep sound off otherwise. */
  constructor() {
    this.ctx = new AudioContext();
    void this.ctx.resume();
  }

  add(base64: string): void {
    if (!base64) return;
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const pcm = new DataView(bytes.buffer);
    const n = bytes.length >> 1;
    if (!n) return;
    const buf = this.ctx.createBuffer(1, n, LIVE_RATE);
    const out = buf.getChannelData(0);
    for (let i = 0; i < n; i++) out[i] = pcm.getInt16(i * 2, true) / 32768;
    const now = this.ctx.currentTime;
    // Ran dry: a short cushion, so the next late piece doesn't cut a word.
    if (this.playTo < now) this.playTo = now + 0.4;
    // A slow network left several seconds queued: skip this piece rather than fall further behind.
    if (this.playTo > now + 8) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.ctx.destination);
    src.start(this.playTo);
    this.playTo += buf.duration;
  }

  close(): void {
    void this.ctx.close().catch(() => undefined);
  }
}
