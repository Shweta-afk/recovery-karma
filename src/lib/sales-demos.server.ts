// Sales demos + demo feedback (2026-11-28, phase 2). A demo belongs to one lead; whoever may
// see/edit the lead may see/edit its demos (canSeeLead / canEditLead). Marking a demo done
// creates one feedback row per attendee with a random token and emails each a link to the
// public form at /demo-feedback/<token>. That form uses the two public server functions at the
// bottom of this file, which look the row up by token only and are rate-limited.
//
// Tables: sales_demos, sales_demo_feedback (20261128_sales_demos.sql), server-only.

import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerFn } from "@tanstack/react-start";
import { z, tokenSchema, idSchema } from "./schemas";
import { getSupabaseAdmin } from "./supabase-admin.server";
import {
  actorIds,
  loadLead,
  logActivity,
  logSalesActivity,
  salesPeople,
  verifySalesCaller,
  type VerifiedSalesCaller,
} from "./sales.server";
import { canEditLead, canSeeLead, furthestAfter } from "./sales/sales-rules";
import {
  FEEDBACK_TTL_DAYS,
  cleanAttendees,
  cleanFeedback,
  demoStatusLabel,
  makeFeedbackToken,
  type Attendee,
} from "./sales/demo-rules";
import { enforceRateLimit } from "./rate-limit.server";
import { addressFor, PLATFORM_SUBDOMAIN } from "./company-address";

const db = () => getSupabaseAdmin() as unknown as SupabaseClient;

export interface SalesDemoRow {
  id: string;
  lead_id: string;
  scheduled_at: string;
  duration_minutes: number;
  meeting_link: string | null;
  location: string | null;
  presenter_id: string | null;
  attendees: Attendee[];
  status: string;
  interest_level: string | null;
  objections: string | null;
  next_step: string | null;
  notes: string | null;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
  done_at: string | null;
}

export interface DemoListRow extends SalesDemoRow {
  company_name: string;
  owner_id: string | null;
  feedback_asked: number;
  feedback_received: number;
}

export interface DemoFeedbackRow {
  id: string;
  attendee_name: string | null;
  attendee_email: string;
  sent_at: string | null;
  submitted_at: string | null;
  token_expires_at: string;
  overall_rating: number | null;
  clarity_rating: number | null;
  buy_likelihood: number | null;
  features_of_interest: string[] | null;
  concerns: string | null;
  next_step: string | null;
  comment: string | null;
}

const DEMO_COLUMNS =
  "id, lead_id, scheduled_at, duration_minutes, meeting_link, location, presenter_id, attendees, status, interest_level, objections, next_step, notes, created_by_name, created_at, updated_at, done_at";

const FEEDBACK_COLUMNS =
  "id, attendee_name, attendee_email, sent_at, submitted_at, token_expires_at, overall_rating, clarity_rating, buy_likelihood, features_of_interest, concerns, next_step, comment";

async function requireCaller(accessToken: string): Promise<VerifiedSalesCaller> {
  const c = await verifySalesCaller(accessToken);
  if (!c) throw new Error("Not allowed — sign in with a sales account.");
  return c;
}

async function loadDemo(id: string): Promise<SalesDemoRow | null> {
  const { data, error } = await db()
    .from("sales_demos")
    .select(DEMO_COLUMNS)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as SalesDemoRow | null) ?? null;
}

/** The demo, its lead, and whether the caller may change it. Throws if they may not see it. */
async function demoForCaller(accessToken: string, demoId: string) {
  const caller = await requireCaller(accessToken);
  const demo = await loadDemo(demoId);
  if (!demo) throw new Error("Demo not found.");
  const lead = await loadLead(demo.lead_id);
  if (!lead || !canSeeLead(caller.rule, lead)) throw new Error("Demo not found.");
  return { caller, demo, lead, canEdit: canEditLead(caller.rule, lead) };
}

const isoInstant = z
  .string()
  .max(40)
  .refine((v) => !Number.isNaN(Date.parse(v)), "Pick a valid date and time.");
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));
const attendeesSchema = z
  .array(z.object({ name: z.string().max(200), email: z.string().max(300) }))
  .max(30);

