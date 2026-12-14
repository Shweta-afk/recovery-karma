// Superadmin-only actions for GST tax invoices (migrations/20261006_invoices.sql). Everything
// here runs on the service-role client behind verifySuperadminCaller, like the rest of
// superadmin-actions.server.ts. Invoices are superadmin-only for now (2026-10-09): company
// users have no read access to `invoices` at all — see the migration header to open it up.
//
// Arithmetic (GST split, numbering, financial year) is in the pure invoice-math.ts.

import { createServerFn } from "@tanstack/react-start";
import { z, tokenSchema, idSchema, amountSchema, noteSchema } from "./schemas";
import { getSupabaseAdmin, verifySuperadminCaller } from "./supabase-admin.server";
import { logSuperadminActivity } from "./superadmin-actions.server";
import { todayIstKey } from "./date-filter";
import { istDayKey } from "./monthly-trend";
import {
  GSTIN_RE,
  INVOICE_KIND_LABEL,
  INVOICE_PREFIX_RE,
  addDaysIso,
  financialYear,
  gstBreakdown,
  invoiceDisclaimer,
  normaliseGstin,
  stateFromGstin,
  stateName,
  toInvoiceRecord,
  round2,
  sumLines,
  monthLabel,
  formatIsoDate,
  invoiceBalance,
  type InvoiceBalance,
  topupPartOf,
  type InvoiceLine,
  type InvoiceParty,
  type InvoiceRecord,
  type TopupPart,
  bytesToGb,
  billingPeriodProblem,
  monthRange,
  type CallingCounts,
} from "./invoice-math";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadPriceList } from "./price-list.server";
import { takenBackByTopup } from "./topup-takebacks";
import {
  checkCompanyDetails,
  companyDetailsFromRow,
  companyDetailsToRow,
  fullAddress,
  type CompanyDetails,
  type CompanyDetailsCheck,
} from "./company-details";
import { companyAppLink, invoiceEmail, mailtoLink } from "./billing-delivery";
import { emailConfigured, sendEmails } from "./email.server";
import { appError } from "./app-error";

function db() {
  return getSupabaseAdmin();
}

async function requireSuperadmin(accessToken: string) {
  const caller = await verifySuperadminCaller(accessToken);
  if (!caller) throw new Error("Not authenticated as superadmin");
  return caller;
}

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

const stateCodeSchema = z
  .string()
  .regex(/^\d{2}$/)
  .refine((c) => !!stateName(c), "unknown GST state code");

const gstinSchema = z
  .string()
  .transform(normaliseGstin)
  .refine(
    (g) => g === "" || GSTIN_RE.test(g),
    "GSTIN should be 15 characters, e.g. 27AAPFU0939F1ZV",
  )
  .transform((g) => (g === "" ? null : g))
  .nullable()
  .optional();

/** Throws if a GSTIN's own state code disagrees with the state picked beside it — the most
 *  likely data-entry slip, and one that silently flips CGST/SGST vs IGST. */
function checkGstinState(gstin: string | null | undefined, stateCode: string | null | undefined) {
  if (!gstin || !stateCode) return;
  const fromGstin = stateFromGstin(gstin);
  if (fromGstin && fromGstin !== stateCode) {
    throw new Error(
      `GSTIN ${gstin} is registered in ${stateName(fromGstin)}, but the state is set to ${stateName(stateCode)}`,
    );
  }
}

// ── Supplier (Axiotta) details ──────────────────────────────────────────────

export interface BillingProfile extends InvoiceParty {
  /** Used in the master agreement (master-agreement.ts), not on invoices. */
  cin: string | null;
  shortName: string | null;
  signatoryName: string | null;
  signatoryDesignation: string | null;
  /** Letterhead (2026-11-20): printed at the top/bottom of invoices when `letterhead` is on.
   *  Snapshotted with the rest of the supplier, so older invoices keep their own look. */
  registeredAddress: string | null;
  legalNameLocal: string | null;
  website: string | null;
  letterhead: boolean;
  invoicePrefix: string;
  sacInsights: string | null;
  sacSetup: string | null;
  sacMonthly: string | null;
  paymentTermsDays: number;
}

export async function loadBillingProfile(): Promise<BillingProfile> {
  const { data, error } = await db()
    .from("billing_profile")
    .select("*")
    .eq("id", "main")
    .maybeSingle();
  if (error) throw appError("SX-4101", "Could not load billing details.", error);
  return {
    legalName: data?.legal_name ?? "",
    gstin: data?.gstin ?? null,
    pan: data?.pan ?? null,
    address: data?.address ?? "",
    stateCode: data?.state_code ?? null,
    email: data?.email ?? null,
    phone: data?.phone ?? null,
    bankName: data?.bank_name ?? null,
    bankAccount: data?.bank_account ?? null,
    bankIfsc: data?.bank_ifsc ?? null,
    terms: data?.terms ?? null,
    cin: data?.cin ?? null,
    shortName: data?.short_name ?? null,
    signatoryName: data?.signatory_name ?? null,
    signatoryDesignation: data?.signatory_designation ?? null,
    registeredAddress:
      (data as { registered_address?: string | null } | null)?.registered_address ?? null,
    legalNameLocal: (data as { legal_name_local?: string | null } | null)?.legal_name_local ?? null,
    website: (data as { website?: string | null } | null)?.website ?? null,
    letterhead: (data as { letterhead?: boolean | null } | null)?.letterhead === true,
    invoicePrefix: data?.invoice_prefix ?? "SX",
    sacInsights: data?.sac_insights ?? null,
    sacSetup: data?.sac_setup ?? null,
    sacMonthly: (data as { sac_monthly?: string | null } | null)?.sac_monthly ?? null,
    paymentTermsDays: data?.payment_terms_days ?? 15,
  };
}

