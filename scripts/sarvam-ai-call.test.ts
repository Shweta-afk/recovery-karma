import { readFileSync } from "node:fs";
import { AI_LANGUAGE_CODES } from "../src/lib/ai-agent/languages";
import { describe, expect, test } from "bun:test";
import {
  aiCallRefusal,
  aiCallVariables,
  aiOutcome,
  billedMinutes,
  phoneForms,
  dateForNamedDay,
  outboundRequest,
  parsePilotNumbers,
  parseSarvamWebhook,
  spokenName,
  readSarvamConfig,
  webhookToken,
  webhookTokenValid,
  type SarvamConfig,
} from "../src/lib/ai-agent/sarvam-rules";

const env = {
  SARVAM_API_KEY: "k",
  SARVAM_ORG_ID: "org",
  SARVAM_WORKSPACE_ID: "ws",
  SARVAM_APP_ID: "app",
  SARVAM_WEBHOOK_SECRET: "secret",
  SARVAM_PILOT_NUMBERS: "+91 98765 43210, 09123456789",
};
const cfg = (readSarvamConfig(env) as { ok: true; config: SarvamConfig }).config;
// 11:00 IST
const inShift = new Date("2026-12-07T05:30:00Z");

describe("config", () => {
  test("missing keys are listed, nothing runs without them", () => {
    const r = readSarvamConfig({});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.missing).toContain("SARVAM_API_KEY");
  });
  test("pilot numbers are normalised to last 10 digits", () => {
    expect([...parsePilotNumbers(env.SARVAM_PILOT_NUMBERS)]).toEqual(["9876543210", "9123456789"]);
    expect(cfg.publicBaseUrl).toBe("https://app.samvadx.com");
  });
});

describe("who an AI call may go to", () => {
  const company = {
    clientId: "c1",
    on: true,
    maxCalls: 2,
    monthlyMinutes: null,
    paused: false,
    windowStart: "08:00",
    windowEnd: "20:00",
    offerSettlement: true,
  };
  const base = {
    company,
    pilotNumbers: cfg.pilotNumbers,
    onDoNotCall: false,
    callingPaused: false,
    now: inShift,
  };
  test("pilot number in shift is allowed", () => {
    expect(aiCallRefusal({ ...base, phone: "+919876543210" })).toBeNull();
  });
  test("a company switched off, without settings, or paused by its admin is refused", () => {
    const phone = "9876543210";
    expect(aiCallRefusal({ ...base, company: null, phone })).toBe("company_off");
    expect(aiCallRefusal({ ...base, company: { ...company, on: false }, phone })).toBe(
      "company_off",
    );
    expect(aiCallRefusal({ ...base, company: { ...company, paused: true }, phone })).toBe(
      "company_paused",
    );
  });
  test("the company's own hours apply inside 8 am-8 pm", () => {
    const early = { ...company, windowEnd: "08:01" };
    expect(aiCallRefusal({ ...base, company: early, phone: "9876543210" })).toBe("outside_window");
  });
  test("any other number is refused during the pilot", () => {
    expect(aiCallRefusal({ ...base, phone: "9000000000" })).toBe("not_pilot_number");
  });
  test("a superadmin's demo may go to any mobile, also while the company's lists are paused", () => {
    const demo = { ...base, demo: true, phone: "9000000000" };
    expect(aiCallRefusal(demo)).toBeNull();
    expect(aiCallRefusal({ ...demo, company: { ...company, paused: true } })).toBeNull();
    // Everything else still stops it.
    expect(aiCallRefusal({ ...demo, company: { ...company, on: false } })).toBe("company_off");
    expect(aiCallRefusal({ ...demo, phone: "02223456789" })).toBe("bad_number");
    expect(aiCallRefusal({ ...demo, onDoNotCall: true })).toBe("do_not_call");
    expect(aiCallRefusal({ ...demo, callingPaused: true })).toBe("calling_paused");
    expect(aiCallRefusal({ ...demo, now: new Date("2026-12-07T15:00:00Z") })).toBe(
      "outside_window",
    );
  });
  test("a borrower's phone is found however the bank file wrote it", () => {
    expect(phoneForms("+91 90000 00000")).toEqual([
      "9000000000",
      "919000000000",
      "+919000000000",
      "09000000000",
    ]);
  });
  test("an empty pilot list allows nobody", () => {
    expect(aiCallRefusal({ ...base, pilotNumbers: new Set(), phone: "9876543210" })).toBe(
      "not_pilot_number",
    );
  });
  test("do-not-call, pause and the 8 am–8 pm window still apply", () => {
    expect(aiCallRefusal({ ...base, phone: "9876543210", onDoNotCall: true })).toBe("do_not_call");
    expect(aiCallRefusal({ ...base, phone: "9876543210", callingPaused: true })).toBe(
      "calling_paused",
    );
    // 20:30 IST
    expect(
      aiCallRefusal({ ...base, phone: "9876543210", now: new Date("2026-12-07T15:00:00Z") }),
    ).toBe("outside_window");
  });
  test("landlines and short numbers are refused", () => {
    expect(aiCallRefusal({ ...base, phone: "02223456789" })).toBe("bad_number");
  });
});

