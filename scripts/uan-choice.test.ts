// "Which UAN?" for the employment lookups (user, 2026-12-16). See src/lib/profilex/uan-choice.ts.
import { describe, expect, test } from "bun:test";
import { getService } from "../src/lib/profilex/catalogue";
import { latestPerUan, pickUan, uanChoices, usedUan } from "../src/lib/profilex/uan-choice";

const from = getService("employment-latest")!.derivedFrom!;
const list = {
  uan: [
    { uan: "100000000001", name: "A" },
    { uan: "100000000002", name: "A" },
  ],
};

describe("uanChoices", () => {
  test("every UAN of a list reply, in order", () => {
    expect(uanChoices(from, [list, undefined])).toEqual(["100000000001", "100000000002"]);
  });
  test("a plain string reply is one choice", () => {
    expect(uanChoices(from, [{ uan: "100000000009" }])).toEqual(["100000000009"]);
  });
  test("the skip-tracing bundle adds its own, without repeats", () => {
    const bundle = { vreMobileToUan: { uan: ["100000000002", "100000000003"] } };
    expect(uanChoices(from, [list, bundle])).toEqual([
      "100000000001",
      "100000000002",
      "100000000003",
    ]);
  });
  test("nothing on file → no choices", () => {
    expect(uanChoices(from, [undefined, undefined])).toEqual([]);
    expect(uanChoices(from, [{ uan: null }])).toEqual([]);
  });
});

describe("pickUan", () => {
  const choices = ["100000000001", "100000000002"];
  test("default is the first", () => expect(pickUan(choices, undefined).uan).toBe("100000000001"));
  test("a listed UAN is taken", () =>
    expect(pickUan(choices, "100000000002").uan).toBe("100000000002"));
  test("a UAN the borrower's lookup did not return is refused", () => {
    const r = pickUan(choices, "999999999999");
    expect(r.uan).toBeNull();
    expect(r.error).toBeTruthy();
  });
  test("no choices → null, no error (the server says no UAN on file)", () =>
    expect(pickUan([], undefined)).toEqual({ uan: null }));
});

describe("usedUan / latestPerUan", () => {
  test("older lookups without requestedUan ran on the default", () => {
    expect(usedUan({ data: {} }, "100000000001")).toBe("100000000001");
    expect(usedUan({ requestedUan: "100000000002" }, "100000000001")).toBe("100000000002");
  });
  test("newest per UAN, newest first", () => {
    const traces = [
      { id: "c", response: { requestedUan: "100000000002" } },
      { id: "b", response: { requestedUan: "100000000001" } },
      { id: "a", response: {} },
    ];
    expect(latestPerUan(traces, "100000000001").map((x) => [x.uan, x.trace.id])).toEqual([
      ["100000000002", "c"],
      ["100000000001", "b"],
    ]);
  });
});
