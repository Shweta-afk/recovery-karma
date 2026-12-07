// Sales portal phase 3 (2026-11-29): clients, their invoices, invoice requests, product-update
// emails and unsubscribe.
//
// What a salesperson may see about a client: usage COUNTS (calls, contacts, talk time, active
// callers, seats, lookups), health, and invoices (number, date, kind, amount, paid or not).
// Never: wallet balances, Insights charges or our costs, payment details, credit notes, a
// company's collections. usageForSales() and the column lists below are where that is enforced.
// A salesperson's clients = companies linked to leads they own; a superadmin sees all.
//
// Tables: sales_invoice_requests, sales_campaigns, sales_campaign_recipients,
// sales_unsubscribes (20261129_sales_clients_and_updates.sql), server-only.

import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerFn } from "@tanstack/react-start";
import { z, tokenSchema, idSchema, shortText } from "./schemas";
import { getSupabaseAdmin } from "./supabase-admin.server";
import {
  actorIds,
  loadLead,
  logActivity,
  logSalesActivity,
  verifySalesCaller,
  type VerifiedSalesCaller,
} from "./sales.server";
import { canEditLead, canSeeLead, isSalesStage } from "./sales/sales-rules";
import {
  INVOICE_KIND_LABEL,
  buildAudience,
  campaignProblem,
  invoiceRequestProblem,
  invoiceState,
  updateEmailText,
  personalise,
  usageForSales,
  visibleClientIds,
  type InvoiceState,
  type Recipient,
  type UsageNumbers,
} from "./sales/client-rules";
import { makeFeedbackToken } from "./sales/demo-rules";
import { invoiceBalance } from "./invoice-math";
import { computePlatformUsage } from "./platform-usage.server";
import { todayIstKey } from "./date-filter";
import { enforceRateLimit } from "./rate-limit.server";
import { addressFor, PLATFORM_SUBDOMAIN } from "./company-address";
import type { CompanyHealth } from "./platform-usage";

const db = () => getSupabaseAdmin() as unknown as SupabaseClient;
const appUrl = (path: string) => `https://${addressFor(PLATFORM_SUBDOMAIN)}${path}`;

async function requireCaller(accessToken: string): Promise<VerifiedSalesCaller> {
  const c = await verifySalesCaller(accessToken);
  if (!c) throw new Error("Not allowed — sign in with a sales account.");
  return c;
}

async function requireSuperadminCaller(accessToken: string): Promise<VerifiedSalesCaller> {
  const c = await requireCaller(accessToken);
  if (c.rule.kind !== "superadmin") throw new Error("Only a superadmin can do this.");
  return c;
}

/** Client ids this caller may see, plus which of their leads point at each. */
async function clientScope(caller: VerifiedSalesCaller) {
  const { data, error } = await db()
    .from("sales_leads")
    .select("id, company_name, client_id, owner_id")
    .not("client_id", "is", null)
    .limit(5000);
  if (error) throw new Error(error.message);
  const links = (data ?? []) as {
    id: string;
    company_name: string;
    client_id: string | null;
    owner_id: string | null;
  }[];
  return { ids: visibleClientIds(caller.rule, links), links };
}

async function assertClientVisible(caller: VerifiedSalesCaller, clientId: string) {
  const { ids } = await clientScope(caller);
  if (ids !== "all" && !ids.has(clientId)) throw new Error("Client not found.");
}

function last30(): { from: string; to: string } {
  const to = todayIstKey();
  const d = new Date(`${to}T00:00:00+05:30`);
  d.setUTCDate(d.getUTCDate() - 29);
  const from = new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  return { from, to };
}

// ─── Clients ─────────────────────────────────────────────────────────────────

export interface SalesClientRow {
  clientId: string;
  companyName: string;
  status: string;
  subdomain: string | null;
  createdAt: string | null;
  health: CompanyHealth;
  current: UsageNumbers;
  previous: UsageNumbers;
  agentSeats: { used: number; max: number | null };
  managerSeats: { used: number; max: number | null };
  lastActivityAt: string | null;
  leads: { id: string; companyName: string; ownerId: string | null }[];
  unpaidInvoices: number;
  overdueInvoices: number;
}

