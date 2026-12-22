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
  callback_time?: string | null;
}
/** The newest settlement waiting for, or given, a manager's answer. */
export interface HistorySettlement {
  amount: number | string | null;
  status: string;
  created_at: string;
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
  settlement?: HistorySettlement | null;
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
  deceased: "were said to have died",
  escalated: "was passed to a senior",
};

/** A "callback" is not always one the borrower asked for: these say what really happened. */
/** Saved when the AI is told the borrower is in hospital, paralysed or too ill to talk. */
export const TOO_ILL = "Medical – Cannot Talk";
const NOT_ASKED: Record<string, string> = {
  [TOO_ILL]: "were too ill to talk",
  "Third Party Call Back": "were not there: someone else answered, so nothing was explained",
  "Left Message": "were not there: only a message was left",
  "Disconnected – Purpose of Call Shared Partially": "were cut off before we finished",
  "Disconnected – Purpose of Call Shared": "were cut off after hearing why we called",
  "No Payment Signals": "gave no clear answer about paying",
  "Language Barrier": "could not follow the language we spoke",
  "Supervisor Follow Up": "said it is already paid, and we are checking",
};
const ASKED = new Set(["Call Back", "Call Back PTP", "Customer Is Busy"]);

const askedForCall = (c: HistoryCall) =>
  c.outcome === "callback" &&
  (c.outcome_reason ? ASKED.has(c.outcome_reason) : c.callback_date !== null);

const whatTheySaid = (c: HistoryCall) =>
  (c.outcome === "callback" && NOT_ASKED[c.outcome_reason ?? ""]) ||
  (c.outcome === "callback" && !askedForCall(c) && "spoke to us, with nothing agreed") ||
  SAID[c.outcome] ||
  "spoke to us";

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

/** Why this borrower is better rung by a person, or not yet, or null (2026-12-18: the AI asked for the
 *  full amount from someone whose settlement payment we had recorded). */
export function leaveToPeople(h: BorrowerHistory, today: string): string | null {
  const talks = h.calls.filter((c) => !NO_TALK.has(c.outcome));
  const isPaid = (c: HistoryCall) => c.outcome === "paid" || c.outcome === "partial_paid";
  if (talks.some((c) => c.outcome === "deceased"))
    return "Reported to have died: a person should check.";
  // Until a person has spoken to them since.
  if (talks[0]?.outcome_reason === TOO_ILL)
    return "Too ill to talk: a person should call for the medical document.";
  const settled = talks.findIndex(
    (c) =>
      c.outcome_reason === "Already Settled" ||
      (isPaid(c) && /settl|\bstl\b/i.test(c.raw_notes ?? "")),
  );
  const asked = talks.findIndex((c) => c.outcome === "settlement");
  const since = asked < 0 ? null : istDayKey(talks[asked].created_at);
  const paidSince =
    since !== null &&
    (h.payments.some((p) => paidOn(p) >= since) || talks.slice(0, asked).some(isPaid));
  if (settled >= 0 || paidSince) return "Paid on a settlement: a person should call.";

  // Asked for something since: that call back or settlement is why we ring.
  const last = promises(h, today)[0];
  if (last?.state === "open" && last.due > today && !followUp(h, today, "23:59"))
    return `Promised to pay by ${day(last.due)}: not due yet.`;
  return null;
}

/** "16:30" as "4:30 pm"; nothing for a time we can't read. */
function clockWords(t: string | null | undefined): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(t ?? "");
  if (!m || Number(m[1]) > 23) return "";
  const hour = Number(m[1]);
  return `${hour % 12 || 12}${m[2] === "00" ? "" : `:${m[2]}`} ${hour < 12 ? "am" : "pm"}`;
}

const lastTalk = (h: BorrowerHistory) => h.calls.find((c) => !NO_TALK.has(c.outcome));

/** They asked to be called today and that time has come (`now` is "HH:MM" in India). */
export function callbackDueNow(h: BorrowerHistory, today: string, now: string): boolean {
  const c = lastTalk(h);
  if (!c || !askedForCall(c) || c.callback_date !== today) return false;
  return !c.callback_time || c.callback_time.slice(0, 5).padStart(5, "0") <= now;
}

/** Why this borrower is being called again, when the last conversation itself asked for it (user,
 *  2026-12-18: "you were the one who scheduled it. Even same for settlement"). Null: an ordinary call. */
export function followUp(
  h: BorrowerHistory,
  today: string,
  now: string,
): { purpose: "callback_requested" | "settlement_follow_up"; words: string } | null {
  const c = lastTalk(h);
  if (!c) return null;
  const on = istDayKey(c.created_at);
  // They paid since: the ordinary call says so.
  if (h.payments.some((p) => paidOn(p) > on)) return null;
  const when = (d: string) => (d === today ? "today" : `on ${day(d)}`);

  if (askedForCall(c)) {
    const at = clockWords(c.callback_time);
    const due = c.callback_date;
    let words = `They themselves asked us, when we spoke ${when(on)}, to call them back`;
    if (due) words += `${due === today ? " today" : ` on ${day(due)}`}${at ? ` at ${at}` : ""}`;
    words += ".";
    if (due && (due > today || (due === today && !callbackDueNow(h, today, now))))
      words += " That time has not come yet, so ask if they can talk now.";
    else if (due && due < today) words += " We are calling later than they asked.";
    return { purpose: "callback_requested", words };
  }

  if (c.outcome === "settlement" && c.outcome_reason !== "Already Settled") {
    // Only an answer to this settlement, not to one from an earlier month.
    const s = h.settlement && istDayKey(h.settlement.created_at) >= on ? h.settlement : null;
    const amount = rs(s?.amount) || rs(c.promise_amount);
    let words = `They asked for a settlement when we spoke ${when(on)}`;
    words += amount
      ? `, for ${amount}${c.promise_date ? ` to be paid by ${day(c.promise_date)}` : ""}.`
      : ". No amount was agreed.";
    if (s?.status === "approved") words += " It is approved.";
    else if (s?.status === "rejected") words += " It was not approved.";
    else if (s?.status === "sent_to_bank") words += " It is with the bank.";
    else words += " It is not approved yet.";
    if (c.promise_date && c.promise_date < today) words += " That date has passed with no payment.";
    return { purpose: "settlement_follow_up", words };
  }
  return null;
}

export function historyWords(h: BorrowerHistory, today: string, now = "12:00"): string {
  const out: string[] = [];
  const again = followUp(h, today, now);
  if (again) out.push(`WHY WE ARE CALLING AGAIN: ${again.words}`);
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
      `On ${day(istDayKey(c.created_at))} they ${whatTheySaid(c)}${
        c.outcome_reason && !NOT_ASKED[c.outcome_reason] ? ` (${safeNote(c.outcome_reason)})` : ""
      }${note ? `. Note: ${note}` : ""}${/[.…]$/.test(note) ? "" : "."}`,
    );
  }
  const text = out.join(" ");
  return text.length > HISTORY_MAX ? `${text.slice(0, HISTORY_MAX).replace(/\s\S*$/, "")}…` : text;
}
