// The loan facts the AI may tell the borrower when they ask (user, 2026-12-23: "AI reads everything
// about the debtor, and if the debtor asks any questions related to the loan, AI should be able to
// answer"). Sent as `loan_details`. Pure; tested in scripts/ai-loan-details.test.ts.
//
// A list of known columns, not the whole bank file: the file also holds PAN, addresses, relatives' and
// staff names and phones, risk scores and agents' remarks, and the AI can be talked into saying
// whatever it is given. A column nobody has listed here is not told; the AI then says the team will.

import { istDayKey } from "../monthly-trend";

export interface LoanFacts {
  product: string | null;
  emi: number | string | null;
  /** What the AI says is due: a break-up is told only when it adds up to this. */
  amountDue: number | null;
  extra: Record<string, unknown> | null;
}

const norm = (k: string) =>
  k
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** The first non-empty value under any of these headers, in the order given. */
function pick(extra: Record<string, string>, ...names: string[]): string {
  for (const n of names) if (extra[n]) return extra[n];
  return "";
}

function money(raw: string): number | null {
  const n = Number(raw.replace(/[₹,\s]|rs\.?/gi, "") || NaN);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}
const rs = (n: number | null) => (n ? `Rupees ${n.toLocaleString("en-IN")}` : "");

/** A count such as pending EMIs. Zero is a real answer, except where the caller drops it. */
function count(raw: string): number | null {
  const n = raw ? Number(raw) : NaN;
  return Number.isInteger(n) && n >= 0 && n <= 600 ? n : null;
}

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const LONG = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** A bank-file date in words, or "" when unsure. 12/5/2026 is 5 December in one lender's file and
 *  12 May in another's, so a slash date that could be either is never told. */
export function fileDate(raw: string): string {
  const s = raw.trim();
  let y = 0;
  let m = 0;
  let d = 0;
  let x: RegExpExecArray | null;
  if ((x = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) [y, m, d] = [+x[1], +x[2], +x[3]];
  else if ((x = /^(\d{1,2})[-\s]([a-z]{3})[a-z]*[-\s](\d{4}|\d{2})$/i.exec(s)))
    [y, m, d] = [+x[3], MONTHS.indexOf(x[2].toLowerCase()) + 1, +x[1]];
  else if ((x = /^(\d{1,2})[-.](\d{1,2})[-.](\d{4}|\d{2})$/.exec(s)))
    [y, m, d] = [+x[3], +x[2], +x[1]];
  else if ((x = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s))) {
    const [a, b] = [+x[1], +x[2]];
    if (a <= 12 && b <= 12 && a !== b) return "";
    [y, m, d] = b > 12 ? [+x[3], a, b] : [+x[3], b, a];
  } else return "";
  if (y < 100) y += 2000;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (y < 2001 || y > 2060 || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return "";
  return LONG.format(t);
}

/** Never told: what a loan for treatment was for is the borrower's own health. */
const HEALTH =
  /fertil|ivf|dental|dentist|hospital|clinic|medic|health|hair|skin|cosmet|surg|treat|therap|diagnos|\bcare\b|\beye\b|\bdr\b|doctor|wellness|derma|physio/i;

function shop(extra: Record<string, string>): string {
  const name = pick(extra, "merchant name", "dealer name", "dealername");
  if (HEALTH.test(`${name} ${extra["segment"] ?? ""} ${extra["product name"] ?? ""}`)) return "";
  const t = name
    .replace(/[^A-Za-z0-9 &.,'()-]/g, " ")
    .replace(/\d{6,}/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return /[A-Za-z]{3}/.test(t) && !/^(na|null|none|not available)$/i.test(t) ? t.slice(0, 60) : "";
}

/** "Loan amount taken: Rupees 1,00,000. EMI: …", or "" when the file has nothing usable. */
export function loanDetailsWords(f: LoanFacts): string {
  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries(f.extra ?? {})) {
    const s = v == null ? "" : String(v).trim();
    if (s && s !== "-" && !extra[norm(k)]) extra[norm(k)] = s;
  }
  const card = f.product === "credit_card";
  const out: string[] = [];
  const add = (label: string, value: string | number | null) => {
    if (value !== null && value !== "") out.push(`${label}: ${value}.`);
  };

  if (card) {
    add("Card limit", rs(money(pick(extra, "credit limit"))));
    add("Card opened on", fileDate(pick(extra, "account open date", "sanction date")));
    add("Last purchase", rs(money(pick(extra, "last purchase amount"))));
    add("Last purchase on", fileDate(pick(extra, "last purchase date")));
    const cycle = count(pick(extra, "bill cycle", "billing cycle"));
    if (cycle && cycle <= 31) add("Bill made on day of the month", cycle);
  } else {
    const amount = pick(
      extra,
      "loan amt",
      "loan amount",
      "sanctioned amount",
      "sanction amount",
      "disbursed amount",
      "disbursement amount",
      "disbursal amount",
    );
    add("Loan amount taken", rs(money(amount)));
    add("Taken through", shop(extra));
    const given = pick(extra, "disbursement date", "disbursal date", "loan date", "sanction date");
    add("Loan given on", fileDate(given));
    add("EMI", rs(money(String(f.emi ?? ""))));
    const tenure = count(pick(extra, "tenor", "tenure", "total tenure", "loan tenure"));
    if (tenure) add("Total number of EMIs", tenure);
    add(
      "EMIs paid so far",
      count(pick(extra, "paid emi", "receive emi", "received emi", "emi paid")),
    );
    const pending = count(
      pick(
        extra,
        "pending emi",
        "no of emi due",
        "no of emi overdue",
        "count of emis due",
        "emi pending",
      ),
    );
    if (pending) add("EMIs pending now", pending);
    add("First EMI date", fileDate(pick(extra, "first emi date", "emi start date")));
    add("Last EMI date", fileDate(pick(extra, "last emi date", "maturity date")));
    const bounces = count(pick(extra, "bounce count"));
    if (bounces) add("EMIs that bounced", bounces);
    const emiPart = money(pick(extra, "emi os"));
    const charges = money(pick(extra, "dues os"));
    if (emiPart && charges && f.amountDue && Math.abs(emiPart + charges - f.amountDue) <= 2)
      add("Break up of the amount due", `${rs(emiPart)} EMIs and ${rs(charges)} charges`);
  }
  const rate = /^(\d{1,2}(?:\.\d{1,2})?)\s*%?$/.exec(
    pick(extra, "rate of interest", "interest rate", "roi"),
  );
  if (rate && Number(rate[1]) >= 1) add("Interest rate", `${rate[1]} percent a year`);
  const paidOn = fileDate(
    pick(extra, "last payment date", "last paid date", "last pymnt dt", "last payment dt"),
  );
  add("Last payment the lender had received", rs(money(pick(extra, "last payment amount"))));
  add("Last payment on", paidOn);
  return out.join(" ");
}

/** The day the lender's file was uploaded, so the AI can say how old these facts are. */
export function loanDetailsAsOf(words: string, uploadedAt: string | null): string {
  if (!words || !uploadedAt) return words;
  const day = LONG.format(new Date(`${istDayKey(uploadedAt)}T00:00:00Z`));
  return `As of ${day}. ${words}`;
}