export const listSalesClients = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    const { ids, links } = await clientScope(caller);
    if (ids !== "all" && ids.size === 0)
      return { clients: [] as SalesClientRow[], range: last30() };
    const range = last30();
    const report = await computePlatformUsage(range);
    const companies = report.companies.filter((c) => ids === "all" || ids.has(c.clientId));
    const states = await invoiceStatesFor(companies.map((c) => c.clientId));
    const clients: SalesClientRow[] = companies.map((c) => {
      const st = states.get(c.clientId) ?? [];
      return {
        clientId: c.clientId,
        companyName: c.companyName,
        status: c.status,
        subdomain: c.subdomain,
        createdAt: c.createdAt,
        health: c.health,
        current: usageForSales(c.current as unknown as UsageNumbers & Record<string, unknown>),
        previous: usageForSales(c.previous as unknown as UsageNumbers & Record<string, unknown>),
        agentSeats: c.agentSeats,
        managerSeats: c.managerSeats,
        lastActivityAt: c.lastActivityAt,
        leads: links
          .filter((l) => l.client_id === c.clientId)
          .map((l) => ({ id: l.id, companyName: l.company_name, ownerId: l.owner_id })),
        unpaidInvoices: st.filter((s) => s === "unpaid" || s === "part_paid" || s === "overdue")
          .length,
        overdueInvoices: st.filter((s) => s === "overdue").length,
      };
    });
    clients.sort((a, b) => a.companyName.localeCompare(b.companyName));
    return { clients, range };
  });

export interface SalesInvoiceRow {
  id: string;
  invoiceNumber: string;
  kind: string;
  kindLabel: string;
  issueDate: string;
  dueDate: string;
  periodMonth: string | null;
  total: number;
  state: InvoiceState;
}

async function invoiceRowsFor(
  clientIds: string[],
): Promise<(SalesInvoiceRow & { clientId: string })[]> {
  if (clientIds.length === 0) return [];
  const out: (SalesInvoiceRow & { clientId: string })[] = [];
  const today = todayIstKey();
  for (let i = 0; i < clientIds.length; i += 200) {
    const chunk = clientIds.slice(i, i + 200);
    const { data: inv, error } = await db()
      .from("invoices")
      .select(
        "id, client_id, invoice_number, kind, issue_date, due_date, period_month, total, status",
      )
      .in("client_id", chunk)
      .order("issue_date", { ascending: false });
    if (error) throw new Error(error.message);
    const invoices = (inv ?? []) as {
      id: string;
      client_id: string;
      invoice_number: string;
      kind: string;
      issue_date: string;
      due_date: string;
      period_month: string | null;
      total: number | string;
      status: string;
    }[];
    const invIds = invoices.map((x) => x.id);
    const pays = new Map<string, { amount: number }[]>();
    const credits = new Map<string, { total: number }[]>();
    for (let j = 0; j < invIds.length; j += 300) {
      const part = invIds.slice(j, j + 300);
      const [p, c] = await Promise.all([
        db().from("invoice_payments").select("invoice_id, amount").in("invoice_id", part),
        db().from("credit_notes").select("invoice_id, total").in("invoice_id", part),
      ]);
      if (p.error) throw new Error(p.error.message);
      if (c.error) throw new Error(c.error.message);
      for (const r of (p.data ?? []) as { invoice_id: string; amount: number | string }[]) {
        (pays.get(r.invoice_id) ?? pays.set(r.invoice_id, []).get(r.invoice_id)!).push({
          amount: Number(r.amount),
        });
      }
      for (const r of (c.data ?? []) as { invoice_id: string; total: number | string }[]) {
        (credits.get(r.invoice_id) ?? credits.set(r.invoice_id, []).get(r.invoice_id)!).push({
          total: Number(r.total),
        });
      }
    }
    for (const x of invoices) {
      const total = Number(x.total);
      const bal = invoiceBalance(
        { total, status: x.status as "unpaid" | "paid" | "cancelled" },
        pays.get(x.id) ?? [],
        credits.get(x.id) ?? [],
      );
      out.push({
        clientId: x.client_id,
        id: x.id,
        invoiceNumber: x.invoice_number,
        kind: x.kind,
        kindLabel: INVOICE_KIND_LABEL[x.kind] ?? x.kind,
        issueDate: x.issue_date,
        dueDate: x.due_date,
        periodMonth: x.period_month,
        total,
        state: invoiceState({ status: x.status, total, due_date: x.due_date }, bal, today),
      });
    }
  }
  return out;
}

