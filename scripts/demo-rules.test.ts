import { describe, expect, test } from "bun:test";
import {
  cleanAttendees,
  cleanFeedback,
  demoWindow,
  makeFeedbackToken,
  summariseFeedback,
} from "../src/lib/sales/demo-rules";

describe("attendees", () => {
  test("keeps valid emails, drops bad ones and duplicates (case-insensitive)", () => {
    const r = cleanAttendees([
      { name: "Priya ", email: " Priya@Example.com " },
      { name: "", email: "bob@example.com" },
      { name: "A", email: "nope" },
      { name: "Priya 2", email: "PRIYA@example.com" },
    ]);
    expect(r).toEqual([
      { name: "Priya", email: "priya@example.com" },
      { name: "", email: "bob@example.com" },
    ]);
  });
  test("control characters are stripped from names", () => {
    expect(cleanAttendees([{ name: "a\u0000b", email: "a@b.in" }])[0].name).toBe("a b");
  });
});

describe("tokens", () => {
  test("32 lowercase hex chars", () => {
    const t = makeFeedbackToken();
    expect(t).toMatch(/^[0-9a-f]{32}$/);
  });
  test("different each time", () => {
    const seen = new Set(Array.from({ length: 50 }, () => makeFeedbackToken()));
    expect(seen.size).toBe(50);
  });
});

describe("demo window", () => {
  const now = new Date("2026-11-28T10:00:00Z");
  test("done, cancelled and no-show are 'closed'", () => {
    expect(demoWindow("2026-12-01T10:00:00Z", "done", now)).toBe("closed");
    expect(demoWindow("2026-12-01T10:00:00Z", "cancelled", now)).toBe("closed");
  });
  test("over an hour ago but still scheduled is 'past'", () => {
    expect(demoWindow("2026-11-28T06:00:00Z", "scheduled", now)).toBe("past");
  });
  test("within ±12h is 'today'", () => {
    expect(demoWindow("2026-11-28T11:00:00Z", "scheduled", now)).toBe("today");
    expect(demoWindow("2026-11-28T20:00:00Z", "scheduled", now)).toBe("today");
  });
  test("further out is 'upcoming'", () => {
    expect(demoWindow("2026-11-29T15:00:00Z", "scheduled", now)).toBe("upcoming");
  });
});

describe("feedback cleaning", () => {
  test("accepts valid numbers and features", () => {
    const r = cleanFeedback({
      overall_rating: 4,
      clarity_rating: "5",
      buy_likelihood: 8,
      features_of_interest: ["Productive Dial", "Call Queue", "Productive Dial"],
      concerns: " Pricing ",
      next_step: "proposal",
      comment: "Loved it",
    });
    expect(r.overall_rating).toBe(4);
    expect(r.clarity_rating).toBe(5);
    expect(r.buy_likelihood).toBe(8);
    expect(r.features_of_interest).toEqual(["Productive Dial", "Call Queue"]);
    expect(r.concerns).toBe("Pricing");
    expect(r.next_step).toBe("proposal");
    expect(r.comment).toBe("Loved it");
  });
  test("rejects out-of-range numbers and unknown features", () => {
    const r = cleanFeedback({
      overall_rating: 7,
      buy_likelihood: 0,
      clarity_rating: "nope",
      features_of_interest: ["bogus", "Call Queue"],
      next_step: "signed", // not an attendee-selectable step
    });
    expect(r.overall_rating).toBeNull();
    expect(r.clarity_rating).toBeNull();
    expect(r.buy_likelihood).toBeNull();
    expect(r.features_of_interest).toEqual(["Call Queue"]);
    expect(r.next_step).toBeNull();
  });
});

describe("feedback summary", () => {
  test("averages only count submitted rows with a rating", () => {
    const s = summariseFeedback([
      { overall_rating: 5, buy_likelihood: 8, submitted_at: "2026-11-28T10:00:00Z" },
      { overall_rating: 3, buy_likelihood: null, submitted_at: "2026-11-28T11:00:00Z" },
      { overall_rating: 2, buy_likelihood: 2, submitted_at: null }, // not submitted
    ]);
    expect(s.responded).toBe(2);
    expect(s.avgOverall).toBe(4);
    expect(s.avgBuy).toBe(8);
  });
  test("zero responses", () => {
    const s = summariseFeedback([]);
    expect(s.responded).toBe(0);
    expect(s.avgOverall).toBeNull();
    expect(s.avgBuy).toBeNull();
  });
});