function fmtIst(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

// ─── Lists ───────────────────────────────────────────────────────────────────

/** Every demo the caller may see (their leads + the unassigned pool; superadmin: all), newest
 *  scheduled first, with the lead's name and how much feedback has come back. */
export const listDemos = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    let leadsQ = db().from("sales_leads").select("id, company_name, owner_id").limit(5000);
    if (caller.rule.kind === "sales") {
      leadsQ = leadsQ.or(`owner_id.is.null,owner_id.eq.${caller.salesUserId}`);
    }
    const { data: leads, error: lErr } = await leadsQ;
    if (lErr) throw new Error(lErr.message);
    const leadById = new Map(
      ((leads ?? []) as { id: string; company_name: string; owner_id: string | null }[]).map(
        (l) => [l.id, l] as const,
      ),
    );
    const ids = [...leadById.keys()];
    const demos: SalesDemoRow[] = [];
    for (let i = 0; i < ids.length; i += 300) {
      const { data: rows, error } = await db()
        .from("sales_demos")
        .select(DEMO_COLUMNS)
        .in("lead_id", ids.slice(i, i + 300))
        .order("scheduled_at", { ascending: false })
        .limit(2000);
      if (error) throw new Error(error.message);
      demos.push(...((rows ?? []) as SalesDemoRow[]));
    }
    const counts = new Map<string, { asked: number; received: number }>();
    const demoIds = demos.map((d) => d.id);
    for (let i = 0; i < demoIds.length; i += 300) {
      const { data: fb, error } = await db()
        .from("sales_demo_feedback")
        .select("demo_id, submitted_at")
        .in("demo_id", demoIds.slice(i, i + 300));
      if (error) throw new Error(error.message);
      for (const r of (fb ?? []) as { demo_id: string; submitted_at: string | null }[]) {
        const c = counts.get(r.demo_id) ?? { asked: 0, received: 0 };
        c.asked += 1;
        if (r.submitted_at) c.received += 1;
        counts.set(r.demo_id, c);
      }
    }
    const rows: DemoListRow[] = demos
      .map((d) => {
        const lead = leadById.get(d.lead_id)!;
        const c = counts.get(d.id) ?? { asked: 0, received: 0 };
        return {
          ...d,
          company_name: lead.company_name,
          owner_id: lead.owner_id,
          feedback_asked: c.asked,
          feedback_received: c.received,
        };
      })
      .sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at));
    return { demos: rows, people: await salesPeople() };
  });

/** One lead's demos with each demo's feedback rows — for the lead detail page. */
export const listLeadDemos = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema, leadId: idSchema }).parse(d))
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    const lead = await loadLead(data.leadId);
    if (!lead || !canSeeLead(caller.rule, lead)) throw new Error("Lead not found.");
    const { data: rows, error } = await db()
      .from("sales_demos")
      .select(DEMO_COLUMNS)
      .eq("lead_id", lead.id)
      .order("scheduled_at", { ascending: false });
    if (error) throw new Error(error.message);
    const demos = (rows ?? []) as SalesDemoRow[];
    const feedback: Record<string, DemoFeedbackRow[]> = {};
    if (demos.length) {
      const { data: fb, error: fErr } = await db()
        .from("sales_demo_feedback")
        .select(`demo_id, ${FEEDBACK_COLUMNS}`)
        .in(
          "demo_id",
          demos.map((d) => d.id),
        )
        .order("created_at");
      if (fErr) throw new Error(fErr.message);
      for (const r of (fb ?? []) as (DemoFeedbackRow & { demo_id: string })[]) {
        const { demo_id, ...rest } = r;
        (feedback[demo_id] ??= []).push(rest);
      }
    }
    return { demos, feedback, canEdit: canEditLead(caller.rule, lead) };
  });

// ─── Schedule / change ───────────────────────────────────────────────────────

