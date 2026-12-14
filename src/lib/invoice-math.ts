// Pure rules for SamvadX's GST tax invoices (superadmin → company). No imports, no I/O, so the
// browser, the server action that creates an invoice, and scripts/invoice-math.test.ts all use
// the same arithmetic. See migrations/20261006_invoices.sql for the tables.
//
// Every amount is in rupees with paise, rounded half-up to 2 decimals at each step the way the
// invoice prints it, so the stored total always equals the sum of the printed lines.

export type InvoiceKind = "insights_topup" | "setup" | "monthly" | "calling";

/** One charged row on an invoice. Amounts are before GST. `quantity` × `rate` = `amount` when
 *  a line is priced per unit (e.g. 18 agent seats × ₹500); otherwise quantity prints as 1. */
export interface InvoiceLine {
  description: string;
  amount: number;
  quantity?: number;
  rate?: number;
  /** What the charge covers, printed as a list under it with no amounts of their own — the
   *  setup fee is ONE charge that includes several things (user, 2026-10-12). */
  includes?: string[];
  /** "YYYY-MM-DD" (IST) the charge was actually taken — the setup fee's charge date, or the day
   *  the Insights wallet was recharged. Entered by the superadmin, since only they know it for a
   *  setup fee; printed under the line. Not the invoice date. */
  chargedOn?: string;
  /** Insights top-ups only: which part of the recharge this invoice covers. Absent = "recharge"
   *  (the money the company paid for); "extra_credit" = credit SamvadX gave on top. One live
   *  invoice per part per top-up (migrations/20261126_invoice_topup_split.sql). */
  part?: TopupPart;
  /** Recharge invoices only: free credit SamvadX added to the wallet on top of what the company
   *  paid for (user, 2026-12-07: "mention the amount of the extra credit given"). Printed on the
   *  invoice as not charged; never part of the taxable value. */
  extraCredit?: number;
  /** Calling invoices: the first and last day ("YYYY-MM-DD") the charges cover, printed as the
   *  billing period (user, 2026-12-12: "mention from which date to date"). */
  periodFrom?: string;
  periodTo?: string;
}

export type TopupPart = "recharge" | "extra_credit";
export const TOPUP_PART_LABEL: Record<TopupPart, string> = {
  recharge: "Wallet top-up (paid)",
  extra_credit: "Extra credit (given by SamvadX)",
};

/** Which part of its recharge an Insights invoice covers (old invoices have no mark = recharge). */
export function topupPartOf(lines: InvoiceLine[] | undefined | null): TopupPart {
  return lines?.[0]?.part === "extra_credit" ? "extra_credit" : "recharge";
}

export const SETUP_FEE_LABEL = "SamvadX platform setup";

/** What the setup fee covers, by default — listed under the one setup charge, not priced
 *  separately (user, 2026-10-12; until then each was its own charged line). */
export const SETUP_LINE_ITEMS = [
  "Domain Setup",
  "API Configuration",
  "Administrator Configuration",
  "Cloud Storage",
] as const;

/** The setup fee as one total plus what it includes. Price lists saved before 2026-10-12 hold one
 *  priced line per item; those read as their sum, with the items as the "includes". */
export function setupPackage(lines: InvoiceLine[]): { amount: number; includes: string[] } {
  if (lines.length === 1 && lines[0].includes) {
    return { amount: round2(lines[0].amount), includes: lines[0].includes };
  }
  return {
    amount: sumLines(lines.filter((l) => l.amount > 0)),
    includes: lines.map((l) => l.description).filter(Boolean),
  };
}

/** The one setup line stored on a price list and printed on a setup invoice. */
export function setupLine(amount: number, includes: string[]): InvoiceLine {
  const items = includes.map((i) => i.trim()).filter(Boolean);
  return {
    description: SETUP_FEE_LABEL,
    amount: round2(amount),
    ...(items.length ? { includes: items } : {}),
  };
}

/** Sum of the lines, rounded the way taxable_amount is stored. */
export function sumLines(lines: InvoiceLine[]): number {
  return round2(lines.reduce((s, l) => s + round2(l.amount), 0));
}

export const INVOICE_KIND_LABEL: Record<InvoiceKind, string> = {
  insights_topup: "Insights wallet top-up",
  setup: "Setup fee",
  monthly: "Monthly fee",
  calling: "Calling services",
};

export const GST_RATE = 18;

/** GST state codes (the first two digits of a GSTIN). Place of supply is printed as
 * "Name (code)". 97 is "Other Territory"; 38 Ladakh. */
