// What the AI is told about a borrower before it calls (user, 2026-12-18: "read all the information of
// the debtor before talking to them so that they know what the situation is"). One short paragraph in
// English, sent as `account_history`. Pure; rows are read in history.server.ts.
// Tested in scripts/ai-call-history.test.ts.
//
// Left out on purpose: address, employer, family, other phone numbers, agents' names. The call doesn't
// need them, and hearing them would feel like pressure.

import { istDayKey } from "../monthly-trend";

export interface HistoryCall {
  created_at: string;
  outcome: string;
  outcome_reason: string | null;
  raw_notes: string | null;
  promise_amount: number | string | null;
  promise_date: string | null;
  balance_amount?: number | string | null;
  balance_date?: string | null;
  callback_date: string | null;
}
export interface HistoryPayment {
  amount: number | string;
  received_at: string | null;
  created_at: string;
}
export interface BorrowerHistory {
  product: string | null;
  dpd: number | null;
  emi: number | string | null;
  /** Newest first. */
  calls: HistoryCall[];
  /** Counted payments only (status completed). */
  payments: HistoryPayment[];
}

const NO_TALK = new Set(["no_answer", "voicemail"]);
const NOTES_MAX = 160;
const CALLS_TOLD = 3;
const HISTORY_MAX = 1500;

const SAID: Record<string, string> = {
  promised: "promised to pay",
  callback: "asked for a call back",
  refused: "refused to pay",
  dispute: "disputed the loan or the amount",
  settlement: "asked for a settlement",
  paid: "said it was paid",
  partial_paid: "paid a part",
  wrong_number: "wrong number",
  escalated: "was passed to a senior",
};

const rs = (n: number | string | null | undefined) => {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? `Rupees ${Math.round(v).toLocaleString("en-IN")}` : "";
};

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
const day = (key: string) => DAY.format(new Date(`${key}T00:00:00Z`));

/** An agent's note without anything long enough to be a phone, account or card number, or a link. */
export function safeNote(raw: string | null): string {
  const t = (raw ?? "")
    .replace(/https?:\/\/\S+|\S+@\S+/g, "")
    .replace(/\d[\d\s-]{6,}\d/g, "")
    .replace(/[{}"]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > NOTES_MAX ? `${t.slice(0, NOTES_MAX).replace(/\s\S*$/, "")}…` : t;
}

const paidOn = (p: HistoryPayment) => istDayKey(p.received_at ?? p.created_at);

interface Promise_ {
  made: string;
  due: string;
  amount: number | string | null;
  state: "kept" | "missed" | "open";
}

/** Every dated promise, newest first: kept once anything was paid from that day to the due date. */
function promises(h: BorrowerHistory, today: string): Promise_[] {
  return h.calls.flatMap((c) => {
    const due = c.outcome === "partial_paid" ? c.balance_date : c.promise_date;
    if (!due || !["promised", "settlement", "partial_paid"].includes(c.outcome)) return [];
    const made = istDayKey(c.created_at);
    const kept = h.payments.some((p) => {
      const d = paidOn(p);
      // A part payment made on the day itself is not the balance promised that day.
      return d <= due && (c.outcome === "partial_paid" ? d > made : d >= made);
    });
    return [
      {
        made,
        due,
        amount: c.outcome === "partial_paid" ? (c.balance_amount ?? null) : c.promise_amount,
        state: kept ? "kept" : due < today ? "missed" : "open",
      } as Promise_,
    ];
  });
}

/** The latest promise passed its date with nothing paid since it was made. */
export function brokePromise(h: BorrowerHistory, today: string): boolean {
  const last = promises(h, today)[0];
  return last?.state === "missed" && !h.payments.some((p) => paidOn(p) >= last.made);
}

export function historyWords(h: BorrowerHistory, today: string): string {
  const out: string[] = [];
  const product = (h.product ?? "").replace(/_/g, " ");
  if (product && product !== "other") out.push(`Type: ${product}.`);
  // A card's dpd is days since the bill date (RBL file: "1", on cards late since 2024), not days late.
  if ((h.dpd ?? 0) > 0 && h.product !== "credit_card") out.push(`${h.dpd} days late.`);
  if (rs(h.emi)) out.push(`EMI ${rs(h.emi)}.`);

  const talks = h.calls.filter((c) => !NO_TALK.has(c.outcome));
  if (!h.calls.length) out.push("This is the first call to them.");
  else if (!talks.length)
    out.push(
      `Called ${h.calls.length} ${h.calls.length === 1 ? "time" : "times"} before, never answered. Nobody has explained this to them yet.`,
    );
  else out.push(`Called ${h.calls.length} times before, spoke ${talks.length}.`);

  const all = promises(h, today);
  const missed = all.filter((p) => p.state === "missed");
  const said = (p: Promise_) =>
    `${rs(p.amount) || "an amount"} by ${day(p.due)} (made on ${day(p.made)})`;
  if (all[0]?.state === "open")
    out.push(`They have already promised ${said(all[0])}. That date has not passed.`);
  if (missed.length)
    out.push(
      `Missed ${missed.length} ${missed.length === 1 ? "promise" : "promises"}; the last was ${said(missed[0])}.`,
    );
  const kept = all.filter((p) => p.state === "kept").length;
  if (kept) out.push(`Kept ${kept} ${kept === 1 ? "promise" : "promises"}.`);

  const paid = [...h.payments].sort((a, b) => (paidOn(a) < paidOn(b) ? 1 : -1));
  out.push(
    paid.length
      ? `Last payment we have: ${rs(paid[0].amount)} on ${day(paidOn(paid[0]))}.`
      : "No payment recorded by us yet.",
  );

  for (const c of talks.slice(0, CALLS_TOLD)) {
    const note = safeNote(c.raw_notes);
    out.push(
      `On ${day(istDayKey(c.created_at))} they ${SAID[c.outcome] ?? "spoke to us"}${
        c.outcome_reason ? ` (${safeNote(c.outcome_reason)})` : ""
      }${note ? `. Note: ${note}` : ""}${/[.…]$/.test(note) ? "" : "."}`,
    );
  }
  const text = out.join(" ");
  return text.length > HISTORY_MAX ? `${text.slice(0, HISTORY_MAX).replace(/\s\S*$/, "")}…` : text;
}