async function invoiceStatesFor(clientIds: string[]): Promise<Map<string, InvoiceState[]>> {
  const rows = await invoiceRowsFor(clientIds);
  const m = new Map<string, InvoiceState[]>();
  for (const r of rows) (m.get(r.clientId) ?? m.set(r.clientId, []).get(r.clientId)!).push(r.state);
  return m;
}

export const getSalesClient = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, clientId: idSchema }).parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    await assertClientVisible(caller, data.clientId);
    const range = last30();
    const report = await computePlatformUsage({ ...range, clientId: data.clientId });
    const c = report.companies[0];
    if (!c) throw new Error("Client not found.");
    const [invoices, requests, leads] = await Promise.all([
      invoiceRowsFor([data.clientId]),
      db()
        .from("sales_invoice_requests")
        .select(
          "id, kind, amount, period_month, note, status, requested_by_name, decided_at, decision_note, invoice_id, created_at",
        )
        .eq("client_id", data.clientId)
        .order("created_at", { ascending: false }),
      db()
        .from("sales_leads")
        .select("id, company_name, owner_id, stage")
        .eq("client_id", data.clientId),
    ]);
    if (requests.error) throw new Error(requests.error.message);
    if (leads.error) throw new Error(leads.error.message);
    return {
      range,
      client: {
        clientId: c.clientId,
        companyName: c.companyName,
        status: c.status,
        subdomain: c.subdomain,
        createdAt: c.createdAt,
        health: c.health,
        current: usageForSales(c.current as unknown as UsageNumbers & Record<string, unknown>),
        previous: usageForSales(c.previous as unknown as UsageNumbers & Record<string, unknown>),
        agentSeats: c.agentSeats,
        managerSeats: c.managerSeats,
        lastActivityAt: c.lastActivityAt,
        lastSignInAt: c.lastSignInAt,
      },
      // Daily counts for a small chart; money fields dropped.
      daily: report.daily.map((d) => ({ day: d.day, calls: d.calls, lookups: d.lookups })),
      invoices: invoices.map(({ clientId: _c, ...r }) => r),
      requests: (requests.data ?? []) as SalesInvoiceRequestRow[],
      leads: (leads.data ?? []) as {
        id: string;
        company_name: string;
        owner_id: string | null;
        stage: string;
      }[],
      isSuperadmin: caller.rule.kind === "superadmin",
    };
  });

/** Every company's name, for linking a won lead to its company. Names only. */
export const listCompaniesForLinking = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }) => {
    await requireCaller(data.accessToken);
    const { data: rows, error } = await db()
      .from("clients")
      .select("id, company_name")
      .order("company_name");
    if (error) throw new Error(error.message);
    return { companies: (rows ?? []) as { id: string; company_name: string }[] };
  });

export const linkLeadToClient = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({ accessToken: tokenSchema, leadId: idSchema, clientId: idSchema.nullable() })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    const lead = await loadLead(data.leadId);
    if (!lead || !canSeeLead(caller.rule, lead)) throw new Error("Lead not found.");
    if (!canEditLead(caller.rule, lead)) throw new Error("Only the lead's owner can link it.");
    let name: string | null = null;
    if (data.clientId) {
      const { data: c, error } = await db()
        .from("clients")
        .select("company_name")
        .eq("id", data.clientId)
        .maybeSingle();
      if (error || !c) throw new Error("Company not found.");
      name = (c as { company_name: string }).company_name;
    }
    const { error } = await db()
      .from("sales_leads")
      .update({ client_id: data.clientId, updated_at: new Date().toISOString() })
      .eq("id", lead.id);
    if (error) throw new Error(error.message);
    const msg = name ? `Linked to company ${name}` : "Unlinked from its company";
    await logActivity(lead.id, "updated", msg, caller);
    await logSalesActivity({
      actorName: caller.name,
      ...actorIds(caller),
      action: "lead_client_link",
      leadId: lead.id,
      summary: `${lead.company_name}: ${msg}`,
    });
    return { ok: true as const };
  });

// ─── Invoice requests ────────────────────────────────────────────────────────