export const getBillingProfile = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }) => {
    await requireSuperadmin(data.accessToken);
    return loadBillingProfile();
  });

export const saveBillingProfile = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        legalName: z.string().trim().min(1).max(200),
        gstin: gstinSchema,
        pan: optText(10),
        address: z.string().trim().min(1).max(500),
        stateCode: stateCodeSchema,
        email: optText(200),
        phone: optText(40),
        bankName: optText(120),
        bankAccount: optText(40),
        bankIfsc: optText(20),
        terms: optText(1000),
        cin: optText(25),
        shortName: optText(60),
        signatoryName: optText(120),
        signatoryDesignation: optText(120),
        registeredAddress: optText(500),
        legalNameLocal: optText(200),
        website: optText(120),
        letterhead: z.boolean().default(false),
        invoicePrefix: z.string().trim().toUpperCase().regex(INVOICE_PREFIX_RE),
        sacInsights: optText(10),
        sacSetup: optText(10),
        sacMonthly: optText(10),
        paymentTermsDays: z.number().int().min(0).max(365),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireSuperadmin(data.accessToken);
    checkGstinState(data.gstin, data.stateCode);
    const { error } = await db()
      .from("billing_profile")
      .upsert({
        id: "main",
        legal_name: data.legalName,
        gstin: data.gstin ?? null,
        pan: data.pan ?? null,
        address: data.address,
        state_code: data.stateCode,
        email: data.email ?? null,
        phone: data.phone ?? null,
        bank_name: data.bankName ?? null,
        bank_account: data.bankAccount ?? null,
        bank_ifsc: data.bankIfsc ?? null,
        terms: data.terms ?? null,
        cin: data.cin ?? null,
        short_name: data.shortName ?? null,
        signatory_name: data.signatoryName ?? null,
        signatory_designation: data.signatoryDesignation ?? null,
        invoice_prefix: data.invoicePrefix,
        sac_insights: data.sacInsights ?? null,
        sac_setup: data.sacSetup ?? null,
        // Not in the generated types until they're regenerated after the billing migration.
        ...({
          sac_monthly: data.sacMonthly ?? null,
          registered_address: data.registeredAddress ?? null,
          legal_name_local: data.legalNameLocal ?? null,
          website: data.website ?? null,
          letterhead: data.letterhead,
        } as unknown as Record<string, never>),
        payment_terms_days: data.paymentTermsDays,
        updated_at: new Date().toISOString(),
        updated_by: caller.superadminId,
      });
    if (error) throw appError("SX-4102", "Could not save billing details.", error);
    void logSuperadminActivity({
      superadminId: caller.superadminId,
      action: "billing_profile_set",
      summary: "Updated SamvadX's invoice (supplier) details",
    });
    return { ok: true as const };
  });

// ── Per-company billing details, invoices, and top-ups not yet invoiced ─────

export interface CompanyBillingDetails {
  legalName: string;
  gstin: string | null;
  address: string;
  stateCode: string | null;
  email: string | null;
}

export interface UninvoicedTopup {
  ledgerId: string;
  /** What was recharged. */
  amount: number;
  /** Of that, what SamvadX later took back (company_to_master; topup-takebacks.ts). */
  takenBack: number;
  /** amount − takenBack − already invoiced: what the next invoice defaults to. Editable. */
  suggestedAmount: number;
  /** Taxable value of the live invoices already issued on this top-up (0 = none yet). */
  invoicedSoFar: number;
  /** Parts of this top-up that have no live invoice yet; at least one, or it isn't listed. */
  availableParts: TopupPart[];
  note: string | null;
  createdAt: string;
}

/** An invoice plus what is still owed on it once payments and credit notes are taken off. */
export interface InvoiceWithBalance extends InvoiceRecord {
  balance: InvoiceBalance;
}