export const createDemo = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        leadId: idSchema,
        scheduledAt: isoInstant,
        durationMinutes: z.number().int().min(10).max(240).optional(),
        meetingLink: optText(500),
        location: optText(300),
        presenterId: idSchema.nullable().optional(),
        attendees: attendeesSchema.optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const caller = await requireCaller(data.accessToken);
    const lead = await loadLead(data.leadId);
    if (!lead || !canSeeLead(caller.rule, lead)) throw new Error("Lead not found.");
    if (!canEditLead(caller.rule, lead))
      throw new Error("Take this lead first — only its owner can book a demo.");
    if (data.meetingLink && !/^https?:\/\//i.test(data.meetingLink)) {
      throw new Error("The meeting link must start with https://");
    }
    const attendees = cleanAttendees(data.attendees ?? []);
    const presenter = data.presenterId ?? caller.salesUserId ?? null;
    const { data: row, error } = await db()
      .from("sales_demos")
      .insert({
        lead_id: lead.id,
        scheduled_at: new Date(data.scheduledAt).toISOString(),
        duration_minutes: data.durationMinutes ?? 30,
        meeting_link: data.meetingLink,
        location: data.location,
        presenter_id: presenter,
        attendees,
        created_by_name: caller.name,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    const when = fmtIst(data.scheduledAt);
    await logActivity(lead.id, "meeting", `Demo booked for ${when}`, caller);
    // Booking a demo moves an early lead forward on its own.
    if (["new", "contacted"].includes(lead.stage)) {
      await db()
        .from("sales_leads")
        .update({
          stage: "demo_booked",
          furthest_stage: furthestAfter(lead.furthest_stage, "demo_booked"),
          stage_changed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", lead.id);
      await logActivity(lead.id, "stage", "→ Demo booked (demo scheduled)", caller);
    } else {
      await db()
        .from("sales_leads")
        .update({ updated_at: new Date().toISOString() })
        .eq("id", lead.id);
    }
    await logSalesActivity({
      actorName: caller.name,
      ...actorIds(caller),
      action: "demo_booked",
      leadId: lead.id,
      summary: `${lead.company_name}: demo booked for ${when}`,
    });
    return { ok: true as const, id: (row as { id: string }).id };
  });

export const updateDemo = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        id: idSchema,
        patch: z.object({
          scheduledAt: isoInstant.optional(),
          durationMinutes: z.number().int().min(10).max(240).optional(),
          meetingLink: optText(500),
          location: optText(300),
          presenterId: idSchema.nullable().optional(),
          attendees: attendeesSchema.optional(),
          notes: optText(4000),
        }),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const { caller, demo, lead, canEdit } = await demoForCaller(data.accessToken, data.id);
    if (!canEdit) throw new Error("Only the lead's owner can change this demo.");
    const p = data.patch;
    if (p.meetingLink && !/^https?:\/\//i.test(p.meetingLink)) {
      throw new Error("The meeting link must start with https://");
    }
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (p.scheduledAt !== undefined) patch.scheduled_at = new Date(p.scheduledAt).toISOString();
    if (p.durationMinutes !== undefined) patch.duration_minutes = p.durationMinutes;
    if ("meetingLink" in p) patch.meeting_link = p.meetingLink;
    if ("location" in p) patch.location = p.location;
    if ("presenterId" in p) patch.presenter_id = p.presenterId ?? null;
    if (p.attendees !== undefined) patch.attendees = cleanAttendees(p.attendees);
    if ("notes" in p) patch.notes = p.notes;
    const { error } = await db().from("sales_demos").update(patch).eq("id", demo.id);
    if (error) throw new Error(error.message);
    if (p.scheduledAt && p.scheduledAt !== demo.scheduled_at) {
      await logActivity(lead.id, "meeting", `Demo moved to ${fmtIst(p.scheduledAt)}`, caller);
    }
    return { ok: true as const };
  });

export const setDemoStatus = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        id: idSchema,
        status: z.enum(["scheduled", "no_show", "cancelled"]),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const { caller, demo, lead, canEdit } = await demoForCaller(data.accessToken, data.id);
    if (!canEdit) throw new Error("Only the lead's owner can change this demo.");
    if (demo.status === "done") throw new Error("This demo is already done.");
    const { error } = await db()
      .from("sales_demos")
      .update({ status: data.status, updated_at: new Date().toISOString() })
      .eq("id", demo.id);
    if (error) throw new Error(error.message);
    await logActivity(
      lead.id,
      "meeting",
      `Demo of ${fmtIst(demo.scheduled_at)}: ${demoStatusLabel(data.status)}`,
      caller,
    );
    await logSalesActivity({
      actorName: caller.name,
      ...actorIds(caller),
      action: `demo_${data.status}`,
      leadId: lead.id,
      summary: `${lead.company_name}: demo ${demoStatusLabel(data.status).toLowerCase()}`,
    });
    return { ok: true as const };
  });

// ─── Done + feedback request ─────────────────────────────────────────────────

/** The presenter's write-up, then (optionally) a feedback link emailed to each chosen attendee.
 *  Sending is best-effort: a row whose email did not go out keeps sent_at NULL and can be sent
 *  again from the lead page. */
