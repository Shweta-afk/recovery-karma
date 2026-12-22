import { describe, expect, test } from "bun:test";
import {
  buildExtensionSlots,
  buildQueueSlots,
  describeQueueUse,
  lineSummary,
  numberState,
  numberSummary,
  rangeError,
  type TrackerNumber,
} from "../src/lib/telephony/calling-tracker";

describe("ranges", () => {
  test("valid and invalid", () => {
    expect(rangeError({ from: 8601, to: 8669 }, "Extensions")).toBeNull();
    expect(rangeError({ from: 8669, to: 8601 }, "Extensions")).toMatch(/must not be after/);
    expect(rangeError({ from: 1, to: 5000 }, "Queues")).toMatch(/at most/);
    expect(rangeError({ from: 1.5, to: 3 }, "Queues")).toMatch(/whole numbers/);
  });
});

describe("extensions", () => {
  const slots = buildExtensionSlots(
    { from: 8601, to: 8605 },
    [
      { ext: "8601", name: "Aditi", role: "agent", company: "Axiotta", active: true },
      { ext: "8603", name: "Karan", role: "manager", company: "Abhiyanta", active: true },
      { ext: "9001", name: "Outside", role: "agent", company: "Axiotta", active: true },
    ],
    [
      { username: "8601", personName: "Aditi", company: "Axiotta" },
      { username: "8602", personName: "Pooja", company: "Axiotta" },
      { username: "saurabh3f60", personName: "Saurabh", company: "Axiotta" },
    ],
  );

  test("every extension in the range is listed, plus held ones outside it", () => {
    expect(slots.map((s) => s.ext)).toEqual(["8601", "8602", "8603", "8604", "8605", "9001"]);
    expect(slots.at(-1)?.outOfRange).toBe(true);
  });

  test("in use, free with an old login, free with no login", () => {
    const [a, b, , d] = slots;
    expect(a).toMatchObject({
      status: "in_use",
      holder: "Aditi",
      hasLogin: true,
      oldLoginName: null,
    });
    expect(b).toMatchObject({ status: "free", hasLogin: true, oldLoginName: "Pooja" });
    expect(d).toMatchObject({ status: "free", hasLogin: false, oldLoginName: null });
    expect(slots[2]).toMatchObject({ status: "in_use", role: "manager", company: "Abhiyanta" });
  });
});

describe("queues", () => {
  const slots = buildQueueSlots(
    { from: 3101, to: 3104 },
    [
      { queue: "3101", team: "RBL Bank", company: "Axiotta" },
      { queue: "3103", team: "Palak", company: "Abhiyanta" },
    ],
    [
      { company: "Axiotta", predictiveQueue: "3101", inboundQueue: "1081" },
      { company: "Abhiyanta", predictiveQueue: null, inboundQueue: null },
    ],
  );

  test("free and used queues; inbound queue outside the range is still listed", () => {
    expect(slots.map((s) => [s.queue, s.status])).toEqual([
      ["3101", "in_use"],
      ["3102", "free"],
      ["3103", "in_use"],
      ["3104", "free"],
      ["1081", "in_use"],
    ]);
    expect(slots[0].uses.map(describeQueueUse)).toEqual([
      "Team queue — RBL Bank (Axiotta)",
      "Company queue (fallback) — Axiotta",
    ]);
    expect(slots[4]).toMatchObject({ outOfRange: true });
    expect(describeQueueUse(slots[4].uses[0])).toBe("Incoming queue — Axiotta");
  });
});

describe("lines", () => {
  test("caps given out vs outgoing lines", () => {
    const s = lineSummary({ totalChannels: 60, inboundReserve: 8 }, [
      { company: "A", enabled: true, max: 20, reserved: 0, activeOutbound: 3 },
      { company: "B", enabled: true, max: 10, reserved: 2, activeOutbound: 1 },
      { company: "C", enabled: false, max: 15, reserved: 0, activeOutbound: 0 },
    ]);
    expect(s).toEqual({
      total: 60,
      inboundReserve: 8,
      outgoing: 52,
      capsGiven: 30,
      guaranteed: 2,
      notGiven: 22,
      activeOutbound: 4,
    });
  });

  test("never below zero when caps overlap", () => {
    const s = lineSummary({ totalChannels: 30, inboundReserve: 5 }, [
      { company: "A", enabled: true, max: 20, reserved: 0, activeOutbound: 0 },
      { company: "B", enabled: true, max: 20, reserved: 0, activeOutbound: 0 },
    ]);
    expect(s.notGiven).toBe(0);
  });
});

describe("numbers", () => {
  const n = (p: Partial<TrackerNumber>): TrackerNumber => ({
    number: "7969263701",
    prefix: "3701",
    label: null,
    status: "available",
    company: null,
    manual: false,
    rotation: false,
    assignable: true,
    coolingUntil: null,
    ...p,
  });

  test("counts by company and kind, free vs resting", () => {
    const s = numberSummary([
      n({ status: "assigned", company: "A", manual: true }),
      n({ status: "assigned", company: "A" }),
      n({ status: "assigned", company: "A", rotation: true }),
      n({ status: "assigned", company: "A", aiOnly: true }),
      n({ status: "assigned", company: "B" }),
      n({}),
      n({ status: "cooling", assignable: false }),
      n({ status: "cooling", assignable: true }),
      n({ status: "blocked", assignable: false }),
    ]);
    expect(s).toMatchObject({ total: 9, held: 5, free: 2, resting: 1, blocked: 1, retired: 0 });
    expect(s.byCompany).toEqual([
      { company: "A", manual: 1, queue: 1, rotation: 1, ai: 1, total: 4 },
      { company: "B", manual: 0, queue: 1, rotation: 0, ai: 0, total: 1 },
    ]);
  });

  test("status words", () => {
    expect(numberState(n({ status: "assigned", company: "A", rotation: true }))).toBe(
      "In use — Daily fresh",
    );
    expect(numberState(n({}))).toBe("Free");
    expect(numberState(n({ status: "cooling", assignable: false }))).toBe("Resting after release");
  });
});