export interface SalesInvoiceRequestRow {
  id: string;
  kind: string;
  amount: number | null;
  period_month: string | null;
  note: string | null;
  status: string;
  requested_by_name: string | null;
  decided_at: string | null;
  decision_note: string | null;
  invoice_id: string | null;
  created_at: string;
  client_id?: string;
  company_name?: string;
  invoice_number?: string | null;
}

export const createInvoiceRequest = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        clientId: idSchema,
        kind: z.enum(["setup", "monthly", "insights_topup", "other"]),
        amount: z.number().min(0).max(1e10).nullable(),
        periodMonth: z.string().max(7).nullable(),
        note: z.string().max(2000).nullable(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    await assertClientVisible(caller, data.clientId);
    const problem = invoiceRequestProblem(data);
    if (problem) return { ok: false as const, error: problem };
    const { data: client } = await db()
      .from("clients")
      .select("company_name")
      .eq("id", data.clientId)
      .maybeSingle();
    const company = (client as { company_name?: string } | null)?.company_name ?? "a client";
    const { data: lead } = await db()
      .from("sales_leads")
      .select("id")
      .eq("client_id", data.clientId)
      .limit(1);
    const leadId = ((lead ?? [])[0] as { id: string } | undefined)?.id ?? null;
    const { data: row, error } = await db()
      .from("sales_invoice_requests")
      .insert({
        client_id: data.clientId,
        lead_id: leadId,
        kind: data.kind,
        amount: data.amount,
        period_month: data.kind === "monthly" ? data.periodMonth : null,
        note: data.note?.trim() || null,
        requested_by: caller.salesUserId,
        requested_by_name: caller.name,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);

    const what = `${INVOICE_KIND_LABEL[data.kind]}${data.kind === "monthly" && data.periodMonth ? ` for ${data.periodMonth}` : ""}${data.amount != null ? `, ₹${data.amount.toLocaleString("en-IN")}` : ""}`;
    // Tell every superadmin.
    const { data: admins } = await db().from("superadmins").select("email");
    const { sendEmails } = await import("./email.server");
    await sendEmails(
      ((admins ?? []) as { email: string }[]).map((a) => ({
        to: a.email,
        subject: `Invoice requested: ${company}`,
        text: `${caller.name} asked for an invoice for ${company}: ${what}.${data.note ? `\n\nNote: ${data.note}` : ""}\n\nIssue it on Superadmin → Invoices, then mark the request done: ${appUrl("/sales/invoice-requests")}`,
      })),
    );
    if (leadId) await logActivity(leadId, "updated", `Invoice requested: ${what}`, caller);
    await logSalesActivity({
      actorName: caller.name,
      ...actorIds(caller),
      action: "invoice_requested",
      leadId,
      summary: `${company}: invoice requested — ${what}`,
    });
    return { ok: true as const, id: (row as { id: string }).id };
  });

export const listInvoiceRequests = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        status: z.enum(["pending", "issued", "declined", "all"]).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    let q = db()
      .from("sales_invoice_requests")
      .select(
        "id, client_id, kind, amount, period_month, note, status, requested_by_name, decided_at, decision_note, invoice_id, created_at",
      )
      .order("created_at", { ascending: false })
      .limit(500);
    if (data.status && data.status !== "all") q = q.eq("status", data.status);
    if (caller.rule.kind === "sales") q = q.eq("requested_by", caller.salesUserId!);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);
    const reqs = (rows ?? []) as SalesInvoiceRequestRow[];
    const clientIds = [...new Set(reqs.map((r) => r.client_id!))];
    const invIds = reqs.map((r) => r.invoice_id).filter((x): x is string => !!x);
    const [clients, invoices] = await Promise.all([
      clientIds.length
        ? db().from("clients").select("id, company_name").in("id", clientIds)
        : Promise.resolve({ data: [], error: null }),
      invIds.length
        ? db().from("invoices").select("id, invoice_number").in("id", invIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    const nameBy = new Map(
      ((clients.data ?? []) as { id: string; company_name: string }[]).map((c) => [
        c.id,
        c.company_name,
      ]),
    );
    const numBy = new Map(
      ((invoices.data ?? []) as { id: string; invoice_number: string }[]).map((i) => [
        i.id,
        i.invoice_number,
      ]),
    );
    return {
      requests: reqs.map((r) => ({
        ...r,
        amount: r.amount == null ? null : Number(r.amount),
        company_name: nameBy.get(r.client_id!) ?? "—",
        invoice_number: r.invoice_id ? (numBy.get(r.invoice_id) ?? null) : null,
      })),
      isSuperadmin: caller.rule.kind === "superadmin",
    };
  });

/** A client's invoices not yet tied to a request — what a superadmin picks when marking issued. */
export const invoicesForRequest = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, requestId: idSchema }).parse(d),
  )
  .handler(async ({ data }) => {
    await requireSuperadminCaller(data.accessToken);
    const { data: req, error } = await db()
      .from("sales_invoice_requests")
      .select("client_id")
      .eq("id", data.requestId)
      .maybeSingle();
    if (error || !req) throw new Error("Request not found.");
    const rows = await invoiceRowsFor([(req as { client_id: string }).client_id]);
    return {
      invoices: rows.filter((r) => r.state !== "cancelled").map(({ clientId: _c, ...r }) => r),
    };
  });

