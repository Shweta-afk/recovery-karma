// Admin → AI Calls (pilot, 2026-12-17): the pilot company's admin keeps the list of our own team's
// phones, sees how many lines and numbers are free, and reads and marks each AI call. Every other
// company is answered "off" and never sees the page in the menu.
import { createServerFn } from "@tanstack/react-start";
import { idSchema, tokenSchema, z } from "./schemas";
import { getSupabaseAdmin, verifyCaller, type VerifiedCaller } from "./supabase-admin.server";
import { enforceRateLimit } from "./rate-limit.server";
import { todayIstKey } from "./date-filter";
import { AI_PILOT_COMPANY_IDS } from "./ai-agent/pilot";
import { AI_LANGUAGE_CODES } from "./ai-agent/languages";
import { madeUpLoan, TEST_PEOPLE_MAX } from "./ai-agent/test-people";
import { testPortfolio } from "./ai-agent/test-people.server";
import { channelsFor, loadCompanyDids, loadTelephonySettings } from "./telephony/guard.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tables newer than generated types
const db = () => getSupabaseAdmin() as any;

async function pilotAdmin(token: string): Promise<(VerifiedCaller & { agentId: string }) | null> {
  const c = await verifyCaller(token);
  if (!c?.agentId || c.role !== "admin" || !AI_PILOT_COMPANY_IDS.has(c.clientId)) return null;
  return { ...c, agentId: c.agentId };
}

async function requirePilotAdmin(token: string) {
  const c = await pilotAdmin(token);
  if (!c) throw new Error("AI calls are not switched on for your company.");
  return c;
}

export interface AiTestPersonRow {
  debtorId: string;
  name: string;
  phone: string;
  language: string;
  amountDue: string;
  idea: string;
}

export interface AiTranscriptLine {
  who: "ai" | "person";
  text: string;
  english: string | null;
}

export interface AiTestCall {
  id: string;
  at: string;
  name: string;
  status: string;
  outcome: string | null;
  seconds: number | null;
  summary: string | null;
  transcript: AiTranscriptLine[];
  review: "good" | "fix" | null;
  note: string | null;
}

export interface AiTestView {
  portfolioReady: boolean;
  people: AiTestPersonRow[];
  calls: AiTestCall[];
  lines: { limit: number | null; free: number };
  numbers: { total: number; manual: number; queue: number; daily: number; forAi: number };
  today: { calls: number; answered: number; minutes: number };
}

function transcriptLines(raw: unknown): AiTranscriptLine[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 400).flatMap((t) => {
    const r = (t ?? {}) as Record<string, unknown>;
    const text = String(r.indic_text ?? r.en_text ?? "").trim();
    const english = String(r.en_text ?? "").trim();
    if (!text) return [];
    return [
      {
        who: r.role === "user" ? ("person" as const) : ("ai" as const),
        text,
        english: english && english !== text ? english : null,
      },
    ];
  });
}

