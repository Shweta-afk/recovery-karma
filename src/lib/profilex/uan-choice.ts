// Which UAN an employment lookup runs on (user, 2026-12-16). Mobile → UAN can return several UANs
// for one person; the employment lookups take one. By default the first the provider lists; a
// manager may pick another, but only one that this borrower's own stored lookup returned — never
// a value typed in the browser (same rule as every chained input). Pure: no I/O.

import type { DerivedFrom } from "./catalogue";

type Data = Record<string, unknown> | null | undefined;

/** Every UAN the borrower's stored source lookups hold, in source order, first = the default.
 *  `dataBySource[i]` is the `data` of the newest done trace of `from.sources[i]`. */
export function uanChoices(from: DerivedFrom, dataBySource: Data[]): string[] {
  const out: string[] = [];
  from.sources.forEach((src, i) => {
    const d = dataBySource[i];
    if (!d) return;
    const all = src.extractAll ? src.extractAll(d) : [src.extract(d)].filter(Boolean);
    for (const u of all as string[]) if (!out.includes(u)) out.push(u);
  });
  return out;
}

/** The UAN to send: the requested one if the borrower's lookups returned it, else the default.
 *  `error` when a UAN was asked for that is not one of theirs. */
export function pickUan(
  choices: string[],
  requested: string | null | undefined,
): { uan: string | null; error?: string } {
  if (!requested) return { uan: choices[0] ?? null };
  if (choices.includes(requested)) return { uan: requested };
  return {
    uan: null,
    error: "That UAN was not returned by this borrower's Mobile to UAN lookup.",
  };
}

/** The UAN a stored employment lookup ran on. Lookups before 2026-12-16 did not record it; they
 *  ran on the borrower's only UAN, which is the default. */
export function usedUan(response: unknown, fallback: string | null): string | null {
  const r = response as { requestedUan?: unknown } | null | undefined;
  return typeof r?.requestedUan === "string" ? r.requestedUan : fallback;
}

/** Newest trace per UAN used, newest first. Input newest-first, as the store keeps it. */
export function latestPerUan<T extends { response: unknown }>(
  traces: T[],
  fallback: string | null,
): { uan: string | null; trace: T }[] {
  const seen = new Set<string>();
  const out: { uan: string | null; trace: T }[] = [];
  for (const t of traces) {
    const u = usedUan(t.response, fallback);
    const key = u ?? "";
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ uan: u, trace: t });
  }
  return out;
}
