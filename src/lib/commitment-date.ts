// Dates an agent commits to: a promise, callback, balance, settlement or follow-up. One typed as
// year 22026 was saved on 2026-10-04 and would never have come due.
import { todayIstKey } from "./date-filter";

/** What is wrong with this date, or null. Blank is fine here. */
export function commitmentDateProblem(date: string | undefined, today = todayIstKey()) {
  if (!date) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "That date isn't right — check the year";
  if (date < today) return "That date is in the past — pick today or a later date";
  if (date > `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`)
    return "That date is more than a year away — check the year";
  return null;
}
