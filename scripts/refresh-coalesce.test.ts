import { describe, expect, test } from "bun:test";
import {
  coalesced,
  FULL_REFRESH_MS,
  mergeRecent,
  needsFullRefresh,
} from "../src/lib/refresh-coalesce";

describe("concurrent refreshes share one read", () => {
  test("three callers at once → one run plus one trailing run", async () => {
    let runs = 0;
    let release!: () => void;
    const refresh = coalesced(async () => {
      runs++;
      if (runs === 1) await new Promise<void>((r) => (release = r));
    });
    const a = refresh();
    const b = refresh();
    const c = refresh();
    expect(runs).toBe(1);
    release();
    await Promise.all([a, b, c]);
    expect(runs).toBe(2);
  });

  test("a failed run does not block the next one", async () => {
    let runs = 0;
    const refresh = coalesced(async () => {
      runs++;
      if (runs === 1) throw new Error("boom");
    });
    await expect(refresh()).rejects.toThrow("boom");
    await refresh();
    expect(runs).toBe(2);
  });
});

describe("full vs recent-only reads", () => {
  const base = {
    requested: false,
    lastFullAt: 1_000,
    lastFullUser: "u1",
    user: "u1",
    cachedRows: 10,
    now: 2_000,
  };
  test("recent-only once a full read has happened for this user", () => {
    expect(needsFullRefresh(base)).toBe(false);
  });
  test("full on first read, another user, empty cache, request, or every 10 minutes", () => {
    expect(needsFullRefresh({ ...base, lastFullAt: null })).toBe(true);
    expect(needsFullRefresh({ ...base, user: "u2" })).toBe(true);
    expect(needsFullRefresh({ ...base, cachedRows: 0 })).toBe(true);
    expect(needsFullRefresh({ ...base, requested: true })).toBe(true);
    expect(needsFullRefresh({ ...base, now: 1_000 + FULL_REFRESH_MS })).toBe(true);
  });
});

describe("merging the recent window", () => {
  const t = (iso: string) => iso;
  const windowStart = Date.parse("2026-12-02T09:00:00Z");
  test("recent rows replaced, older kept, newest first", () => {
    const cached = [
      { id: "new-gone", time: t("2026-12-02T09:30:00Z") },
      { id: "recent", time: t("2026-12-02T09:10:00Z"), v: 1 },
      { id: "old", time: t("2026-12-02T08:00:00Z") },
    ];
    const fresh = [
      { id: "brand-new", time: t("2026-12-02T09:40:00Z") },
      { id: "recent", time: t("2026-12-02T09:10:00Z"), v: 2 },
    ];
    const out = mergeRecent(cached, fresh, windowStart);
    expect(out.map((r) => r.id)).toEqual(["brand-new", "recent", "old"]);
    expect((out[1] as { v?: number }).v).toBe(2);
  });
});
