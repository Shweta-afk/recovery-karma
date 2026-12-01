// Superadmin → company → Controls, and the company admin's Questions page (user, 2026-12-01).
// Rules in company-controls.ts; tables in migrations/20261201_company_controls.sql (all
// server-only). Every superadmin action verifies the superadmin and is written to the activity log.
import { randomBytes } from "node:crypto";
import { createServerFn } from "@tanstack/react-start";
import { z, tokenSchema, idSchema, shortText } from "./schemas";
import {
  forgetCaller,
  getSupabaseAdmin,
  verifyCaller,
  verifySuperadminCaller,
} from "./supabase-admin.server";
import { logSuperadminActivity } from "./superadmin-actions.server";
import { emailConfigured, sendOneEmail } from "./email.server";
import { addressFor, PLATFORM_SUBDOMAIN } from "./company-address";
import { forgetPauses } from "./service-pause.server";
import {
  CLOSE_WAIT_DAYS,
  MAX_WAIT_DAYS,
  MIN_WAIT_DAYS,
  companyState,
  eraseDate,
  statusAfterMessage,
  type CompanyService,
  type CompanyState,
  type QuestionStatus,
} from "./company-controls";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

const BAN_FOREVER = "876000h";
const bodySchema = z.string().trim().min(1).max(5000);
const reasonSchema = z.string().trim().max(500).optional();
const serviceSchema = z.enum(["calling", "insights", "uploads", "downloads"]);

const istToday = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

async function superadmin(accessToken: string) {
  const s = await verifySuperadminCaller(accessToken);
  if (!s) throw new Error("Not authenticated");
  return s;
}

export interface ClientRow {
  id: string;
  company_name: string;
  subdomain: string | null;
  blocked_at: string | null;
  blocked_reason: string | null;
  closed_at: string | null;
  closed_reason: string | null;
  erase_after: string | null;
  erased_at: string | null;
}
export const CLIENT_COLS =
  "id, company_name, subdomain, blocked_at, blocked_reason, closed_at, closed_reason, erase_after, erased_at";

