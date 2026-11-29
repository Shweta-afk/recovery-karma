// "Live" portfolio = not closed and not past its end date (IST) — the same rule the Call Queue's
// debtor_list uses. Portfolio pickers offer live portfolios only (user, 2026-11-28).
import { todayIstKey } from "./date-filter";

export function isLivePortfolio(
  p: {
    closed_at?: string | null;
    closedAt?: string | null;
    end_date?: string | null;
    endDate?: string | null;
  },
  today: string = todayIstKey(),
): boolean {
  if (p.closed_at || p.closedAt) return false;
  const end = p.end_date ?? p.endDate;
  return !end || end.slice(0, 10) >= today;
}
