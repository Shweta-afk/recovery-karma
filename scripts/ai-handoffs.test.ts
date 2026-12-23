// After an AI call: when a person takes over, who, and whose result it is.
import { describe, expect, test } from "bun:test";
import { handoffReason, suggestAgent, type Candidate } from "../src/lib/ai-agent/handoff-rules";
import { buildAiReport, type ReportCall, type ReportInput } from "../src/lib/ai-agent/report";
import type { AiOutcome } from "../src/lib/ai-agent/sarvam-rules";

const o = (x: Partial<AiOutcome>): AiOutcome => ({
  outcome: "callback",
  aiOutcome: "callback",
  promiseAmount: null,
  promiseDate: null,
  callbackAt: null,
  needsHuman: false,
  summary: "",
  ...x,
});
const said = (role: "user" | "agent", en_text: string) => ({ role, en_text });

describe("who needs a person", () => {
  test("a borrower who asks about settlement, even when the call ends as a call back", () => {
    const t = [said("agent", "Will you pay?"), said("user", "Is there no settlement for this?")];
    expect(handoffReason("connected", o({ callbackAt: "2026-12-19 10:00" }), t)).toBe("settlement");
  });
  test("the AI explaining settlement is not the borrower asking", () => {
    const t = [said("agent", "A settlement lowers your score."), said("user", "I will pay.")];
    expect(handoffReason("connected", o({ outcome: "promised", aiOutcome: "ptp" }), t)).toBeNull();
  });
  test("an agreed call back, a dispute and a paid claim do; someone else answering does not", () => {
    expect(handoffReason("connected", o({ callbackAt: "2026-12-19 10:00" }), [])).toBe("callback");
    expect(handoffReason("connected", o({ outcome: "dispute" }), [])).toBe("dispute");
    expect(handoffReason("connected", o({ outcome: "paid" }), [])).toBe("paid");
    const done = [said("user", "The settlement has been paid.")];
    expect(handoffReason("connected", o({ outcome: "paid" }), done)).toBe("paid");
    const other = o({ aiOutcome: "not_borrower", callbackAt: "2026-12-19 10:00" });
    expect(handoffReason("connected", other, [])).toBeNull();
    expect(handoffReason("no_answer", o({}), [])).toBeNull();
    // A document is awaited and a person follows up.
    expect(handoffReason("connected", o({ outcome: "deceased" }), [])).toBe("death");
    expect(handoffReason("connected", o({ aiOutcome: "medical" }), [])).toBe("medical");
  });
});

describe("which agent", () => {
  const c = (x: Partial<Candidate> & { id: string }): Candidate => ({
    name: x.id,
    owns: false,
    spokeBefore: false,
    waiting: 0,
    contacts: 0,
    wins: 0,
    ...x,
  });
  test("the account's own agent, then one who knows the borrower", () => {
    const busy = c({ id: "busy", owns: true, waiting: 9 });
    const knows = c({ id: "knows", spokeBefore: true, waiting: 5 });
    expect(suggestAgent([c({ id: "free" }), knows, busy])?.id).toBe("busy");
    expect(suggestAgent([c({ id: "free" }), knows])?.id).toBe("knows");
  });
  test("then least waiting, then the better closer; few calls prove nothing", () => {
    const good = c({ id: "good", contacts: 100, wins: 30 });
    const lucky = c({ id: "lucky", contacts: 2, wins: 2 });
    expect(suggestAgent([good, lucky])?.id).toBe("good");
    expect(suggestAgent([{ ...good, waiting: 1 }, lucky])?.id).toBe("lucky");
    expect(suggestAgent([])).toBeNull();
  });
});

describe("whose result it is", () => {
  const call = (x: Partial<ReportCall>): ReportCall => ({
    debtor_id: "d1",
    created_at: "2026-12-10T06:00:00Z",
    language: "Hindi",
    status: "connected",
    ai_outcome: "callback",
    outcome: "callback",
    promise_amount: null,
    promise_date: null,
    billed_minutes: 2,
    duration_seconds: 90,
    summary: null,
    transcript: [],
    ...x,
  });
  const input = (x: Partial<ReportInput>): ReportInput => ({
    calls: [call({})],
    handoffs: [],
    humanCalls: [],
    payments: [],
    borrowers: new Map(),
    agents: new Map([["a1", "Agent One"]]),
    ...x,
  });
  const spoke = {
    debtor_id: "d1",
    agent_id: "a1",
    outcome: "settlement",
    created_at: "2026-12-12T06:00:00Z",
  };
  const pay = (day: string) => ({
    debtor_id: "d1",
    amount: 1000,
    received_at: `${day}T06:30:00Z`,
  });

  test("paid before any agent spoke is the AI's; paid after is shared with that agent", () => {
    const r = buildAiReport(
      input({ humanCalls: [spoke], payments: [pay("2026-12-11"), pay("2026-12-13")] }),
    );
    expect(r.collectedByAi).toBe(1000);
    expect(r.collectedWithAgent).toBe(1000);
    expect(r.agents[0]).toMatchObject({ name: "Agent One", agreed: 1, collected: 1000 });
  });
  test("an agent's unanswered try changes nothing; money before the AI call isn't counted", () => {
    const r = buildAiReport(
      input({
        humanCalls: [{ ...spoke, outcome: "no_answer" }],
        payments: [pay("2026-12-09"), pay("2026-12-13")],
      }),
    );
    expect(r.collectedByAi).toBe(1000);
    expect(r.collectedWithAgent).toBe(0);
    expect(r.agents).toHaveLength(0);
  });
  test("a call nobody really answered earns the AI nothing", () => {
    for (const c of [call({ status: "no_answer" }), call({ ai_outcome: "not_borrower" })]) {
      const r = buildAiReport(input({ calls: [c], payments: [pay("2026-12-13")] }));
      expect(r.collectedByAi).toBe(0);
      expect(r.conversations).toBe(0);
    }
  });
});