describe("request to the vendor", () => {
  test("variables are formatted for speech and never carry the full loan ID", () => {
    const v = aiCallVariables(
      {
        borrowerName: " Rohit Tambe ",
        lenderName: "AU Bank",
        agencyName: "Axiotta",
        amountDue: 12450.4,
        dueDate: "2026-12-05",
        settlementOffer: null,
        principalOutstanding: null,
        loanReference: "AUL 0000 4821",
        language: "mr",
        purpose: "overdue",
        humanAvailable: false,
      },
      "2026-12-15",
    );
    expect(v.amount_due).toBe("12,450");
    expect(v.settlement_offer).toBe("not available");
    expect(v.principal_outstanding).toBe("not available");
    expect(v.due_date).toBe("5 December 2026, which was 10 days ago");
    expect(v.loan_last4).toBe("4821");
    expect(v.human_available).toBe("no");
    expect(v.borrower_name).toBe("Rohit Tambe");
  });
  test("the next two weeks go with their weekdays, so 'Friday' is never guessed", () => {
    const { calendar } = aiCallVariables(
      {
        borrowerName: "A",
        lenderName: "B",
        agencyName: "C",
        amountDue: null,
        dueDate: null,
        settlementOffer: null,
        principalOutstanding: null,
        loanReference: null,
        language: "hi",
        purpose: "reminder",
        humanAvailable: false,
      },
      "2026-12-18",
    );
    expect(calendar).toStartWith("Friday 2026-12-18 (today), Saturday 2026-12-19 (tomorrow), ");
    expect(calendar).toEndWith("Friday 2027-01-01");
    expect(calendar.split(", ")).toHaveLength(15);
  });
  test("the due date says where it falls, so tomorrow is never spoken of as past", () => {
    const due = (dueDate: string | null) =>
      aiCallVariables(
        {
          borrowerName: "A",
          lenderName: "B",
          agencyName: "C",
          amountDue: null,
          dueDate,
          settlementOffer: null,
          principalOutstanding: null,
          loanReference: null,
          language: "hi",
          purpose: "reminder",
          humanAvailable: false,
        },
        "2026-12-31",
      ).due_date;
    expect(due("2027-01-01")).toBe("1 January 2027, which is tomorrow");
    expect(due("2026-12-31")).toBe("31 December 2026, which is today");
    expect(due("2027-01-05")).toBe("5 January 2027, which is 5 days from now");
    expect(due("2026-12-30")).toBe("30 December 2026, which was yesterday");
    expect(due(null)).toBe("not available");
  });
  test("outbound body carries +91 number, language and a signed webhook", () => {
    const r = outboundRequest(cfg, {
      aiCallId: "c1",
      phone: "09876543210",
      language: "hi",
      variables: {},
    });
    expect(r.url).toBe("https://apps.sarvam.ai/api/outbounds/v1/orgs/org/workspaces/ws/outbounds");
    expect(r.headers["X-API-Key"]).toBe("k");
    const body = r.body as {
      user_config: { user_phone_number: string };
      webhook_config: { url: string };
      app_config: { app_overrides: { initial_language_name: string } };
    };
    expect(body.user_config.user_phone_number).toBe("+919876543210");
    expect(body.app_config.app_overrides.initial_language_name).toBe("Hindi");
    expect((body.app_config as unknown as { app_type: string }).app_type).toBe("agent");
    expect(body.webhook_config.url).toContain(`t=${webhookToken("secret", "c1")}`);
  });
});

