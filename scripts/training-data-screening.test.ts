import { describe, expect, test } from "bun:test";
import {
  audioQuality,
  bannedHits,
  guessAgentChannel,
  preScreen,
  redact,
  screenCall,
  topicsOf,
  type Segment,
} from "../src/lib/training-data/screening";

const seg = (text: string, start = 0, end = 5, speaker?: Segment["speaker"]): Segment => ({
  start,
  end,
  text,
  speaker,
});

// A clean 90-second conversation, ~60 words, mostly speech.
const clean: Segment[] = [
  seg("Namaste main Axiotta se bol rahi hoon aapka loan ki EMI due hai", 0, 10),
  seg("haan ji salary nahi aayi abhi is mahine thoda late hai", 10, 22),
  seg("koi baat nahi aap kab tak payment kar payenge bata dijiye", 22, 34),
  seg("das tarikh ko kar dunga pakka paanch hazaar", 34, 46),
  seg("theek hai das tarikh ko paanch hazaar main note kar leti hoon dhanyavaad", 46, 60),
  seg("dhanyavaad aapka din shubh ho", 60, 70),
];

describe("banned phrases", () => {
  test("threats in Hinglish, Hindi and Marathi are caught", () => {
    expect(bannedHits([seg("payment nahi kiya to police aayegi")])[0].category).toBe(
      "police_or_arrest",
    );
    expect(bannedHits([seg("हम आपके घर आ जाएंगे")])[0].category).toBe("visit_threat");
    expect(bannedHits([seg("तुमच्या घरी येऊ आम्ही")]).length).toBe(1);
    expect(bannedHits([seg("aapke rishtedar ko bata denge")])[0].category).toBe("third_party");
  });
  test("ordinary words that contain a banned word are not flagged", () => {
    expect(bannedHits([seg("fir kal baat karte hain")])).toEqual([]);
    expect(bannedHits([seg("amount 1380 rupaye hai")])).toEqual([]);
  });
  test("the borrower saying 'police' does not count against the call", () => {
    const s = screenCall({ durationSeconds: 70, outcome: "callback", audit: null }, [
      ...clean,
      seg("mere ghar police aayi thi chori hui thi", 70, 75, "borrower"),
    ]);
    expect(s.bucket).not.toBe("never_use");
  });
});

describe("buckets", () => {
  test("a fatal audit is never used, even before transcription", () => {
    expect(
      screenCall(
        {
          durationSeconds: 90,
          outcome: "promised",
          audit: { finalPercent: 0, fatal: true, exemplary: false },
        },
        null,
      ).bucket,
    ).toBe("never_use");
    expect(
      preScreen({
        durationSeconds: 90,
        outcome: "promised",
        audit: { finalPercent: 0, fatal: true, exemplary: false },
      }),
    ).toBe("never_use");
  });
  test("not transcribed yet = pending", () => {
    expect(screenCall({ durationSeconds: 90, outcome: "promised", audit: null }, null).bucket).toBe(
      "pending",
    );
  });
  test("an agent threat puts a productive call in never_use", () => {
    const s = screenCall({ durationSeconds: 70, outcome: "promised", audit: null }, [
      ...clean,
      seg("warna court case kar denge", 60, 66),
    ]);
    expect(s.bucket).toBe("never_use");
    expect(s.reasons).toContain("banned:legal_threat");
  });
  test("clean + productive outcome = good example", () => {
    expect(
      screenCall({ durationSeconds: 70, outcome: "promised", audit: null }, clean).bucket,
    ).toBe("good_example");
  });
  test("a weak audit keeps a productive call out of good examples", () => {
    const s = screenCall(
      {
        durationSeconds: 70,
        outcome: "promised",
        audit: { finalPercent: 55, fatal: false, exemplary: false },
      },
      clean,
    );
    expect(s.bucket).toBe("borrower_questions");
    expect(s.reasons).toContain("weak_audit");
  });
  test("a good audit makes a refused call a good example", () => {
    expect(
      screenCall(
        {
          durationSeconds: 70,
          outcome: "refused",
          audit: { finalPercent: 90, fatal: false, exemplary: false },
        },
        clean,
      ).bucket,
    ).toBe("good_example");
  });
  test("clean conversation without a good outcome = borrower questions", () => {
    expect(screenCall({ durationSeconds: 70, outcome: "refused", audit: null }, clean).bucket).toBe(
      "borrower_questions",
    );
  });
  test("short clean call = hearing only", () => {
    expect(
      screenCall({ durationSeconds: 30, outcome: "no_answer", audit: null }, clean).bucket,
    ).toBe("hearing_only");
  });
});

describe("audio quality", () => {
  test("silence and transcriber loops are bad audio", () => {
    expect(audioQuality([seg("haan", 0, 1)], 60).reasons).toContain("too_few_words");
    const loop = Array.from({ length: 6 }, (_, i) =>
      seg("thank you for watching", i * 2, i * 2 + 2),
    );
    expect(audioQuality(loop, 60).reasons).toContain("repeated_lines");
  });
  test("a real conversation is fine", () => {
    expect(audioQuality(clean, 70).ok).toBe(true);
  });
});

describe("topics", () => {
  test("borrower objections are tagged", () => {
    expect(topicsOf(clean)).toEqual(expect.arrayContaining(["salary_delay", "will_pay_later"]));
    expect(topicsOf([seg("maine pehle hi bhar diya tha")])).toContain("already_paid");
  });
});

describe("redaction", () => {
  test("phones, emails, UPI, PAN, loan IDs and the borrower's name are hidden", () => {
    const out = redact(
      "Rohit Tambe ka number 98765 43210 aur +91-9123456789, email rohit.t@gmail.com, upi rohit@okaxis, PAN ABCDE1234F, loan AUL00004821, amount 5000",
      ["Rohit Tambe"],
    );
    expect(out).not.toMatch(/Rohit|Tambe|98765|9123456789|gmail|okaxis|ABCDE1234F|AUL00004821/);
    expect(out).toContain("5000");
    expect(out).toContain("[NAME]");
  });
});

describe("two-channel recordings", () => {
  test("the agent channel is the one that introduces the call", () => {
    expect(
      guessAgentChannel([
        [seg("haan ji boliye")],
        [seg("main bank se bol rahi hoon aapki EMI due hai")],
      ]),
    ).toBe(1);
    expect(guessAgentChannel([[seg("hello")], [seg("hello")]])).toBeNull();
  });
});