export const decideInvoiceRequest = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        id: idSchema,
        decision: z.enum(["issued", "declined"]),
        invoiceId: idSchema.nullable().optional(),
        note: z.string().max(1000).nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireSuperadminCaller(data.accessToken);
    const { data: req, error } = await db()
      .from("sales_invoice_requests")
      .select("id, client_id, lead_id, status, kind, requested_by")
      .eq("id", data.id)
      .maybeSingle();
    if (error || !req) throw new Error("Request not found.");
    const r = req as {
      id: string;
      client_id: string;
      lead_id: string | null;
      status: string;
      kind: string;
      requested_by: string | null;
    };
    if (r.status !== "pending") throw new Error("This request was already handled.");
    let invoiceNumber: string | null = null;
    if (data.decision === "issued") {
      if (!data.invoiceId) throw new Error("Pick the invoice you issued.");
      const { data: inv } = await db()
        .from("invoices")
        .select("client_id, invoice_number")
        .eq("id", data.invoiceId)
        .maybeSingle();
      const i = inv as { client_id: string; invoice_number: string } | null;
      if (!i || i.client_id !== r.client_id)
        throw new Error("That invoice belongs to another company.");
      invoiceNumber = i.invoice_number;
    } else if (!data.note?.trim()) {
      throw new Error("Say why it was declined.");
    }
    const { error: upErr } = await db()
      .from("sales_invoice_requests")
      .update({
        status: data.decision,
        invoice_id: data.decision === "issued" ? data.invoiceId : null,
        decided_by: caller.superadminId,
        decided_at: new Date().toISOString(),
        decision_note: data.note?.trim() || null,
      })
      .eq("id", r.id)
      .eq("status", "pending");
    if (upErr) throw new Error(upErr.message);

    const { data: client } = await db()
      .from("clients")
      .select("company_name")
      .eq("id", r.client_id)
      .maybeSingle();
    const company = (client as { company_name?: string } | null)?.company_name ?? "the client";
    const msg =
      data.decision === "issued"
        ? `Invoice ${invoiceNumber} issued for ${company} (${INVOICE_KIND_LABEL[r.kind]})`
        : `Invoice request for ${company} declined: ${data.note?.trim()}`;
    if (r.requested_by) {
      const { data: who } = await db()
        .from("sales_users")
        .select("email, is_active")
        .eq("id", r.requested_by)
        .maybeSingle();
      const w = who as { email: string; is_active: boolean } | null;
      if (w?.is_active) {
        const { sendEmails } = await import("./email.server");
        await sendEmails([
          {
            to: w.email,
            subject: msg,
            text: `${msg}.\n\n${appUrl(`/sales/clients/${r.client_id}`)}`,
          },
        ]);
      }
    }
    if (r.lead_id) await logActivity(r.lead_id, "updated", msg, caller);
    await logSalesActivity({
      actorName: caller.name,
      ...actorIds(caller),
      action: data.decision === "issued" ? "invoice_request_issued" : "invoice_request_declined",
      leadId: r.lead_id,
      summary: msg,
    });
    return { ok: true as const };
  });

// ─── Product-update emails ───────────────────────────────────────────────────