/** Payments and credit notes summed per invoice (two small reads, whatever the invoice count). */
async function withBalances<T extends InvoiceRecord>(
  records: T[],
): Promise<(T & { balance: InvoiceBalance })[]> {
  if (!records.length) return [];
  const ids = records.map((r) => r.id);
  // invoice_payments / credit_notes aren't in the generated types until they are regenerated
  // after migrations/20261009_billing_price_lists.sql.
  const raw = db() as unknown as import("@supabase/supabase-js").SupabaseClient;
  const [pay, cn] = await Promise.all([
    raw.from("invoice_payments").select("invoice_id, amount").in("invoice_id", ids),
    raw.from("credit_notes").select("invoice_id, total").in("invoice_id", ids),
  ]);
  // Code deployed ahead of the migration: no payments/credit notes yet, not an error.
  const pays = pay.error ? [] : ((pay.data ?? []) as { invoice_id: string; amount: number }[]);
  const cns = cn.error ? [] : ((cn.data ?? []) as { invoice_id: string; total: number }[]);
  // Who opened each invoice (Admin → Billing records the first viewer).
  const viewerIds = [
    ...new Set(records.map((r) => r.viewedByAgentId).filter((x): x is string => !!x)),
  ];
  const viewers = new Map<string, { name: string; email: string }>();
  if (viewerIds.length) {
    const { data: agents } = await db()
      .from("agents")
      .select("id, name, email")
      .in("id", viewerIds);
    for (const a of agents ?? []) viewers.set(a.id, { name: a.name, email: a.email });
  }
  return records.map((r) => ({
    ...r,
    viewedBy: r.viewedByAgentId ? (viewers.get(r.viewedByAgentId) ?? null) : null,
    balance: invoiceBalance(
      r,
      pays.filter((p) => p.invoice_id === r.id).map((p) => ({ amount: Number(p.amount) })),
      cns.filter((c) => c.invoice_id === r.id).map((c) => ({ total: Number(c.total) })),
    ),
  }));
}

/** What a company holds now, for its calling invoice: active agents, admins and managers, call
 *  recordings kept (GB), calling numbers and daily fresh numbers — plus whether its managers may
 *  call (telephony_settings.managers_can_call), which decides the manager price. Service role —
 *  call only after the caller is verified as a superadmin. A part that can't be read counts 0. */
async function loadCallingCounts(
  clientId: string,
): Promise<{ counts: CallingCounts; managersCall: boolean }> {
  const raw = db() as unknown as SupabaseClient;
  const people = (roles: string[]) =>
    raw
      .from("agents")
      .select("id", { count: "exact", head: true })
      .eq("client_id", clientId)
      .in("role", roles)
      .neq("is_active", false);
  const dids = (rotation: boolean) =>
    raw
      .from("telephony_dids")
      .select("id", { count: "exact", head: true })
      .eq("client_id", clientId)
      .eq("rotation", rotation);
  const [agents, admins, managers, numbers, fresh, bytes, settings] = await Promise.all([
    people(["agent"]),
    people(["admin"]),
    people(["manager"]),
    dids(false),
    dids(true),
    recordingBytes(raw, clientId),
    raw
      .from("telephony_settings")
      .select("managers_can_call")
      .eq("client_id", clientId)
      .maybeSingle(),
  ]);
  const counts: CallingCounts = {
    agents: agents.count ?? 0,
    admins: admins.count ?? 0,
    managers: managers.count ?? 0,
    storageGb: bytesToGb(bytes),
    // Before the daily-rotation migration there is no `rotation` column: count every number.
    numbers: numbers.error
      ? ((
          await raw
            .from("telephony_dids")
            .select("id", { count: "exact", head: true })
            .eq("client_id", clientId)
        ).count ?? 0)
      : (numbers.count ?? 0),
    freshNumbers: fresh.error ? 0 : (fresh.count ?? 0),
  };
  const managersCall = !!(settings.data as { managers_can_call?: boolean } | null)
    ?.managers_can_call;
  return { counts, managersCall };
}

/** Bytes of call recordings kept for the company. SQL company_recording_bytes
 *  (migrations/20261212_calling_invoices.sql); without it, the ledger rows are summed here. */
async function recordingBytes(raw: SupabaseClient, clientId: string): Promise<number> {
  const rpc = await raw.rpc("company_recording_bytes", { p_client_id: clientId });
  if (!rpc.error) return Number(rpc.data) || 0;
  let total = 0;
  const page = 1000;
  for (let from = 0; from < 500_000; from += page) {
    const { data, error } = await raw
      .from("telephony_calls")
      .select("recording_bytes")
      .eq("client_id", clientId)
      .eq("recording_status", "stored")
      .order("id")
      .range(from, from + page - 1);
    if (error || !data) break;
    for (const r of data as { recording_bytes: number | null }[]) total += r.recording_bytes ?? 0;
    if (data.length < page) break;
  }
  return total;
}

