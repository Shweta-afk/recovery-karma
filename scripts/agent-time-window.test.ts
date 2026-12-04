import { setWorkShift, workWindow as ww } from "../src/lib/agent-time-stats";
import { validateWorkSchedule } from "../src/lib/work-schedule";
import { describe, expect, test } from "bun:test";
import {
  daysBetween,
  getAgentTimeStats,
  getAgentTimeStatsRange,
  workWindow,
} from "../src/lib/agent-time-stats";
import type { StatusInterval } from "../src/lib/agent-presence-store";
import type { DispositionRecord } from "../src/lib/disposition-store";

const DAY = "2026-11-20"; // a past day, so open/closed maths don't depend on "now"
const at = (hhmm: string) => `${DAY}T${hhmm}:00+05:30`;
const iv = (status: StatusInterval["status"], from: string, to: string): StatusInterval => ({
  agentId: "a@x.com",
  status,
  startedAt: at(from),
  endedAt: at(to),
  lastSeenAt: at(to),
});
const call = (time: string, durationSeconds: number) =>
  ({
    time: at(time),
    durationSeconds,
    ringSeconds: 10,
    wrapSeconds: 20,
  }) as unknown as DispositionRecord;

describe("time is measured 8 am – 8 pm IST", () => {
  test("the window", () => {
    const w = workWindow(DAY);
    expect(w.end - w.start).toBe(12 * 3600_000);
    expect(new Date(w.start).toISOString()).toBe("2026-11-20T02:30:00.000Z");
  });
  test("logged-in time before 8 and after 8 pm is not counted", () => {
    const s = getAgentTimeStats("a@x.com", [], DAY, [iv("available", "07:00", "21:00")]);
    expect(s.loggedInSeconds).toBe(12 * 3600);
    expect(s.loginTime?.getTime()).toBe(workWindow(DAY).start);
  });
  test("a break that straddles 8 am only counts from 8", () => {
    const s = getAgentTimeStats("a@x.com", [], DAY, [
      iv("break", "07:30", "08:30"),
      iv("available", "08:30", "12:00"),
    ]);
    expect(s.breakSeconds).toBe(30 * 60);
    expect(s.loggedInSeconds).toBe(4 * 3600 - 0);
  });
  test("only the part of a call inside the shift counts", () => {
    const s = getAgentTimeStats(
      "a@x.com",
      // 07:59 save: all before 8. 20:00 save: all of it before 8 pm. 08:05 save: 600 s of talk
      // started 07:54:40, so only 05:00 − 00:20 wrap = 280 s of talk is inside.
      [
        call("07:59", 600),
        call("09:00", 300),
        call("20:00", 900),
        call("19:59", 100),
        call("08:05", 600),
      ],
      DAY,
      [iv("available", "08:00", "20:00")],
    );
    expect(s.callingSeconds).toBe(300 + 900 + 100 + 280);
    expect(s.ringingSeconds).toBe(30);
    expect(s.dispositionSeconds).toBe(80);
  });
  test("a form left open overnight counts only from the shift start", () => {
    const left = {
      time: at("10:03"),
      durationSeconds: 24,
      ringSeconds: 10,
      wrapSeconds: 59219, // call ended 17:36 the evening before
    } as unknown as DispositionRecord;
    const s = getAgentTimeStats("a@x.com", [left], DAY, [iv("available", "08:00", "12:00")]);
    expect(s.dispositionSeconds).toBe(2 * 3600 + 3 * 60);
    expect(s.callingSeconds).toBe(0);
  });
  test("someone only signed in overnight has no tracked time, not a negative", () => {
    const s = getAgentTimeStats("a@x.com", [], DAY, [iv("available", "21:00", "23:00")]);
    expect(s.loggedInSeconds).toBe(0);
    expect(s.idleSeconds).toBe(0);
    expect(s.loginTime).toBeNull();
  });
});

describe("presence rows that overlap or were closed late", () => {
  test("two tabs open at once count the time once", () => {
    const s = getAgentTimeStats("a@x.com", [], DAY, [
      iv("available", "09:00", "13:00"),
      iv("available", "10:00", "14:00"),
    ]);
    expect(s.loggedInSeconds).toBe(5 * 3600);
  });
  test("a row closed long after its last heartbeat ends at the heartbeat", () => {
    const s = getAgentTimeStats("a@x.com", [], DAY, [
      {
        agentId: "a@x.com",
        status: "available",
        startedAt: at("09:00"),
        endedAt: "2026-11-25T10:00:00+05:30",
        lastSeenAt: at("11:00"),
      },
    ]);
    expect(s.loggedInSeconds).toBe(2 * 3600 + 3 * 60);
    expect(s.logoutTime).not.toBeNull();
  });
  test("break never exceeds logged-in time", () => {
    const s = getAgentTimeStats("a@x.com", [], DAY, [
      iv("break", "09:00", "10:00"),
      iv("lunch", "09:30", "10:00"),
    ]);
    expect(s.breakSeconds).toBe(3600);
    expect(s.idleSeconds).toBe(0);
  });
});

