import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cleanExtraFilters, SCHEDULED_FILTERS } from "../src/lib/call-queue/column-filters";

describe("Call Queue column filters", () => {
  test("blank bank-file filters are dropped", () => {
    expect(cleanExtraFilters(undefined)).toBeUndefined();
    expect(cleanExtraFilters({ City: "  " })).toBeUndefined();
    expect(cleanExtraFilters({ City: " Pune ", Code: "" })).toEqual({ City: "Pune" });
  });

  test("every Scheduled value is one debtor_list knows", () => {
    const sql = readFileSync(
      "src/supabase/migrations/20261218_debtor_list_column_filters.sql",
      "utf8",
    );
    for (const [v] of SCHEDULED_FILTERS) expect(sql).toContain(`p->>'scheduled' = '${v}'`);
  });
});
