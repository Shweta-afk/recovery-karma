import { describe, expect, test } from "bun:test";
import {
  buildUsageReport,
  projectCalls,
  scopeForManager,
  shiftElapsed,
  type UsageCall,
} from "../src/lib/telephony/number-usage";

const numbers = [
  { id: "m1", number: "0796926001", manual: true, dailyCap: null, resting: false },
  { id: "m2", number: "0796926002", manual: true, dailyCap: null, resting: false },
  { id: "q1", number: "0796926101", manual: false, dailyCap: 10, resting: false },
  { id: "q2", number: "0796926102", manual: false, dailyCap: 10, resting: false },
];
const portfolios = [
  { id: "pA", name: "AU", managerId: "A", managerName: "Asha", live: true, numberIds: ["q1"] },
  {
    id: "pB",
    name: "RBL",
    managerId: "B",
    managerName: "Bala",
    live: true,
    numberIds: ["q1", "q2"],
  },
  { id: "pC", name: "TVS", managerId: "B", managerName: "Bala", live: true, numberIds: [] },
  { id: "pOld", name: "Old", managerId: "A", managerName: "Asha", live: false, numberIds: ["q2"] },
];
const agentManager = new Map([
  ["a1", { managerId: "A", managerName: "Asha" }],
  ["b1", { managerId: "B", managerName: "Bala" }],
]);
const calls = (n: number, c: UsageCall): UsageCall[] => Array.from({ length: n }, () => c);

describe("number usage", () => {
  const report = buildUsageReport({
    numbers,
    portfolios,
    calls: [
      ...calls(30, { didId: "m1", agentId: "a1", portfolioId: null }),
      ...calls(10, { didId: "m2", agentId: "b1", portfolioId: null }),
      ...calls(9, { didId: "q1", agentId: "a1", portfolioId: "pA" }),
      ...calls(3, { didId: "q1", agentId: "b1", portfolioId: "pB" }),
      ...calls(2, { didId: "x", agentId: "b1", portfolioId: "pB" }), // number no longer held
    ],
    agentManager,
    defaultCap: 150,
    elapsed: 1,
  });

  test("calls split by the kind of number they went out on, credited to managers", () => {
    expect(report.totals).toMatchObject({
      manualNumbers: 2,
      queueNumbers: 2,
      manualCalls: 40,
      queueCalls: 12,
      manualCapacity: 300,
      queueCapacity: 20,
      overCap: 1,
    });
    const asha = report.managers.find((m) => m.managerId === "A")!;
    expect(asha).toMatchObject({ manualCalls: 30, queueCalls: 9 });
    expect(asha.manualShare).toBe(0.75);
    expect(asha.queueShare).toBe(0.75);
  });

  test("portfolio verdicts: shared numbers count every portfolio's load", () => {
    const byName = new Map(report.portfolios.map((p) => [p.name, p]));
    expect(byName.has("Old")).toBe(false);
    // AU: 9 calls on q1 (cap 10), but q1 also carried RBL's 3 → 12 > 10.
    expect(byName.get("AU")).toMatchObject({
      numbers: 1,
      calls: 9,
      numbersLoad: 12,
      verdict: "short",
    });
    expect(byName.get("RBL")).toMatchObject({ numbers: 2, calls: 3, numbersCapacity: 20 });
    expect(byName.get("RBL")!.verdict).toBe("ok");
    expect(byName.get("TVS")!.verdict).toBe("no_numbers");
  });

  test("numbers list who used them and which live portfolios hold them", () => {
    const q1 = report.numbers.find((n) => n.id === "q1")!;
    expect(q1.calls).toBe(12);
    expect(q1.level).toBe("red");
    expect(q1.portfolios.sort()).toEqual(["AU", "RBL"]);
    expect(q1.byManager[0]).toMatchObject({ managerName: "Asha", calls: 9 });
    expect(report.numbers.find((n) => n.id === "q2")!.portfolios).toEqual(["RBL"]);
  });

  test("a manager sees their own row, the rest folded together, and only their portfolios", () => {
    const s = scopeForManager(report, "B");
    expect(s.managers.map((m) => m.managerName)).toEqual(["Bala", "Rest of the company"]);
    expect(s.managers[1]).toMatchObject({ manualCalls: 30, queueCalls: 9 });
    expect(s.portfolios.map((p) => p.name).sort()).toEqual(["RBL", "TVS"]);
    const q1 = s.numbers.find((n) => n.id === "q1")!;
    expect(q1.byManager.map((b) => b.managerName)).toEqual(["Bala", "Others"]);
    expect(JSON.stringify(s)).not.toContain("Asha");
  });

  test("AI calls are counted apart from the team's Call Queue calls", () => {
    const r = buildUsageReport({
      numbers: [
        ...numbers,
        { id: "ai1", number: "0796926201", manual: false, ai: true, dailyCap: 60, resting: false },
      ],
      portfolios,
      calls: [
        ...calls(4, { didId: "ai1", agentId: null, portfolioId: "pA" }),
        ...calls(2, { didId: "q1", agentId: "a1", portfolioId: "pA" }),
      ],
      agentManager,
      defaultCap: 150,
      elapsed: 1,
    });
    expect(r.totals).toMatchObject({ aiNumbers: 1, aiCalls: 4, aiCapacity: 60, queueNumbers: 2 });
    expect(r.managers[0]).toMatchObject({ managerId: "A", queueCalls: 2, aiCalls: 4 });
    expect(r.portfolios.find((p) => p.id === "pA")!.calls).toBe(2);
    expect(r.numbers.at(-1)).toMatchObject({ id: "ai1", ai: true, calls: 4, portfolios: [] });
  });

  test("pace: projection over the shift", () => {
    expect(shiftElapsed("2026-12-02", new Date("2026-12-02T08:30:00Z"))).toBeCloseTo(0.5, 5); // 14:00 IST
    expect(shiftElapsed("2026-12-02", new Date("2026-12-02T15:00:00Z"))).toBe(1);
    expect(shiftElapsed("2026-12-02", new Date("2026-12-02T01:00:00Z"))).toBe(0);
    expect(projectCalls(50, 0.5)).toBe(100);
    expect(projectCalls(5, 0.05)).toBe(5);
    expect(projectCalls(50, 1)).toBe(50);
  });
});