export const getCompanyBilling = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, clientId: idSchema }).parse(d),
  )
  .handler(async ({ data }) => {
    await requireSuperadmin(data.accessToken);
    const admin = db();
    const [details, invoices, topups, priceList, agentsRes, clientRes, takeBacks] =
      await Promise.all([
        admin.from("client_billing").select("*").eq("client_id", data.clientId).maybeSingle(),
        admin
          .from("invoices")
          .select("*")
          .eq("client_id", data.clientId)
          .order("issue_date", { ascending: false })
          .order("created_at", { ascending: false }),
        admin
          .from("profilex_wallet_ledger")
          .select("id, amount, note, created_at")
          .eq("scope", "master_to_company")
          .eq("client_id", data.clientId)
          .order("created_at", { ascending: false }),
        loadPriceList(data.clientId),
        admin
          .from("agents")
          .select("id", { count: "exact", head: true })
          .eq("client_id", data.clientId)
          .eq("role", "agent")
          .neq("is_active", false),
        admin
          .from("clients")
          .select("max_agents, company_name, subdomain")
          .eq("id", data.clientId)
          .maybeSingle(),
        admin
          .from("profilex_wallet_ledger")
          .select("id, amount, created_at")
          .eq("scope", "company_to_master")
          .eq("client_id", data.clientId),
      ]);
    if (details.error) throw appError("SX-4103", "Could not load billing details.", details.error);
    if (invoices.error) throw appError("SX-4104", "Could not load invoices.", invoices.error);
    if (topups.error) throw appError("SX-4105", "Could not load top-ups.", topups.error);
    if (takeBacks.error) throw appError("SX-4112", "Could not load take-backs.", takeBacks.error);
    const toMove = (r: { id: string; amount: number | string; created_at: string }) => ({
      id: r.id,
      amount: Number(r.amount),
      createdAt: r.created_at,
    });
    const takenBack = takenBackByTopup(
      (topups.data ?? []).map(toMove),
      ((takeBacks.data ?? []) as { id: string; amount: number; created_at: string }[]).map(toMove),
    );

    const records = (invoices.data ?? []).map(toInvoiceRecord);
    // A cancelled invoice frees its part of the top-up to be invoiced again (e.g. after fixing a
    // GSTIN). A top-up can carry two invoices — the recharge and the extra credit — so it stays
    // listed while a part is free and money is left (user, 2026-11-26).
    const liveByTopup = new Map<string, InvoiceRecord[]>();
    for (const r of records) {
      if (r.status === "cancelled" || !r.walletLedgerId) continue;
      liveByTopup.set(r.walletLedgerId, [...(liveByTopup.get(r.walletLedgerId) ?? []), r]);
    }
    const uninvoiced: UninvoicedTopup[] = (topups.data ?? []).flatMap((t) => {
      const back = takenBack.get(t.id) ?? 0;
      const live = liveByTopup.get(t.id) ?? [];
      const invoicedSoFar = round2(live.reduce((n, r) => n + r.taxable, 0));
      const used = new Set(live.map((r) => topupPartOf(r.lines)));
      const availableParts = (["recharge", "extra_credit"] as const).filter((p) => !used.has(p));
      const suggestedAmount = Math.max(0, round2(Number(t.amount) - back - invoicedSoFar));
      // Untouched top-ups always show (even fully taken back, with its explanation); a partly
      // invoiced one shows only while there is something left and a part to put it on.
      if (availableParts.length === 0 || (live.length > 0 && suggestedAmount <= 0.005)) return [];
      return [
        {
          ledgerId: t.id,
          amount: Number(t.amount),
          takenBack: back,
          suggestedAmount,
          invoicedSoFar,
          availableParts: [...availableParts],
          note: t.note,
          createdAt: t.created_at,
        },
      ];
    });

    const calling = await loadCallingCounts(data.clientId);

    const d = details.data;
    const billing: CompanyBillingDetails = {
      legalName: d?.legal_name ?? "",
      gstin: d?.gstin ?? null,
      address: d?.address ?? "",
      stateCode: d?.state_code ?? null,
      email: d?.email ?? null,
    };
    // Everything the company's admin filled in on Admin → Settings (company-details.ts).
    // Who to offer in "Send invoice": the company's admins (active ones first).
    const { data: adminRows } = await admin
      .from("agents")
      .select("email, is_active")
      .eq("client_id", data.clientId)
      .eq("role", "admin");
    const adminEmails = ((adminRows ?? []) as { email: string | null; is_active: boolean | null }[])
      .sort((x, y) => Number(y.is_active !== false) - Number(x.is_active !== false))
      .map((r) => r.email)
      .filter((e): e is string => !!e);
    const companyDetails: CompanyDetails = companyDetailsFromRow(
      d as Record<string, unknown> | null,
    );
    const detailsCheck: CompanyDetailsCheck = checkCompanyDetails(companyDetails);
    return {
      billing,
      details: companyDetails,
      detailsCheck,
      adminEmails,
      companyName: (clientRes.data as { company_name?: string } | null)?.company_name ?? "",
      invoices: await withBalances(records),
      uninvoicedTopups: uninvoiced,
      priceList,
      /** Active agents now — the default seat count on a monthly invoice. */
      activeAgents: agentsRes.count ?? 0,
      agentSeatLimit: (clientRes.data as { max_agents: number | null } | null)?.max_agents ?? null,
      /** What the company holds now — the starting quantities on a calling invoice. */
      callingCounts: calling.counts,
      /** Whether its managers may call: manager seats are then priced at the calling price. */
      managersCall: calling.managersCall,
    };
  });