const audienceSchema = z.union([
  z.object({
    kind: z.literal("clients"),
    /** Empty = every client the caller can see. */
    clientIds: z.array(idSchema).max(500),
  }),
  z.object({
    kind: z.literal("leads"),
    stages: z.array(z.string().refine(isSalesStage)).min(1).max(8),
  }),
]);
type Audience = z.infer<typeof audienceSchema>;

async function audienceCandidates(
  caller: VerifiedSalesCaller,
  audience: Audience,
): Promise<(Recipient & { clientId: string | null; leadId: string | null })[]> {
  if (audience.kind === "clients") {
    const { ids } = await clientScope(caller);
    let wanted = audience.clientIds;
    if (ids !== "all") wanted = wanted.length ? wanted.filter((id) => ids.has(id)) : [...ids];
    else if (wanted.length === 0) {
      const { data: all } = await db().from("clients").select("id").eq("status", "approved");
      wanted = ((all ?? []) as { id: string }[]).map((c) => c.id);
    }
    if (wanted.length === 0) return [];
    const out: (Recipient & { clientId: string | null; leadId: string | null })[] = [];
    for (let i = 0; i < wanted.length; i += 200) {
      const part = wanted.slice(i, i + 200);
      const [admins, clients] = await Promise.all([
        db()
          .from("agents")
          .select("name, email, client_id")
          .eq("role", "admin")
          .eq("is_active", true)
          .in("client_id", part),
        db().from("clients").select("id, company_name").in("id", part),
      ]);
      if (admins.error) throw new Error(admins.error.message);
      const nameBy = new Map(
        ((clients.data ?? []) as { id: string; company_name: string }[]).map((c) => [
          c.id,
          c.company_name,
        ]),
      );
      for (const a of (admins.data ?? []) as {
        name: string | null;
        email: string | null;
        client_id: string;
      }[]) {
        if (!a.email) continue;
        out.push({
          email: a.email,
          name: a.name,
          company: nameBy.get(a.client_id) ?? null,
          clientId: a.client_id,
          leadId: null,
        });
      }
    }
    return out;
  }
  let q = db()
    .from("sales_leads")
    .select("id, company_name, contact_name, email, owner_id")
    .in("stage", audience.stages)
    .limit(5000);
  if (caller.rule.kind === "sales") q = q.or(`owner_id.is.null,owner_id.eq.${caller.salesUserId}`);
  const { data: leads, error } = await q;
  if (error) throw new Error(error.message);
  const ls = (leads ?? []) as {
    id: string;
    company_name: string;
    contact_name: string | null;
    email: string | null;
  }[];
  const out: (Recipient & { clientId: string | null; leadId: string | null })[] = [];
  for (const l of ls) {
    if (l.email)
      out.push({
        email: l.email,
        name: l.contact_name,
        company: l.company_name,
        clientId: null,
        leadId: l.id,
      });
  }
  const ids = ls.map((l) => l.id);
  for (let i = 0; i < ids.length; i += 300) {
    const { data: contacts } = await db()
      .from("sales_contacts")
      .select("lead_id, name, email")
      .in("lead_id", ids.slice(i, i + 300));
    const byLead = new Map(ls.map((l) => [l.id, l.company_name]));
    for (const c of (contacts ?? []) as { lead_id: string; name: string; email: string | null }[]) {
      if (c.email)
        out.push({
          email: c.email,
          name: c.name,
          company: byLead.get(c.lead_id) ?? null,
          clientId: null,
          leadId: c.lead_id,
        });
    }
  }
  return out;
}

async function unsubscribedSet(): Promise<Set<string>> {
  const { data } = await db().from("sales_unsubscribes").select("email").limit(50000);
  return new Set(((data ?? []) as { email: string }[]).map((r) => r.email.toLowerCase()));
}

export const previewCampaign = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, audience: audienceSchema }).parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    const built = buildAudience(
      await audienceCandidates(caller, data.audience),
      await unsubscribedSet(),
    );
    return {
      count: built.recipients.length,
      skippedUnsubscribed: built.skippedUnsubscribed,
      sample: built.recipients
        .slice(0, 8)
        .map((r) => ({ email: r.email, name: r.name, company: r.company })),
    };
  });