export const markDemoDone = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        id: idSchema,
        interestLevel: z.enum(["hot", "warm", "cold", "none"]).nullable().optional(),
        objections: optText(2000),
        nextStep: z
          .enum(["trial", "proposal", "another_demo", "not_now", "signed"])
          .nullable()
          .optional(),
        notes: optText(4000),
        /** Emails of the attendees to ask for feedback; empty = ask nobody. */
        askFeedbackFrom: z.array(z.string().max(300)).max(30).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const { caller, demo, lead, canEdit } = await demoForCaller(data.accessToken, data.id);
    if (!canEdit) throw new Error("Only the lead's owner can close this demo.");
    if (demo.status === "cancelled") throw new Error("This demo was cancelled.");
    const now = new Date().toISOString();
    const { error } = await db()
      .from("sales_demos")
      .update({
        status: "done",
        done_at: demo.done_at ?? now,
        interest_level: data.interestLevel ?? null,
        objections: data.objections ?? null,
        next_step: data.nextStep ?? null,
        notes: data.notes ?? demo.notes,
        updated_at: now,
      })
      .eq("id", demo.id);
    if (error) throw new Error(error.message);

    const outcome = [
      data.interestLevel ? `interest: ${data.interestLevel}` : null,
      data.nextStep ? `next: ${data.nextStep.replace("_", " ")}` : null,
    ]
      .filter(Boolean)
      .join(", ");
    await logActivity(
      lead.id,
      "meeting",
      `Demo done${outcome ? ` (${outcome})` : ""}${data.objections ? `\nObjections: ${data.objections}` : ""}`,
      caller,
    );
    if (["new", "contacted", "demo_booked"].includes(lead.stage)) {
      await db()
        .from("sales_leads")
        .update({
          stage: "demo_done",
          furthest_stage: furthestAfter(lead.furthest_stage, "demo_done"),
          stage_changed_at: now,
          updated_at: now,
        })
        .eq("id", lead.id);
      await logActivity(lead.id, "stage", "→ Demo done", caller);
    }

    const sent = await requestFeedback(
      demo,
      lead.company_name,
      caller.name,
      data.askFeedbackFrom ?? [],
    );
    await logSalesActivity({
      actorName: caller.name,
      ...actorIds(caller),
      action: "demo_done",
      leadId: lead.id,
      summary: `${lead.company_name}: demo done${sent.asked ? `, feedback asked from ${sent.asked}` : ""}`,
    });
    return { ok: true as const, ...sent };
  });

