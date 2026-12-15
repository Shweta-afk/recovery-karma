import { describe, expect, test } from "bun:test";
import {
  aiCallRefusal,
  aiCallVariables,
  aiOutcome,
  billedMinutes,
  outboundRequest,
  parsePilotNumbers,
  parseSarvamWebhook,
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
  const base = {
    clientId: "0a3aedc6-4227-455c-8c89-6821194e2442",
    pilotNumbers: cfg.pilotNumbers,
    onDoNotCall: false,
    callingPaused: false,
    now: inShift,
  };
  test("pilot number in shift is allowed", () => {
    expect(aiCallRefusal({ ...base, phone: "+919876543210" })).toBeNull();
  });
  test("any company but Axiotta Technologies is refused", () => {
    const other = { ...base, clientId: "11111111-1111-1111-1111-111111111111" };
    expect(aiCallRefusal({ ...other, phone: "9876543210" })).toBe("not_pilot_company");
  });
  test("any other number is refused during the pilot", () => {
    expect(aiCallRefusal({ ...base, phone: "9000000000" })).toBe("not_pilot_number");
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
    const v = aiCallVariables({
      borrowerName: " Rohit Tambe ",
      lenderName: "AU Bank",
      agencyName: "Axiotta",
      amountDue: 12450.4,
      dueDate: "2026-12-05",
      loanReference: "AUL 0000 4821",
      language: "mr",
      purpose: "overdue",
      humanAvailable: false,
    });
    expect(v.amount_due).toBe("12,450");
    expect(v.due_date).toBe("5 December 2026");
    expect(v.loan_last4).toBe("4821");
    expect(v.human_available).toBe("no");
    expect(v.borrower_name).toBe("Rohit Tambe");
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
    expect(aiOutcome(result({ outcome: "not_borrower" }), today)).toMatchObject({
      outcome: "no_answer",
      needsHuman: true,
    });
    expect(aiOutcome(result({ outcome: "transferred" }), today)).toMatchObject({
      outcome: "callback",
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