/** null for everyone but the pilot company's admins. */
export const getAiTestView = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ accessToken: tokenSchema }).parse(d))
  .handler(async ({ data }): Promise<AiTestView | null> => {
    const c = await pilotAdmin(data.accessToken);
    if (!c) return null;
    const pf = await testPortfolio(c.clientId);
    const settings = await loadTelephonySettings(c.clientId);
    const dayStart = new Date(`${todayIstKey()}T00:00:00+05:30`).toISOString();
    const [people, calls, today, lines, dids, chosen] = await Promise.all([
      pf
        ? db()
            .from("debtors")
            .select("id, name, phone_primary, extra")
            .eq("portfolio_id", pf.id)
            .eq("status", "active")
            .order("loan_reference", { ascending: true })
            .limit(TEST_PEOPLE_MAX)
        : { data: [], error: null },
      db()
        .from("ai_calls")
        .select(
          "id, created_at, variables, status, outcome, ai_outcome, duration_seconds, summary, transcript, review, review_note, debtors(name)",
        )
        .eq("client_id", c.clientId)
        .order("created_at", { ascending: false })
        .limit(50),
      db()
        .from("ai_calls")
        .select("status, billed_minutes")
        .eq("client_id", c.clientId)
        .gte("created_at", dayStart)
        .limit(1000),
      channelsFor(c.clientId, settings),
      loadCompanyDids(c.clientId),
      pf ? db().from("portfolio_dids").select("did_id").eq("portfolio_id", pf.id) : { data: [] },
    ]);
    if (people.error || calls.error || today.error)
      throw new Error("Could not load the AI calls. Please try again.");
    const rows = (today.data ?? []) as { status: string; billed_minutes: number | null }[];
    const manual = dids.filter((d) => d.manual && !d.rotation).length;
    return {
      portfolioReady: !!pf,
      people: (
        (people.data ?? []) as {
          id: string;
          name: string;
          phone_primary: string;
          extra: Record<string, string> | null;
        }[]
      ).map((d) => ({
        debtorId: d.id,
        name: d.name,
        phone: d.phone_primary,
        language: d.extra?.Language ?? "Hindi",
        amountDue: d.extra?.["Amount Due"] ?? "",
        idea: d.extra?.["Test idea"] ?? "",
      })),
      calls: (
        (calls.data ?? []) as {
          id: string;
          created_at: string;
          variables: Record<string, string> | null;
          status: string;
          outcome: string | null;
          ai_outcome: string | null;
          duration_seconds: number | null;
          summary: string | null;
          transcript: unknown;
          review: "good" | "fix" | null;
          review_note: string | null;
          debtors: { name: string } | null;
        }[]
      ).map((r) => ({
        id: r.id,
        at: r.created_at,
        name: r.debtors?.name ?? r.variables?.borrower_name ?? "Test call",
        status: r.status,
        outcome: r.ai_outcome ?? r.outcome,
        seconds: r.duration_seconds,
        summary: r.summary,
        transcript: transcriptLines(r.transcript),
        review: r.review,
        note: r.review_note,
      })),
      lines: { limit: settings?.channel_limit ?? null, free: lines.lines },
      numbers: {
        total: dids.length,
        manual,
        daily: dids.filter((d) => d.rotation).length,
        queue: dids.filter((d) => !d.manual && !d.rotation).length,
        // No numbers picked for the test portfolio: its calls use the Manual Dial ones.
        forAi: chosen.data?.length || manual,
      },
      today: {
        calls: rows.length,
        answered: rows.filter((r) => r.status === "connected").length,
        minutes: rows.reduce((n, r) => n + (r.billed_minutes ?? 0), 0),
      },
    };
  });

/** Adds our own team's phones, each with a made-up loan. A real borrower's phone is refused. */
export const addAiTestPeople = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        people: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(80),
              phone: z.string().regex(/^[6-9]\d{9}$/),
              language: z.enum(AI_LANGUAGE_CODES),
            }),
          )
          .min(1)
          .max(TEST_PEOPLE_MAX),
      })
      .parse(d),
  )
  .handler(async ({ data }): Promise<{ added: number; refused: string[] }> => {
    const c = await requirePilotAdmin(data.accessToken);
    enforceRateLimit(`ai-test-people:${c.authUserId}`, 20, 60_000);
    const pf = await testPortfolio(c.clientId);
    if (!pf) throw new Error("The AI test portfolio is closed. Ask SamvadX to open one.");
    const phones = [...new Set(data.people.map((p) => p.phone))];
    const [real, have, all] = await Promise.all([
      realBorrowerPhones(c.clientId, pf.id, phones),
      db().from("ai_test_numbers").select("phone").eq("client_id", c.clientId).in("phone", phones),
      db().from("debtors").select("id, status").eq("portfolio_id", pf.id).limit(5000),
    ]);
    if (have.error || all.error) throw new Error("Could not check these phones. Please try again.");
    const already = new Set((have.data as { phone: string }[]).map((r) => r.phone));
    const existing = all.data as { id: string; status: string }[];
    const refused: string[] = [];
    const seen = new Set<string>();
    const fresh = data.people.filter((p) => {
      if (seen.has(p.phone)) return false;
      seen.add(p.phone);
      if (real.has(p.phone)) refused.push(`${p.name}: this phone belongs to a borrower.`);
      else if (already.has(p.phone)) refused.push(`${p.name}: already on the list.`);
      else return true;
      return false;
    });
    const active = existing.filter((d) => d.status === "active").length;
    if (active + fresh.length > TEST_PEOPLE_MAX)
      throw new Error(`The list can hold ${TEST_PEOPLE_MAX} people. Remove some first.`);
    if (!fresh.length) return { added: 0, refused };
    const today = todayIstKey();
    const { data: made, error } = await db()
      .from("debtors")
      .insert(
        fresh.map((p, i) => ({
          ...madeUpLoan(existing.length + i, p, today),
          client_id: c.clientId,
          portfolio_id: pf.id,
          assigned_agent_id: c.agentId,
        })),
      )
      .select("id, phone_primary");
    if (error) throw new Error("Could not add these people. Please try again.");
    const rows = made as { id: string; phone_primary: string }[];
    const { error: numError } = await db()
      .from("ai_test_numbers")
      .insert(
        rows.map((d) => ({
          client_id: c.clientId,
          phone: d.phone_primary,
          debtor_id: d.id,
          added_by: c.agentId,
        })),
      );
    if (numError) {
      await db()
        .from("debtors")
        .delete()
        .in(
          "id",
          rows.map((d) => d.id),
        );
      throw new Error("Could not add these people. Please try again.");
    }
    await db()
      .from("portfolios")
      .update({ total_accounts: active + fresh.length })
      .eq("id", pf.id);
    return { added: fresh.length, refused };
  });