describe("an app left open overnight is not a login", () => {
  const overnight: StatusInterval = {
    agentId: "a@x.com",
    status: "available",
    startedAt: "2026-11-19T15:00:00+05:30",
    endedAt: at("19:00"),
    lastSeenAt: at("19:00"),
  };
  test("counts only from the first call of the day", () => {
    const s = getAgentTimeStats("a@x.com", [call("10:01", 30)], DAY, [overnight]);
    // first call began at 10:01 minus 30 s talk, 10 s ring, 20 s wrap = 10:00
    expect(s.loggedInSeconds).toBe(9 * 3600);
    expect(s.loginTime?.getTime()).toBe(new Date(at("10:00")).getTime());
  });
  test("counts nothing on a day with no calls", () => {
    const s = getAgentTimeStats("a@x.com", [], DAY, [overnight]);
    expect(s.loggedInSeconds).toBe(0);
  });
});

describe("time over a range of days", () => {
  test("each day is measured on its own and added up", () => {
    const iv2 = (day: string, from: string, to: string): StatusInterval => ({
      agentId: "a@x.com",
      status: "available",
      startedAt: `${day}T${from}:00+05:30`,
      endedAt: `${day}T${to}:00+05:30`,
      lastSeenAt: `${day}T${to}:00+05:30`,
    });
    const s = getAgentTimeStatsRange("a@x.com", [], "2026-11-19", "2026-11-20", [
      iv2("2026-11-19", "10:00", "12:00"),
      iv2("2026-11-20", "09:00", "10:00"),
    ]);
    expect(s.loggedInSeconds).toBe(3 * 3600);
    expect(daysBetween("2026-11-29", "2026-12-02")).toEqual([
      "2026-11-29",
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
    ]);
  });
});

import { setFixedBreak } from "../src/lib/agent-time-stats";

describe("a company's fixed break (Axiotta 1:10–2:30 pm)", () => {
  const withBreak = (fn: () => void) => {
    setFixedBreak({ start: "13:10", end: "14:30" });
    try {
      fn();
    } finally {
      setFixedBreak(null);
    }
  };
  test("lunch is cut out of signed-in time and reported on its own", () => {
    withBreak(() => {
      const s = getAgentTimeStats("a@x.com", [], DAY, [iv("available", "08:00", "20:00")]);
      expect(s.loggedInSeconds).toBe(12 * 3600 - 80 * 60);
      expect(s.lunchSeconds).toBe(80 * 60);
      expect(s.idleSeconds).toBe(12 * 3600 - 80 * 60); // not idle at lunch
    });
  });
  test("a break the agent picked only counts outside the fixed break", () => {
    withBreak(() => {
      const s = getAgentTimeStats("a@x.com", [], DAY, [
        iv("available", "08:00", "13:00"),
        iv("break", "13:00", "15:00"),
        iv("available", "15:00", "20:00"),
      ]);
      expect(s.breakSeconds).toBe(40 * 60); // 13:00–13:10 and 14:30–15:00
      expect(s.lunchSeconds).toBe(80 * 60);
    });
  });
  test("a call made during the fixed break is not counted (outside working time)", () => {
    withBreak(() => {
      const s = getAgentTimeStats("a@x.com", [call("13:30", 300)], DAY, [
        iv("available", "08:00", "20:00"),
      ]);
      expect(s.callingSeconds).toBe(0);
      expect(s.idleSeconds).toBe(12 * 3600 - 80 * 60);
    });
  });
  test("no fixed break set = the old behaviour, lunchSeconds null", () => {
    const s = getAgentTimeStats("a@x.com", [], DAY, [iv("available", "08:00", "20:00")]);
    expect(s.loggedInSeconds).toBe(12 * 3600);
    expect(s.lunchSeconds).toBeNull();
  });
});

describe("company shift (admin setting)", () => {
  test("a 09:30–18:30 shift counts only inside it", () => {
    setWorkShift({ start: "09:30", end: "18:30" });
    try {
      expect(new Date(ww(DAY).start).toISOString().slice(11, 16)).toBe("04:00");
      const s = getAgentTimeStats("a@x.com", [], DAY, [iv("available", "08:00", "20:00")]);
      expect(s.loggedInSeconds).toBe(9 * 3600);
    } finally {
      setWorkShift(null);
    }
  });
  test("bad shift falls back to 8–8", () => {
    setWorkShift({ start: "18:00", end: "09:00" });
    expect(new Date(ww(DAY).start).toISOString().slice(11, 16)).toBe("02:30");
    setWorkShift(null);
  });
  test("validation", () => {
    const ok = { shiftStart: "09:00", shiftEnd: "18:00", breakStart: null, breakEnd: null };
    expect(validateWorkSchedule(ok)).toBeNull();
    expect(validateWorkSchedule({ ...ok, shiftEnd: "08:00" })).not.toBeNull();
    expect(validateWorkSchedule({ ...ok, breakStart: "13:00", breakEnd: "14:00" })).toBeNull();
    expect(validateWorkSchedule({ ...ok, breakStart: "08:00", breakEnd: "09:30" })).not.toBeNull();
    expect(validateWorkSchedule({ ...ok, breakStart: "13:00", breakEnd: null })).not.toBeNull();
  });
});