export async function loadClient(clientId: string): Promise<ClientRow> {
  const { data, error } = await db()
    .from("clients")
    .select(CLIENT_COLS)
    .eq("id", clientId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Company not found");
  return data as ClientRow;
}

// ---------------------------------------------------------------- logins

/** Auth logins that also belong to a superadmin or a salesperson are never banned: blocking a
 *  company must not lock SamvadX's own people out of their portals. */
async function protectedAuthIds(): Promise<Set<string>> {
  const [s, sales] = await Promise.all([
    db().from("superadmins").select("auth_user_id"),
    db().from("sales_users").select("auth_user_id"),
  ]);
  return new Set(
    [...(s.data ?? []), ...(sales.error ? [] : (sales.data ?? []))]
      .map((r: { auth_user_id: string | null }) => r.auth_user_id)
      .filter(Boolean) as string[],
  );
}

export async function companyLogins(clientId: string, activeOnly: boolean) {
  let q = db().from("agents").select("id, auth_user_id, is_active").eq("client_id", clientId);
  if (activeOnly) q = q.eq("is_active", true);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const keep = await protectedAuthIds();
  return ((data ?? []) as { id: string; auth_user_id: string | null }[]).filter(
    (a) => a.auth_user_id && !keep.has(a.auth_user_id),
  ) as { id: string; auth_user_id: string }[];
}

/** Ban every login and sign out open tabs (a new session nonce evicts them over Realtime). */
async function lockLogins(clientId: string): Promise<number> {
  const users = await companyLogins(clientId, false);
  for (const u of users) {
    const { error } = await getSupabaseAdmin().auth.admin.updateUserById(u.auth_user_id, {
      ban_duration: BAN_FOREVER,
    });
    if (error) console.warn(`[company-controls] could not ban ${u.id}:`, error.message);
    forgetCaller(u.auth_user_id);
  }
  for (const u of users)
    await db()
      .from("agents")
      .update({ session_nonce: randomBytes(16).toString("hex") })
      .eq("id", u.id);
  return users.length;
}

/** Lift the ban for users who are still active (a user deactivated on their own stays banned). */
async function unlockLogins(clientId: string): Promise<number> {
  const users = await companyLogins(clientId, true);
  for (const u of users) {
    const { error } = await getSupabaseAdmin().auth.admin.updateUserById(u.auth_user_id, {
      ban_duration: "none",
    });
    if (error) console.warn(`[company-controls] could not unban ${u.id}:`, error.message);
    forgetCaller(u.auth_user_id);
  }
  return users.length;
}

// ---------------------------------------------------------------- read

export interface QuestionMessage {
  id: string;
  authorKind: "samvadx" | "company";
  authorName: string | null;
  body: string;
  createdAt: string;
}
export interface CompanyQuestion {
  id: string;
  subject: string;
  status: QuestionStatus;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  messages: QuestionMessage[];
}

async function loadQuestions(clientId: string): Promise<CompanyQuestion[]> {
  const { data: qs, error } = await db()
    .from("company_questions")
    .select("id, subject, status, created_by, created_at, updated_at")
    .eq("client_id", clientId)
    .order("updated_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(error.message);
  const ids = (qs ?? []).map((q: { id: string }) => q.id);
  const msgs = ids.length
    ? ((
        await db()
          .from("company_question_messages")
          .select("id, question_id, author_kind, author_name, body, created_at")
          .in("question_id", ids)
          .order("created_at")
      ).data ?? [])
    : [];
  return (qs ?? []).map((q: Record<string, string>) => ({
    id: q.id,
    subject: q.subject,
    status: q.status as QuestionStatus,
    createdBy: q.created_by,
    createdAt: q.created_at,
    updatedAt: q.updated_at,
    messages: (msgs as Record<string, string>[])
      .filter((m) => m.question_id === q.id)
      .map((m) => ({
        id: m.id,
        authorKind: m.author_kind as "samvadx" | "company",
        authorName: m.author_name,
        body: m.body,
        createdAt: m.created_at,
      })),
  }));
}

export interface CompanyControls {
  companyName: string;
  state: CompanyState;
  blockedAt: string | null;
  blockedReason: string | null;
  closedAt: string | null;
  closedReason: string | null;
  eraseAfter: string | null;
  erasedAt: string | null;
  pauses: {
    service: CompanyService;
    reason: string | null;
    pausedAt: string;
    pausedBy: string | null;
  }[];
  questions: CompanyQuestion[];
  activeAdmins: number;
}

export const getCompanyControls = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, clientId: idSchema }).parse(d),
  )
  .handler(async ({ data }): Promise<CompanyControls> => {
    await superadmin(data.accessToken);
    const c = await loadClient(data.clientId);
    const [pauses, questions, admins] = await Promise.all([
      db()
        .from("client_service_pauses")
        .select("service, reason, paused_at, paused_by")
        .eq("client_id", c.id),
      loadQuestions(c.id),
      db()
        .from("agents")
        .select("id", { count: "exact", head: true })
        .eq("client_id", c.id)
        .eq("role", "admin")
        .eq("is_active", true),
    ]);
    return {
      companyName: c.company_name,
      state: companyState(c),
      blockedAt: c.blocked_at,
      blockedReason: c.blocked_reason,
      closedAt: c.closed_at,
      closedReason: c.closed_reason,
      eraseAfter: c.erase_after,
      erasedAt: c.erased_at,
      pauses: ((pauses.data ?? []) as Record<string, string>[]).map((p) => ({
        service: p.service as CompanyService,
        reason: p.reason,
        pausedAt: p.paused_at,
        pausedBy: p.paused_by,
      })),
      questions,
      activeAdmins: admins.count ?? 0,
    };
  });

// ---------------------------------------------------------------- block / close

export const setCompanyBlocked = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        clientId: idSchema,
        blocked: z.boolean(),
        reason: reasonSchema,
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const s = await superadmin(data.accessToken);
    const c = await loadClient(data.clientId);
    if (c.erased_at) throw new Error("This company's data has been erased.");
    if (c.closed_at) throw new Error("This company is closed — restore it instead.");
    if (data.blocked) {
      if (!data.reason?.trim())
        throw new Error("Give a reason — the company's users are shown it.");
      const { error } = await db()
        .from("clients")
        .update({ blocked_at: new Date().toISOString(), blocked_reason: data.reason.trim() })
        .eq("id", c.id);
      if (error) throw new Error(error.message);
      const n = await lockLogins(c.id);
      await logSuperadminActivity({
        superadminId: s.superadminId,
        action: "company_blocked",
        clientId: c.id,
        summary: `Blocked ${c.company_name} (${n} logins): ${data.reason.trim()}`,
      });
      return { ok: true as const, users: n };
    }
    const { error } = await db()
      .from("clients")
      .update({ blocked_at: null, blocked_reason: null })
      .eq("id", c.id);
    if (error) throw new Error(error.message);
    const n = await unlockLogins(c.id);
    await logSuperadminActivity({
      superadminId: s.superadminId,
      action: "company_unblocked",
      clientId: c.id,
      summary: `Unblocked ${c.company_name} (${n} logins restored)`,
    });
    return { ok: true as const, users: n };
  });