/** Which of these phones are on a borrower outside the test portfolio (stored as 10 digits, or with
 *  91 / +91 / 0 in front, on the main or the second number). */
async function realBorrowerPhones(
  clientId: string,
  testPortfolioId: string,
  phones: string[],
): Promise<Set<string>> {
  const hits = new Set<string>();
  for (let i = 0; i < phones.length; i += 50) {
    const forms = phones.slice(i, i + 50).flatMap((p) => [p, `91${p}`, `+91${p}`, `0${p}`]);
    for (const col of ["phone_primary", "phone_alternate"]) {
      const { data, error } = await db()
        .from("debtors")
        .select(col)
        .eq("client_id", clientId)
        .neq("portfolio_id", testPortfolioId)
        .in(col, forms)
        .limit(1000);
      if (error) throw new Error("Could not check these phones against your borrowers.");
      for (const r of data as Record<string, string>[]) hits.add(r[col].slice(-10));
    }
  }
  return hits;
}

/** Takes a person off the list: the AI can't ring that phone any more. Their calls stay. */
export const removeAiTestPerson = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ accessToken: tokenSchema, debtorId: idSchema }).parse(d),
  )
  .handler(async ({ data }) => {
    const c = await requirePilotAdmin(data.accessToken);
    const pf = await testPortfolio(c.clientId);
    if (!pf) throw new Error("The AI test portfolio is closed.");
    const { data: d, error } = await db()
      .from("debtors")
      .update({ status: "removed" })
      .eq("id", data.debtorId)
      .eq("portfolio_id", pf.id)
      .eq("client_id", c.clientId)
      .select("id");
    if (error || !d?.length) throw new Error("Could not remove this person.");
    const [num] = await Promise.all([
      db()
        .from("ai_test_numbers")
        .delete()
        .eq("client_id", c.clientId)
        .eq("debtor_id", data.debtorId),
      db()
        .from("ai_call_queue")
        .update({ status: "stopped", reason: "Removed", finished_at: new Date().toISOString() })
        .eq("debtor_id", data.debtorId)
        .eq("status", "waiting"),
    ]);
    if (num.error) throw new Error("Could not remove this person's phone. Please try again.");
    return { ok: true };
  });

export const reviewAiCall = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        accessToken: tokenSchema,
        callId: idSchema,
        review: z.enum(["good", "fix"]),
        note: z.string().trim().max(1000),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const c = await requirePilotAdmin(data.accessToken);
    const { data: rows, error } = await db()
      .from("ai_calls")
      .update({
        review: data.review,
        review_note: data.note || null,
        reviewed_by: c.agentId,
        reviewed_at: new Date().toISOString(),
      })
      .eq("id", data.callId)
      .eq("client_id", c.clientId)
      .select("id");
    if (error || !rows?.length) throw new Error("Could not save this. Please try again.");
    return { ok: true };
  });
