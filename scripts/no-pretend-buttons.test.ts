// A button whose whole job is to say it worked. Until 2026-12-04 "Send Pay Link", "Statement",
// "Flag", "Share Details", "Settlement" and "Create Follow-up" did nothing but show a success
// message, so agents believed the borrower had been sent something.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".tsx") ? [p] : [];
  });

test("no button only shows a success message", () => {
  const pretend = /onClick=\{\(\) =>\s*\{?\s*toast(\.success|\.info)?\(/;
  expect(files("src").filter((f) => pretend.test(readFileSync(f, "utf8")))).toEqual([]);
});