export const closeCompany = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        clientId: idSchema,
        reason: shortText(500),
        waitDays: z.number().int().min(MIN_WAIT_DAYS).max(MAX_WAIT_DAYS).default(CLOSE_WAIT_DAYS),
        /** The company's name typed again, so a close is never one stray click. */
        confirmName: shortText(200),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const s = await superadmin(data.accessToken);
    const c = await loadClient(data.clientId);
    if (c.erased_at) throw new Error("This company's data has already been erased.");
    if (c.closed_at) throw new Error("This company is already closed.");
    if (data.confirmName.trim().toLowerCase() !== c.company_name.trim().toLowerCase())
      throw new Error("The name typed doesn't match the company's name.");
    const eraseAfter = eraseDate(istToday(), data.waitDays);
    const { error } = await db()
      .from("clients")
      .update({
        closed_at: new Date().toISOString(),
        closed_reason: data.reason,
        erase_after: eraseAfter,
      })
      .eq("id", c.id);
    if (error) throw new Error(error.message);
    const n = await lockLogins(c.id);
    await logSuperadminActivity({
      superadminId: s.superadminId,
      action: "company_closed",
      clientId: c.id,
      summary: `Closed ${c.company_name} (${n} logins); data erased on ${eraseAfter} unless restored. Reason: ${data.reason}`,
    });
    return { ok: true as const, eraseAfter };
  });

export const restoreCompany = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, clientId: idSchema }).parse(d),
  )
  .handler(async ({ data }) => {
    const s = await superadmin(data.accessToken);
    const c = await loadClient(data.clientId);
    if (c.erased_at) throw new Error("This company's data has been erased — it can't be restored.");
    if (!c.closed_at) throw new Error("This company isn't closed.");
    const { error } = await db()
      .from("clients")
      .update({ closed_at: null, closed_reason: null, erase_after: null })
      .eq("id", c.id);
    if (error) throw new Error(error.message);
    // Still blocked → logins stay banned until it is unblocked too.
    const n = c.blocked_at ? 0 : await unlockLogins(c.id);
    await logSuperadminActivity({
      superadminId: s.superadminId,
      action: "company_restored",
      clientId: c.id,
      summary: `Restored ${c.company_name}${c.blocked_at ? " (still blocked)" : ` (${n} logins restored)`}`,
    });
    return { ok: true as const };
  });

// ---------------------------------------------------------------- services

export const setServicePaused = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        clientId: idSchema,
        service: serviceSchema,
        paused: z.boolean(),
        reason: reasonSchema,
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const s = await superadmin(data.accessToken);
    const c = await loadClient(data.clientId);
    const q = data.paused
      ? db()
          .from("client_service_pauses")
          .upsert({
            client_id: c.id,
            service: data.service,
            reason: data.reason?.trim() || null,
            paused_at: new Date().toISOString(),
            paused_by: s.name,
          })
      : db()
          .from("client_service_pauses")
          .delete()
          .eq("client_id", c.id)
          .eq("service", data.service);
    const { error } = await q;
    if (error) throw new Error(error.message);
    forgetPauses(c.id);
    await logSuperadminActivity({
      superadminId: s.superadminId,
      action: data.paused ? "service_paused" : "service_resumed",
      clientId: c.id,
      summary: `${data.paused ? "Paused" : "Resumed"} ${data.service} for ${c.company_name}${
        data.paused && data.reason?.trim() ? `: ${data.reason.trim()}` : ""
      }`,
    });
    return { ok: true as const };
  });

// ---------------------------------------------------------------- questions

async function companyAdmins(clientId: string) {
  const { data } = await db()
    .from("agents")
    .select("id, name, email")
    .eq("client_id", clientId)
    .eq("role", "admin")
    .eq("is_active", true);
  return (data ?? []) as { id: string; name: string; email: string }[];
}

async function tellCompanyAdmins(c: ClientRow, subject: string, body: string) {
  const admins = await companyAdmins(c.id);
  if (!admins.length) return;
  await db()
    .from("notifications")
    .insert(
      admins.map((a) => ({
        client_id: c.id,
        to_agent_id: a.id,
        from_name: "SamvadX",
        message: `Question from SamvadX: "${subject}". Open Admin → Questions to answer.`,
      })),
    );
  if (!emailConfigured()) return;
  const link = `https://${addressFor(c.subdomain || PLATFORM_SUBDOMAIN)}/admin/questions`;
  for (const a of admins)
    await sendOneEmail({
      to: a.email,
      subject: `SamvadX: ${subject}`,
      text: `Hello ${a.name},\n\nSamvadX has a question for ${c.company_name}:\n\n${body}\n\nPlease answer it in SamvadX: ${link}\n\n— SamvadX`,
    });
}

