/** 5 standard DPD buckets used in Indian collections */
export type DPDBucket = "X" | "1" | "2" | "NPA" | "WriteOff";

export interface PaymentRecord {
  date: string;
  amount: number;
  method: string;
  status: "paid" | "bounced" | "missed";
  ref?: string;
}

export interface ContactAttempt {
  date: string;
  time: string;
  channel: "call" | "sms" | "email";
  outcome: string;
  agent: string;
}

export interface Debtor {
  id: string;
  name: string;
  phone: string;
  altPhone?: string;
  // Numbers an agent has added after upload — see addDebtorPhone() in portfolio-store.ts.
  // Plural/list form; altPhone above is the older single-value field kept for back-compat.
  altPhones?: string[];
  // Set once this debtor row has been carried forward from a closed portfolio via an approved
  // retention request — see migrations/20260813_retention_requests.sql and
  // reconcileRetainedDebtors() in portfolio-store.ts. retainedFrom is the old portfolio's name.
  retained?: boolean;
  retainedFrom?: string;
  email?: string;
  loanAmount: number;
  dpd: number;
  aiScore: number;
  scoreReason: string;
  lastContacted: string | null;
  portfolio: string;
  // The owning UploadedPortfolio's id — set by debtorFromRow() (portfolio-store.ts). Needed for
  // anything that has to name a real portfolio row, not just its display name (e.g. requesting
  // retention). QueueDebtor (call-queue/types.ts) also carries this same value under the same
  // name; both exist because QueueDebtor predates this being on the base Debtor type.
  portfolioId?: string;
  language: string;
  // The agent this account is booked to, as their account email (debtors.assigned_agent_id
  // resolved through the roster) — undefined when nobody is assigned. Carried on the debtor so
  // a supervisor's list can be filtered/grouped by owner without a per-row lookup; an agent's
  // own list is by definition all their own, so nothing reads it there.
  assignedAgentId?: string;
  // Personal
  gender?: "Male" | "Female" | "Other";
  dob?: string;
  age?: number;
  city?: string;
  state?: string;
  pincode?: string;
  address?: string;
  // Loan details
  lender?: string;
  loanType?: string;
  // Per-debtor product identifier from the bank's own file (debtors.product_code) — distinct
  // from loanType/portfolio.product, which is one label set for the whole portfolio at upload.
  productCode?: string;
  loanId?: string;
  disbursedOn?: string;
  tenure?: number; // months
  interestRate?: number;
  emiAmount?: number;
  emiDueDate?: number; // day of month
  principalOutstanding?: number;
  interestOutstanding?: number;
  penaltyCharges?: number;
  totalOverdue?: number;
  // Employment
  employer?: string;
  employerType?: "Salaried" | "Self-Employed" | "Business" | "Retired" | "Unemployed";
  monthlyIncome?: number;
  // Bank
  bankName?: string;
  accountType?: string;
  ifscCode?: string;
  // Co-applicant / guarantor
  coApplicantName?: string;
  coApplicantPhone?: string;
  guarantorName?: string;
  // History
  totalPaid?: number;
  paymentHistory?: PaymentRecord[];
  contactHistory?: ContactAttempt[];
  // Flags
  legalNotice?: boolean;
  disputeFlag?: boolean;
  pdcBounced?: number;
  settlementOffer?: number;
}

export function bucketOf(dpd: number): DPDBucket {
  if (dpd === 0) return "X";
  if (dpd <= 30) return "1";
  if (dpd <= 90) return "2";
  if (dpd <= 179) return "NPA";
  return "WriteOff";
}

export const BUCKET_META: Record<DPDBucket, { label: string; color: string; description: string }> =
  {
    X: {
      label: "Bucket X",
      color: "text-success border-success/30 bg-success/10",
      description: "0 DPD — Current",
    },
    "1": {
      label: "Bucket 1",
      color: "text-primary border-primary/30 bg-primary/10",
      description: "1–30 DPD — Early",
    },
    "2": {
      label: "Bucket 2",
      color: "text-warning-foreground border-warning/40 bg-warning/10",
      description: "31–90 DPD — Mid",
    },
    NPA: {
      label: "NPA (90+)",
      color: "text-destructive border-destructive/30 bg-destructive/10",
      description: "91–179 DPD — Sub-standard",
    },
    WriteOff: {
      label: "Write-Off",
      color: "text-muted-foreground border-border bg-muted/30",
      // No "— Written off" suffix here — the label already says Write-Off, and
      // active-call.tsx's Loan Details concatenates label + description, which
      // used to print "Write-Off — 180+ DPD — Written off".
      description: "180+ DPD",
    },
  };

// d.id is a real (opaque) row identifier; _loanReference (set by debtorFromRow() in
// portfolio-store.ts, present for uploaded portfolios) is the human-readable loan/account ID
// from the source CSV — prefer that for display/search/export.
export function displayId(d: Debtor): string {
  return (d as Debtor & { _loanReference?: string })._loanReference ?? d.id;
}

export function formatINR(n: number): string {
  // Indian numbering: 12,34,567
  const s = Math.round(n).toString();
  if (s.length <= 3) return "₹" + s;
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3);
  const withCommas = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return "₹" + withCommas + "," + last3;
}
