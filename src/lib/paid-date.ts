// The paid date on a bank paid-file row (user, 2026-11-29: a row without a paid date is never
// accepted). Pure. Returns "YYYY-MM-DD" or null for blank / unreadable / future dates.
import { istDayKey } from "./monthly-trend";

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function iso(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null; // 31 Feb etc.
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Indian files write day first: 05/11/2026 = 5 Nov. `todayIso` refuses future dates. */
export function parsePaidDate(raw: string | undefined, todayIso: string): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  let out: string | null = null;
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) out = iso(+m[1], +m[2], +m[3]);
  else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/))) out = iso(+m[3], +m[2], +m[1]);
  else if ((m = s.match(/^(\d{1,2})[-\s/]?([a-z]{3})[a-z]*[-\s/,]*(\d{2,4})/i))) {
    const mon = MONTHS[m[2].toLowerCase()];
    out = mon ? iso(+m[3], mon, +m[1]) : null;
  } else if (/^\d{5}$/.test(s)) {
    // Excel serial day number (1900 system).
    const dt = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86_400_000);
    out = iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
  if (!out || out > todayIso || out < "2000-01-01") return null;
  return out;
}

/** What is wrong with the paid date an agent entered, or null. */
export function paidDateProblem(day: string | undefined, todayIso: string): string | null {
  if (!day) return "Enter the date it was paid";
  if (day > todayIso) return "The paid date can't be in the future";
  // Equal, not just readable: "0026-11-01" (a half-typed year) reads as 2026.
  return parsePaidDate(day, todayIso) === day ? null : "Check the date it was paid";
}

/** When the money arrived: the call's own time if paid that day, else midday IST of the paid day
 *  (the same stamp the bank's paid file uses). */
export function paymentReceivedAt(paidDate: string | undefined, callTime: string): string {
  if (!paidDate || paidDate === istDayKey(callTime)) return callTime;
  return `${paidDate}T12:00:00+05:30`;
}