describe("webhook", () => {
  test("token is per call", () => {
    const t = webhookToken("secret", "c1");
    expect(webhookTokenValid("secret", "c1", t)).toBe(true);
    expect(webhookTokenValid("secret", "c2", t)).toBe(false);
    expect(webhookTokenValid("other", "c1", t)).toBe(false);
    expect(webhookTokenValid("secret", "c1", null)).toBe(false);
  });
  test("unknown status is ignored", () => {
    expect(parseSarvamWebhook({ status: "weird" })).toBeNull();
    expect(parseSarvamWebhook(null)).toBeNull();
  });

  const result = (vars: Record<string, unknown>, status = "connected", duration = 75) =>
    parseSarvamWebhook({ attempt_id: "a1", status, duration, final_agent_variables: vars })!;
  const today = "2026-12-07";

  test("a clear promise becomes a PTP", () => {
    const o = aiOutcome(
      result({ outcome: "ptp", ptp_amount: "₹5,000", ptp_date: "2026-12-15" }),
      today,
    );
    expect(o).toMatchObject({
      outcome: "promised",
      promiseAmount: 5000,
      promiseDate: "2026-12-15",
      needsHuman: false,
    });
  });
  test("a weekday the AI confirmed beats a saved date that is one day off", () => {
    const thu = "2026-12-24";
    const said = (...t: string[]) => t.map((en_text) => ({ role: "agent", en_text }));
    const fix = (d: string, ...t: string[]) => dateForNamedDay(d, said(...t), thu);
    expect(fix("2026-12-27", "Saturday ko poora five thousand, pakka?", "Thank you.")).toBe(
      "2026-12-26",
    );
    expect(fix("2026-12-26", "शुक्रवार को कर देंगे?")).toBe("2026-12-25");
    expect(fix("2026-12-25", "Shanivaar tak?")).toBe("2026-12-26");
    // Already right, a week later, two days named, no day named, not a date.
    expect(fix("2026-12-26", "Saturday, pakka?")).toBe("2026-12-26");
    expect(fix("2027-01-03", "agle Saturday ko?")).toBe("2027-01-02");
    expect(fix("2026-12-27", "Friday ya Saturday?")).toBe("2026-12-27");
    expect(fix("2026-12-30", "Friday ko, pakka?")).toBe("2026-12-30");
    expect(fix("2026-12-27", "kal kar denge?")).toBe("2026-12-27");
    expect(fix("", "Saturday?")).toBe("");
    // Never a day already gone, and never the borrower's own words alone.
    expect(fix("2026-12-24", "Wednesday ko bola tha")).toBe("2026-12-24");
    expect(dateForNamedDay("2026-12-27", [{ role: "user", en_text: "Saturday" }], thu)).toBe(
      "2026-12-27",
    );
    expect(
      aiOutcome(
        {
          ...result({ outcome: "ptp", ptp_amount: "5250", ptp_date: "2026-12-27" }),
          transcript: said("Saturday ko poora five thousand two hundred fifty, pakka?"),
        },
        thu,
      ).promiseDate,
    ).toBe("2026-12-26");
  });
  test("a promise too far out or without an amount goes to a person", () => {
    expect(
      aiOutcome(result({ outcome: "ptp", ptp_amount: "5000", ptp_date: "2027-03-01" }), today),
    ).toMatchObject({
      outcome: "callback",
      needsHuman: true,
      aiOutcome: "ptp_unclear",
    });
    expect(aiOutcome(result({ outcome: "ptp", ptp_date: "2026-12-10" }), today).outcome).toBe(
      "callback",
    );
  });
  test("'already paid' is the borrower's word: flagged for a person, no payment", () => {
    expect(aiOutcome(result({ outcome: "paid" }), today)).toMatchObject({
      outcome: "paid",
      needsHuman: true,
    });
  });
  test("wrong person and transfers are flagged", () => {
    // "He'll be home at seven": the AI says it will call then, so the time must survive.
    expect(
      aiOutcome(result({ outcome: "not_borrower", callback_time: "2026-12-17 19:00" }), today),
    ).toMatchObject({ outcome: "no_answer", callbackAt: "2026-12-17 19:00", needsHuman: true });
    expect(
      aiOutcome(result({ outcome: "dispute", callback_time: "2026-12-17 11:00" }), today),
    ).toMatchObject({ outcome: "dispute", callbackAt: "2026-12-17 11:00" });
    expect(aiOutcome(result({ outcome: "not_borrower" }), today)).toMatchObject({
      outcome: "no_answer",
      needsHuman: true,
    });
    expect(aiOutcome(result({ outcome: "transferred" }), today)).toMatchObject({
      outcome: "callback",
      needsHuman: true,
    });
  });
  test("a promise that also agreed a call back keeps the time and needs a person", () => {
    const promise = { outcome: "ptp", ptp_amount: "5000", ptp_date: today };
    expect(
      aiOutcome(result({ ...promise, callback_time: "2026-12-17 14:00" }), today),
    ).toMatchObject({
      outcome: "promised",
      promiseAmount: 5000,
      callbackAt: "2026-12-17 14:00",
      needsHuman: true,
    });
    expect(aiOutcome(result(promise), today)).toMatchObject({
      outcome: "promised",
      callbackAt: null,
      needsHuman: false,
    });
  });

  test("answered, spoke, then hung up: a callback for a person, not a no answer", () => {
    const call = (interaction_transcript: unknown) =>
      aiOutcome(
        parseSarvamWebhook({
          attempt_id: "a1",
          status: "connected",
          duration: 20,
          final_agent_variables: { outcome: "no_conversation" },
          interaction_transcript,
        })!,
        today,
      );
    const agent = { role: "agent", en_text: "Hello", indic_text: "नमस्ते" };
    expect(call([agent, { role: "user", en_text: "Yes", indic_text: "हाँ" }])).toMatchObject({
      outcome: "callback",
      aiOutcome: "ended_early",
      needsHuman: true,
    });
    for (const t of [[agent], [agent, { role: "user", indic_text: " " }], null])
      expect(call(t)).toMatchObject({ outcome: "no_answer", aiOutcome: "no_conversation" });
  });
  const said = (word: string, ...lines: string[]) =>
    aiOutcome(
      parseSarvamWebhook({
        attempt_id: "a1",
        status: "connected",
        duration: 20,
        final_agent_variables: { outcome: word },
        interaction_transcript: [
          { role: "agent", en_text: "Hello" },
          ...lines.map((en_text) => ({ role: "user", en_text })),
        ],
      })!,
      today,
    );
  test("a voicemail is nobody, whatever the AI called it", () => {
    for (const t of [
      "At the tone, please record your message. When you have finished recording, you may hang up.",
      "Record your message. When you have finished recording, you may hang up.",
    ])
      expect(said("no_conversation", t)).toMatchObject({
        outcome: "no_answer",
        aiOutcome: "voicemail",
        needsHuman: false,
      });
    expect(said("callback", "Yes, I'll record it, call later").aiOutcome).toBe("callback");
  });
  test("a phone's call screening is nobody, until a person comes on", () => {
    const stay = "Thanks. Please stay on the line.";
    const ask =
      "Hi, if you record your name and reason for calling, I'll see if this person is available.";
    const gone = "This person is not available right now. Goodbye.";
    for (const lines of [[stay], [ask, stay], [ask, stay, gone]])
      expect(said("callback", ...lines)).toMatchObject({
        outcome: "no_answer",
        aiOutcome: "call_screening",
        needsHuman: false,
      });
    expect(
      said(
        "not_borrower",
        "Say who you are and why you're calling.",
        "Thank you. Please hold while I connect you.",
        "Yes.",
        "After the tone, you can hang up when you're finished.",
      ).aiOutcome,
    ).toBe("voicemail");
    expect(said("no_conversation", "Please stay on the line.").aiOutcome).toBe("call_screening");
    expect(said("no_conversation", "Your message.").aiOutcome).toBe("voicemail");
    expect(said("no_conversation", stay, "Hello, who is this?").aiOutcome).toBe("ended_early");
    expect(said("callback", ask, "Yes, call me at four").aiOutcome).toBe("callback");
    expect(said("callback", stay, "At the tone, please record your message").aiOutcome).toBe(
      "voicemail",
    );
    expect(said("not_borrower", ask, stay, gone).aiOutcome).toBe("call_screening");
    expect(said("not_borrower", "He is not available right now").aiOutcome).toBe("not_borrower");
    // A person asking to hold is not a machine.
    expect(said("no_conversation", "Please hold on one minute").aiOutcome).toBe("ended_early");
  });
  test("a death is its own result: no call back, whatever the AI called it", () => {
    const dead = { outcome: "deceased", aiOutcome: "deceased", callbackAt: null, needsHuman: true };
    expect(
      said("callback", "Yes.", "That Khariwal has died.", "Please arrange the call"),
    ).toMatchObject(dead);
    expect(said("not_borrower", "He has passed away, I am his daughter speaking.")).toMatchObject(
      dead,
    );
    expect(said("not_borrower", "My father has passed away.")).toMatchObject(dead);
    expect(said("deceased", "Hello")).toMatchObject(dead);
    expect(said("callback", "राहुल शर्मा तो मर गए हैं, वो नहीं रहे")).toMatchObject(dead);
    // The borrower's own loss is a hardship, not the borrower's death.
    expect(said("callback", "My mother has passed away, call me later").aiOutcome).toBe("callback");
    expect(said("dispute", "My card has expired").aiOutcome).toBe("dispute");
  });
  test("a call back agreed without a time keeps the day, not midnight", () => {
    const at = (callback_time: string) =>
      aiOutcome(
        parseSarvamWebhook({
          status: "connected",
          duration: 20,
          final_agent_variables: { outcome: "callback", callback_time },
        })!,
        today,
      ).callbackAt;
    expect(at("2026-12-23 00:00")).toBe("2026-12-23");
    expect(at("2026-12-23")).toBe("2026-12-23");
    expect(at("2026-12-23 10:00")).toBe("2026-12-23 10:00");
    expect(at("tomorrow")).toBeNull();
  });
  test("names are said the way people say them", () => {
    for (const [file, spoken] of [
      ["VISHAL BHAGWANBHAI MONPARA", "Vishal Bhagwanbhai"],
      ["VERMA ROHITKUMAR DHANESHWAR", "Verma Rohitkumar"],
      ["MR MOHD SAEED SHAIKH", "Mohammad Saeed"],
      ["SREEKANTH P S", "Sreekanth"],
      ["A KHAN", "A Khan"],
      ["PUSHPA", "Pushpa"],
      ["REKHA Chugani", "Rekha Chugani"],
      ["Ms. Priya", "Priya"],
    ])
      expect(spokenName(file)).toBe(spoken);
  });
  test("'wrong number' from someone who knew of the settlement is checked by a person", () => {
    expect(
      said("wrong_number", "Yes, tell me", "A settlement has been made.", "Wrong number."),
    ).toMatchObject({ outcome: "paid", aiOutcome: "wrong_number_unclear", needsHuman: true });
    expect(said("wrong_number", "Who? Wrong number.").aiOutcome).toBe("wrong_number");
    expect(said("wrong_number", "I have not paid anything, wrong number").aiOutcome).toBe(
      "wrong_number",
    );
  });
  test("an accepted first settlement offer always goes to a person to approve", () => {
    expect(
      aiOutcome(
        result({ outcome: "settlement", ptp_amount: "4000", ptp_date: "2026-12-12" }),
        today,
      ),
    ).toMatchObject({
      outcome: "settlement",
      promiseAmount: 4000,
      promiseDate: "2026-12-12",
      needsHuman: true,
    });
    expect(aiOutcome(result({ outcome: "settlement" }), today)).toMatchObject({
      outcome: "callback",
      aiOutcome: "settlement_unclear",
      needsHuman: true,
    });
  });
  test("unanswered calls are no answer and not billed", () => {
    const r = result({}, "no_answer", 0);
    expect(aiOutcome(r, today).outcome).toBe("no_answer");
    expect(billedMinutes(r)).toBe(0);
  });
  test("billing rounds connected calls up to whole minutes", () => {
    expect(billedMinutes(result({}, "connected", 35))).toBe(1);
    expect(billedMinutes(result({}, "connected", 61))).toBe(2);
  });
});

describe("languages", () => {
  test("the database accepts every language the form offers", () => {
    const sql = readFileSync("src/supabase/migrations/20261216_ai_calls_all_languages.sql", "utf8");
    const allowed = [...sql.matchAll(/'([a-z]{2})'/g)].map((m) => m[1]);
    expect(AI_LANGUAGE_CODES).toEqual(["hi", "en", "mr", "gu", "kn", "ta"]);
    for (const code of AI_LANGUAGE_CODES) expect(allowed).toContain(code);
  });
});
