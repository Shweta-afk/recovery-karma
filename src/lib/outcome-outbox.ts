// Call outcomes typed but not yet saved, kept in this browser (2026-12-04). A failed save used to
// live only in the open page: a reload, a crash or a closed laptop lost the outcome. An entry is
// written before the save starts and removed only once everything is saved.
import type { DispositionRecord } from "./disposition-store";

const KEY = "samvadx_unsaved_outcomes";
/** The biggest caches in this browser's storage, all re-read from the database. */
const CACHES = ["recoveryai_dispositions_cache", "recoveryai_payments_cache"];

export function unsavedOutcomes(): DispositionRecord[] {
  try {
    const rows = JSON.parse(localStorage.getItem(KEY) ?? "[]") as DispositionRecord[];
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/** False when the browser refused to keep it. */
export function keepOutcome(record: DispositionRecord): boolean {
  return write([...unsavedOutcomes().filter((r) => r.id !== record.id), record]);
}

export function dropOutcome(id: string): void {
  write(unsavedOutcomes().filter((r) => r.id !== id));
}

function write(rows: DispositionRecord[]): boolean {
  for (const evict of [null, ...CACHES]) {
    try {
      // Storage full: an unsaved outcome matters more than a cache.
      if (evict) localStorage.removeItem(evict);
      localStorage.setItem(KEY, JSON.stringify(rows));
      return true;
    } catch {
      /* try again with more room */
    }
  }
  return false;
}
