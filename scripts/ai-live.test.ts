import { describe, expect, test } from "bun:test";
import {
  aiCallPhase,
  countAiDay,
  cutSpeech,
  inAiPill,
  LIVE_RATE,
  madeUpWords,
  aiCallGroup,
  whyResult,
  parseAudioPost,
  wavOf,
  type AiDayItem,
  aiQueueDuration,
  AI_QUEUE_MAX,
} from "../src/lib/ai-agent/live-rules";

/** [seconds, loud] pieces as 8 kHz sound. */
function sound(...parts: [number, boolean][]): Int16Array {
  const out: number[] = [];
  for (const [s, loud] of parts)
    for (let i = 0; i < s * LIVE_RATE; i++) out.push(loud ? Math.round(3000 * Math.sin(i / 3)) : 5);
  return Int16Array.from(out);
}

describe("cutting a call into sentences", () => {
  test("two sentences with a pause are two pieces, in the right places", () => {
    const { pieces } = cutSpeech(
      sound([1, false], [2, true], [1, false], [1, true], [1, false]),
      0,
      false,
    );
    expect(pieces).toHaveLength(2);
    expect(pieces[0].from / LIVE_RATE).toBeCloseTo(1 - 0.16, 1);
    expect(pieces[0].to / LIVE_RATE).toBeCloseTo(3 + 0.16, 1);
    expect(pieces[1].from / LIVE_RATE).toBeCloseTo(4 - 0.16, 1);
  });
  test("a sentence still being said waits, and is whole when it ends", () => {
    const all = sound([1, false], [2, true], [1, false]);
    const a = cutSpeech(all.subarray(0, 2 * LIVE_RATE), 0, false);
    expect(a.pieces).toHaveLength(0);
    const b = cutSpeech(all.subarray(a.next), a.next, false);
    expect(b.pieces).toHaveLength(1);
    expect(b.pieces[0].from / LIVE_RATE).toBeCloseTo(0.84, 1);
    expect(b.pieces[0].to / LIVE_RATE).toBeCloseTo(3.16, 1);
  });
  test("the last sentence counts once the call is over; silence and clicks never do", () => {
    expect(cutSpeech(sound([1, true]), 0, true).pieces).toHaveLength(1);
    expect(cutSpeech(sound([5, false]), 0, true).pieces).toHaveLength(0);
    expect(cutSpeech(sound([1, false], [0.1, true], [2, false]), 0, true).pieces).toHaveLength(0);
  });
  test("a very long answer shows before it ends, and nothing is read twice", () => {
    const all = sound([30, true]);
    const { pieces, next } = cutSpeech(all, 0, true);
    expect(pieces.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < pieces.length; i++)
      expect(pieces[i].from).toBeGreaterThanOrEqual(pieces[i - 1].to);
    expect(next).toBe(all.length);
  });
});

test("sound posts are checked", () => {
  const q = (o: object) => new URLSearchParams(o as Record<string, string>);
  const ok = { bridge_id: "179.1", seq: "0", end: "0", mix: "4", ai: "4", borrower: "4" };
  expect(parseAudioPost(q(ok), 12)?.sizes.mix).toBe(4);
  expect(parseAudioPost(q(ok), 11)).toBeNull();
  expect(parseAudioPost(q({ ...ok, bridge_id: "x" }), 12)).toBeNull();
  expect(parseAudioPost(q({ ...ok, mix: "9000000" }), 9000008)).toBeNull();
  expect(parseAudioPost(q({ ...ok, seq: "-1" }), 12)).toBeNull();
});

test("a WAV header says 8 kHz mono", () => {
  const w = wavOf(new Uint8Array(16000));
  const v = new DataView(w.buffer);
  expect(v.getUint32(24, true)).toBe(8000);
  expect(v.getUint32(40, true)).toBe(16000);
  expect(w.length).toBe(16044);
});

test("ringing turns to talking only when the borrower picks up", () => {
  const none = { bridgeStartedAt: null, answeredAt: null, endedAt: null };
  expect(aiCallPhase(none)).toBe("starting");
  expect(aiCallPhase({ ...none, bridgeStartedAt: "t" })).toBe("ringing");
  expect(aiCallPhase({ ...none, bridgeStartedAt: "t", answeredAt: "t" })).toBe("talking");
  expect(aiCallPhase({ bridgeStartedAt: "t", answeredAt: "t", endedAt: "t" })).toBe("saving");
});

test("words made up from silence are dropped, real short answers are not", () => {
  expect(madeUpWords(" Thank you. ")).toBe(true);
  expect(madeUpWords("...")).toBe(true);
  expect(madeUpWords("हाँ")).toBe(false);
  expect(madeUpWords("ok")).toBe(false);
});

test("the day's numbers", () => {
  const i = (o: Partial<AiDayItem>): AiDayItem => ({
    status: "done",
    answered: false,
    outcome: null,
    promiseAmount: null,
    callbackAt: null,
    needsHuman: false,
    ...o,
  });
  const items = [
    i({ answered: true, outcome: "ptp", promiseAmount: 5000 }),
    i({ answered: true, outcome: "paid", needsHuman: true }),
    i({}),
    i({ status: "failed" }),
    i({ status: "waiting" }),
    i({ status: "stopped" }),
  ];
  expect(countAiDay(items)).toMatchObject({
    called: 3,
    talked: 2,
    promised: 1,
    promisedAmount: 5000,
    person: 1,
    noAnswer: 1,
    waiting: 1,
    notCalled: 2,
    percent: 80,
  });
  expect(inAiPill(items[2], "talked")).toBe(false);
});

test("a picked-up call always says why it came to nothing", () => {
  const call = (outcome: string | null, summary: string | null = null) => ({
    answered: true,
    outcome,
    summary,
    seconds: 3,
  });
  expect(whyResult(call("no_conversation"))).toBe(
    "Picked up, then hung up before the greeting finished (3 s).",
  );
  expect(whyResult({ ...call("no_conversation"), seconds: 11 })).toBe(
    "Picked up, but the AI heard no reply. The call ended after 11 s.",
  );
  expect(whyResult(call("voicemail", "Reached a recording."))).toStartWith("Voicemail answered");
  expect(whyResult(call("refused", "Will not pay."))).toBe("Will not pay.");
  expect(whyResult({ ...call(null), answered: false })).toBe("");
});

test("a finished call is in exactly one of four groups", () => {
  expect(aiCallGroup(false, "no_answer")).toBe("no_answer");
  expect(aiCallGroup(true, "no_conversation")).toBe("no_talk");
  expect(aiCallGroup(true, "call_screening")).toBe("no_talk");
  expect(aiCallGroup(true, null)).toBe("no_talk");
  expect(aiCallGroup(true, "not_borrower")).toBe("no_talk");
  expect(aiCallGroup(true, "voicemail")).toBe("voicemail");
  expect(aiCallGroup(true, "refused")).toBe("talked");
});

describe("how long an AI list takes", () => {
  test("hours within a day, calling days beyond", () => {
    expect(aiQueueDuration(10)).toBe("under an hour");
    expect(aiQueueDuration(54)).toBe("about 2 hours");
    expect(aiQueueDuration(700)).toBe("about 3 calling days (8 am to 8 pm)");
    expect(AI_QUEUE_MAX).toBeGreaterThanOrEqual(5000);
  });
});
