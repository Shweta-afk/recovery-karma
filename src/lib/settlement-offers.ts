// Settlement amounts for the AI (user, 2026-12-24): the rules, with no I/O. Tested in
// scripts/settlement-offers.test.ts. The amount is the LOWEST a borrower may settle for.
import { normHeader } from "./column-mapper";

export const OFFER_ROWS_MAX = 20_000;

/** "₹12,500" → 12500. Null = not a usable amount. */
export function offerAmount(raw: string): number | null {
  const s = raw.replace(/^\s*(₹|rs\.?|inr)\s*/i, "").replace(/[,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Math.round(Number(s));
  return n > 0 && n <= 100_000_000 ? n : null;
}

/** Why this amount can't be the borrower's settlement, or null. */
export function offerProblem(amount: number, due: number | null): string | null {
  if (!(amount > 0)) return "Enter an amount above zero.";
  if (due && amount >= due)
    return `A settlement must be less than the ₹${due.toLocaleString("en-IN")} due.`;
  return null;
}

export interface OfferRow {
  loan: string;
  amount: number;
}

const LOAN = new Set(
  "loan_id loanid loan_no loan_number loan_account_no loan_account_number loan_account_id lan account_id account_no account_number acc_id".split(
    " ",
  ),
);
const OFFER = new Set("settlement_offer settlement_amount settlement_offer_amount".split(" "));

export const loanKey = (s: string) => s.trim().toLowerCase();

/** The sheet as typed: the first row holds the headers. A blank amount leaves that borrower as is. */
export function readOffers(table: string[][]): {
  rows: OfferRow[];
  blank: number;
  unreadable: string[];
  error: string | null;
} {
  const none = { rows: [], blank: 0, unreadable: [] };
  const heads = (table[0] ?? []).map(normHeader);
  const loanAt = heads.findIndex((h) => LOAN.has(h));
  const offerAt = heads.findIndex((h) => OFFER.has(h));
  if (loanAt < 0 || offerAt < 0)
    return {
      ...none,
      error: `The first row needs a "${loanAt < 0 ? "Loan ID" : "Settlement Offer"}" column.`,
    };
  const rows: OfferRow[] = [];
  const unreadable: string[] = [];
  let blank = 0;
  for (const r of table.slice(1)) {
    const loan = (r[loanAt] ?? "").trim();
    const raw = (r[offerAt] ?? "").trim();
    if (!loan && !raw) continue;
    if (!raw) {
      blank++;
      continue;
    }
    const amount = offerAmount(raw);
    if (!loan || amount === null) unreadable.push(loan || "(no Loan ID)");
    else rows.push({ loan, amount });
  }
  if (rows.length > OFFER_ROWS_MAX)
    return { ...none, error: `At most ${OFFER_ROWS_MAX.toLocaleString("en-IN")} rows at a time.` };
  return { rows, blank, unreadable, error: null };
}

export interface OfferAccount {
  id: string;
  loan: string | null;
  due: number | null;
}

export interface OfferPlan {
  save: { debtorId: string; amount: number }[];
  notFound: string[];
  /** Not less than what is due. */
  tooHigh: string[];
  /** The same loan twice with different amounts: neither is saved. */
  conflicting: string[];
}

export function planOffers(rows: OfferRow[], accounts: OfferAccount[]): OfferPlan {
  const byLoan = new Map<string, OfferAccount[]>();
  for (const a of accounts) {
    if (!a.loan?.trim()) continue;
    const k = loanKey(a.loan);
    byLoan.set(k, [...(byLoan.get(k) ?? []), a]);
  }
  const wanted = new Map<string, { loan: string; amounts: Set<number> }>();
  for (const r of rows) {
    const k = loanKey(r.loan);
    const w = wanted.get(k) ?? { loan: r.loan.trim(), amounts: new Set<number>() };
    w.amounts.add(r.amount);
    wanted.set(k, w);
  }
  const plan: OfferPlan = { save: [], notFound: [], tooHigh: [], conflicting: [] };
  for (const [k, w] of wanted) {
    const found = byLoan.get(k);
    const [amount] = w.amounts;
    if (!found) plan.notFound.push(w.loan);
    else if (w.amounts.size > 1) plan.conflicting.push(w.loan);
    else if (found.some((a) => offerProblem(amount, a.due))) plan.tooHigh.push(w.loan);
    else for (const a of found) plan.save.push({ debtorId: a.id, amount });
  }
  return plan;
}

/** What the AI is told: an amount set in SamvadX (null = no offer) wins over the bank file's. One
 *  that is no longer less than what is due is not a settlement, so it is not told. */
export function offerForAi(
  saved: { amount: number | string | null } | null,
  fromFile: number | null,
  due: number | null,
): number | null {
  const amount = saved ? (saved.amount == null ? null : Number(saved.amount)) : fromFile;
  return amount && !offerProblem(amount, due) ? amount : null;
}
