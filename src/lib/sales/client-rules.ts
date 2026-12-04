// Sales portal phase 3 rules (2026-11-29) — pure. Clients a salesperson may see, the usage they
// may see (never money), invoice status in plain words, invoice requests, and product-update
// emails (audience, personalisation, unsubscribe footer). Tested in scripts/client-rules.test.ts.

import type { SalesCaller } from "./sales-rules";

// ─── Which clients ───────────────────────────────────────────────────────────

/** A client is "yours" when a lead you own is linked to it. Superadmins see every client. */
export function visibleClientIds(
  caller: SalesCaller,
  links: { client_id: string | null; owner_id: string | null }[],
): Set<string> | "all" {
  if (caller.kind === "superadmin") return "all";
  const ids = new Set<string>();
  for (const l of links) {
    if (l.client_id && l.owner_id === caller.salesUserId) ids.add(l.client_id);
  }
  return ids;
}

// ─── Usage without money ─────────────────────────────────────────────────────

export interface UsageNumbers {
  calls: number;
  contacts: number;
  talkSeconds: number;
  activeCallers: number;
  lookups: number;
  lookupsFound: number;
}

/** Copies only the counts a salesperson may see. Wallet balance, amounts charged for Insights
 *  and our own costs are dropped here, so they can't reach the browser by accident. */
export function usageForSales(b: UsageNumbers & Record<string, unknown>): UsageNumbers {
  return {
    calls: b.calls,
    contacts: b.contacts,
    talkSeconds: b.talkSeconds,
    activeCallers: b.activeCallers,
    lookups: b.lookups,
    lookupsFound: b.lookupsFound,
  };
}

// ─── Invoices in plain words ─────────────────────────────────────────────────

export type InvoiceState = "paid" | "part_paid" | "overdue" | "unpaid" | "cancelled" | "credited";

export function invoiceState(
  inv: { status: string; total: number; due_date: string },
  balance: { net: number; paid: number; balance: number },
  todayKey: string,
): InvoiceState {
  if (inv.status === "cancelled") return "cancelled";
  if (balance.net === 0 && inv.total > 0) return "credited";
  if (inv.status === "paid" || balance.balance <= 0) return "paid";
  if (balance.paid > 0) return "part_paid";
  if (inv.due_date < todayKey) return "overdue";
  return "unpaid";
}

export const INVOICE_STATE_LABEL: Record<InvoiceState, string> = {
  paid: "Paid",
  part_paid: "Part paid",
  overdue: "Overdue",
  unpaid: "Unpaid",
  cancelled: "Cancelled",
  credited: "Credited",
};

export const INVOICE_KIND_LABEL: Record<string, string> = {
  setup: "Setup fee",
  monthly: "Monthly",
  insights_topup: "Insights recharge",
  other: "Other",
};

// ─── Invoice requests ────────────────────────────────────────────────────────

export const REQUEST_KINDS = ["setup", "monthly", "insights_topup", "other"] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

/** What a request must carry before it is sent to a superadmin. Returns the problem, or null. */
export function invoiceRequestProblem(r: {
  kind: string;
  amount: number | null;
  periodMonth: string | null;
  note: string | null;
}): string | null {
  if (!(REQUEST_KINDS as readonly string[]).includes(r.kind))
    return "Pick what the invoice is for.";
  if (r.amount != null && (!Number.isFinite(r.amount) || r.amount < 0))
    return "Enter a valid amount.";
  if (r.kind === "monthly" && !(r.periodMonth && /^\d{4}-(0[1-9]|1[0-2])$/.test(r.periodMonth))) {
    return "Pick the month the invoice is for.";
  }
  if ((r.kind === "setup" || r.kind === "insights_topup") && (r.amount == null || r.amount <= 0)) {
    return "Enter the amount.";
  }
  if (r.kind === "other" && !r.note?.trim()) return "Say what the invoice is for.";
  return null;
}

// ─── Product-update emails ───────────────────────────────────────────────────

export interface Recipient {
  email: string;
  name: string | null;
  company: string | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** One row per address (lower-cased), valid addresses only, unsubscribed people removed. */
export function buildAudience(
  candidates: Recipient[],
  unsubscribed: Set<string>,
): { recipients: Recipient[]; skippedUnsubscribed: number; skippedInvalid: number } {
  const seen = new Set<string>();
  const recipients: Recipient[] = [];
  let skippedUnsubscribed = 0;
  let skippedInvalid = 0;
  for (const c of candidates) {
    const email = c.email.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      skippedInvalid += 1;
      continue;
    }
    if (seen.has(email)) continue;
    seen.add(email);
    if (unsubscribed.has(email)) {
      skippedUnsubscribed += 1;
      continue;
    }
    recipients.push({ ...c, email });
  }
  return { recipients, skippedUnsubscribed, skippedInvalid };
}

/** {{name}} and {{company}} in the subject or body. Blank values read naturally. */
export function personalise(text: string, r: Recipient): string {
  return text
    .replace(/\{\{\s*name\s*\}\}/gi, r.name?.trim() || "there")
    .replace(/\{\{\s*company\s*\}\}/gi, r.company?.trim() || "your team");
}

export function updateEmailText(body: string, r: Recipient, unsubscribeUrl: string): string {
  return [
    personalise(body, r),
    "",
    "—",
    "SamvadX · a brand of Axiotta Communications Private Limited",
    `Don't want these updates? Unsubscribe: ${unsubscribeUrl}`,
  ].join("\n");
}

/** A campaign can't be empty, and the body must not still contain an unknown {{placeholder}}. */
export function campaignProblem(subject: string, body: string): string | null {
  if (!subject.trim()) return "Write a subject.";
  if (subject.length > 200) return "The subject is too long.";
  if (!body.trim()) return "Write the message.";
  const unknown = [...`${subject}\n${body}`.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)]
    .map((m) => m[1].toLowerCase())
    .filter((k) => k !== "name" && k !== "company");
  if (unknown.length) return `Unknown placeholder: {{${unknown[0]}}}. Use {{name}} or {{company}}.`;
  return null;
}
