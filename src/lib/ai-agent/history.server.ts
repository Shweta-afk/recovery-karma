// Reads what we know about a borrower for the AI's next call. Wording and rules: history.ts.
import { getSupabaseAdmin } from "../supabase-admin.server";
import { sameLoanAndBorrower } from "../profilex/earlier-lookups";
import type { BorrowerHistory, HistoryCall } from "./history";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

export interface HistoryAccount {
  id: string;
  client_id: string;
  portfolio_id: string;
  name: string;
  phone_primary: string;
  loan_reference: string | null;
  dpd: number | null;
  emi_amount: number | string | null;
}

/** Calls and payments on this borrower, including earlier uploads of the same loan in the same company. */
export async function loadBorrowerHistory(d: HistoryAccount): Promise<BorrowerHistory> {
  const ids = [d.id];
  if (d.loan_reference?.trim()) {
    const { data, error } = await db()
      .from("debtors")
      .select("id, name, phone_primary, loan_reference")
      .eq("client_id", d.client_id)
      .eq("loan_reference", d.loan_reference)
      .neq("id", d.id)
      .limit(50);
    if (error) throw new Error(error.message);
    const me = { loanReference: d.loan_reference, name: d.name, phone: d.phone_primary };
    for (const r of data as HistoryAccount[])
      if (
        sameLoanAndBorrower(me, {
          loanReference: r.loan_reference,
          name: r.name,
          phone: r.phone_primary,
        })
      )
        ids.push(r.id);
  }
  const [calls, pays, pf, settle] = await Promise.all([
    db()
      .from("call_logs")
      .select(
        "created_at, outcome, outcome_reason, raw_notes, promise_amount, promise_date, balance_amount, balance_date, callback_date, callback_time, dial_mode",
      )
      .in("debtor_id", ids)
      .order("created_at", { ascending: false })
      .limit(200),
    db()
      .from("payments")
      .select("amount, received_at, created_at")
      .in("debtor_id", ids)
      .eq("status", "completed")
      .limit(200),
    db().from("portfolios").select("product_type").eq("id", d.portfolio_id).maybeSingle(),
    db()
      .from("settlement_requests")
      .select("amount:proposed_amount, status, created_at")
      .in("debtor_id", ids)
      .order("created_at", { ascending: false })
      .limit(1),
  ]);
  for (const r of [calls, pays, pf, settle]) if (r.error) throw new Error(r.error.message);
  return {
    product: pf.data?.product_type ?? null,
    dpd: d.dpd,
    emi: d.emi_amount,
    calls: calls.data as HistoryCall[],
    payments: pays.data,
    settlement: settle.data[0] ?? null,
  };
}