export const sendCampaign = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        audience: audienceSchema,
        subject: shortText(200),
        body: z.string().trim().min(1).max(20000),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    enforceRateLimit(
      `sales-campaign:${caller.salesUserId ?? caller.superadminId}`,
      5,
      60 * 60 * 1000,
    );
    const problem = campaignProblem(data.subject, data.body);
    if (problem) return { ok: false as const, error: problem };
    const { emailConfigured } = await import("./email.server");
    if (!emailConfigured())
      return {
        ok: false as const,
        error: "Email is not set up yet (RESEND_API_KEY / EMAIL_FROM).",
      };

    const candidates = await audienceCandidates(caller, data.audience);
    const built = buildAudience(candidates, await unsubscribedSet());
    if (built.recipients.length === 0) return { ok: false as const, error: "Nobody to send to." };
    if (built.recipients.length > 5000)
      return { ok: false as const, error: "That's more than 5,000 people — narrow it down." };

    const { data: camp, error } = await db()
      .from("sales_campaigns")
      .insert({
        subject: data.subject,
        body: data.body,
        audience: data.audience,
        recipients: built.recipients.length,
        skipped_unsubscribed: built.skippedUnsubscribed,
        created_by_sales: caller.salesUserId,
        created_by_superadmin: caller.superadminId,
        created_by_name: caller.name,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    const campaignId = (camp as { id: string }).id;
    const meta = new Map(candidates.map((c) => [c.email.trim().toLowerCase(), c]));
    const rows = built.recipients.map((r) => ({
      campaign_id: campaignId,
      email: r.email,
      name: r.name,
      client_id: meta.get(r.email)?.clientId ?? null,
      lead_id: meta.get(r.email)?.leadId ?? null,
      unsubscribe_token: makeFeedbackToken(),
    }));
    for (let i = 0; i < rows.length; i += 500) {
      const { error: rErr } = await db()
        .from("sales_campaign_recipients")
        .insert(rows.slice(i, i + 500));
      if (rErr) throw new Error(rErr.message);
    }
    await logSalesActivity({
      actorName: caller.name,
      ...actorIds(caller),
      action: "campaign_sent",
      summary: `Update "${data.subject}" to ${rows.length} people`,
    });
    // Sending runs on after the reply: big lists take a while, and the page polls the counts.
    void deliverCampaign(campaignId, data.subject, data.body, rows);
    return {
      ok: true as const,
      id: campaignId,
      recipients: rows.length,
      skippedUnsubscribed: built.skippedUnsubscribed,
    };
  });

async function deliverCampaign(
  campaignId: string,
  subject: string,
  body: string,
  rows: {
    email: string;
    name: string | null;
    unsubscribe_token: string;
    client_id: string | null;
    lead_id: string | null;
  }[],
) {
  const { sendEmails, salesSendOptions } = await import("./email.server");
  const opts = salesSendOptions(true);
  let sent = 0;
  try {
    const companies = new Map<string, string>();
    const clientIds = [...new Set(rows.map((r) => r.client_id).filter((x): x is string => !!x))];
    if (clientIds.length) {
      const { data } = await db().from("clients").select("id, company_name").in("id", clientIds);
      for (const c of (data ?? []) as { id: string; company_name: string }[])
        companies.set(c.id, c.company_name);
    }
    const leadIds = [...new Set(rows.map((r) => r.lead_id).filter((x): x is string => !!x))];
    for (let i = 0; i < leadIds.length; i += 300) {
      const { data } = await db()
        .from("sales_leads")
        .select("id, company_name")
        .in("id", leadIds.slice(i, i + 300));
      for (const l of (data ?? []) as { id: string; company_name: string }[])
        companies.set(l.id, l.company_name);
    }
    for (let i = 0; i < rows.length; i += 50) {
      const chunk = rows.slice(i, i + 50);
      const emails = chunk.map((r) => {
        const rec: Recipient = {
          email: r.email,
          name: r.name,
          company:
            (r.client_id && companies.get(r.client_id)) ||
            (r.lead_id && companies.get(r.lead_id)) ||
            null,
        };
        const url = appUrl(`/unsubscribe/${r.unsubscribe_token}`);
        return {
          to: r.email,
          subject: personalise(subject, rec),
          text: updateEmailText(body, rec, url),
          headers: { "List-Unsubscribe": `<${url}>` },
        };
      });
      const n = (await sendEmails(emails, opts)) ?? 0;
      if (n > 0) {
        sent += n;
        await db()
          .from("sales_campaign_recipients")
          .update({ sent_at: new Date().toISOString() })
          .eq("campaign_id", campaignId)
          .in(
            "email",
            chunk.map((c) => c.email),
          );
      } else {
        await db()
          .from("sales_campaign_recipients")
          .update({ error: "not accepted by the email provider" })
          .eq("campaign_id", campaignId)
          .in(
            "email",
            chunk.map((c) => c.email),
          );
      }
      await db().from("sales_campaigns").update({ sent_count: sent }).eq("id", campaignId);
      // Stay under the provider's per-second limit.
      await new Promise((r) => setTimeout(r, 1200));
    }
    await db()
      .from("sales_campaigns")
      .update({
        status: sent > 0 ? "sent" : "failed",
        sent_count: sent,
        finished_at: new Date().toISOString(),
      })
      .eq("id", campaignId);
  } catch (e) {
    console.error("[sales] campaign delivery failed:", e);
    await db()
      .from("sales_campaigns")
      .update({ status: "failed", sent_count: sent, finished_at: new Date().toISOString() })
      .eq("id", campaignId);
  }
}

