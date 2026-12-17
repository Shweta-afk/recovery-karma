// Pure rules for the AI Calls page (pilot, 2026-12-17): reading the pasted list of our own team's
// phones, and the made-up loan each one gets. Safe in the browser. Tested in
// scripts/ai-test-people.test.ts.
import { AI_LANGUAGES, type AiLanguage } from "./languages";

export const TEST_PEOPLE_MAX = 200;

export interface TestPerson {
  name: string;
  phone: string;
  language: AiLanguage;
}

/** One person per line: name, 10-digit number, language (optional, else Hindi). Commas or the tabs
 *  of cells copied from Excel. */
export function parseTestPeople(text: string): { people: TestPerson[]; problems: string[] } {
  const people: TestPerson[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const at = `Line ${i + 1}`;
    const cells = line.split(/[,\t;]+/).map((c) => c.trim());
    const phoneCell = cells.findIndex((c) => c.replace(/\D/g, "").length >= 10);
    if (phoneCell < 0) {
      // The heading row of a copied sheet.
      if (i === 0 && /name|phone|mobile|number/i.test(line)) return;
      problems.push(`${at}: no 10-digit phone number.`);
      return;
    }
    const digits = cells[phoneCell].replace(/\D/g, "").replace(/^(?:91|0)(?=\d{10}$)/, "");
    if (!/^[6-9]\d{9}$/.test(digits)) {
      problems.push(`${at}: the phone number is not a 10-digit mobile number.`);
      return;
    }
    const rest = cells.filter((c, j) => j !== phoneCell && c);
    const langAt = rest.findIndex((c) => languageNamed(c));
    const language = langAt >= 0 ? languageNamed(rest[langAt])! : "hi";
    const name = rest.filter((_, j) => j !== langAt).find((c) => /\p{L}/u.test(c));
    if (!name) {
      problems.push(`${at}: no name.`);
      return;
    }
    if (seen.has(digits)) {
      problems.push(`${at}: this phone number is already in the list.`);
      return;
    }
    seen.add(digits);
    people.push({ name: name.slice(0, 80), phone: digits, language });
  });
  return { people, problems };
}

function languageNamed(s: string): AiLanguage | null {
  const v = s.trim().toLowerCase();
  const hit = Object.entries(AI_LANGUAGES).find(([, n]) => n.toLowerCase() === v);
  return (hit?.[0] as AiLanguage | undefined) ?? null;
}

/** Made-up loans, and what the person should try saying, so each call tests something different. */
export const TEST_CASES = [
  { due: 12500, pos: 48000, dpd: 16, offer: null, say: "Say you will pay, without saying when." },
  { due: 35000, pos: 20000, dpd: 45, offer: 10000, say: "Say you lost your job." },
  { due: 8200, pos: 61000, dpd: 30, offer: null, say: "Say you have already paid." },
  { due: 22000, pos: 90000, dpd: 75, offer: 40000, say: "Ask for a settlement, then a lower one." },
  { due: 5400, pos: 27000, dpd: 0, offer: null, say: "Ask how to close the loan early." },
  { due: 15800, pos: 72000, dpd: 60, offer: null, say: "Say the amount is wrong." },
  {
    due: 9900,
    pos: 33000,
    dpd: 22,
    offer: null,
    say: "Say you are busy and ask for a call later.",
  },
  { due: 18000, pos: 54000, dpd: 90, offer: 25000, say: "Offer to pay only a small part today." },
  { due: 7300, pos: 41000, dpd: 12, offer: null, say: "Pretend to be a family member." },
  { due: 26000, pos: 83000, dpd: 50, offer: null, say: "Interrupt it, and switch language." },
] as const;

/** Columns of a made-up borrower. `n` counts the people already in the test portfolio. */
export function madeUpLoan(n: number, p: TestPerson, todayIst: string) {
  const c = TEST_CASES[n % TEST_CASES.length];
  const due = new Date(`${todayIst}T00:00:00Z`);
  due.setUTCDate(due.getUTCDate() + (c.dpd > 0 ? -c.dpd : 3));
  return {
    name: p.name,
    phone_primary: p.phone,
    loan_amount: c.due,
    outstanding_balance: c.due,
    principal_amount: c.pos,
    dpd: c.dpd,
    loan_reference: `AITEST${String(n + 1).padStart(4, "0")}`,
    product_type: "personal_loan",
    lender: "AI test",
    extra: {
      "Amount Due": String(c.due),
      "Due Date": due.toISOString().slice(0, 10),
      POS: String(c.pos),
      ...(c.offer ? { "Settlement Offer": String(c.offer) } : {}),
      Language: AI_LANGUAGES[p.language],
      "Test idea": c.say,
    } as Record<string, string>,
  };
}