/** A superadmin editing a company's details — the same fields, rules and row the company's own
 *  admin fills in on Admin → Settings (company-details.server.ts). */
export const saveCompanyBilling = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        clientId: idSchema,
        details: z.object({
          legalName: z.string().max(200),
          gstUnregistered: z.boolean(),
          gstin: z.string().max(20),
          pan: z.string().max(12),
          cin: z.string().max(25),
          address: z.string().max(500),
          city: z.string().max(80),
          pinCode: z.string().max(10),
          stateCode: z.string().max(2),
          email: z.string().max(200),
          phone: z.string().max(20),
          signatoryName: z.string().max(120),
          signatoryDesignation: z.string().max(120),
        }),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireSuperadmin(data.accessToken);
    const details = data.details as CompanyDetails;
    const check = checkCompanyDetails(details);
    const firstInvalid = Object.entries(check.invalid)[0];
    if (firstInvalid) throw new Error(`Check ${firstInvalid[0]}: ${firstInvalid[1]}`);
    const { error } = await db()
      .from("client_billing")
      .upsert({
        client_id: data.clientId,
        ...(companyDetailsToRow(details) as { legal_name: string; address: string }),
        updated_at: new Date().toISOString(),
        updated_by: caller.superadminId,
      });
    if (error) throw appError("SX-4106", "Could not save billing details.", error);
    void logSuperadminActivity({
      superadminId: caller.superadminId,
      action: "company_billing_set",
      clientId: data.clientId,
      summary: `Updated ${details.legalName || "a company"}'s invoice (recipient) details`,
    });
    return { ok: true as const, check };
  });

// ── Send an invoice ─────────────────────────────────────────────────────────

/**
 * Emails an issued invoice to the company: through Resend when it's set up (recorded as
 * emailed), otherwise returns a mailto: link that opens the superadmin's own mail app with the
 * email written (recorded as "mail_app" — we can't know they pressed send). The email links to
 * the invoice on the company's own SamvadX address; opening it there marks it Viewed.
 */
export const sendInvoiceEmail = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        invoiceId: idSchema,
        to: z.string().trim().email().max(254),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireSuperadmin(data.accessToken);
    const admin = db();
    const { data: row, error } = await admin
      .from("invoices")
      .select("*")
      .eq("id", data.invoiceId)
      .maybeSingle();
    if (error || !row) throw new Error("Invoice not found");
    const inv = toInvoiceRecord(row as Parameters<typeof toInvoiceRecord>[0]);
    if (inv.status === "cancelled") throw new Error("A cancelled invoice can't be sent");
    const { data: client } = await admin
      .from("clients")
      .select("company_name, subdomain")
      .eq("id", inv.clientId)
      .maybeSingle();
    const link = companyAppLink(client?.subdomain, "/admin/billing", { invoice: inv.id });
    const email = invoiceEmail(
      inv,
      inv.recipient.legalName || client?.company_name || "",
      link,
      inv.supplier.legalName,
    );

    let via: "resend" | "mail_app" = "mail_app";
    let mailto: string | null = null;
    if (emailConfigured()) {
      const sent = await sendEmails([{ to: data.to, ...email }]);
      if (!sent) throw new Error("The email service didn't accept it — try again in a minute");
      via = "resend";
    } else {
      mailto = mailtoLink(data.to, email);
    }
    await admin
      .from("invoices")
      .update({ emailed_at: new Date().toISOString(), emailed_to: data.to, emailed_via: via })
      .eq("id", inv.id);
    void logSuperadminActivity({
      superadminId: caller.superadminId,
      action: "invoice_sent",
      clientId: inv.clientId,
      summary: `${via === "resend" ? "Emailed" : "Opened an email for"} invoice ${inv.invoiceNumber} to ${data.to}`,
      detail: { invoiceId: inv.id, to: data.to, via },
    });
    return { via, mailto };
  });

// ── Issue an invoice ────────────────────────────────────────────────────────

/** A charged row as sent by the browser. A per-unit line's amount is recomputed from
 *  quantity × rate on the server, so the printed maths can't disagree with the total. */
/** The day a charge was taken ("YYYY-MM-DD", IST) — never in the future. */
const chargedOnSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), "Not a real date")
  .refine((d) => d <= todayIstKey(), "The charge date can't be in the future");

const daySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), "Not a real date");

const lineSchema = z
  .object({
    description: z.string().trim().min(1).max(200),
    amount: amountSchema,
    // Whole for seats and numbers; storage is GB with 2 decimals (calling invoices).
    quantity: z.number().min(0.01).max(100_000).multipleOf(0.01).optional(),
    rate: amountSchema.optional(),
    includes: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  })
  .transform((l): InvoiceLine => ({
    ...(l.quantity && l.rate
      ? {
          description: l.description,
          quantity: l.quantity,
          rate: round2(l.rate),
          amount: round2(l.quantity * l.rate),
        }
      : { description: l.description, amount: round2(l.amount) }),
    ...(l.includes?.length ? { includes: l.includes } : {}),
  }));