export interface SalesCampaignRow {
  id: string;
  subject: string;
  status: string;
  recipients: number;
  sent_count: number;
  skipped_unsubscribed: number;
  created_by_name: string | null;
  created_at: string;
  finished_at: string | null;
  audience: Audience;
  unsubscribed_after: number;
}

export const listCampaigns = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    let q = db()
      .from("sales_campaigns")
      .select(
        "id, subject, status, recipients, sent_count, skipped_unsubscribed, created_by_name, created_at, finished_at, audience",
      )
      .order("created_at", { ascending: false })
      .limit(100);
    if (caller.rule.kind === "sales") q = q.eq("created_by_sales", caller.salesUserId!);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);
    const camps = (rows ?? []) as Omit<SalesCampaignRow, "unsubscribed_after">[];
    const unsub = new Map<string, number>();
    if (camps.length) {
      const { data: u } = await db()
        .from("sales_unsubscribes")
        .select("campaign_id")
        .in(
          "campaign_id",
          camps.map((c) => c.id),
        );
      for (const r of (u ?? []) as { campaign_id: string }[])
        unsub.set(r.campaign_id, (unsub.get(r.campaign_id) ?? 0) + 1);
    }
    return {
      campaigns: camps.map((c) => ({
        ...c,
        unsubscribed_after: unsub.get(c.id) ?? 0,
      })) as SalesCampaignRow[],
    };
  });

// ─── Public: unsubscribe (no sign-in) ────────────────────────────────────────

const unsubToken = z.string().regex(/^[0-9a-f]{32}$/);

function maskEmail(e: string): string {
  const [user, domain] = e.split("@");
  if (!domain) return "your address";
  return `${user.slice(0, 2)}${"•".repeat(Math.max(1, user.length - 2))}@${domain}`;
}

export const getUnsubscribe = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ token: unsubToken }).parse(d))
  .handler(async ({ data }) => {
    enforceRateLimit(`unsub-read:${data.token}`, 30, 10 * 60 * 1000);
    const { data: row } = await db()
      .from("sales_campaign_recipients")
      .select("email")
      .eq("unsubscribe_token", data.token)
      .maybeSingle();
    const email = (row as { email?: string } | null)?.email;
    if (!email) return { state: "missing" as const };
    const { data: un } = await db()
      .from("sales_unsubscribes")
      .select("email")
      .eq("email", email)
      .maybeSingle();
    return { state: un ? ("done" as const) : ("open" as const), masked: maskEmail(email) };
  });

export const confirmUnsubscribe = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ token: unsubToken }).parse(d))
  .handler(async ({ data }) => {
    enforceRateLimit(`unsub-write:${data.token}`, 10, 10 * 60 * 1000);
    const { data: row } = await db()
      .from("sales_campaign_recipients")
      .select("email, campaign_id")
      .eq("unsubscribe_token", data.token)
      .maybeSingle();
    const r = row as { email: string; campaign_id: string } | null;
    if (!r) return { ok: false as const };
    await db()
      .from("sales_unsubscribes")
      .upsert(
        { email: r.email.toLowerCase(), campaign_id: r.campaign_id },
        { onConflict: "email", ignoreDuplicates: true },
      );
    return { ok: true as const };
  });