export const GST_STATES: { code: string; name: string }[] = [
  { code: "01", name: "Jammu and Kashmir" },
  { code: "02", name: "Himachal Pradesh" },
  { code: "03", name: "Punjab" },
  { code: "04", name: "Chandigarh" },
  { code: "05", name: "Uttarakhand" },
  { code: "06", name: "Haryana" },
  { code: "07", name: "Delhi" },
  { code: "08", name: "Rajasthan" },
  { code: "09", name: "Uttar Pradesh" },
  { code: "10", name: "Bihar" },
  { code: "11", name: "Sikkim" },
  { code: "12", name: "Arunachal Pradesh" },
  { code: "13", name: "Nagaland" },
  { code: "14", name: "Manipur" },
  { code: "15", name: "Mizoram" },
  { code: "16", name: "Tripura" },
  { code: "17", name: "Meghalaya" },
  { code: "18", name: "Assam" },
  { code: "19", name: "West Bengal" },
  { code: "20", name: "Jharkhand" },
  { code: "21", name: "Odisha" },
  { code: "22", name: "Chhattisgarh" },
  { code: "23", name: "Madhya Pradesh" },
  { code: "24", name: "Gujarat" },
  { code: "26", name: "Dadra and Nagar Haveli and Daman and Diu" },
  { code: "27", name: "Maharashtra" },
  { code: "29", name: "Karnataka" },
  { code: "30", name: "Goa" },
  { code: "31", name: "Lakshadweep" },
  { code: "32", name: "Kerala" },
  { code: "33", name: "Tamil Nadu" },
  { code: "34", name: "Puducherry" },
  { code: "35", name: "Andaman and Nicobar Islands" },
  { code: "36", name: "Telangana" },
  { code: "37", name: "Andhra Pradesh" },
  { code: "38", name: "Ladakh" },
  { code: "97", name: "Other Territory" },
];

export function stateName(code: string | null | undefined): string | null {
  return GST_STATES.find((s) => s.code === code)?.name ?? null;
}

/** 15 chars: 2-digit state, 10-char PAN, entity digit, 'Z', check char. Format only — the
 * checksum is not verified, so this catches typos in shape, not every typo. */
export const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function normaliseGstin(v: string): string {
  return v.replace(/\s+/g, "").toUpperCase();
}