/** Send (or re-send) the feedback link to one attendee who hasn't answered yet. */
export const resendFeedback = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, demoId: idSchema, feedbackId: idSchema }).parse(d),
  )
  .handler(async ({ data }) => {
    const { caller, demo, lead, canEdit } = await demoForCaller(data.accessToken, data.demoId);
    if (!canEdit) throw new Error("Only the lead's owner can send this.");
    const { data: row, error } = await db()
      .from("sales_demo_feedback")
      .select("id, attendee_name, attendee_email, token, submitted_at")
      .eq("id", data.feedbackId)
      .eq("demo_id", demo.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const fb = row as {
      id: string;
      attendee_name: string | null;
      attendee_email: string;
      token: string;
      submitted_at: string | null;
    } | null;
    if (!fb) throw new Error("Not found.");
    if (fb.submitted_at) throw new Error("They have already answered.");
    // A fresh expiry so a reminder link works for another full window.
    const expires = new Date(Date.now() + FEEDBACK_TTL_DAYS * 86400_000).toISOString();
    await db().from("sales_demo_feedback").update({ token_expires_at: expires }).eq("id", fb.id);
    const ok = await sendFeedbackEmail(fb, lead.company_name, demo.scheduled_at, caller.name);
    if (ok) {
      await db()
        .from("sales_demo_feedback")
        .update({ sent_at: new Date().toISOString() })
        .eq("id", fb.id);
      await logActivity(
        lead.id,
        "email",
        `Feedback reminder sent to ${fb.attendee_email}`,
        caller,
      );
    }
    return { ok };
  });

async function requestFeedback(
  demo: SalesDemoRow,
  company: string,
  presenterName: string,
  emails: string[],
): Promise<{ asked: number; sent: number }> {
  const wanted = new Set(emails.map((e) => e.trim().toLowerCase()));
  const chosen = (demo.attendees ?? []).filter((a) => wanted.has(a.email.toLowerCase()));
  if (chosen.length === 0) return { asked: 0, sent: 0 };

  // Attendees asked before (a second "done" click) are not asked twice.
  const { data: existing } = await db()
    .from("sales_demo_feedback")
    .select("attendee_email")
    .eq("demo_id", demo.id);
  const already = new Set(
    ((existing ?? []) as { attendee_email: string }[]).map((r) => r.attendee_email.toLowerCase()),
  );
  const fresh = chosen.filter((a) => !already.has(a.email.toLowerCase()));
  if (fresh.length === 0) return { asked: 0, sent: 0 };

  const expires = new Date(Date.now() + FEEDBACK_TTL_DAYS * 86400_000).toISOString();
  const { data: inserted, error } = await db()
    .from("sales_demo_feedback")
    .insert(
      fresh.map((a) => ({
        demo_id: demo.id,
        attendee_name: a.name || null,
        attendee_email: a.email,
        token: makeFeedbackToken(),
        token_expires_at: expires,
      })),
    )
    .select("id, attendee_name, attendee_email, token");
  if (error) throw new Error(error.message);

  let sent = 0;
  for (const fb of (inserted ?? []) as {
    id: string;
    attendee_name: string | null;
    attendee_email: string;
    token: string;
  }[]) {
    const ok = await sendFeedbackEmail(fb, company, demo.scheduled_at, presenterName);
    if (ok) {
      sent += 1;
      await db()
        .from("sales_demo_feedback")
        .update({ sent_at: new Date().toISOString() })
        .eq("id", fb.id);
    }
  }
  return { asked: fresh.length, sent };
}

async function sendFeedbackEmail(
  fb: { attendee_name: string | null; attendee_email: string; token: string },
  company: string,
  scheduledAt: string,
  presenterName: string,
): Promise<boolean> {
  const { sendEmails, emailConfigured, salesSendOptions } = await import("./email.server");
  if (!emailConfigured()) return false;
  const link = `https://${addressFor(PLATFORM_SUBDOMAIN)}/demo-feedback/${fb.token}`;
  const hello = fb.attendee_name ? `Hello ${fb.attendee_name},` : "Hello,";
  const text = [
    hello,
    "",
    `Thank you for joining the SamvadX demo for ${company} on ${fmtIst(scheduledAt)}.`,
    "Could you spare two minutes to tell us how it went? It helps us a lot.",
    "",
    link,
    "",
    `The link works for ${FEEDBACK_TTL_DAYS} days and needs no sign-in.`,
    "",
    `— ${presenterName}, SamvadX Sales`,
    "sales@samvadx.com",
  ].join("\n");
  const sent = await sendEmails(
    [{ to: fb.attendee_email, subject: `How was the SamvadX demo? (2 minutes)`, text }],
    salesSendOptions(),
  );
  return (sent ?? 0) > 0;
}

// ─── Public: the feedback form (no sign-in) ──────────────────────────────────

const feedbackToken = z.string().regex(/^[0-9a-f]{32}$/);

async function loadByToken(token: string) {
  const { data, error } = await db()
    .from("sales_demo_feedback")
    .select("id, demo_id, attendee_name, token_expires_at, submitted_at")
    .eq("token", token)
    .maybeSingle();
  if (error) throw new Error("Something went wrong. Please try again later.");
  return data as {
    id: string;
    demo_id: string;
    attendee_name: string | null;
    token_expires_at: string;
    submitted_at: string | null;
  } | null;
}

/** What the public form shows: the company, the demo date, whether it's still open. Says
 *  nothing else — not the lead's details, not who else attended. */
export const getFeedbackForm = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ token: feedbackToken }).parse(d))
  .handler(async ({ data }) => {
    enforceRateLimit(`demo-feedback-read:${data.token}`, 30, 10 * 60 * 1000);
    const fb = await loadByToken(data.token);
    if (!fb) return { state: "missing" as const };
    const { data: demo } = await db()
      .from("sales_demos")
      .select("lead_id, scheduled_at")
      .eq("id", fb.demo_id)
      .maybeSingle();
    const d = demo as { lead_id: string; scheduled_at: string } | null;
    let company = "";
    if (d) {
      const { data: lead } = await db()
        .from("sales_leads")
        .select("company_name")
        .eq("id", d.lead_id)
        .maybeSingle();
      company = (lead as { company_name?: string } | null)?.company_name ?? "";
    }
    const base = {
      company,
      demoDate: d?.scheduled_at ?? null,
      attendeeName: fb.attendee_name,
    };
    if (fb.submitted_at) return { state: "done" as const, ...base };
    if (Date.parse(fb.token_expires_at) < Date.now()) return { state: "expired" as const, ...base };
    return { state: "open" as const, ...base };
  });