async function tellSuperadmins(c: ClientRow, subject: string, body: string, by: string) {
  if (!emailConfigured()) return;
  const { data } = await db().from("superadmins").select("email");
  for (const s of (data ?? []) as { email: string }[])
    await sendOneEmail({
      to: s.email,
      subject: `${c.company_name} answered: ${subject}`,
      text: `${by} (${c.company_name}) replied:\n\n${body}\n\nSee Superadmin → Companies → ${c.company_name} → Controls.`,
    });
}

export const raiseCompanyQuestion = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        clientId: idSchema,
        subject: shortText(200),
        body: bodySchema,
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const s = await superadmin(data.accessToken);
    const c = await loadClient(data.clientId);
    if (c.erased_at) throw new Error("This company's data has been erased.");
    const { data: q, error } = await db()
      .from("company_questions")
      .insert({ client_id: c.id, subject: data.subject, created_by: s.name })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    const m = await db().from("company_question_messages").insert({
      question_id: q.id,
      author_kind: "samvadx",
      author_name: s.name,
      body: data.body,
    });
    if (m.error) throw new Error(m.error.message);
    await tellCompanyAdmins(c, data.subject, data.body);
    await logSuperadminActivity({
      superadminId: s.superadminId,
      action: "company_question_raised",
      clientId: c.id,
      summary: `Asked ${c.company_name}: ${data.subject}`,
    });
    return { ok: true as const, id: q.id as string, emailed: emailConfigured() };
  });

async function loadQuestion(id: string) {
  const { data, error } = await db()
    .from("company_questions")
    .select("id, client_id, subject, status")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Question not found");
  return data as { id: string; client_id: string; subject: string; status: QuestionStatus };
}

async function addMessage(
  q: { id: string; status: QuestionStatus },
  from: "samvadx" | "company",
  author: { name: string; agentId?: string | null },
  body: string,
) {
  const next = statusAfterMessage(q.status, from);
  if (!next) throw new Error("This question is closed.");
  const m = await db()
    .from("company_question_messages")
    .insert({
      question_id: q.id,
      author_kind: from,
      author_name: author.name,
      author_agent_id: author.agentId ?? null,
      body,
    });
  if (m.error) throw new Error(m.error.message);
  await db()
    .from("company_questions")
    .update({ status: next, updated_at: new Date().toISOString() })
    .eq("id", q.id);
}

export const replyAsSamvadx = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, questionId: idSchema, body: bodySchema }).parse(d),
  )
  .handler(async ({ data }) => {
    const s = await superadmin(data.accessToken);
    const q = await loadQuestion(data.questionId);
    await addMessage(q, "samvadx", { name: s.name }, data.body);
    const c = await loadClient(q.client_id);
    await tellCompanyAdmins(c, q.subject, data.body);
    return { ok: true as const };
  });

export const setQuestionStatus = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        questionId: idSchema,
        status: z.enum(["open", "closed"]),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const s = await superadmin(data.accessToken);
    const q = await loadQuestion(data.questionId);
    const { error } = await db()
      .from("company_questions")
      .update({ status: data.status, updated_at: new Date().toISOString() })
      .eq("id", q.id);
    if (error) throw new Error(error.message);
    await logSuperadminActivity({
      superadminId: s.superadminId,
      action: data.status === "closed" ? "company_question_closed" : "company_question_reopened",
      clientId: q.client_id,
      summary: `${data.status === "closed" ? "Closed" : "Reopened"} question: ${q.subject}`,
    });
    return { ok: true as const };
  });

async function companyAdmin(accessToken: string) {
  const c = await verifyCaller(accessToken);
  if (!c) throw new Error("Not authenticated");
  if (c.role !== "admin") throw new Error("Only admins can see SamvadX's questions");
  return c;
}

export const getMyCompanyQuestions = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<CompanyQuestion[]> => {
    const c = await companyAdmin(data.accessToken);
    // The company's own view: who at SamvadX asked is shown, internal fields are not kept anyway.
    return loadQuestions(c.clientId);
  });

export const replyToSamvadx = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, questionId: idSchema, body: bodySchema }).parse(d),
  )
  .handler(async ({ data }) => {
    const c = await companyAdmin(data.accessToken);
    const q = await loadQuestion(data.questionId);
    if (q.client_id !== c.clientId) throw new Error("Question not found");
    const { data: me } = await db().from("agents").select("name").eq("id", c.agentId).maybeSingle();
    const name = (me?.name as string | undefined) ?? "Admin";
    await addMessage(q, "company", { name, agentId: c.agentId }, data.body);
    await tellSuperadmins(await loadClient(c.clientId), q.subject, data.body, name);
    return { ok: true as const };
  });