/** The state a GSTIN is registered in, or null if it isn't a well-formed GSTIN. */
export function stateFromGstin(gstin: string | null | undefined): string | null {
  if (!gstin) return null;
  const g = normaliseGstin(gstin);
  if (!GSTIN_RE.test(g)) return null;
  return stateName(g.slice(0, 2)) ? g.slice(0, 2) : null;
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export interface GstBreakdown {
  taxable: number;
  /** True when supplier and place of supply are in the same state → CGST + SGST. */
  intraState: boolean;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
}

/** Splits 18% GST on a taxable value: same state → 9% CGST + 9% SGST, otherwise 18% IGST.
 * Amounts in our contracts are EXCLUSIVE of GST, so `taxable` is what the client agreed to pay
 * before tax. A supplier with no GSTIN may not charge GST at all (`supplierRegistered` false):
 * every tax is 0 and the document is a Bill of Supply, not a Tax Invoice. */
export function gstBreakdown(
  taxable: number,
  supplierStateCode: string,
  placeOfSupplyCode: string,
  supplierRegistered = true,
): GstBreakdown {
  const t = round2(taxable);
  const intraState = supplierStateCode === placeOfSupplyCode;
  if (!supplierRegistered) return { taxable: t, intraState, cgst: 0, sgst: 0, igst: 0, total: t };
  const half = round2((t * GST_RATE) / 2 / 100);
  const cgst = intraState ? half : 0;
  const sgst = intraState ? half : 0;
  const igst = intraState ? 0 : round2((t * GST_RATE) / 100);
  return { taxable: t, intraState, cgst, sgst, igst, total: round2(t + cgst + sgst + igst) };
}

/** Indian financial year (April–March) of an IST calendar date "YYYY-MM-DD", as "2026-27". */
export function financialYear(istDate: string): string {
  const [y, m] = istDate.split("-").map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** e.g. ("SX", "2026-27", 7) → "SX/2627/0007". GST caps invoice numbers at 16 characters and
 * requires them unique within a financial year; the FY is part of the number, and the sequence
 * restarts each April. */
export function formatInvoiceNumber(prefix: string, fy: string, seq: number): string {
  const fyShort = fy.replace(/^\d\d(\d\d)-(\d\d)$/, "$1$2");
  const no = `${prefix}/${fyShort}/${String(seq).padStart(4, "0")}`;
  if (no.length > 16) throw new Error(`Invoice number "${no}" is over GST's 16-character limit`);
  return no;
}

export const INVOICE_PREFIX_RE = /^[A-Z0-9]{1,5}$/;

const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function belowHundred(n: number): string {
  if (n < 20) return ONES[n];
  return [TENS[Math.floor(n / 10)], ONES[n % 10]].filter(Boolean).join(" ");
}

function belowThousand(n: number): string {
  const h = Math.floor(n / 100);
  const rest = n % 100;
  return [h ? `${ONES[h]} Hundred` : "", rest ? belowHundred(rest) : ""].filter(Boolean).join(" ");
}

/** Indian numbering (lakh, crore): 11800.5 → "Rupees Eleven Thousand Eight Hundred and Fifty
 * Paise Only". */
export function amountInWords(amount: number): string {
  const paiseTotal = Math.round(round2(amount) * 100);
  let rupees = Math.floor(paiseTotal / 100);
  const paise = paiseTotal % 100;
  const parts: string[] = [];
  const crore = Math.floor(rupees / 10_000_000);
  rupees %= 10_000_000;
  const lakh = Math.floor(rupees / 100_000);
  rupees %= 100_000;
  const thousand = Math.floor(rupees / 1000);
  rupees %= 1000;
  if (crore) parts.push(`${belowThousand(crore)} Crore`);
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  if (rupees) parts.push(belowThousand(rupees));
  const r = parts.length ? parts.join(" ") : "Zero";
  return paise ? `Rupees ${r} and ${belowHundred(paise)} Paise Only` : `Rupees ${r} Only`;
}

/** Who an invoice is from / to, frozen onto the invoice when it is issued. */
export interface InvoiceParty {
  legalName: string;
  gstin: string | null;
  pan?: string | null;
  address: string;
  stateCode: string | null;
  email: string | null;
  phone?: string | null;
  bankName?: string | null;
  bankAccount?: string | null;
  bankIfsc?: string | null;
  terms?: string | null;
  /** Supplier only — printed in the signature block (snapshotted with the rest). */
  signatoryName?: string | null;
  signatoryDesignation?: string | null;
  /** Supplier letterhead (2026-11-20) — only invoices issued with `letterhead` on print it. */
  cin?: string | null;
  registeredAddress?: string | null;
  legalNameLocal?: string | null;
  website?: string | null;
  letterhead?: boolean;
}

/** An invoice from a supplier with no GSTIN is a Bill of Supply, with no GST on it. */
export function isBillOfSupply(invoice: Pick<InvoiceRecord, "supplier">): boolean {
  return !invoice.supplier.gstin;
}

/**
 * What an Insights top-up invoice put into the company's wallet (user, 2026-11-23: "the invoice
 * should mention how much the credit was"). The wallet is credited with the amount BEFORE GST;
 * GST is charged on top and never reaches the wallet. That amount is the invoice's taxable value,
 * which is already the recharge less anything taken back (createInvoice), so invoices issued
 * before this existed show it too. Null for every other kind of invoice.
 */
export function walletCreditOf(
  invoice: Pick<InvoiceRecord, "kind" | "taxable" | "total"> & {
    lines?: InvoiceRecord["lines"];
  },
): { credited: number; gst: number; extra: number; totalCredited: number } | null {
  if (invoice.kind !== "insights_topup") return null;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const credited = r2(invoice.taxable);
  // Extra credit given free on top of a paid recharge (InvoiceLine.extraCredit). Not on the
  // extra-credit invoice itself — that whole invoice IS the extra credit.
  const raw =
    topupPartOf(invoice.lines) === "recharge" ? Number(invoice.lines?.[0]?.extraCredit) : 0;
  const extra = Number.isFinite(raw) && raw > 0 ? r2(raw) : 0;
  return {
    credited,
    gst: r2(invoice.total - invoice.taxable),
    extra,
    totalCredited: r2(credited + extra),
  };
}

export type InvoiceStatus = "unpaid" | "paid" | "cancelled";

export interface InvoiceRecord {
  id: string;
  clientId: string;
  invoiceNumber: string;
  kind: InvoiceKind;
  issueDate: string;
  dueDate: string;
  description: string;
  lines: InvoiceLine[];
  sac: string | null;
  placeOfSupply: string;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  supplier: InvoiceParty;
  recipient: InvoiceParty;
  walletLedgerId: string | null;
  status: InvoiceStatus;
  paidAt: string | null;
  /** "YYYY-MM" — the month a monthly invoice is for; null for other kinds. */
  periodMonth: string | null;
  notes: string | null;
  /** Printed under "Terms & disclaimer"; one paragraph per entry. */
  disclaimer: string[];
  createdAt: string;
  /** Delivery (migrations/20261012_billing_delivery.sql): when it was emailed, to whom and how,
   *  and when the company first opened it on Admin → Billing. Null until it happens. */
  emailedAt: string | null;
  emailedTo: string | null;
  emailedVia: "resend" | "mail_app" | null;
  viewedAt: string | null;
  /** The company admin who first opened it — id from invoices.viewed_by_agent; name/email are
   *  filled by the superadmin lists (invoice-actions.server.ts), absent elsewhere. */
  viewedByAgentId?: string | null;
  viewedBy?: { name: string; email: string } | null;
}

/** Maps an `invoices` row (snake_case, NUMERIC as string) to InvoiceRecord. */
export function toInvoiceRecord(r: {
  id: string;
  client_id: string;
  invoice_number: string;
  kind: string;
  issue_date: string;
  due_date: string;
  description: string;
  lines?: unknown;
  sac: string | null;
  place_of_supply: string;
  taxable_amount: number | string;
  cgst: number | string;
  sgst: number | string;
  igst: number | string;
  total: number | string;
  supplier: unknown;
  recipient: unknown;
  wallet_ledger_id: string | null;
  status: string;
  paid_at: string | null;
  period_month?: string | null;
  notes: string | null;
  disclaimer?: string | null;
  created_at: string;
  emailed_at?: string | null;
  emailed_to?: string | null;
  emailed_via?: string | null;
  viewed_at?: string | null;
  viewed_by_agent?: string | null;
}): InvoiceRecord {
  return {
    id: r.id,
    clientId: r.client_id,
    invoiceNumber: r.invoice_number,
    kind: r.kind as InvoiceKind,
    issueDate: r.issue_date,
    dueDate: r.due_date,
    description: r.description,
    // Rows written before line items existed don't exist (the column shipped with the table),
    // but fall back to one line rather than printing an empty table if one ever lacks them.
    lines:
      Array.isArray(r.lines) && r.lines.length
        ? (
            r.lines as {
              description: string;
              amount: number | string;
              quantity?: number | string;
              rate?: number | string;
              includes?: unknown;
              chargedOn?: unknown;
              part?: unknown;
              extraCredit?: unknown;
            }[]
          ).map((l) => ({
            description: String(l.description),
            amount: Number(l.amount),
            ...(l.quantity != null ? { quantity: Number(l.quantity) } : {}),
            ...(l.rate != null ? { rate: Number(l.rate) } : {}),
            ...(Array.isArray(l.includes) ? { includes: l.includes.map(String) } : {}),
            ...(typeof l.chargedOn === "string" ? { chargedOn: l.chargedOn } : {}),
            ...(l.part === "extra_credit" ? { part: "extra_credit" as const } : {}),
            ...(Number(l.extraCredit) > 0 ? { extraCredit: Number(l.extraCredit) } : {}),
          }))
        : [{ description: r.description, amount: Number(r.taxable_amount) }],
    sac: r.sac,
    placeOfSupply: r.place_of_supply,
    taxable: Number(r.taxable_amount),
    cgst: Number(r.cgst),
    sgst: Number(r.sgst),
    igst: Number(r.igst),
    total: Number(r.total),
    supplier: r.supplier as InvoiceParty,
    recipient: r.recipient as InvoiceParty,
    walletLedgerId: r.wallet_ledger_id,
    status: r.status as InvoiceStatus,
    paidAt: r.paid_at,
    periodMonth: r.period_month ?? null,
    notes: r.notes,
    disclaimer: r.disclaimer
      ? r.disclaimer.split("\n").filter(Boolean)
      : invoiceDisclaimer(r.kind as InvoiceKind, (r.supplier as InvoiceParty).legalName),
    createdAt: r.created_at,
    emailedAt: r.emailed_at ?? null,
    emailedTo: r.emailed_to ?? null,
    emailedVia: (r.emailed_via as InvoiceRecord["emailedVia"]) ?? null,
    viewedAt: r.viewed_at ?? null,
    viewedByAgentId: r.viewed_by_agent ?? null,
  };
}

/** Adds whole days to an ISO date "YYYY-MM-DD" (calendar arithmetic, no time zone involved). */
export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

/** The "Terms & disclaimer" block printed on an invoice. Every point restates a clause of the
 * signed MSA (docs/agreements/SAMVADX_AXIOTTA_FINAL.docx — clause numbers below) rather than
 * adding new terms, so the invoice can never promise something the contract doesn't. The text
 * is saved onto each invoice when issued (invoices.disclaimer), so editing this later changes
 * new invoices only. */
export function invoiceDisclaimer(kind: InvoiceKind, supplierName: string): string[] {
  const common = [
    // MSA Annexure A, 3.2
    `Under the Digital Personal Data Protection Act, 2023, ${supplierName} acts as Data Processor and the client as Data Fiduciary (Data Controller). The client owns the portfolio data it uploads and is solely responsible for its accuracy, its lawful use and for obtaining borrower consent.`,
    // MSA 4.3
    "Data on SamvadX is visible only to the client's own authorised users. SamvadX does not sell or share the client's data with other clients.",
  ];
  const specific =
    kind === "insights_topup"
      ? [
          // MSA 5.2
          "Insights results are best-effort data enrichment from third-party sources and are suggestions only. Their accuracy or completeness is not guaranteed; verify independently before acting on them or taking legal action.",
          // Insights agreement 2.2; MSA 10.2
          "Each lookup is charged to the prepaid balance, including lookups that return no result. Prepaid balance is non-refundable; unused balance carries forward until the service ends.",
        ]
      : kind === "calling"
        ? [
            "Calling charges are for the billing period stated on this invoice: seats (each agent seat, and each manager seat with calling, includes the DIDs stated against it), extra DIDs and daily fresh numbers held by the client in that period, and call recordings kept for it, at the prices agreed in the client's commercial schedule.",
            "Calls must be made within the permitted calling hours and in line with applicable law and RBI guidance on recovery calls; the client is responsible for how its users use the calling service.",
          ]
        : kind === "monthly"
          ? [
              // Restates nothing beyond what the invoice itself says — no MSA clause is cited
              // for monthly fees until the signed MSA's fee schedule is confirmed.
              "Monthly charges are for the month stated on this invoice, at the prices agreed in the client's commercial schedule.",
            ]
          : [
              // MSA 10.1
              "Setup fees are non-refundable once the service has commenced.",
            ];
  return [
    ...specific,
    ...common,
    "This invoice is issued under, and subject to, the SamvadX Master Service Agreement between the parties.",
  ];
}

// ── Price lists (client_price_lists) ────────────────────────────────────────

/** A company's prices, set once and reused by invoices and the contract schedule. Before GST. */
export interface PriceList {
  setupLines: InvoiceLine[];
  monthlyLines: InvoiceLine[];
  /** Per agent seat per month; 0 = no per-seat charge. */
  perSeatFee: number;
  /** null = the supplier default from billing_profile. */
  paymentTermsDays: number | null;
  /** Prices for the monthly calling invoice (user, 2026-12-12). */
  calling: CallingPrices;
}

/** Monthly calling prices, before GST. 0 = not charged (the line is left off the invoice).
 *  Managers are priced two ways (user, 2026-12-14): a company whose managers may also call
 *  (telephony_settings.managers_can_call) pays the calling price for each manager; any other
 *  company pays the reports-only price. */
export interface CallingPrices {
  /** Per agent per month. */
  agentSeat: number;
  /** Per admin per month. */
  adminSeat: number;
  /** Per manager per month when the company's managers do NOT call (reports only). */
  managerReportsSeat: number;
  /** Per manager per month when the company's managers also call (calls + reports). */
  managerCallingSeat: number;
  /** Per GB of call recordings kept, per month. */
  storagePerGb: number;
  /** Per EXTRA calling number (DID) per month — numbers held beyond those included with the
   *  agent seats (user, 2026-12-14). */
  perNumber: number;
  /** Per daily fresh (rotation) number held, per month. */
  perFreshNumber: number;
  /** Not a price: how many DIDs each agent seat includes (we decide, usually 2 or 3). Numbers
   *  held beyond agents × this are billed as extra DIDs. Whole number, 0–20. */
  didsPerAgent: number;
  /** Not a price: DIDs each manager seat includes — only when the company's managers can call
   *  (user, 2026-12-14). Reports-only managers include none. Whole number, 0–20. */
  didsPerManager: number;
}

export const EMPTY_CALLING_PRICES: CallingPrices = {
  agentSeat: 0,
  adminSeat: 0,
  managerReportsSeat: 0,
  managerCallingSeat: 0,
  storagePerGb: 0,
  perNumber: 0,
  perFreshNumber: 0,
  didsPerAgent: 0,
  didsPerManager: 0,
};

/** Most DIDs one agent seat may include. */
export const MAX_DIDS_PER_AGENT = 20;

/** Every calling price, as the price list shows and diffs them. */
export const CALLING_PRICE_FIELDS: {
  price: Exclude<keyof CallingPrices, "didsPerAgent" | "didsPerManager">;
  label: string;
  unit: string;
  hint?: string;
}[] = [
  { price: "agentSeat", label: "Agent seat", unit: "agent" },
  { price: "adminSeat", label: "Admin seat", unit: "admin" },
  {
    price: "managerReportsSeat",
    label: "Manager seat — reports only",
    unit: "manager",
    hint: "Used when this company's managers can't call",
  },
  {
    price: "managerCallingSeat",
    label: "Manager seat — calling + reports",
    unit: "manager",
    hint: 'Used when "Managers can call" is on for this company',
  },
  { price: "storagePerGb", label: "Call recording storage", unit: "GB" },
  {
    price: "perNumber",
    label: "Extra DID",
    unit: "number",
    hint: "Numbers held beyond the DIDs included with each agent seat",
  },
  { price: "perFreshNumber", label: "Daily fresh number", unit: "number" },
];

/** Reads stored calling prices (client_price_lists.calling_prices jsonb); anything missing or
 *  not a non-negative number reads as 0. Prices saved before 2026-12-14 had one `staffSeat` for
 *  admins and managers alike: it stands in for each of the three seats not yet set. */
export function toCallingPrices(v: unknown): CallingPrices {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const n = (k: string) => {
    const x = Number(o[k]);
    return Number.isFinite(x) && x > 0 ? round2(x) : 0;
  };
  const staff = n("staffSeat");
  const dids = (k: string) => Math.min(MAX_DIDS_PER_AGENT, Math.floor(n(k)));
  const seat = (k: string) => (k in o ? n(k) : staff);
  return {
    agentSeat: n("agentSeat"),
    adminSeat: seat("adminSeat"),
    managerReportsSeat: seat("managerReportsSeat"),
    managerCallingSeat: seat("managerCallingSeat"),
    storagePerGb: n("storagePerGb"),
    perNumber: n("perNumber"),
    perFreshNumber: n("perFreshNumber"),
    didsPerAgent: dids("didsPerAgent"),
    // Not set yet → the same as an agent seat.
    didsPerManager: "didsPerManager" in o ? dids("didsPerManager") : dids("didsPerAgent"),
  };
}

const whole = (v: unknown, max = Number.MAX_SAFE_INTEGER) =>
  Math.max(0, Math.min(max, Math.floor(Number(v) || 0)));

/** DIDs included with the seats: agents × DIDs per agent, plus managers × DIDs per manager when
 *  the managers can call (reports-only managers include none). */
export function includedDids(
  agents: number,
  didsPerAgent: number,
  managers = 0,
  didsPerManager = 0,
  managersCall = false,
): number {
  const a = whole(agents) * whole(didsPerAgent, MAX_DIDS_PER_AGENT);
  const m = managersCall ? whole(managers) * whole(didsPerManager, MAX_DIDS_PER_AGENT) : 0;
  return a + m;
}

/** Extra DIDs = numbers held beyond those the seats include; never below 0. */
export function extraDids(
  held: number,
  agents: number,
  didsPerAgent: number,
  managers = 0,
  didsPerManager = 0,
  managersCall = false,
): number {
  return Math.max(
    0,
    whole(held) - includedDids(agents, didsPerAgent, managers, didsPerManager, managersCall),
  );
}

export const EMPTY_PRICE_LIST: PriceList = {
  setupLines: [],
  monthlyLines: [],
  perSeatFee: 0,
  paymentTermsDays: null,
  calling: EMPTY_CALLING_PRICES,
};

/** What a company holds, counted for its calling invoice. Each is editable on the form. */
export interface CallingCounts {
  agents: number;
  admins: number;
  managers: number;
  /** Call recordings kept, in GB (2 decimals). */
  storageGb: number;
  /** Calling numbers held, not counting the daily fresh set. On an invoice's form and lines this
   *  is the EXTRA DIDs (held beyond agents × DIDs per agent) — see `extraDids`. */
  numbers: number;
  /** Daily fresh (rotation) numbers held. */
  freshNumbers: number;
}

export interface CallingItem {
  key: keyof CallingCounts;
  price: keyof CallingPrices;
  label: string;
  unit: string;
}

/** The lines of a calling invoice, in order. Managers are charged at the calling price when the
 *  company's managers can call, else at the reports-only price. */
export function callingItems(managersCall: boolean): CallingItem[] {
  return [
    { key: "agents", price: "agentSeat", label: "Agent seats", unit: "agent" },
    { key: "admins", price: "adminSeat", label: "Admin seats", unit: "admin" },
    managersCall
      ? {
          key: "managers",
          price: "managerCallingSeat",
          label: "Manager seats (calling + reports)",
          unit: "manager",
        }
      : {
          key: "managers",
          price: "managerReportsSeat",
          label: "Manager seats (reports only)",
          unit: "manager",
        },
    { key: "storageGb", price: "storagePerGb", label: "Call recording storage", unit: "GB" },
    { key: "numbers", price: "perNumber", label: "Extra DIDs", unit: "number" },
    { key: "freshNumbers", price: "perFreshNumber", label: "Daily fresh numbers", unit: "number" },
  ];
}

/** First and last day of a "YYYY-MM" month. */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

/** Why a billing period can't be used, or null. At most a year long, start before end. */
export function billingPeriodProblem(from: string, to: string): string | null {
  const ok = (d: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
  if (!ok(from) || !ok(to)) return "Enter both dates of the billing period";
  if (from > to) return "The billing period's start is after its end";
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (days > 366) return "The billing period can't be longer than a year";
  return null;
}

/** The billing period printed on a calling invoice, or null for other invoices. */
export function billingPeriodOf(lines: InvoiceLine[] | undefined | null) {
  const l = lines?.find((x) => x.periodFrom && x.periodTo);
  return l ? { from: l.periodFrom as string, to: l.periodTo as string } : null;
}

/** Bytes → GB (1 GB = 1024³ bytes), rounded UP to 2 decimals so a few MB never bills as 0. */
export function bytesToGb(bytes: number): number {
  if (!(bytes > 0)) return 0;
  return Math.ceil((bytes / 1024 ** 3) * 100) / 100;
}

/** The lines of a calling invoice: quantity × rate for each item, leaving off any with no
 *  quantity or no price. Seats and numbers are whole; storage keeps 2 decimals. */
export function callingInvoiceLines(
  prices: CallingPrices,
  month: string,
  counts: CallingCounts,
  period: { from: string; to: string } = monthRange(month),
  managersCall = false,
  /** DIDs included with each agent seat and (when managers call) each manager seat — printed on
   *  the seat lines and the extra-DIDs line. */
  included: { perAgent?: number; perManager?: number } = {},
): InvoiceLine[] {
  const label = `${formatIsoDate(period.from)} to ${formatIsoDate(period.to)}`;
  const per = whole(included.perAgent, MAX_DIDS_PER_AGENT);
  const perMgr = managersCall ? whole(included.perManager, MAX_DIDS_PER_AGENT) : 0;
  const dids = (n: number) => `${n} DID${n === 1 ? "" : "s"}`;
  const lines: InvoiceLine[] = [];
  for (const item of callingItems(managersCall)) {
    const raw = Number(counts[item.key]) || 0;
    const quantity =
      item.key === "storageGb" ? round2(Math.max(0, raw)) : Math.max(0, Math.floor(raw));
    const rate = round2(Number(prices[item.price]) || 0);
    if (quantity <= 0 || rate <= 0) continue;
    let name = item.label;
    if (item.key === "agents" && per > 0) {
      name = `${item.label} (${dids(per)} included per agent, ${dids(quantity * per)} in all)`;
    } else if (item.key === "managers" && perMgr > 0) {
      name = `${item.label.replace(/\)$/, "")}, ${dids(perMgr)} included per manager, ${dids(quantity * perMgr)} in all)`;
    } else if (item.key === "numbers" && (per > 0 || perMgr > 0)) {
      const parts = [per > 0 && `${per} per agent`, perMgr > 0 && `${perMgr} per manager`].filter(
        Boolean,
      );
      name = `${item.label} (beyond ${parts.join(" and ")} seat)`;
    }
    lines.push({
      description: `${name} — ${label}`,
      quantity,
      rate,
      amount: round2(quantity * rate),
      periodFrom: period.from,
      periodTo: period.to,
    });
  }
  return lines;
}

/** "2026-10" → "October 2026" */
/** "12 Oct 2026" for a "YYYY-MM-DD" day key (read as a calendar day, no time zone shift). */
export function formatIsoDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** The lines of a monthly invoice: the fixed monthly lines, then seats × per-seat price. */
export function monthlyInvoiceLines(
  prices: PriceList,
  month: string,
  seats: number,
): InvoiceLine[] {
  const label = monthLabel(month);
  const lines: InvoiceLine[] = prices.monthlyLines
    .filter((l) => l.amount > 0)
    .map((l) => ({ description: `${l.description} — ${label}`, amount: round2(l.amount) }));
  if (prices.perSeatFee > 0 && seats > 0) {
    lines.push({
      description: `Agent seats — ${label}`,
      quantity: seats,
      rate: round2(prices.perSeatFee),
      amount: round2(seats * prices.perSeatFee),
    });
  }
  return lines;
}

const rupees = (n: number) =>
  `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

/** Plain-language list of what changed between two price lists — the body of the draft
 *  contract change created when a superadmin saves new prices. Empty when nothing changed. */
export function priceListChanges(before: PriceList, after: PriceList): string[] {
  const out: string[] = [];
  const diffLines = (label: string, a: InvoiceLine[], b: InvoiceLine[]) => {
    const byName = (ls: InvoiceLine[]) => new Map(ls.map((l) => [l.description.trim(), l.amount]));
    const was = byName(a);
    const now = byName(b);
    for (const [name, amount] of now) {
      const old = was.get(name);
      if (old === undefined) out.push(`${label}: added "${name}" at ${rupees(amount)}`);
      else if (round2(old) !== round2(amount)) {
        out.push(`${label}: "${name}" ${rupees(old)} → ${rupees(amount)}`);
      }
    }
    for (const [name, amount] of was) {
      if (!now.has(name)) out.push(`${label}: removed "${name}" (was ${rupees(amount)})`);
    }
  };
  diffLines("Setup fee", before.setupLines, after.setupLines);
  diffLines("Monthly fee", before.monthlyLines, after.monthlyLines);
  if (round2(before.perSeatFee) !== round2(after.perSeatFee)) {
    out.push(
      `Price per agent seat per month: ${rupees(before.perSeatFee)} → ${rupees(after.perSeatFee)}`,
    );
  }
  for (const item of CALLING_PRICE_FIELDS) {
    const a = round2(before.calling[item.price]);
    const b = round2(after.calling[item.price]);
    if (a !== b)
      out.push(`Calling — ${item.label} per ${item.unit} per month: ${rupees(a)} → ${rupees(b)}`);
  }
  if ((before.calling.didsPerAgent ?? 0) !== (after.calling.didsPerAgent ?? 0)) {
    out.push(
      `Calling — DIDs included per agent seat: ${before.calling.didsPerAgent ?? 0} → ${after.calling.didsPerAgent ?? 0}`,
    );
  }
  if ((before.calling.didsPerManager ?? 0) !== (after.calling.didsPerManager ?? 0)) {
    out.push(
      `Calling — DIDs included per manager seat (managers who call): ${before.calling.didsPerManager ?? 0} → ${after.calling.didsPerManager ?? 0}`,
    );
  }
  if (before.paymentTermsDays !== after.paymentTermsDays) {
    const t = (d: number | null) => (d === null ? "standard terms" : `${d} days`);
    out.push(`Payment terms: ${t(before.paymentTermsDays)} → ${t(after.paymentTermsDays)}`);
  }
  return out;
}

// ── Payments and credit notes ───────────────────────────────────────────────

export type PaymentMethod = "bank_transfer" | "upi" | "cheque" | "cash" | "other";
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  bank_transfer: "Bank transfer (NEFT/RTGS/IMPS)",
  upi: "UPI",
  cheque: "Cheque",
  cash: "Cash",
  other: "Other",
};

export interface InvoicePayment {
  id: string;
  invoiceId: string;
  amount: number;
  receivedOn: string; // YYYY-MM-DD
  method: PaymentMethod;
  reference: string | null;
  notes: string | null;
  createdAt: string;
}

export interface CreditNoteRecord {
  id: string;
  clientId: string;
  invoiceId: string;
  creditNoteNumber: string;
  issueDate: string;
  reason: string;
  lines: InvoiceLine[];
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  supplier: InvoiceParty;
  recipient: InvoiceParty;
  createdAt: string;
}

/** What is still owed on an invoice once credit notes and payments are taken off. */
export interface InvoiceBalance {
  /** Total less credit notes — what the company actually owes for this invoice. */
  net: number;
  credited: number;
  paid: number;
  /** net − paid; ≤ 0 means settled. */
  balance: number;
  settled: boolean;
}

export function invoiceBalance(
  invoice: Pick<InvoiceRecord, "total" | "status">,
  payments: Pick<InvoicePayment, "amount">[],
  credits: Pick<CreditNoteRecord, "total">[],
): InvoiceBalance {
  const credited = round2(credits.reduce((s, c) => s + c.total, 0));
  const net = invoice.status === "cancelled" ? 0 : round2(Math.max(0, invoice.total - credited));
  // Marked paid before payments were recorded individually: no payment rows, so take it as
  // paid in full rather than suddenly showing it as owed.
  const paid =
    invoice.status === "paid" && payments.length === 0
      ? net
      : round2(payments.reduce((s, p) => s + p.amount, 0));
  const balance = round2(net - paid);
  return { net, credited, paid, balance, settled: balance <= 0 };
}

/** Taxable value still available to credit on an invoice. */
export function creditableTaxable(
  invoice: Pick<InvoiceRecord, "taxable">,
  credits: Pick<CreditNoteRecord, "taxable">[],
): number {
  return round2(Math.max(0, invoice.taxable - credits.reduce((s, c) => s + c.taxable, 0)));
}