export const createInvoice = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .discriminatedUnion("kind", [
        z.object({
          accessToken: tokenSchema,
          clientId: idSchema,
          kind: z.literal("insights_topup"),
          walletLedgerId: idSchema,
          /** Which part of the recharge: the money the company paid for (default) or the extra
           *  credit SamvadX gave on top. One live invoice per part. */
          part: z.enum(["recharge", "extra_credit"]).optional(),
          /** The amount to invoice, before GST — edited by the superadmin, e.g. after taking
           *  part of the recharge back. Never more than the recharge. Defaults to the recharge. */
          amount: amountSchema.optional(),
          /** Recharge invoices only: free credit SamvadX added on top of what was paid, printed
           *  on the invoice as not charged (InvoiceLine.extraCredit). */
          extraCredit: z.number().min(0).max(10_000_000).optional(),
          /** When the wallet was recharged — prefilled from the top-up, editable. Defaults to the
           *  top-up's own date when left out. */
          chargedOn: chargedOnSchema.optional(),
          notes: noteSchema.optional(),
          preview: z.boolean().optional(),
        }),
        z.object({
          accessToken: tokenSchema,
          clientId: idSchema,
          kind: z.literal("setup"),
          // The charged rows — prefilled from the company's price list (before GST).
          lines: z.array(lineSchema).min(1).max(20),
          /** When the setup fee was charged — only the superadmin knows this, so it is typed in. */
          chargedOn: chargedOnSchema,
          notes: noteSchema.optional(),
          preview: z.boolean().optional(),
        }),
        z.object({
          accessToken: tokenSchema,
          clientId: idSchema,
          kind: z.literal("monthly"),
          /** "YYYY-MM" — one live monthly invoice per company per month. */
          periodMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
          lines: z.array(lineSchema).min(1).max(20),
          notes: noteSchema.optional(),
          preview: z.boolean().optional(),
        }),
        z.object({
          accessToken: tokenSchema,
          clientId: idSchema,
          kind: z.literal("calling"),
          /** "YYYY-MM" — one live calling invoice per company per month. */
          periodMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
          /** The dates the charges cover, printed on the invoice. Default: the whole month. */
          periodFrom: daySchema.optional(),
          periodTo: daySchema.optional(),
          lines: z.array(lineSchema).min(1).max(20),
          notes: noteSchema.optional(),
          preview: z.boolean().optional(),
        }),
      ])
      .parse(d),
  )
  .handler(async ({ data }): Promise<InvoiceRecord> => {
    const caller = await requireSuperadmin(data.accessToken);
    const admin = db();

    const supplier = await loadBillingProfile();
    // No GSTIN is allowed: the invoice is then a Bill of Supply with no GST (gstBreakdown).
    if (!supplier.legalName || !supplier.address || !supplier.stateCode) {
      throw new Error(
        "Fill in SamvadX's own billing details (legal name, address, state) on Superadmin → Invoices first",
      );
    }

    const { data: cb, error: cbErr } = await admin
      .from("client_billing")
      .select("*")
      .eq("client_id", data.clientId)
      .maybeSingle();
    if (cbErr) throw appError("SX-4107", "Could not load the company's billing details.", cbErr);
    if (!cb?.legal_name || !cb.address || !cb.state_code) {
      throw new Error("Fill in this company's billing details (legal name, address, state) first");
    }
    // City/PIN/PAN/phone are filled in by the company's admin on Admin → Settings
    // (company-details.ts); fullAddress joins them onto the address line printed on the invoice.
    const details = companyDetailsFromRow(cb as unknown as Record<string, unknown>);
    const recipient: InvoiceParty = {
      legalName: cb.legal_name,
      gstin: cb.gstin,
      pan: details.pan || null,
      address: fullAddress(details),
      stateCode: cb.state_code,
      email: cb.email,
      phone: details.phone || null,
    };

    let taxableAmount: number;
    let description: string;
    let lines: InvoiceLine[];
    let sac: string | null;
    let walletLedgerId: string | null = null;
    if (data.kind === "insights_topup") {
      const { data: led, error: ledErr } = await admin
        .from("profilex_wallet_ledger")
        .select("id, scope, client_id, amount, created_at")
        .eq("id", data.walletLedgerId)
        .maybeSingle();
      if (ledErr) throw appError("SX-4108", "Could not load that top-up.", ledErr);
      if (!led || led.scope !== "master_to_company" || led.client_id !== data.clientId) {
        throw new Error("That top-up isn't an Insights allocation to this company");
      }
      const recharged = Number(led.amount);
      const part: TopupPart = data.part ?? "recharge";
      taxableAmount = data.amount === undefined ? recharged : Math.round(data.amount * 100) / 100;
      if (!(taxableAmount > 0)) throw new Error("Enter an amount above ₹0 to invoice");
      // The invoices on one top-up together can't be worth more than what was recharged.
      const { data: others, error: othersErr } = await admin
        .from("invoices")
        .select("taxable_amount")
        .eq("wallet_ledger_id", led.id)
        .neq("status", "cancelled");
      if (othersErr)
        throw appError(
          "SX-4113",
          "Could not check the invoices already on that top-up.",
          othersErr,
        );
      const already = (others ?? []).reduce((n, r) => n + Number(r.taxable_amount), 0);
      const left = Math.round((recharged - already) * 100) / 100;
      if (taxableAmount > left + 0.005) {
        throw new Error(
          already > 0
            ? `Only ₹${left.toFixed(2)} of the ₹${recharged.toFixed(2)} recharged is left to invoice`
            : `The invoice can't be more than the ₹${recharged.toFixed(2)} recharged`,
        );
      }
      walletLedgerId = led.id;
      const chargedOn = data.chargedOn ?? istDayKey(led.created_at);
      if (part === "extra_credit") {
        description = `Insights wallet — extra credit given by SamvadX (credited ${formatIsoDate(chargedOn)})`;
        lines = [
          { description: "Insights wallet — extra credit", amount: taxableAmount, chargedOn, part },
        ];
      } else {
        const extraCredit = Math.round((data.extraCredit ?? 0) * 100) / 100;
        // The paid part and the free part together are what went into the wallet.
        if (extraCredit > 0 && taxableAmount + extraCredit > recharged + 0.005) {
          throw new Error(
            `The invoice (₹${taxableAmount.toFixed(2)}) and the extra credit (₹${extraCredit.toFixed(2)}) together can't be more than the ₹${recharged.toFixed(2)} recharged`,
          );
        }
        description = `Insights prepaid wallet top-up (recharged ${formatIsoDate(chargedOn)})`;
        lines = [
          {
            description: "Insights prepaid wallet top-up",
            amount: taxableAmount,
            chargedOn,
            ...(extraCredit > 0 ? { extraCredit } : {}),
          },
        ];
      }
      sac = supplier.sacInsights;
    } else if (data.kind === "monthly") {
      lines = data.lines;
      taxableAmount = sumLines(lines);
      description = `SamvadX monthly fee — ${monthLabel(data.periodMonth)}`;
      sac = supplier.sacMonthly ?? supplier.sacSetup;
    } else if (data.kind === "calling") {
      const whole = monthRange(data.periodMonth);
      const from = data.periodFrom ?? whole.from;
      const to = data.periodTo ?? whole.to;
      const bad = billingPeriodProblem(from, to);
      if (bad) throw new Error(bad);
      lines = data.lines.map((l) => ({ ...l, periodFrom: from, periodTo: to }));
      taxableAmount = sumLines(lines);
      description = `SamvadX calling services — ${formatIsoDate(from)} to ${formatIsoDate(to)}`;
      sac = supplier.sacMonthly ?? supplier.sacSetup;
    } else {
      lines = data.lines.map((l) => ({ ...l, chargedOn: data.chargedOn }));
      taxableAmount = sumLines(lines);
      description = `SamvadX platform setup (charged ${formatIsoDate(data.chargedOn)})`;
      sac = supplier.sacSetup;
    }

    const gst = gstBreakdown(taxableAmount, supplier.stateCode, cb.state_code, !!supplier.gstin);
    const issueDate = todayIstKey();
    // The company's own payment terms when its price list sets them, else SamvadX's default.
    const companyTerms = (await loadPriceList(data.clientId)).paymentTermsDays;
    const fy = financialYear(issueDate);
    const {
      invoicePrefix,
      sacInsights: _a,
      sacSetup: _b,
      sacMonthly: _c,
      paymentTermsDays,
      ...supplierParty
    } = supplier;

    // Preview: exactly the invoice that "Issue" would create — same builder, same numbers — but
    // nothing is saved and no invoice number is used up.
    if (data.preview) {
      const preview: InvoiceRecord = {
        id: "preview",
        clientId: data.clientId,
        invoiceNumber: `${invoicePrefix}/${fy}/PREVIEW`,
        kind: data.kind,
        issueDate,
        dueDate: addDaysIso(issueDate, companyTerms ?? paymentTermsDays),
        description,
        lines,
        sac,
        placeOfSupply: cb.state_code,
        taxable: gst.taxable,
        cgst: gst.cgst,
        sgst: gst.sgst,
        igst: gst.igst,
        total: gst.total,
        supplier: supplierParty,
        recipient,
        walletLedgerId,
        status: "unpaid",
        paidAt: null,
        periodMonth: data.kind === "monthly" || data.kind === "calling" ? data.periodMonth : null,
        notes: data.notes || null,
        disclaimer: invoiceDisclaimer(data.kind, supplier.legalName),
        createdAt: new Date().toISOString(),
        emailedAt: null,
        emailedTo: null,
        emailedVia: null,
        viewedAt: null,
      };
      return preview;
    }

    const { data: row, error } = await admin.rpc("issue_invoice", {
      p_client_id: data.clientId,
      p_prefix: invoicePrefix,
      p_fy: fy,
      p_kind: data.kind,
      p_issue_date: issueDate,
      p_due_date: addDaysIso(issueDate, companyTerms ?? paymentTermsDays),
      p_description: description,
      p_lines: lines,
      p_sac: sac,
      p_place_of_supply: cb.state_code,
      p_taxable: gst.taxable,
      p_cgst: gst.cgst,
      p_sgst: gst.sgst,
      p_igst: gst.igst,
      p_total: gst.total,
      p_supplier: supplierParty,
      p_recipient: recipient,
      p_wallet_ledger_id: walletLedgerId,
      p_notes: data.notes || null,
      p_disclaimer: invoiceDisclaimer(data.kind, supplier.legalName).join("\n"),
      p_superadmin_id: caller.superadminId,
      p_period_month: data.kind === "monthly" || data.kind === "calling" ? data.periodMonth : null,
    } as never);
    if (error) {
      if (/invoices_topup_once/.test(error.message)) {
        throw new Error("That part of the top-up has already been invoiced");
      }
      if (/invoices_calling_once/.test(error.message)) {
        throw new Error(
          "This company already has a calling invoice for that month — cancel it first to reissue",
        );
      }
      if (/invoices_kind_check|invoices_period_month_check/.test(error.message)) {
        throw new Error(
          "Calling invoices need migrations/20261212_calling_invoices.sql applied to the database first",
        );
      }
      if (/invoices_monthly_once/.test(error.message)) {
        throw new Error(
          "This company already has an invoice for that month — cancel it first to reissue",
        );
      }
      throw appError("SX-4109", "Could not create the invoice.", error);
    }
    const invoice = toInvoiceRecord(row as Parameters<typeof toInvoiceRecord>[0]);

    void logSuperadminActivity({
      superadminId: caller.superadminId,
      action: "invoice_issued",
      clientId: data.clientId,
      summary: `Issued ${INVOICE_KIND_LABEL[data.kind]} invoice ${invoice.invoiceNumber} to ${recipient.legalName} for ₹${gst.total.toLocaleString("en-IN")}`,
      detail: { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, total: gst.total },
    });
    return invoice;
  });