export const submitFeedback = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        token: feedbackToken,
        overallRating: z.number().int().nullable().optional(),
        clarityRating: z.number().int().nullable().optional(),
        buyLikelihood: z.number().int().nullable().optional(),
        features: z.array(z.string().max(100)).max(20).optional(),
        concerns: z.string().max(4000).nullable().optional(),
        nextStep: z.string().max(40).nullable().optional(),
        comment: z.string().max(4000).nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    enforceRateLimit(`demo-feedback-write:${data.token}`, 5, 10 * 60 * 1000);
    const fb = await loadByToken(data.token);
    if (!fb) return { ok: false as const, error: "This link isn't valid." };
    if (fb.submitted_at)
      return { ok: false as const, error: "Thanks — we already have your answers." };
    if (Date.parse(fb.token_expires_at) < Date.now()) {
      return { ok: false as const, error: "This link has expired." };
    }
    const clean = cleanFeedback({
      overall_rating: data.overallRating ?? null,
      clarity_rating: data.clarityRating ?? null,
      buy_likelihood: data.buyLikelihood ?? null,
      features_of_interest: data.features ?? [],
      concerns: data.concerns ?? null,
      next_step: data.nextStep ?? null,
      comment: data.comment ?? null,
    });
    if (clean.overall_rating == null) {
      return { ok: false as const, error: "Please give an overall rating." };
    }
    // Only an unanswered row is written: a double submit can't overwrite the first answer.
    const { data: updated, error } = await db()
      .from("sales_demo_feedback")
      .update({ ...clean, submitted_at: new Date().toISOString() })
      .eq("id", fb.id)
      .is("submitted_at", null)
      .select("id");
    if (error) return { ok: false as const, error: "Something went wrong. Please try again." };
    if (!updated || updated.length === 0) {
      return { ok: false as const, error: "Thanks — we already have your answers." };
    }

    // Put it on the lead's timeline, and tell the owner when it's a poor or "not now" answer.
    const { data: demo } = await db()
      .from("sales_demos")
      .select("lead_id")
      .eq("id", fb.demo_id)
      .maybeSingle();
    const leadId = (demo as { lead_id?: string } | null)?.lead_id;
    if (leadId) {
      const who = fb.attendee_name || "An attendee";
      const parts = [
        `overall ${clean.overall_rating}/5`,
        clean.buy_likelihood != null ? `likely to buy ${clean.buy_likelihood}/10` : null,
        clean.next_step ? `wants: ${clean.next_step.replace("_", " ")}` : null,
      ].filter(Boolean);
      await logActivity(
        leadId,
        "note",
        `Demo feedback from ${who}: ${parts.join(", ")}${clean.concerns ? `\nConcerns: ${clean.concerns}` : ""}${clean.comment ? `\nComment: ${clean.comment}` : ""}`,
        "Demo feedback form",
      );
      await db()
        .from("sales_leads")
        .update({ updated_at: new Date().toISOString() })
        .eq("id", leadId);
      if (clean.overall_rating <= 2 || clean.next_step === "not_now") {
        await alertOwner(leadId, who, clean.overall_rating, clean.next_step);
      }
    }
    return { ok: true as const };
  });

async function alertOwner(leadId: string, who: string, rating: number, next: string | null) {
  const { data: lead } = await db()
    .from("sales_leads")
    .select("company_name, owner_id")
    .eq("id", leadId)
    .maybeSingle();
  const l = lead as { company_name: string; owner_id: string | null } | null;
  if (!l?.owner_id) return;
  const { data: owner } = await db()
    .from("sales_users")
    .select("email, is_active")
    .eq("id", l.owner_id)
    .maybeSingle();
  const o = owner as { email: string; is_active: boolean } | null;
  if (!o?.is_active) return;
  const { sendEmails } = await import("./email.server");
  await sendEmails([
    {
      to: o.email,
      subject: `Demo feedback needs a look: ${l.company_name}`,
      text: `${who} rated the SamvadX demo ${rating}/5${next === "not_now" ? " and said 'not now'" : ""}.\n\nOpen the lead: https://${addressFor(PLATFORM_SUBDOMAIN)}/sales/leads/${leadId}`,
    },
  ]);
}
