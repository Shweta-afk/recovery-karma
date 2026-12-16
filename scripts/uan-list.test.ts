// Mobile → UAN answered one string until 2026-12-16, then a list of { uan, name } for a person with
// several EPFO accounts. The list was shown as "[object Object],[object Object]" and sent as the
// employment lookups' UAN, so they failed with HTTP 500. Both shapes must work.
import { describe, expect, test } from "bun:test";
import { PROFILEX_SERVICES, uanList } from "../src/lib/profilex/catalogue";

const extractFor = (id: string) =>
  PROFILEX_SERVICES.find((s) => s.id === id)!.derivedFrom!.sources[0].extract;

describe("uanList", () => {
  test("one UAN as a string", () => {
    expect(uanList("101183570969")).toEqual(["101183570969"]);
  });
  test("a list of { uan, name }", () => {
    expect(
      uanList([
        { uan: "101183570969", name: "Bradley Sircar" },
        { uan: "100882942041", name: "Bradley Sircar" },
      ]),
    ).toEqual(["101183570969", "100882942041"]);
  });
  test("a list of strings, duplicates and blanks dropped", () => {
    expect(uanList(["1", "", "1", null, "2"])).toEqual(["1", "2"]);
  });
  test("nothing", () => {
    expect(uanList(null)).toEqual([]);
    expect(uanList([])).toEqual([]);
    expect(uanList("")).toEqual([]);
  });
});

describe("employment lookups get one real UAN", () => {
  for (const id of ["employment-latest", "employment-history"]) {
    test(id, () => {
      const extract = extractFor(id);
      expect(extract({ uan: [{ uan: "101183570969", name: "x" }, { uan: "100882942041" }] })).toBe(
        "101183570969",
      );
      expect(extract({ uan: "100882942041" })).toBe("100882942041");
      expect(extract({ uan: null })).toBeNull();
    });
  }
});