// ── Status ──────────────────────────────────────────────────────────────────

export const setInvoiceStatus = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        invoiceId: idSchema,
        // Paid/unpaid now follow recorded payments (billing-actions.server.ts recordPayment);
        // the only manual status change left is cancelling.
        status: z.literal("cancelled"),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireSuperadmin(data.accessToken);
    const admin = db();
    const { data: prior, error: pErr } = await admin
      .from("invoices")
      .select("client_id, invoice_number, status")
      .eq("id", data.invoiceId)
      .maybeSingle();
    if (pErr || !prior) throw new Error("Invoice not found");
    // A cancelled invoice stays cancelled: its number is spent, and its top-up may already be
    // on a replacement invoice. Issue a new one instead of reviving it.
    if (prior.status === "cancelled") throw new Error("A cancelled invoice can't be reopened");
    const { data: full, error: fErr } = await admin
      .from("invoices")
      .select("*")
      .eq("id", data.invoiceId)
      .single();
    if (fErr || !full) throw new Error("Invoice not found");
    const [{ balance }] = await withBalances([toInvoiceRecord(full)]);
    if (balance.paid > 0 || balance.credited > 0) {
      throw new Error(
        "This invoice has payments or credit notes against it — issue a credit note instead of cancelling",
      );
    }
    const { error } = await admin
      .from("invoices")
      .update({ status: data.status, paid_at: null })
      .eq("id", data.invoiceId);
    if (error) throw appError("SX-4110", "Could not update the invoice.", error);
    void logSuperadminActivity({
      superadminId: caller.superadminId,
      action: "invoice_status_set",
      clientId: prior.client_id,
      summary: `Marked invoice ${prior.invoice_number} ${data.status}`,
      detail: { from: prior.status, to: data.status },
    });
    return { ok: true as const };
  });

// ── All invoices (superadmin overview) ─────────────────────────────────────

export interface InvoiceListRow extends InvoiceWithBalance {
  companyName: string | null;
}

export const listAllInvoices = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<InvoiceListRow[]> => {
    await requireSuperadmin(data.accessToken);
    const admin = db();
    const [{ data: rows, error }, { data: clients }] = await Promise.all([
      admin
        .from("invoices")
        .select("*")
        .order("issue_date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(1000),
      admin.from("clients").select("id, company_name"),
    ]);
    if (error) throw appError("SX-4111", "Could not load invoices.", error);
    const nameById = new Map((clients ?? []).map((c) => [c.id, c.company_name]));
    return withBalances(
      (rows ?? []).map((r) => ({
        ...toInvoiceRecord(r),
        companyName: nameById.get(r.client_id) ?? null,
      })),
    );
  });
