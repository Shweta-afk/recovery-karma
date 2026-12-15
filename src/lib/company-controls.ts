// Superadmin → company → Controls (user, 2026-12-01). Pure rules, shared by the server and the
// screens; tested in scripts/company-controls.test.ts.
//
//  - Block: nobody in the company can sign in (logins banned, open sessions evicted). Data stays.
//    Unblock restores every user who was active.
//  - Close ("delete"): same as block, the company is hidden from lists, and on `erase_after`
//    (default CLOSE_WAIT_DAYS later) its data is erased — borrowers, calls, portfolios, lookups,
//    users anonymised. SamvadX's invoices, payments, credit notes, wallets and contracts are kept.
//    Restore before then undoes the close.
//  - Pause a service: calling, insights, uploads or downloads, refused by the server.
//  - Questions: SamvadX asks, the company's admins answer in the app (and by email).

export type CompanyService = "calling" | "insights" | "uploads" | "downloads";

export const COMPANY_SERVICES: { id: CompanyService; label: string; detail: string }[] = [
  {
    id: "calling",
    label: "Calling",
    detail: "Every way of dialling: single calls, Manual Dial, Progressive and Productive Dial.",
  },
  {
    id: "insights",
    label: "Insights + CIBIL",
    detail: "Every paid lookup, on borrowers and typed in.",
  },
  {
    id: "uploads",
    label: "Uploads",
    detail: "New portfolios, new accounts and bank paid files.",
  },
  {
    id: "downloads",
    label: "Downloads & exports",
    detail: "Excel / PDF downloads, recording zips, Feedback Files, MIS and report emails.",
  },
];

export function isCompanyService(s: string): s is CompanyService {
  return COMPANY_SERVICES.some((x) => x.id === s);
}

export function pausedMessage(service: CompanyService): string {
  const label = COMPANY_SERVICES.find((s) => s.id === service)?.label ?? service;
  return `${label} is paused for your company by SamvadX. Contact SamvadX to turn it back on.`;
}

/** Days between closing a company and erasing its data, unless restored. */
export const CLOSE_WAIT_DAYS = 30;
export const MIN_WAIT_DAYS = 7;
export const MAX_WAIT_DAYS = 365;

/** The IST day `days` after `fromIso` ("YYYY-MM-DD"). */
export function eraseDate(fromDay: string, days: number): string {
  return new Date(Date.parse(`${fromDay}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

export type CompanyState = "active" | "blocked" | "closed" | "erased";

export interface CompanyControlRow {
  blocked_at: string | null;
  closed_at: string | null;
  erased_at: string | null;
}

export function companyState(c: CompanyControlRow): CompanyState {
  if (c.erased_at) return "erased";
  if (c.closed_at) return "closed";
  if (c.blocked_at) return "blocked";
  return "active";
}

/** Signing in is refused for a blocked, closed or erased company. */
export function signInAllowed(c: CompanyControlRow): boolean {
  return companyState(c) === "active";
}

/** Due for erasing: closed, not restored, not yet erased, and the day has come (IST). */
export function dueForErase(
  c: CompanyControlRow & { erase_after: string | null },
  todayIst: string,
): boolean {
  return !!c.closed_at && !c.erased_at && !!c.erase_after && c.erase_after <= todayIst;
}

export type QuestionStatus = "open" | "answered" | "closed";

/** Status after a new message: SamvadX writing re-opens it for the company; the company writing
 *  marks it answered for SamvadX. A closed question takes no company replies. */
export function statusAfterMessage(
  current: QuestionStatus,
  from: "samvadx" | "company",
): QuestionStatus | null {
  if (from === "company") return current === "closed" ? null : "answered";
  return "open";
}

export const QUESTION_STATUS_LABEL: Record<QuestionStatus, string> = {
  open: "Waiting for the company",
  answered: "Answered — waiting for SamvadX",
  closed: "Closed",
};
