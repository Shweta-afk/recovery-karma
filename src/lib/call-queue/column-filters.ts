// Call Queue's column filters that debtor_list does in SQL (user, 2026-12-18). Pure.

/** Same values as debtor_list's p.scheduled (migrations/20261218_debtor_list_column_filters.sql). */
export const SCHEDULED_FILTERS = [
  ["today", "Due today"],
  ["overdue", "Overdue"],
  ["upcoming", "Upcoming"],
  ["none", "No PTP date"],
] as const;
export type ScheduledFilter = (typeof SCHEDULED_FILTERS)[number][0];

/** Drops blank entries; undefined when nothing is left. */
export function cleanExtraFilters(
  f: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!f) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(f)) if (v.trim()) out[k] = v.trim();
  return Object.keys(out).length ? out : undefined;
}
